# backend/app/core/ai_governance.py
# Corporate-First AI Inheritance, allow_facility_ai_override, Pharmacy AI Scoping,
# and Per-FAC ID AI Usage Ledger (Migration 036)

from __future__ import annotations

from typing import Any, Optional
from uuid import UUID, uuid4

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.ai_crypto import has_encrypted_key
from backend.app.config import settings
from backend.app.models.core_settings import OrgAISettings

DEFAULT_FEATURE_TOGGLES: dict[str, bool] = {
    "lyric_staging": True,
    "voice_scribing": True,
    "ai_reports": True,
    "emar_copilot": True,
}
CLINICAL_AI_FEATURES = {"emar_copilot", "voice_scribing"}
PHARMACY_ORG_TYPES = {"pharmacy", "ltc_pharmacy"}
PLATFORM_ROOT_ORG_CODE = "SYM-00000"
PLATFORM_ROOT_ORG_ID = UUID("00000000-0000-0000-0000-000000000001")

# Platform-env LLM keys that constitute a "live key" even when the org has not
# entered its own credentials (honest degradation: never pretend a live LLM).
PLATFORM_LLM_ENV_KEYS = (
    "NVIDIA_NIM_API_KEY",
    "ANTHROPIC_API_KEY",
    "GOOGLE_API_KEY",
    "OPENAI_API_KEY",
)


def _platform_llm_key_configured() -> bool:
    """True if any platform-provided LLM API key is configured in this deployment."""
    return any(
        bool(getattr(settings, name, None))
        for name in PLATFORM_LLM_ENV_KEYS
    )


def _has_nonlocal_encrypted_key(row: Optional[OrgAISettings]) -> bool:
    """True if a settings row has a non-local provider and an encrypted API key."""
    if row is None:
        return False
    provider = str(getattr(row, "provider", "local") or "local")
    if provider == "local":
        return False
    return has_encrypted_key(getattr(row, "api_key_encrypted", None))


async def load_platform_default_ai_row(
    db: AsyncSession,
) -> Optional[OrgAISettings]:
    """Load the Symphony Orchestrator platform default OrgAISettings row (corp_code='SYM-00000'
    or platform root UUID) when it has a configured non-local provider + encrypted API key.

    The fallback lookup runs inside a nested transaction (savepoint) so a swallowed
    lookup error rolls back only to the savepoint and can never poison the caller's
    transaction.
    """
    try:
        async with db.begin_nested():
            plat_org_res = await db.execute(
                text(
                    """
                    SELECT id
                    FROM core_org.organizations
                    WHERE corp_code = :code OR id = :root_id
                    ORDER BY CASE WHEN corp_code = :code THEN 0 ELSE 1 END
                    LIMIT 1
                    """
                ),
                {"code": PLATFORM_ROOT_ORG_CODE, "root_id": PLATFORM_ROOT_ORG_ID},
            )
            plat_org_row = plat_org_res.first()
            plat_org_id = (
                UUID(str(plat_org_row[0]))
                if plat_org_row and plat_org_row[0]
                else PLATFORM_ROOT_ORG_ID
            )

            plat_res = await db.execute(
                select(OrgAISettings).where(
                    OrgAISettings.org_id == plat_org_id,
                    OrgAISettings.facility_id.is_(None),
                )
            )
            plat_row = plat_res.scalar_one_or_none()
            if _has_nonlocal_encrypted_key(plat_row):
                return plat_row
    except Exception:
        pass
    return None


def _normalize_override_facility_ids(raw: Any) -> list[str]:
    """Normalize an override allowlist into a list of FAC ID strings."""
    if not isinstance(raw, (list, tuple, set)):
        return []
    out: list[str] = []
    for item in raw:
        if item is None:
            continue
        try:
            val = str(UUID(str(item)))
        except Exception:
            val = str(item).strip()
        if val and val not in out:
            out.append(val)
    return out


