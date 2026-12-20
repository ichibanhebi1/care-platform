# backend/app/api/v1/settings.py
# Symphony (care-platform) - Organization-scoped AI/Lyric BYO-model settings.
# org_admin-only. API key is encrypted at rest and never returned in responses.

from __future__ import annotations

import time
from datetime import datetime, timezone
from typing import Optional
from uuid import UUID, uuid4

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.config import settings
from backend.app.core.shifts_and_cooldowns import (
    DEFAULT_FREQUENCY_TIMES,
    compute_crosses_midnight,
    format_hhmm,
    hhmm_to_minutes,
    resolve_facility_shift_config,
)
from backend.app.core.ai_crypto import (
    decrypt_api_key,
    encrypt_api_key,
    has_encrypted_key,
    mask_api_key,
)
from cryptography.fernet import InvalidToken
from backend.app.core.rbac import get_current_context, AuthContext, require_any_role
from backend.app.db.session import get_db, apply_audit_context
from backend.app.models import OrgAISettings
from backend.app.models.core_audit import LedgerEntry
from backend.app.models.core_auth import User
from backend.app.schemas.ai_settings import (
    OrgAISettingsBase,
    OrgAISettingsCreate,
    OrgAISettingsRead,
    OrgAISettingsUpdate,
    AITestRequest,
    AITestResponse,
)

router = APIRouter(prefix="/api/v1/settings", tags=["settings"])

ALLOWED_PROVIDERS = {"local", "anthropic", "google", "openai", "nvidia-nim"}

ADMIN_ROLES = ["super_admin", "org_admin", "facility_admin", "platform_super_admin"]


def _require_org_admin(ctx: AuthContext) -> None:
    """Raise 403 unless the caller is an org admin (or platform super admin)."""
    if ctx.role not in ADMIN_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Organization admin role required to manage AI settings",
        )


async def _get_or_create_settings(
    db: AsyncSession, org_id: UUID, ctx: AuthContext
) -> OrgAISettings:
    result = await db.execute(
        select(OrgAISettings).where(OrgAISettings.org_id == org_id)
    )
    row = result.scalar_one_or_none()
    if row is None:
        row = OrgAISettings(
            org_id=org_id,
            provider="local",
            model="",
            base_url=None,
            is_enabled=False,
            updated_by=UUID(ctx.user_id) if ctx.user_id else None,
        )
        db.add(row)
        await db.flush()
    return row


@router.get(
    "/ai",
    response_model=OrgAISettingsRead,
    status_code=status.HTTP_200_OK,
)
async def get_ai_settings(
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Return the org's AI settings (no raw API key). org_admin-only."""
    _require_org_admin(ctx)
    org_id = UUID(ctx.org_id) if ctx.org_id else None
    if not org_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="No org in context"
        )
    row = await _get_or_create_settings(db, org_id, ctx)
    return OrgAISettingsRead(
        id=row.id,
        org_id=row.org_id,
        provider=row.provider,
        model=row.model,
        base_url=row.base_url,
        has_api_key=has_encrypted_key(row.api_key_encrypted),
        api_key_masked=row.api_key_masked,
        is_enabled=row.is_enabled,
        compliance_trust_tier=row.compliance_trust_tier,
        reasoning_effort=row.reasoning_effort,
        hitl_confidence_threshold=row.hitl_confidence_threshold,
        intent_routing=row.intent_routing,
        updated_by=row.updated_by,
        updated_at=row.updated_at.isoformat() if row.updated_at else None,
        created_at=row.created_at.isoformat() if row.created_at else None,
    )


