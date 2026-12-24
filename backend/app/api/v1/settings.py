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
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.config import settings
from backend.app.core.ai_governance import (
    DEFAULT_FEATURE_TOGGLES,
    resolve_facility_ai_config,
)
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
from backend.app.models.core_org import Facility
from backend.app.schemas.ai_settings import (
    OrgAISettingsBase,
    OrgAISettingsCreate,
    OrgAISettingsRead,
    OrgAISettingsUpdate,
    AIUsageRowRead,
    AIUsageSummaryRead,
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


AI_CREDENTIAL_FIELDS = {
    "provider",
    "model",
    "base_url",
    "api_key",
    "compliance_trust_tier",
    "baa_verified",
    "allowed_region",
    "is_enabled",
}

# Baton D — platform-env LLM keys that count as a live key for honest degradation.
PLATFORM_LLM_ENV_KEYS = (
    "NVIDIA_NIM_API_KEY",
    "ANTHROPIC_API_KEY",
    "GOOGLE_API_KEY",
    "OPENAI_API_KEY",
)


def _platform_llm_key_configured() -> bool:
    return any(bool(getattr(settings, name, None)) for name in PLATFORM_LLM_ENV_KEYS)


def _has_live_llm_key_for_row(row: OrgAISettings) -> bool:
    """Computed read-only: decrypted non-local org key, or platform env LLM key.

    Never exposes key material; deterministic/offline fallbacks must never
    pretend to be a live LLM.
    """
    if _platform_llm_key_configured():
        return True
    if str(getattr(row, "provider", "local") or "local") == "local":
        return False
    return has_encrypted_key(getattr(row, "api_key_encrypted", None))


def _is_corp_ai_admin(ctx: AuthContext) -> bool:
    u = getattr(ctx, "user", None)
    if u is not None and bool(getattr(u, "is_platform_staff", False)):
        pr = str(getattr(u, "platform_role", "") or "").strip().lower()
        if pr in ("platform_super_admin", "platform_impl", "super_admin"):
            return True
    return str(ctx.role or "").strip().lower() in (
        "corp_admin",
        "org_admin",
        "super_admin",
        "platform_super_admin",
        "platform_impl",
    )


def _is_facility_ai_admin(ctx: AuthContext) -> bool:
    if _is_corp_ai_admin(ctx):
        return True
    return str(ctx.role or "").strip().lower() in (
        "facility_admin",
        "executive_director",
        "director_nursing",
        "don",
    )


def _build_ai_settings_read(resolved: dict, ctx: AuthContext) -> OrgAISettingsRead:
    eff = resolved.get("effective_row")
    is_corp = bool(resolved.get("is_corporation", True))
    allow_ov = bool(resolved.get("allow_facility_ai_override", False))
    corp_admin = _is_corp_ai_admin(ctx)
    fac_admin = _is_facility_ai_admin(ctx)
    can_edit_corp_defaults = is_corp and corp_admin
    can_edit_credentials = (not is_corp and fac_admin) or (is_corp and (corp_admin or (allow_ov and fac_admin)))

    updated_at = getattr(eff, "updated_at", None) if eff else None
    created_at = getattr(eff, "created_at", None) if eff else None
    return OrgAISettingsRead(
        id=getattr(eff, "id", None) if eff else None,
        org_id=resolved["org_id"],
        facility_id=resolved.get("facility_id"),
        source=resolved.get("source", "org_default"),
        is_corporation=is_corp,
        org_type=resolved.get("org_type", "senior_living"),
        clinical_enabled=bool(resolved.get("clinical_enabled", True)),
        resident_scoped_only=bool(resolved.get("resident_scoped_only", False)),
        provider=resolved.get("provider", "local"),
        model=resolved.get("model", ""),
        base_url=resolved.get("base_url"),
        has_api_key=bool(resolved.get("has_api_key", False)),
        api_key_masked=resolved.get("api_key_masked"),
        is_enabled=bool(resolved.get("is_enabled", False)),
        allow_facility_ai_override=allow_ov,
        baa_verified=bool(resolved.get("baa_verified", False)),
        allowed_region=resolved.get("allowed_region"),
        feature_toggles=dict(resolved.get("feature_toggles") or DEFAULT_FEATURE_TOGGLES),
        compliance_trust_tier=resolved.get("compliance_trust_tier", "tier_c_standard"),
        reasoning_effort=resolved.get("reasoning_effort", "medium"),
        hitl_confidence_threshold=float(resolved.get("hitl_confidence_threshold", 0.85)),
        intent_routing=dict(resolved.get("intent_routing") or {}),
        system1_provider=resolved.get("system1_provider"),
        system1_model=resolved.get("system1_model"),
        system2_provider=resolved.get("system2_provider"),
        system2_model=resolved.get("system2_model"),
        routing_escalation_threshold=float(resolved.get("routing_escalation_threshold") or 0.65),
        # Two-Layer HIPAA Privacy Shield (Migration 047).
        ai_deployment_mode=resolved.get("ai_deployment_mode", "managed_baa"),
        hipaa_strict_mode=bool(resolved.get("hipaa_strict_mode", True)),
        phi_minimization_enabled=bool(resolved.get("phi_minimization_enabled", True)),
        zdr_attestation_confirmed=bool(resolved.get("zdr_attestation_confirmed", False)),
        baa_provider_attestations=dict(resolved.get("baa_provider_attestations") or {}),
        allow_synthetic_sandbox_keys=bool(resolved.get("allow_synthetic_sandbox_keys", False)),
        # Baton D — Progressive disclosure / dormant enterprise flags (Migration 049).
        advanced_governance_enabled=bool(
            resolved.get("advanced_governance_enabled", False)
        ),
        enable_mcp_console=bool(resolved.get("enable_mcp_console", False)),
        enable_skill_certifications=bool(
            resolved.get("enable_skill_certifications", False)
        ),
        # Honest degradation — computed read-only, never exposes key material.
        has_live_llm_key=bool(resolved.get("has_live_llm_key", False)),
        can_edit_credentials=can_edit_credentials,
        can_edit_corp_defaults=can_edit_corp_defaults,
        updated_by=getattr(eff, "updated_by", None) if eff else None,
        updated_at=updated_at.isoformat() if updated_at else None,
        created_at=created_at.isoformat() if created_at else None,
    )


async def _get_or_create_settings(
    db: AsyncSession,
    org_id: UUID,
    ctx: AuthContext,
    facility_id: Optional[UUID] = None,
) -> OrgAISettings:
    if facility_id is None:
        stmt = select(OrgAISettings).where(
            OrgAISettings.org_id == org_id,
            OrgAISettings.facility_id.is_(None),
        )
    else:
        stmt = select(OrgAISettings).where(
            OrgAISettings.org_id == org_id,
            OrgAISettings.facility_id == facility_id,
        )
    result = await db.execute(stmt)
    row = result.scalar_one_or_none()
    if row is None:
        row = OrgAISettings(
            org_id=org_id,
            facility_id=facility_id,
            provider="local",
            model="",
            base_url=None,
            is_enabled=False,
            allow_facility_ai_override=False,
            baa_verified=False,
            allowed_region=None,
            feature_toggles={},
            # Two-Layer HIPAA Privacy Shield defaults (Migration 047).
            ai_deployment_mode="managed_baa",
            hipaa_strict_mode=True,
            phi_minimization_enabled=True,
            zdr_attestation_confirmed=False,
            baa_provider_attestations={},
            allow_synthetic_sandbox_keys=False,
            # Baton D defaults (Migration 049).
            advanced_governance_enabled=False,
            enable_mcp_console=False,
            enable_skill_certifications=False,
            updated_by=UUID(str(ctx.user_id)) if ctx.user_id else None,
        )
        db.add(row)
        await db.flush()
    return row


def _apply_ai_update_to_row(row: OrgAISettings, update: OrgAISettingsUpdate, *, allow_override_flag: bool = False) -> list[str]:
    changed_fields: list[str] = []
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
    if update.provider is not None and update.provider not in ("openai", "nvidia-nim", "local") and row.base_url is not None:
        row.base_url = None
        if "base_url" not in changed_fields:
            changed_fields.append("base_url")
    if update.api_key is not None:
        if update.api_key == "":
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
    if update.baa_verified is not None:
        row.baa_verified = update.baa_verified
        changed_fields.append("baa_verified")
    if update.allowed_region is not None:
        row.allowed_region = update.allowed_region.strip() or None
        changed_fields.append("allowed_region")
    if update.feature_toggles is not None:
        existing_toggles = dict(getattr(row, "feature_toggles", None) or {})
        for k, v in update.feature_toggles.items():
            existing_toggles[str(k)] = bool(v)
        row.feature_toggles = existing_toggles
        changed_fields.append("feature_toggles")
    if getattr(update, "system1_provider", None) is not None:
        row.system1_provider = update.system1_provider
        changed_fields.append("system1_provider")
    if getattr(update, "system1_model", None) is not None:
        row.system1_model = update.system1_model
        changed_fields.append("system1_model")
    if getattr(update, "system2_provider", None) is not None:
        row.system2_provider = update.system2_provider
        changed_fields.append("system2_provider")
    if getattr(update, "system2_model", None) is not None:
        row.system2_model = update.system2_model
        changed_fields.append("system2_model")
    if getattr(update, "routing_escalation_threshold", None) is not None:
        row.routing_escalation_threshold = update.routing_escalation_threshold
        changed_fields.append("routing_escalation_threshold")
    # Two-Layer HIPAA Privacy Shield (Migration 047).
    if getattr(update, "ai_deployment_mode", None) is not None:
        if update.ai_deployment_mode not in ("managed_baa", "enterprise_byo_ai"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid ai_deployment_mode. Allowed: managed_baa, enterprise_byo_ai",
            )
        row.ai_deployment_mode = update.ai_deployment_mode
        changed_fields.append("ai_deployment_mode")
    if getattr(update, "hipaa_strict_mode", None) is not None:
        row.hipaa_strict_mode = bool(update.hipaa_strict_mode)
        changed_fields.append("hipaa_strict_mode")
    if getattr(update, "phi_minimization_enabled", None) is not None:
        row.phi_minimization_enabled = bool(update.phi_minimization_enabled)
        changed_fields.append("phi_minimization_enabled")
    if getattr(update, "zdr_attestation_confirmed", None) is not None:
        row.zdr_attestation_confirmed = bool(update.zdr_attestation_confirmed)
        changed_fields.append("zdr_attestation_confirmed")
    if getattr(update, "baa_provider_attestations", None) is not None:
        row.baa_provider_attestations = update.baa_provider_attestations or {}
        changed_fields.append("baa_provider_attestations")
    if getattr(update, "allow_synthetic_sandbox_keys", None) is not None:
        row.allow_synthetic_sandbox_keys = bool(update.allow_synthetic_sandbox_keys)
        changed_fields.append("allow_synthetic_sandbox_keys")
    # Baton D — Progressive disclosure / dormant enterprise flags (Migration 049).
    if getattr(update, "advanced_governance_enabled", None) is not None:
        row.advanced_governance_enabled = bool(update.advanced_governance_enabled)
        changed_fields.append("advanced_governance_enabled")
    if getattr(update, "enable_mcp_console", None) is not None:
        row.enable_mcp_console = bool(update.enable_mcp_console)
        changed_fields.append("enable_mcp_console")
    if getattr(update, "enable_skill_certifications", None) is not None:
        row.enable_skill_certifications = bool(update.enable_skill_certifications)
        changed_fields.append("enable_skill_certifications")
    if allow_override_flag and update.allow_facility_ai_override is not None:
        row.allow_facility_ai_override = bool(update.allow_facility_ai_override)
        changed_fields.append("allow_facility_ai_override")
    return changed_fields


@router.get(
    "/ai",
    response_model=OrgAISettingsRead,
    status_code=status.HTTP_200_OK,
)
async def get_ai_settings(
    facility_id: Optional[UUID] = Query(default=None),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Return resolved effective AI settings for the active FAC ID (Corporate-first inheritance)."""
    if not _is_facility_ai_admin(ctx):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin role required to inspect AI settings",
        )
    org_id = UUID(str(ctx.org_id)) if ctx.org_id else None
    if not org_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="No org in context"
        )
    req_fid = facility_id if isinstance(facility_id, UUID) else None
    target_fid = req_fid or (UUID(str(ctx.facility_id)) if ctx.facility_id else None)
    resolved = await resolve_facility_ai_config(db, org_id, target_fid)
    return _build_ai_settings_read(resolved, ctx)


@router.put(
    "/ai/org-defaults",
    response_model=OrgAISettingsRead,
    status_code=status.HTTP_200_OK,
)
async def put_ai_org_defaults(
    update: OrgAISettingsUpdate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Update Corporate/Org default AI settings and allow_facility_ai_override (Corp Admin / Platform Staff only)."""
    if not _is_corp_ai_admin(ctx):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Corporate Admin or Symphony Platform Staff role required to modify Corporate AI defaults",
        )
    org_id = UUID(str(ctx.org_id)) if ctx.org_id else None
    if not org_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="No org in context")

    row = await _get_or_create_settings(db, org_id, ctx, facility_id=None)
    changed_fields = _apply_ai_update_to_row(row, update, allow_override_flag=True)
    row.updated_by = UUID(str(ctx.user_id)) if ctx.user_id else None

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(org_id),
        facility_id=None,
        source_channel=getattr(ctx, "source_channel", "api"),
    ):
        db.add(
            LedgerEntry(
                event_type="ai_org_defaults_updated",
                actor_id=UUID(str(ctx.user_id)) if ctx.user_id else None,
                actor_role=ctx.role,
                session_id=UUID(str(ctx.session_id)) if ctx.session_id else None,
                org_id=org_id,
                facility_id=None,
                source_channel=getattr(ctx, "source_channel", "api"),
                table_name="core_settings.org_ai_settings",
                record_id=row.id,
                operation="UPDATE",
                new_values={
                    "action": "ai_org_defaults_update",
                    "fields_changed": changed_fields,
                    "provider": row.provider,
                    "model": row.model,
                    "allow_facility_ai_override": bool(getattr(row, "allow_facility_ai_override", False)),
                    "baa_verified": bool(getattr(row, "baa_verified", False)),
                    "allowed_region": getattr(row, "allowed_region", None),
                },
            )
        )
        await db.commit()
        await db.refresh(row)

    target_fid = UUID(str(ctx.facility_id)) if ctx.facility_id else None
    resolved = await resolve_facility_ai_config(db, org_id, target_fid)
    return _build_ai_settings_read(resolved, ctx)