def is_facility_override_allowed(
    org_default: Optional[OrgAISettings],
    facility_id: Optional[UUID],
    *,
    is_corporation: bool = True,
) -> bool:
    """Per-community override policy (Migration 055).

    - Standalone communities and corporate-root scope: own controls (True).
    - Child community under a corporation: requires the master
      allow_facility_ai_override flag AND either an empty allowlist (all
      communities) or this FAC ID present in ai_override_facility_ids.
    """
    if not is_corporation or facility_id is None:
        return True
    allow_override = bool(getattr(org_default, "allow_facility_ai_override", False)) if org_default else False
    if not allow_override:
        return False
    allowlist = _normalize_override_facility_ids(getattr(org_default, "ai_override_facility_ids", None))
    if not allowlist:
        return True
    return str(facility_id) in allowlist


def _merge_feature_toggles(
    org_toggles: Optional[dict],
    fac_toggles: Optional[dict],
    *,
    clinical_enabled: bool,
) -> dict[str, bool]:
    merged = dict(DEFAULT_FEATURE_TOGGLES)
    if isinstance(org_toggles, dict):
        for k, v in org_toggles.items():
            merged[str(k)] = bool(v)
    if isinstance(fac_toggles, dict):
        for k, v in fac_toggles.items():
            merged[str(k)] = bool(v)
    if not clinical_enabled:
        for ck in CLINICAL_AI_FEATURES:
            merged[ck] = False
    return merged