@router.put(
    "/ai",
    response_model=OrgAISettingsRead,
    status_code=status.HTTP_200_OK,
)
async def put_ai_settings(
    update: OrgAISettingsUpdate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Create or update the org's AI settings. Writes an audit ledger entry
    noting the provider/model change (never the key). org_admin-only."""
    _require_org_admin(ctx)
    org_id = UUID(ctx.org_id) if ctx.org_id else None
    if not org_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="No org in context"
        )

    row = await _get_or_create_settings(db, org_id, ctx)

    changed_fields = []
    if update.provider is not None:
        if update.provider not in ALLOWED_PROVIDERS:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Invalid provider. Allowed: {sorted(ALLOWED_PROVIDERS)}",
            )
        row.provider = update.provider
        changed_fields.append("provider")
    if update.model is not None:
        row.model = update.model
        changed_fields.append("model")
    if update.base_url is not None:
        row.base_url = update.base_url
        changed_fields.append("base_url")

    # When provider changes to non-OpenAI, clear any stale base_url so an
    # OpenAI endpoint URL never gets sent to Google/Anthropic/etc.
    if (
        update.provider is not None
        and update.provider != 'openai'
        and row.base_url is not None
    ):
        row.base_url = None
        if "base_url" not in changed_fields:
            changed_fields.append("base_url")
    if update.api_key is not None:
        if update.api_key == "":
            # Explicitly clear the key
            row.api_key_encrypted = None
            row.api_key_masked = None
            changed_fields.append("api_key_cleared")
        else:
            row.api_key_encrypted = encrypt_api_key(update.api_key)
            row.api_key_masked = mask_api_key(update.api_key)
            changed_fields.append("api_key_set")
    if update.is_enabled is not None:
        row.is_enabled = update.is_enabled
        changed_fields.append("is_enabled")
    if update.compliance_trust_tier is not None:
        row.compliance_trust_tier = update.compliance_trust_tier
        changed_fields.append("compliance_trust_tier")
    if update.reasoning_effort is not None:
        row.reasoning_effort = update.reasoning_effort
        changed_fields.append("reasoning_effort")
    if update.hitl_confidence_threshold is not None:
        row.hitl_confidence_threshold = update.hitl_confidence_threshold
        changed_fields.append("hitl_confidence_threshold")
    if update.intent_routing is not None:
        row.intent_routing = update.intent_routing
        changed_fields.append("intent_routing")

    row.updated_by = UUID(ctx.user_id) if ctx.user_id else None

    # Audit ledger entry (provider/model change only — never the key)
    async with apply_audit_context(
        db,
        actor_id=ctx.user_id,
        actor_role=ctx.role,
        session_id=ctx.session_id,
        org_id=ctx.org_id,
        facility_id=ctx.facility_id,
        source_channel="api",
    ):
        ledger_entry = LedgerEntry(
            event_type="ai_settings_updated",
            actor_id=UUID(ctx.user_id) if ctx.user_id else None,
            actor_role=ctx.role,
            session_id=UUID(ctx.session_id) if ctx.session_id else None,
            org_id=org_id,
            facility_id=UUID(ctx.facility_id) if ctx.facility_id else None,
            source_channel="api",
            table_name="core_settings.org_ai_settings",
            record_id=row.id,
            operation="UPDATE",
            new_values={
                "action": "ai_settings_update",
                "fields_changed": changed_fields,
                "provider": row.provider,
                "model": row.model,
                "is_enabled": row.is_enabled,
                "has_api_key": has_encrypted_key(row.api_key_encrypted),
            },
        )
        db.add(ledger_entry)
        await db.commit()
        await db.refresh(row)

    return OrgAISettingsRead(
        id=row.id,
        org_id=row.org_id,
        provider=row.provider,
        model=row.model,
        base_url=row.base_url,
        has_api_key=has_encrypted_key(row.api_key_encrypted),
        api_key_masked=row.api_key_masked,
        is_enabled=row.is_enabled,
        compliance_trust_tier=row.compliance_trust_tier,
        reasoning_effort=row.reasoning_effort,
        hitl_confidence_threshold=row.hitl_confidence_threshold,
        intent_routing=row.intent_routing,
        updated_by=row.updated_by,
        updated_at=row.updated_at.isoformat() if row.updated_at else None,
        created_at=row.created_at.isoformat() if row.created_at else None,
    )


@router.post(
    "/ai/test",
    response_model=AITestResponse,
    status_code=status.HTTP_200_OK,
)
async def test_ai_connection(
    req: AITestRequest,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Send a tiny ping to the configured provider to verify credentials.
    Returns success/error + latency. org_admin-only.

    Uses the DECRYPTED stored API key from core_settings.org_ai_settings
    (never the raw key from the request body), so the test works even after
    the frontend clears its local copy of the key post-save.
    """
    _require_org_admin(ctx)
    org_id = UUID(ctx.org_id) if ctx.org_id else None
    if not org_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="No org in context"
        )

    provider = req.provider
    if provider not in ALLOWED_PROVIDERS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid provider. Allowed: {sorted(ALLOWED_PROVIDERS)}",
        )

    if provider == "local":
        return AITestResponse(
            success=True,
            latency_ms=0,
            error=None,
            provider="local",
        )

    # Look up the org's stored settings and decrypt the API key at rest.
    # Do NOT use req.api_key — the frontend may have cleared its local copy.
    result = await db.execute(
        select(OrgAISettings).where(OrgAISettings.org_id == org_id)
    )
    row = result.scalar_one_or_none()
    if not row or not row.api_key_encrypted:
        return AITestResponse(
            success=False,
            latency_ms=None,
            error="No API key configured for this organization",
            provider=provider,
        )

    try:
        api_key = decrypt_api_key(row.api_key_encrypted)
    except InvalidToken:
        return AITestResponse(
            success=False,
            latency_ms=None,
            error="Stored API key is corrupt or the encryption secret rotated",
            provider=provider,
        )

    # Temporary debug logging — redacted, never the full key.
    key_len = len(api_key)
    key_prefix = api_key[:4]
    key_suffix = api_key[-4:]
    print(
        f"[LYRIC TEST] provider={provider} key_len={key_len} "
        f"key_prefix={key_prefix} key_suffix={key_suffix}"
    )

    # Determine base URL and auth header for the provider
    base_url = req.base_url or settings.NVIDIA_NIM_BASE_URL or ""

    start = time.monotonic()
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            if provider in ("openai", "nvidia-nim"):
                url = base_url.rstrip("/") + "/v1/models"
                headers = {
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": "application/json",
                }
                # Redact the full URL for logging (host only)
                print(f"[LYRIC TEST] url={base_url.rstrip('/')}/v1/models (redacted)")
                resp = await client.get(url, headers=headers)
            elif provider == "anthropic":
                url = "https://api.anthropic.com/v1/models"
                headers = {
                    "x-api-key": api_key,
                    "anthropic-version": "2023-06-01",
                }
                print(f"[LYRIC TEST] url=https://api.anthropic.com/v1/models (redacted)")
                resp = await client.get(url, headers=headers)
            elif provider == "google":
                # Google uses ?key= query param. Redact the key value in logs.
                print(
                    f"[LYRIC TEST] url=https://generativelanguage.googleapis.com/v1beta/models?key=REDACTED"
                )
                resp = await client.get(
                    f"https://generativelanguage.googleapis.com/v1beta/models?key={api_key}"
                )
            else:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Test not implemented for provider {provider}",
                )

        latency_ms = int((time.monotonic() - start) * 1000)
        if resp.status_code < 400:
            return AITestResponse(
                success=True,
                latency_ms=latency_ms,
                error=None,
                provider=provider,
            )
        return AITestResponse(
            success=False,
            latency_ms=latency_ms,
            error=f"HTTP {resp.status_code}: {resp.text[:200]}",
            provider=provider,
        )
    except httpx.TimeoutException:
        latency_ms = int((time.monotonic() - start) * 1000)
        return AITestResponse(
            success=False,
            latency_ms=latency_ms,
            error="Request timed out",
            provider=provider,
        )
    except Exception as exc:  # noqa: BLE001
        latency_ms = int((time.monotonic() - start) * 1000)
        return AITestResponse(
            success=False,
            latency_ms=latency_ms,
            error=str(exc)[:200],
            provider=provider,
        )


