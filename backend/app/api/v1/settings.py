# backend/app/api/v1/settings.py
# Symphony (care-platform) - Organization-scoped AI/Lyric BYO-model settings.
# org_admin-only. API key is encrypted at rest and never returned in responses.

from __future__ import annotations

import time
from typing import Optional
from uuid import UUID

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.config import settings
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