async def resolve_facility_ai_config(
    db: AsyncSession,
    org_id: UUID,
    facility_id: Optional[UUID] = None,
) -> dict[str, Any]:
    """Resolve effective AI configuration for a facility with Corporate-first inheritance.

    Rules:
    - Corporations (is_corporation = TRUE): start from Corporate default (facility_id IS NULL).
      Apply FAC ID credential/model override ONLY when allow_facility_ai_override is TRUE
      AND a facility override row has credential/model settings. Always merge safe per-FAC
      feature_toggles. Disable clinical AI features on non-clinical facilities.
    - Standalone Communities (is_corporation = FALSE) & Pharmacies: resolve directly from
      the org's settings; Pharmacies always set resident_scoped_only = True.
    """
    is_corporation = True
    org_type = "senior_living"
    clinical_enabled = True
    parent_corp_name: Optional[str] = None

    try:
        org_res = await db.execute(
            text("SELECT is_corporation, org_type, name FROM core_org.organizations WHERE id = :oid"),
            {"oid": org_id},
        )
        org_row = org_res.first()
        if org_row is not None:
            if org_row[0] is not None:
                is_corporation = bool(org_row[0])
            if len(org_row) > 1 and org_row[1]:
                org_type = str(org_row[1])
            if len(org_row) > 2 and org_row[2]:
                parent_corp_name = str(org_row[2])
    except Exception:
        pass

    if facility_id is not None:
        try:
            fac_res = await db.execute(
                text("SELECT clinical_enabled FROM core_org.facilities WHERE id = :fid"),
                {"fid": facility_id},
            )
            fac_row = fac_res.first()
            if fac_row is not None and fac_row[0] is not None:
                clinical_enabled = bool(fac_row[0])
        except Exception:
            pass

    if org_type == "property_management":
        clinical_enabled = False

    # Load org-level default (facility_id IS NULL)
    org_row_res = await db.execute(
        select(OrgAISettings).where(
            OrgAISettings.org_id == org_id,
            OrgAISettings.facility_id.is_(None),
        )
    )
    org_default = org_row_res.scalar_one_or_none()

    # Load optional facility-level row
    fac_override = None
    if facility_id is not None:
        fac_row_res = await db.execute(
            select(OrgAISettings).where(
                OrgAISettings.org_id == org_id,
                OrgAISettings.facility_id == facility_id,
            )
        )
        fac_override = fac_row_res.scalar_one_or_none()

    allow_override = bool(getattr(org_default, "allow_facility_ai_override", False)) if org_default else False
    override_facility_ids = _normalize_override_facility_ids(
        getattr(org_default, "ai_override_facility_ids", None) if org_default else None
    )
    facility_override_allowed = is_facility_override_allowed(
        org_default, facility_id, is_corporation=is_corporation
    )
    resident_scoped_only = org_type.lower() in PHARMACY_ORG_TYPES

    # Determine whether facility credential/model override is active
    has_fac_creds_or_model = bool(
        fac_override is not None
        and (
            (getattr(fac_override, "provider", None) and getattr(fac_override, "provider", "local") != "local")
            or bool(getattr(fac_override, "model", ""))
            or has_encrypted_key(getattr(fac_override, "api_key_encrypted", None))
            or bool(getattr(fac_override, "base_url", None))
        )
    )

    if is_corporation:
        use_fac_override = facility_override_allowed and has_fac_creds_or_model
    else:
        use_fac_override = fac_override is not None and has_fac_creds_or_model

    effective_row = fac_override if use_fac_override else org_default
    source = "facility_override" if use_fac_override else "org_default"

    # Resolution order:
    # 1. Facility-level override (when allowed & configured)
    # 2. Org-level default (when configured with a non-local provider + encrypted key)
    # 3. Platform Default (Symphony Orchestrator row with non-local provider + encrypted key)
    # 4. Environment variable fallback (handled inline / theme_composer)
    cred_row = effective_row
    if not _has_nonlocal_encrypted_key(effective_row):
        platform_default = await load_platform_default_ai_row(db)
        if platform_default is not None and getattr(platform_default, "org_id", None) != org_id:
            cred_row = platform_default
            source = "platform_default"

    merged_toggles = _merge_feature_toggles(
        getattr(org_default, "feature_toggles", None) if org_default else None,
        getattr(fac_override, "feature_toggles", None) if fac_override else None,
        clinical_enabled=clinical_enabled,
    )

    # BAA + ZDR posture for the effective route: local models never egress PHI;
    # otherwise trust the org/credential-row baa_verified flag or a per-provider
    # signed attestation (baa_signed / zdr_enabled) from either policy row.
    effective_provider = str(getattr(cred_row, "provider", "local") if cred_row else "local")
    attestation_map: dict[str, Any] = {}
    for candidate_row in (effective_row, cred_row):
        if candidate_row is None:
            continue
        candidate_att = getattr(candidate_row, "baa_provider_attestations", None)
        if isinstance(candidate_att, dict):
            attestation_map.update(candidate_att)
    provider_alias_keys = {
        "google": ("google", "gcp_vertex"),
        "openai": ("openai", "azure_openai"),
        "nvidia-nim": ("nvidia-nim", "aws_bedrock"),
        "anthropic": ("anthropic",),
    }.get(effective_provider, (effective_provider,))
    baa_attested = any(
        bool((attestation_map.get(k) or {}).get("baa_signed")) for k in provider_alias_keys
    )
    zdr_attested = any(
        bool((attestation_map.get(k) or {}).get("zdr_enabled")) for k in provider_alias_keys
    )
    is_local_provider = effective_provider == "local"
    zdr_attestation_flag = (
        bool(getattr(effective_row, "zdr_attestation_confirmed", False))
        if effective_row is not None
        else bool(getattr(cred_row, "zdr_attestation_confirmed", False))
        if cred_row is not None
        else False
    )
    baa_verified_flag = bool(getattr(cred_row, "baa_verified", False)) if cred_row else False

    return {
        "effective_row": effective_row,
        "org_default": org_default,
        "fac_override": fac_override,
        "org_id": org_id,
        "facility_id": facility_id,
        "source": source,
        "effective_scope": source,
        "platform_default_inherited": source == "platform_default",
        "is_corporation": is_corporation,
        "org_type": org_type,
        "clinical_enabled": clinical_enabled,
        "resident_scoped_only": resident_scoped_only,
        "allow_facility_ai_override": allow_override,
        "override_facility_ids": override_facility_ids,
        "facility_override_allowed": facility_override_allowed,
        "is_child_community": bool(is_corporation and facility_id is not None),
        "parent_corp_name": parent_corp_name,
        "provider": effective_provider,
        "model": getattr(cred_row, "model", "") if cred_row else "",
        "base_url": getattr(cred_row, "base_url", None) if cred_row else None,
        "api_key_encrypted": getattr(cred_row, "api_key_encrypted", None) if cred_row else None,
        # has_api_key reflects the org's own credentials only: a fresh org with no
        # settings row is key-less even when a platform-default row (SYM-00000)
        # exists. provider/model/creds may still fall back to the platform row.
        "has_api_key": has_encrypted_key(getattr(effective_row, "api_key_encrypted", None)) if effective_row else False,
        "api_key_masked": getattr(cred_row, "api_key_masked", None) if cred_row else None,
        "is_enabled": bool(getattr(effective_row, "is_enabled", False)) if effective_row else (
            bool(getattr(cred_row, "is_enabled", False)) if cred_row else False
        ),
        "baa_verified": baa_verified_flag,
        "baa_confirmed": bool(is_local_provider or baa_verified_flag or baa_attested),
        "zdr_confirmed": bool(is_local_provider or zdr_attestation_flag or zdr_attested),
        "allowed_region": getattr(cred_row, "allowed_region", None) if cred_row else None,
        "compliance_trust_tier": (
            getattr(cred_row, "compliance_trust_tier", "tier_c_standard")
            if cred_row
            else "tier_c_standard"
        ),
        "reasoning_effort": getattr(effective_row, "reasoning_effort", "medium") if effective_row else "medium",
        "hitl_confidence_threshold": (
            float(getattr(effective_row, "hitl_confidence_threshold", 0.85))
            if effective_row
            else 0.85
        ),
        "intent_routing": dict(getattr(effective_row, "intent_routing", None) or {}) if effective_row else {},
        "feature_toggles": merged_toggles,
        # Neuro-architected dual-tier routing slots (Migration 045). Unset slots
        # mean "not configured" and the complexity router falls back to the org
        # primary provider/model.
        "system1_provider": getattr(effective_row, "system1_provider", None) if effective_row else None,
        "system1_model": getattr(effective_row, "system1_model", None) if effective_row else None,
        "system2_provider": getattr(effective_row, "system2_provider", None) if effective_row else None,
        "system2_model": getattr(effective_row, "system2_model", None) if effective_row else None,
        "routing_escalation_threshold": (
            float(getattr(effective_row, "routing_escalation_threshold", 0.65))
            if effective_row
            else 0.65
        ),
        # Two-Layer HIPAA Privacy Shield (Migration 047).
        "ai_deployment_mode": (
            getattr(effective_row, "ai_deployment_mode", "managed_baa")
            if effective_row
            else "managed_baa"
        ),
        "hipaa_strict_mode": (
            bool(getattr(effective_row, "hipaa_strict_mode", True))
            if effective_row
            else True
        ),
        "phi_minimization_enabled": (
            bool(getattr(effective_row, "phi_minimization_enabled", True))
            if effective_row
            else True
        ),
        "zdr_attestation_confirmed": zdr_attestation_flag,
        "baa_provider_attestations": (
            dict(getattr(effective_row, "baa_provider_attestations", None) or {})
            if effective_row
            else dict(getattr(cred_row, "baa_provider_attestations", None) or {})
            if cred_row
            else {}
        ),
        "allow_synthetic_sandbox_keys": (
            bool(getattr(effective_row, "allow_synthetic_sandbox_keys", False))
            if effective_row
            else False
        ),
        # Baton D — Progressive disclosure / dormant enterprise flags (Migration 049).
        # FALSE = Symphony Essentials Mode; TRUE = Enterprise Cockpit.
        "advanced_governance_enabled": (
            bool(getattr(effective_row, "advanced_governance_enabled", False))
            if effective_row
            else False
        ),
        "enable_mcp_console": (
            bool(getattr(effective_row, "enable_mcp_console", False))
            if effective_row
            else False
        ),
        "enable_skill_certifications": (
            bool(getattr(effective_row, "enable_skill_certifications", False))
            if effective_row
            else False
        ),
        # Honest degradation: live only when a platform env LLM key is configured,
        # the org's own org/facility row holds a decrypted non-local key, OR a valid
        # Platform Default (Symphony Orchestrator SYM-00000) encrypted key exists and
        # is being inherited (cred_row). Never exposes key material.
        "has_live_llm_key": _platform_llm_key_configured()
        or _has_nonlocal_encrypted_key(cred_row),
    }