@router.get(
    "/ai/debug",
    response_model=dict,
    status_code=status.HTTP_200_OK,
    include_in_schema=False,
)
async def debug_ai_settings(
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Temporary debug endpoint: returns whether a key is configured (no raw key)."""
    _require_org_admin(ctx)
    org_id = UUID(ctx.org_id) if ctx.org_id else None
    if not org_id:
        return {"configured": False}
    result = await db.execute(
        select(OrgAISettings).where(OrgAISettings.org_id == org_id)
    )
    row = result.scalar_one_or_none()
    if not row:
        return {"configured": False}
    return {
        "configured": has_encrypted_key(row.api_key_encrypted),
        "provider": row.provider,
        "model": row.model,
        "is_enabled": row.is_enabled,
        "masked": row.api_key_masked,
    }


# =============================================================================
# Priority 2: Custom Facility Shifts & Pass Windows
# =============================================================================

CORP_SHIFT_ADMIN_ROLES = {
    "corp_admin",
    "org_admin",
    "super_admin",
    "platform_super_admin",
    "platform_impl",
}
FACILITY_SHIFT_ADMIN_ROLES = CORP_SHIFT_ADMIN_ROLES | {
    "facility_admin",
    "executive_director",
    "director_nursing",
    "don",
}


class ShiftTemplateInput(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    code: Optional[str] = Field(default=None, max_length=32)
    start_time: str = Field(..., description="HH:MM (24-hour)")
    end_time: str = Field(..., description="HH:MM (24-hour)")
    display_order: Optional[int] = None


class ShiftTemplateRead(BaseModel):
    id: Optional[str] = None
    name: str
    code: str
    start_time: str
    end_time: str
    crosses_midnight: bool
    display_order: int = 0


class FacilityShiftConfigRead(BaseModel):
    org_id: UUID
    facility_id: Optional[UUID] = None
    source: str  # 'facility_override' | 'org_default'
    is_corporation: bool = True
    shifts: list[ShiftTemplateRead]
    early_grace_minutes: int = 60
    late_grace_minutes: int = 60
    default_frequency_times: dict[str, list[str]] = Field(
        default_factory=lambda: {k: list(v) for k, v in DEFAULT_FREQUENCY_TIMES.items()}
    )


class ShiftConfigUpdateRequest(BaseModel):
    shifts: list[ShiftTemplateInput] = Field(..., min_length=1)
    early_grace_minutes: int = Field(default=60, ge=0, le=240)
    late_grace_minutes: int = Field(default=60, ge=0, le=240)
    default_frequency_times: Optional[dict[str, list[str]]] = None


def _is_platform_shift_admin(ctx: AuthContext) -> bool:
    u = getattr(ctx, "user", None)
    if u is not None and bool(getattr(u, "is_platform_staff", False)):
        pr = str(getattr(u, "platform_role", "") or "").strip().lower()
        if pr in ("platform_super_admin", "platform_impl", "super_admin"):
            return True
    return str(ctx.role or "").strip().lower() in ("platform_super_admin", "platform_impl", "super_admin")


def _require_corp_shift_admin(ctx: AuthContext) -> None:
    role = str(ctx.role or "").strip().lower()
    if _is_platform_shift_admin(ctx) or role in CORP_SHIFT_ADMIN_ROLES:
        return
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="Corporate Admin or Symphony Platform Staff role required to modify organization shift defaults",
    )


def _require_facility_shift_admin(ctx: AuthContext) -> None:
    role = str(ctx.role or "").strip().lower()
    if _is_platform_shift_admin(ctx) or role in FACILITY_SHIFT_ADMIN_ROLES:
        return
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="Facility or Corporate Admin role required to modify facility shift settings",
    )


def _normalize_shift_inputs(shifts: list[ShiftTemplateInput]) -> list[dict]:
    normalized: list[dict] = []
    seen_codes: set[str] = set()
    for idx, s in enumerate(shifts, start=1):
        st = format_hhmm(s.start_time)
        et = format_hhmm(s.end_time)
        if hhmm_to_minutes(st) is None or hhmm_to_minutes(et) is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"Invalid HH:MM time in shift '{s.name}'",
            )
        raw_code = (s.code or s.name).strip().upper()
        code = "".join(ch if ch.isalnum() or ch == "_" else "_" for ch in raw_code)[:32].strip("_") or f"SHIFT_{idx}"
        if code.lower() in seen_codes:
            code = f"{code[:26]}_{idx}"
        seen_codes.add(code.lower())
        normalized.append(
            {
                "id": uuid4(),
                "name": s.name.strip(),
                "code": code,
                "start_time": st,
                "end_time": et,
                "crosses_midnight": compute_crosses_midnight(st, et),
                "display_order": s.display_order if s.display_order is not None else idx,
            }
        )
    return normalized


def _normalize_freq_times(freq: Optional[dict[str, list[str]]]) -> dict[str, list[str]]:
    if not freq:
        return {k: list(v) for k, v in DEFAULT_FREQUENCY_TIMES.items()}
    out: dict[str, list[str]] = {}
    for k, vals in freq.items():
        key = str(k).strip().upper()
        if not key or not isinstance(vals, list):
            continue
        cleaned = []
        for v in vals:
            t = format_hhmm(v)
            if hhmm_to_minutes(t) is not None and t not in cleaned:
                cleaned.append(t)
        if cleaned:
            out[key] = sorted(cleaned)
    return out or {k: list(v) for k, v in DEFAULT_FREQUENCY_TIMES.items()}


async def _write_shift_config(
    db: AsyncSession,
    *,
    org_id: UUID,
    facility_id: Optional[UUID],
    payload: ShiftConfigUpdateRequest,
    ctx: AuthContext,
) -> FacilityShiftConfigRead:
    import json

    normalized_shifts = _normalize_shift_inputs(payload.shifts)
    freq_times = _normalize_freq_times(payload.default_frequency_times)

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(org_id),
        facility_id=str(facility_id) if facility_id else None,
        source_channel=ctx.source_channel,
    ):
        if facility_id is None:
            await db.execute(
                text(
                    "DELETE FROM core_org.shift_templates "
                    "WHERE org_id = :oid AND facility_id IS NULL"
                ),
                {"oid": org_id},
            )
            await db.execute(
                text(
                    "DELETE FROM core_org.pass_window_settings "
                    "WHERE org_id = :oid AND facility_id IS NULL"
                ),
                {"oid": org_id},
            )
        else:
            await db.execute(
                text(
                    "DELETE FROM core_org.shift_templates "
                    "WHERE facility_id = :fid"
                ),
                {"fid": facility_id},
            )
            await db.execute(
                text(
                    "DELETE FROM core_org.pass_window_settings "
                    "WHERE facility_id = :fid"
                ),
                {"fid": facility_id},
            )

        for sh in normalized_shifts:
            await db.execute(
                text(
                    """
                    INSERT INTO core_org.shift_templates (
                        id, org_id, facility_id, name, code, start_time, end_time,
                        crosses_midnight, display_order, is_active, created_at, updated_at
                    )
                    VALUES (
                        :id, :oid, :fid, :name, :code, CAST(:st AS TIME), CAST(:et AS TIME),
                        :cm, :ord, TRUE, now(), now()
                    )
                    """
                ),
                {
                    "id": sh["id"],
                    "oid": org_id,
                    "fid": facility_id,
                    "name": sh["name"],
                    "code": sh["code"],
                    "st": sh["start_time"],
                    "et": sh["end_time"],
                    "cm": sh["crosses_midnight"],
                    "ord": sh["display_order"],
                },
            )

        await db.execute(
            text(
                """
                INSERT INTO core_org.pass_window_settings (
                    id, org_id, facility_id, early_grace_minutes, late_grace_minutes,
                    default_frequency_times, created_at, updated_at
                )
                VALUES (
                    :id, :oid, :fid, :early, :late, CAST(:freq AS JSONB), now(), now()
                )
                """
            ),
            {
                "id": uuid4(),
                "oid": org_id,
                "fid": facility_id,
                "early": payload.early_grace_minutes,
                "late": payload.late_grace_minutes,
                "freq": json.dumps(freq_times),
            },
        )
        await db.commit()

    is_corp = True
    try:
        res = await db.execute(
            text("SELECT is_corporation FROM core_org.organizations WHERE id = :oid"),
            {"oid": org_id},
        )
        row = res.first()
        if row is not None and row[0] is not None:
            is_corp = bool(row[0])
    except Exception:
        is_corp = True

    return FacilityShiftConfigRead(
        org_id=org_id,
        facility_id=facility_id,
        source="facility_override" if facility_id is not None else "org_default",
        is_corporation=is_corp,
        shifts=[
            ShiftTemplateRead(
                id=str(sh["id"]),
                name=sh["name"],
                code=sh["code"],
                start_time=sh["start_time"],
                end_time=sh["end_time"],
                crosses_midnight=sh["crosses_midnight"],
                display_order=sh["display_order"],
            )
            for sh in normalized_shifts
        ],
        early_grace_minutes=payload.early_grace_minutes,
        late_grace_minutes=payload.late_grace_minutes,
        default_frequency_times=freq_times,
    )


@router.get("/shifts", response_model=FacilityShiftConfigRead)
async def get_facility_shifts(
    facility_id: Optional[UUID] = Query(default=None),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Return effective shifts and pass-window settings for the active FAC ID."""
    org_id = UUID(str(ctx.org_id)) if ctx.org_id else None
    if not org_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="No org in context")

    requested_fid = facility_id if isinstance(facility_id, UUID) else None
    target_fid = requested_fid or (UUID(str(ctx.facility_id)) if ctx.facility_id else None)

    cfg = await resolve_facility_shift_config(db, org_id, target_fid)
    return FacilityShiftConfigRead(
        org_id=cfg["org_id"],
        facility_id=cfg["facility_id"],
        source=cfg["source"],
        is_corporation=cfg["is_corporation"],
        shifts=[ShiftTemplateRead(**s) for s in cfg["shifts"]],
        early_grace_minutes=cfg["early_grace_minutes"],
        late_grace_minutes=cfg["late_grace_minutes"],
        default_frequency_times=cfg["default_frequency_times"],
    )