@router.put(
    "/ai/facility-override",
    response_model=OrgAISettingsRead,
    status_code=status.HTTP_200_OK,
)
async def put_ai_facility_override(
    update: OrgAISettingsUpdate,
    facility_id: Optional[UUID] = Query(default=None),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Update per-FAC ID AI feature toggles (always allowed) or model/credential override (only if unlocked)."""
    if not _is_facility_ai_admin(ctx):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Facility or Corporate Admin role required to update facility AI settings",
        )
    org_id = UUID(str(ctx.org_id)) if ctx.org_id else None
    if not org_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="No org in context")

    req_fid = facility_id if isinstance(facility_id, UUID) else None
    ctx_fid = UUID(str(ctx.facility_id)) if ctx.facility_id else None
    target_fid = req_fid or ctx_fid
    if not target_fid:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Active facility_id required")

    if not _is_corp_ai_admin(ctx) and (ctx_fid is None or str(target_fid) != str(ctx_fid)):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Community admins may only configure AI settings for their active facility",
        )

    current = await resolve_facility_ai_config(db, org_id, target_fid)
    is_corp = bool(current.get("is_corporation", True))
    allow_ov = bool(current.get("allow_facility_ai_override", False))

    provided_fields = set(update.model_dump(exclude_unset=True).keys())
    touches_credentials = bool(provided_fields & AI_CREDENTIAL_FIELDS)
    if is_corp and not allow_ov and touches_credentials:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Corporate policy locks AI provider/model/key overrides (allow_facility_ai_override is FALSE). Only safe feature toggles may be modified per community.",
        )

    row = await _get_or_create_settings(db, org_id, ctx, facility_id=target_fid)
    changed_fields = _apply_ai_update_to_row(row, update, allow_override_flag=False)
    row.updated_by = UUID(str(ctx.user_id)) if ctx.user_id else None

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(org_id),
        facility_id=str(target_fid),
        source_channel=getattr(ctx, "source_channel", "api"),
    ):
        db.add(
            LedgerEntry(
                event_type="ai_facility_override_updated",
                actor_id=UUID(str(ctx.user_id)) if ctx.user_id else None,
                actor_role=ctx.role,
                session_id=UUID(str(ctx.session_id)) if ctx.session_id else None,
                org_id=org_id,
                facility_id=target_fid,
                source_channel=getattr(ctx, "source_channel", "api"),
                table_name="core_settings.org_ai_settings",
                record_id=row.id,
                operation="UPDATE",
                new_values={
                    "action": "ai_facility_override_update",
                    "facility_id": str(target_fid),
                    "fields_changed": changed_fields,
                    "feature_toggles": getattr(row, "feature_toggles", {}),
                },
            )
        )
        await db.commit()
        await db.refresh(row)

    resolved = await resolve_facility_ai_config(db, org_id, target_fid)
    return _build_ai_settings_read(resolved, ctx)


@router.delete(
    "/ai/facility-override",
    response_model=OrgAISettingsRead,
    status_code=status.HTTP_200_OK,
)
async def delete_ai_facility_override(
    facility_id: Optional[UUID] = Query(default=None),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Delete a facility AI override row and revert to Corporate AI defaults."""
    if not _is_facility_ai_admin(ctx):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Facility or Corporate Admin role required to reset facility AI settings",
        )
    org_id = UUID(str(ctx.org_id)) if ctx.org_id else None
    if not org_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="No org in context")

    req_fid = facility_id if isinstance(facility_id, UUID) else None
    ctx_fid = UUID(str(ctx.facility_id)) if ctx.facility_id else None
    target_fid = req_fid or ctx_fid
    if not target_fid:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Active facility_id required")

    if not _is_corp_ai_admin(ctx) and (ctx_fid is None or str(target_fid) != str(ctx_fid)):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Community admins may only reset AI settings for their active facility",
        )

    org_res = await db.execute(
        text("SELECT is_corporation FROM core_org.organizations WHERE id = :oid"),
        {"oid": org_id},
    )
    org_row = org_res.first()
    if org_row is not None and org_row[0] is False:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Facility is not part of a corporation",
        )

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(org_id),
        facility_id=str(target_fid),
        source_channel=getattr(ctx, "source_channel", "api"),
    ):
        await db.execute(
            text(
                "DELETE FROM core_settings.org_ai_settings "
                "WHERE org_id = :oid AND facility_id = :fid"
            ),
            {"oid": org_id, "fid": target_fid},
        )
        db.add(
            LedgerEntry(
                event_type="facility_ai_override_cleared",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=org_id,
                facility_id=target_fid,
                source_channel=getattr(ctx, "source_channel", "api"),
                table_name="core_settings.org_ai_settings",
                record_id=target_fid,
                operation="DELETE",
                new_values={"action": "facility_ai_override_cleared", "facility_id": str(target_fid)},
            )
        )
        await db.commit()

    resolved = await resolve_facility_ai_config(db, org_id, target_fid)
    return _build_ai_settings_read(resolved, ctx)