async def get_pharmacy_ai_scoped_resident_ids(
    db: AsyncSession,
    pharmacy_org_id: UUID,
    facility_id: Optional[UUID] = None,
) -> set[UUID]:
    """Return resident IDs actively linked to a pharmacy org via core_census.resident_pharmacy_links."""
    if facility_id is not None:
        res = await db.execute(
            text(
                """
                SELECT resident_id
                FROM core_census.resident_pharmacy_links
                WHERE pharmacy_org_id = :pid
                  AND facility_id = :fid
                  AND is_active = TRUE
                """
            ),
            {"pid": pharmacy_org_id, "fid": facility_id},
        )
    else:
        res = await db.execute(
            text(
                """
                SELECT resident_id
                FROM core_census.resident_pharmacy_links
                WHERE pharmacy_org_id = :pid
                  AND is_active = TRUE
                """
            ),
            {"pid": pharmacy_org_id},
        )
    return {UUID(str(r[0])) for r in res.all() if r and r[0] is not None}


def estimate_ai_cost_usd(provider: str, model: str, prompt_tokens: int, completion_tokens: int) -> float:
    """Lightweight per-1M-token cost estimator for property chargeback rollups."""
    p = (provider or "").lower()
    m = (model or "").lower()
    if p == "local":
        return 0.0
    if "flash-lite" in m or "mini" in m or "haiku" in m:
        in_rate, out_rate = 0.15, 0.60
    elif "flash" in m:
        in_rate, out_rate = 0.30, 1.20
    elif "sonnet" in m or "gpt-4o" in m:
        in_rate, out_rate = 3.00, 12.00
    else:
        in_rate, out_rate = 1.00, 3.00
    return round((prompt_tokens * in_rate + completion_tokens * out_rate) / 1_000_000.0, 6)