@router.put("/shifts/org-defaults", response_model=FacilityShiftConfigRead)
async def put_org_default_shifts(
    payload: ShiftConfigUpdateRequest,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Update organization-wide default shifts & pass windows (Corporations only; Corp Admin / Platform Staff)."""
    _require_corp_shift_admin(ctx)
    org_id = UUID(str(ctx.org_id)) if ctx.org_id else None
    if not org_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="No org in context")

    # Enforce is_corporation = TRUE for org-level defaults
    org_res = await db.execute(
        text("SELECT is_corporation FROM core_org.organizations WHERE id = :oid"),
        {"oid": org_id},
    )
    org_row = org_res.first()
    if org_row is not None and org_row[0] is False:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Standalone communities manage shifts directly via /shifts/facility-override.",
        )

    return await _write_shift_config(db, org_id=org_id, facility_id=None, payload=payload, ctx=ctx)


@router.put("/shifts/facility-override", response_model=FacilityShiftConfigRead)
async def put_facility_override_shifts(
    payload: ShiftConfigUpdateRequest,
    facility_id: Optional[UUID] = Query(default=None),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Set facility-specific shifts & pass windows (Corp Admin, Platform Staff, or Community Admin for own FAC ID)."""
    _require_facility_shift_admin(ctx)
    org_id = UUID(str(ctx.org_id)) if ctx.org_id else None
    if not org_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="No org in context")

    requested_fid = facility_id if isinstance(facility_id, UUID) else None
    ctx_fid = UUID(str(ctx.facility_id)) if ctx.facility_id else None
    target_fid = requested_fid or ctx_fid
    if not target_fid:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Active facility_id required")

    # Community-level admins are strictly scoped to their own FAC ID
    role = str(ctx.role or "").strip().lower()
    if not _is_platform_shift_admin(ctx) and role not in CORP_SHIFT_ADMIN_ROLES:
        if ctx_fid is None or str(target_fid) != str(ctx_fid):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Community admins may only configure shifts for their active facility",
            )

    return await _write_shift_config(db, org_id=org_id, facility_id=target_fid, payload=payload, ctx=ctx)