@router.get(
    "/ai/usage",
    response_model=AIUsageSummaryRead,
    status_code=status.HTTP_200_OK,
)
async def get_ai_usage_attribution(
    days: int = Query(default=30, ge=1, le=365),
    facility_id: Optional[UUID] = Query(default=None),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Per-FAC ID AI usage & cost attribution rollup.

    - Corporate Admins & Symphony Platform Staff see all FAC IDs under their CORP ID.
    - Community Admins are strictly scoped to their active FAC ID.
    """
    if not _is_facility_ai_admin(ctx):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin role required to inspect AI usage attribution",
        )
    org_id = UUID(str(ctx.org_id)) if ctx.org_id else None
    if not org_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="No org in context")

    days_val = days if isinstance(days, int) else 30
    req_fid = facility_id if isinstance(facility_id, UUID) else None
    ctx_fid = UUID(str(ctx.facility_id)) if ctx.facility_id else None

    if _is_corp_ai_admin(ctx):
        scoped_fid = req_fid
    else:
        scoped_fid = ctx_fid
        if not scoped_fid:
            return AIUsageSummaryRead(org_id=org_id, scoped_facility_id=None, days=days_val)

    params: dict = {"oid": org_id, "days": days_val}
    fac_filter = ""
    if scoped_fid is not None:
        fac_filter = "AND u.facility_id = :fid"
        params["fid"] = scoped_fid

    res = await db.execute(
        text(
            f"""
            SELECT u.facility_id, f.fac_code, f.name, u.model, u.feature_key,
                   COUNT(*) AS call_count,
                   COALESCE(SUM(u.prompt_tokens), 0) AS prompt_tokens,
                   COALESCE(SUM(u.completion_tokens), 0) AS completion_tokens,
                   COALESCE(SUM(u.estimated_cost_usd), 0) AS est_cost
            FROM core_ai.usage_ledger u
            LEFT JOIN core_org.facilities f ON f.id = u.facility_id
            WHERE u.org_id = :oid
              AND u.created_at >= now() - make_interval(days => :days)
              {fac_filter}
            GROUP BY u.facility_id, f.fac_code, f.name, u.model, u.feature_key
            ORDER BY est_cost DESC, call_count DESC
            """
        ),
        params,
    )
    rows: list[AIUsageRowRead] = []
    total_calls = 0
    total_tokens = 0
    total_cost = 0.0
    for r in res.all():
        calls = int(r[5] or 0)
        p_tok = int(r[6] or 0)
        c_tok = int(r[7] or 0)
        cost = float(r[8] or 0.0)
        total_calls += calls
        total_tokens += p_tok + c_tok
        total_cost += cost
        rows.append(
            AIUsageRowRead(
                facility_id=UUID(str(r[0])) if r[0] is not None else None,
                fac_code=r[1],
                facility_name=r[2],
                model=str(r[3] or ""),
                feature_key=str(r[4] or "lyric_chat"),
                call_count=calls,
                prompt_tokens=p_tok,
                completion_tokens=c_tok,
                total_tokens=p_tok + c_tok,
                estimated_cost_usd=round(cost, 6),
            )
        )

    return AIUsageSummaryRead(
        org_id=org_id,
        scoped_facility_id=scoped_fid,
        days=days_val,
        total_calls=total_calls,
        total_tokens=total_tokens,
        total_estimated_cost_usd=round(total_cost, 6),
        rows=rows,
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

    # When provider changes to a non-OpenAI-compatible provider, clear any stale base_url.
    if (
        update.provider is not None
        and update.provider not in ("openai", "nvidia-nim", "local")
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
        # Baton D — Progressive disclosure / dormant enterprise flags (Migration 049).
        advanced_governance_enabled=row.advanced_governance_enabled,
        enable_mcp_console=row.enable_mcp_console,
        enable_skill_certifications=row.enable_skill_certifications,
        # Honest degradation — computed read-only, never exposes key material.
        has_live_llm_key=_has_live_llm_key_for_row(row),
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
    if provider == "nvidia-nim":
        base_url = (req.base_url or settings.NVIDIA_NIM_BASE_URL or "https://integrate.api.nvidia.com/v1").strip()
    elif provider == "openai":
        base_url = (req.base_url or "https://api.openai.com/v1").strip()
    else:
        base_url = (req.base_url or settings.NVIDIA_NIM_BASE_URL or "").strip()

    start = time.monotonic()
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            if provider in ("openai", "nvidia-nim"):
                clean_base = base_url.rstrip("/")
                url = f"{clean_base}/models" if clean_base.endswith("/v1") else f"{clean_base}/v1/models"
                headers = {
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": "application/json",
                }
                # Redact the full URL for logging (host only)
                print(f"[LYRIC TEST] url={url} (redacted)")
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


class CopyShiftDefaultsRequest(BaseModel):
    target_facility_ids: list[UUID] = Field(..., min_length=1)
    overwrite_custom_overrides: bool = True


@router.post("/shifts/copy-defaults", status_code=status.HTTP_200_OK)
async def copy_org_shift_defaults_to_communities(
    payload: CopyShiftDefaultsRequest,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Copy / reset Corporate default shifts & pass windows to selected clinical communities.
    Strictly gated to Corporate Admins and Symphony Platform Staff (corp_billing receives HTTP 403)."""
    role = str(ctx.role or "").strip().lower()
    if role == "corp_billing":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Billing roles have read-only access and cannot copy shift defaults.",
        )
    _require_corp_shift_admin(ctx)

    org_id = UUID(str(ctx.org_id)) if ctx.org_id else None
    if not org_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="No org in context")

    org_res = await db.execute(
        text("SELECT is_corporation FROM core_org.organizations WHERE id = :oid"),
        {"oid": org_id},
    )
    org_row = org_res.first()
    if org_row is not None and org_row[0] is False:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only Corporations may copy shift defaults to communities.",
        )

    target_ids = list(dict.fromkeys(payload.target_facility_ids))
    fac_res = await db.execute(
        select(Facility.id, Facility.clinical_enabled).where(
            Facility.id.in_(target_ids),
            Facility.org_id == org_id,
            Facility.is_active == True,  # noqa: E712
        )
    )
    valid_rows = fac_res.all()
    valid_clinical_ids = [fid for fid, clin in valid_rows if clin]
    if len(valid_rows) != len(target_ids):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="One or more target_facility_ids do not belong to the active Corporation.",
        )
    if len(valid_clinical_ids) != len(target_ids):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Shift defaults can only be copied to clinical-enabled communities.",
        )

    copied_ids: list[UUID] = []
    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(org_id),
        facility_id=None,
        source_channel=ctx.source_channel,
    ):
        for fid in valid_clinical_ids:
            if not payload.overwrite_custom_overrides:
                has_ov = await db.execute(
                    text("SELECT 1 FROM core_org.shift_templates WHERE facility_id = :fid LIMIT 1"),
                    {"fid": fid},
                )
                if has_ov.first() is not None:
                    continue
            await db.execute(
                text("DELETE FROM core_org.shift_templates WHERE facility_id = :fid"),
                {"fid": fid},
            )
            await db.execute(
                text("DELETE FROM core_org.pass_window_settings WHERE facility_id = :fid"),
                {"fid": fid},
            )
            copied_ids.append(fid)

        db.add(
            LedgerEntry(
                event_type="corp_shift_defaults_copied",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=org_id,
                facility_id=None,
                source_channel=ctx.source_channel,
                table_name="core_org.shift_templates",
                record_id=org_id,
                operation="UPDATE",
                new_values={
                    "target_facility_ids": [str(f) for f in copied_ids],
                    "overwrite_custom_overrides": payload.overwrite_custom_overrides,
                },
            )
        )
        await db.commit()

    return {
        "copied_count": len(copied_ids),
        "target_facility_ids": [str(f) for f in copied_ids],
    }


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