async def record_ai_usage(
    db: AsyncSession,
    *,
    org_id: UUID,
    facility_id: Optional[UUID],
    user_id: Optional[UUID],
    provider: str,
    model: str,
    feature_key: str = "lyric_chat",
    resource_type: Optional[str] = None,
    resource_id: Optional[UUID] = None,
    prompt_tokens: int = 0,
    completion_tokens: int = 0,
    estimated_cost_usd: Optional[float] = None,
    baa_verified: bool = False,
    region: Optional[str] = None,
) -> None:
    """Stamp an AI inference event into core_ai.usage_ledger for per-FAC ID attribution & HIPAA audit."""
    cost = (
        float(estimated_cost_usd)
        if estimated_cost_usd is not None
        else estimate_ai_cost_usd(provider, model, prompt_tokens, completion_tokens)
    )
    try:
        await db.execute(
            text(
                """
                INSERT INTO core_ai.usage_ledger (
                    id, org_id, facility_id, user_id, provider, model, feature_key,
                    resource_type, resource_id, prompt_tokens, completion_tokens,
                    estimated_cost_usd, baa_verified, region, created_at
                )
                VALUES (
                    :id, :org_id, :facility_id, :user_id, :provider, :model, :feature_key,
                    :resource_type, :resource_id, :prompt_tokens, :completion_tokens,
                    :estimated_cost_usd, :baa_verified, :region, now()
                )
                """
            ),
            {
                "id": uuid4(),
                "org_id": org_id,
                "facility_id": facility_id,
                "user_id": user_id,
                "provider": provider or "local",
                "model": model or "",
                "feature_key": feature_key or "lyric_chat",
                "resource_type": resource_type,
                "resource_id": resource_id,
                "prompt_tokens": max(0, int(prompt_tokens or 0)),
                "completion_tokens": max(0, int(completion_tokens or 0)),
                "estimated_cost_usd": cost,
                "baa_verified": bool(baa_verified),
                "region": region,
            },
        )
    except Exception:
        # Never fail a clinical workflow if usage telemetry write is mocked or unavailable
        pass