@router.delete("/shifts/facility-override", response_model=FacilityShiftConfigRead)
async def delete_facility_override_shifts(
    facility_id: Optional[UUID] = Query(default=None),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Remove facility override and revert to organization default shifts & pass windows."""
    _require_facility_shift_admin(ctx)
    org_id = UUID(str(ctx.org_id)) if ctx.org_id else None
    if not org_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="No org in context")

    requested_fid = facility_id if isinstance(facility_id, UUID) else None
    ctx_fid = UUID(str(ctx.facility_id)) if ctx.facility_id else None
    target_fid = requested_fid or ctx_fid
    if not target_fid:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Active facility_id required")

    role = str(ctx.role or "").strip().lower()
    if not _is_platform_shift_admin(ctx) and role not in CORP_SHIFT_ADMIN_ROLES:
        if ctx_fid is None or str(target_fid) != str(ctx_fid):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Community admins may only reset shifts for their active facility",
            )

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(org_id),
        facility_id=str(target_fid),
        source_channel=ctx.source_channel,
    ):
        await db.execute(
            text("DELETE FROM core_org.shift_templates WHERE facility_id = :fid"),
            {"fid": target_fid},
        )
        await db.execute(
            text("DELETE FROM core_org.pass_window_settings WHERE facility_id = :fid"),
            {"fid": target_fid},
        )
        await db.commit()

    cfg = await resolve_facility_shift_config(db, org_id, target_fid)
    return FacilityShiftConfigRead(
        org_id=cfg["org_id"],
        facility_id=cfg["facility_id"],
        source=cfg["source"],
        is_corporation=cfg["is_corporation"],
        shifts=[ShiftTemplateRead(**s) for s in cfg["shifts"]],
        early_grace_minutes=cfg["early_grace_minutes"],
        late_grace_minutes=cfg["late_grace_minutes"],
        default_frequency_times=cfg["default_frequency_times"],
    )