class CopyShiftDefaultsRequest(BaseModel):
    target_facility_ids: list[UUID] = Field(..., min_length=1)
    overwrite_custom_overrides: bool = True


@router.post("/shifts/copy-defaults", status_code=status.HTTP_200_OK)
async def copy_org_shift_defaults_to_communities(
    payload: CopyShiftDefaultsRequest,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Copy / reset Corporate default shifts & pass windows to selected clinical communities.
    Strictly gated to Corporate Admins and Symphony Platform Staff (corp_billing receives HTTP 403)."""
    role = str(ctx.role or "").strip().lower()
    if role == "corp_billing":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Billing roles have read-only access and cannot copy shift defaults.",
        )
    _require_corp_shift_admin(ctx)

    org_id = UUID(str(ctx.org_id)) if ctx.org_id else None
    if not org_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="No org in context")

    org_res = await db.execute(
        text("SELECT is_corporation FROM core_org.organizations WHERE id = :oid"),
        {"oid": org_id},
    )
    org_row = org_res.first()
    if org_row is not None and org_row[0] is False:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only Corporations may copy shift defaults to communities.",
        )

    target_ids = list(dict.fromkeys(payload.target_facility_ids))
    fac_res = await db.execute(
        select(Facility.id, Facility.clinical_enabled).where(
            Facility.id.in_(target_ids),
            Facility.org_id == org_id,
            Facility.is_active == True,  # noqa: E712
        )
    )
    valid_rows = fac_res.all()
    valid_clinical_ids = [fid for fid, clin in valid_rows if clin]
    if len(valid_rows) != len(target_ids):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="One or more target_facility_ids do not belong to the active Corporation.",
        )
    if len(valid_clinical_ids) != len(target_ids):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Shift defaults can only be copied to clinical-enabled communities.",
        )

    copied_ids: list[UUID] = []
    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(org_id),
        facility_id=None,
        source_channel=ctx.source_channel,
    ):
        for fid in valid_clinical_ids:
            if not payload.overwrite_custom_overrides:
                has_ov = await db.execute(
                    text("SELECT 1 FROM core_org.shift_templates WHERE facility_id = :fid LIMIT 1"),
                    {"fid": fid},
                )
                if has_ov.first() is not None:
                    continue
            await db.execute(
                text("DELETE FROM core_org.shift_templates WHERE facility_id = :fid"),
                {"fid": fid},
            )
            await db.execute(
                text("DELETE FROM core_org.pass_window_settings WHERE facility_id = :fid"),
                {"fid": fid},
            )
            copied_ids.append(fid)

        db.add(
            LedgerEntry(
                event_type="corp_shift_defaults_copied",
                actor_id=ctx.user_id,
                actor_role=ctx.role,
                session_id=ctx.session_id,
                org_id=org_id,
                facility_id=None,
                source_channel=ctx.source_channel,
                table_name="core_org.shift_templates",
                record_id=org_id,
                operation="UPDATE",
                new_values={
                    "target_facility_ids": [str(f) for f in copied_ids],
                    "overwrite_custom_overrides": payload.overwrite_custom_overrides,
                },
            )
        )
        await db.commit()

    return {
        "copied_count": len(copied_ids),
        "target_facility_ids": [str(f) for f in copied_ids],
    }


# ---------------------------------------------------------------------------
# Facility-level clinical settings (e.g. second-person review for manual orders)
# ---------------------------------------------------------------------------
class FacilitySettingsRead(BaseModel):
    require_second_person_review_manual_orders: bool


class FacilitySettingsUpdate(BaseModel):
    require_second_person_review_manual_orders: bool


def _require_facility_admin(ctx: AuthContext) -> None:
    role = str(getattr(ctx, "role", "") or "").strip().lower()
    if role in ("facility_admin", "org_admin", "super_admin", "platform_super_admin"):
        return
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="Facility admin or higher required to modify facility settings.",
    )


@router.get("/facility", response_model=FacilitySettingsRead)
async def get_facility_settings(
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Read facility-level clinical settings for the active facility."""
    fid = UUID(str(ctx.facility_id)) if ctx.facility_id else None
    if not fid:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Active facility_id required"
        )
    row = await db.execute(
        select(Facility.require_second_person_review_manual_orders).where(Facility.id == fid)
    )
    val = row.scalar_one_or_none()
    return {"require_second_person_review_manual_orders": bool(val or False)}


@router.patch("/facility", response_model=FacilitySettingsRead)
async def update_facility_settings(
    payload: FacilitySettingsUpdate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Update facility-level clinical settings for the active facility."""
    _require_facility_admin(ctx)
    fid = UUID(str(ctx.facility_id)) if ctx.facility_id else None
    if not fid:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Active facility_id required"
        )
    await db.execute(
        update(Facility)
        .where(Facility.id == fid)
        .values(
            require_second_person_review_manual_orders=payload.require_second_person_review_manual_orders
        )
    )
    await db.commit()
    return {
        "require_second_person_review_manual_orders": payload.require_second_person_review_manual_orders
    }
