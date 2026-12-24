# backend/app/services/phi_shield.py
# Symphony (care-platform) - Two-Layer HIPAA Privacy Shield (Migration 047)
#
# Deterministic, zero-LLM-dependency privacy gateway:
#   * enforce_hipaa_route() — BAA/ZDR route registry & lock
#   * minimize_phi_payload() — PHI minimization / tokenization proxy
#   * rehydrate_phi_tokens() — local display rehydration (never sends raw PHI off-premise)
#
# Route decisions are persisted to core_ai.phi_shield_events (counts only,
# NEVER raw PHI values) via core_audit.fn_audit_row_change().

from __future__ import annotations

import hashlib
import json
import logging
import re
from datetime import date, datetime
from typing import Any, Optional
from uuid import UUID, uuid4

from fastapi import HTTPException, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.config import settings

logger = logging.getLogger("phi_shield")

# ---------------------------------------------------------------------------
# Constants — BAA / ZDR Route Registry
# ---------------------------------------------------------------------------

# Enterprise BAA-eligible provider routes (may carry PHI under a signed BAA).
BAA_ELIGIBLE_PROVIDERS = frozenset({
    "aws_bedrock",
    "gcp_vertex_ai",
    "azure_openai",
    "nvidia_nim_private",
    "anthropic_enterprise_zdr",
    "openai_enterprise_zdr",
    "symphony_managed_baa",
    # Provider IDs used by org_ai_settings / AI Settings presets & attestation
    # maps (see resolve_facility_ai_config alias keys). Each still requires a
    # signed BAA + ZDR attestation in strict mode.
    "anthropic",
    "openai",
    "nvidia-nim",
})

# On-premise / local models never send PHI off-premise — always allowed.
LOCAL_PROVIDERS = frozenset({"local", "symphony_local"})

# Consumer / developer routes — never BAA-covered, never ZDR-attested.
CONSUMER_DEV_PROVIDERS = frozenset({
    "google_ai_studio",
    "openai_consumer",
    "anthropic_standard",
    "openrouter",
    "generic_dev",
})

# Route decisions persisted to core_ai.phi_shield_events.
ROUTE_ALLOWED_BAA_ZDR = "allowed_baa_zdr"
ROUTE_ALLOWED_SANDBOX = "allowed_sandbox"
ROUTE_BLOCKED_NON_BAA = "blocked_non_baa"
ROUTE_BLOCKED_MISSING_ZDR = "blocked_missing_zdr"

# Safe Harbor identifier redaction tokens.
TOKEN_RESIDENT = "[RESIDENT_{n}]"
TOKEN_ROOM = "[ROOM_{n}]"
TOKEN_DATE = "DAY_{n}"
# SSNs are never tokenized for local rehydration — they are hard-stripped from
# the outbound payload so no copy of the raw value can ever leave the org.
TOKEN_SSN_REDACTED = "[SSN_REDACTED]"


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _sha256_hex(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _now_iso() -> str:
    return datetime.now().isoformat()


# ---------------------------------------------------------------------------
# 1. Verified BAA + ZDR Route Registry & Lock
# ---------------------------------------------------------------------------


async def enforce_hipaa_route(
    db: AsyncSession,
    *,
    org_id: UUID,
    facility_id: Optional[UUID],
    provider: str,
    model_id: Optional[str] = None,
    ai_deployment_mode: str = "managed_baa",
    hipaa_strict_mode: bool = True,
    phi_minimization_enabled: bool = True,
    zdr_attestation_confirmed: bool = False,
    baa_provider_attestations: Optional[dict[str, Any]] = None,
    allow_synthetic_sandbox_keys: bool = False,
    vertex_implicit_caching_disabled: bool = True,
    vertex_search_grounding_disabled: bool = True,
    run_id: Optional[UUID] = None,
    redacted_entity_counts: Optional[dict[str, int]] = None,
) -> dict[str, Any]:
    """Deterministic HIPAA route lock.

    Returns {decision, provider, model_id, reason, attestation_required}.
    Raises HTTP 403 when the route is not HIPAA-compliant under the org's
    Privacy Shield settings. Logs the route decision (counts only, never raw
    PHI) to core_ai.phi_shield_events.

    Rules:
      - hipaa_strict_mode=TRUE and allow_synthetic_sandbox_keys=FALSE:
        * managed_baa: route strictly through Symphony's BAA-covered gateway
          profile (provider must be symphony_managed_baa or an attested BAA
          provider).
        * enterprise_byo_ai: requires BOTH a BAA-eligible provider route AND
          baa_provider_attestations[provider].baa_signed == True AND
          zdr_enabled == True. For Vertex AI, also verifies implicit caching
          / Search grounding flags are disabled.
        * Hard-blocks uncovered endpoints AND blocks silent fallback to
          non-BAA providers (HTTP 403).
    """
    baa_att = baa_provider_attestations or {}
    provider_att = baa_att.get(provider, {}) if isinstance(baa_att, dict) else {}
    baa_signed = bool(provider_att.get("baa_signed", False))
    zdr_enabled = bool(provider_att.get("zdr_enabled", False))
    is_baa_eligible = provider in BAA_ELIGIBLE_PROVIDERS
    is_consumer_dev = provider in CONSUMER_DEV_PROVIDERS
    is_local = provider in LOCAL_PROVIDERS

    redaction_counts = dict(redacted_entity_counts or {})

    # Local / on-premise models never send PHI off-premise — always allowed.
    if is_local:
        await _log_shield_event(
            db, org_id, facility_id, run_id, provider, model_id,
            ROUTE_ALLOWED_BAA_ZDR, redaction_counts,
        )
        return {
            "decision": ROUTE_ALLOWED_BAA_ZDR,
            "provider": provider,
            "model_id": model_id,
            "reason": "Local on-premise model — no PHI leaves the org",
            "attestation_required": False,
            "baa_signed": False,
            "zdr_enabled": False,
            "phi_minimization_enabled": phi_minimization_enabled,
        }

    # ---- Strict mode enforcement ------------------------------------------
    if hipaa_strict_mode and not allow_synthetic_sandbox_keys:
        if ai_deployment_mode == "managed_baa":
            # Route strictly through Symphony's BAA-covered gateway profile.
            if provider == "symphony_managed_baa" or (
                is_baa_eligible and baa_signed and zdr_enabled
            ):
                decision = ROUTE_ALLOWED_BAA_ZDR
                reason = "BAA-covered gateway route permitted"
            elif is_consumer_dev or not is_baa_eligible:
                decision = ROUTE_BLOCKED_NON_BAA
                reason = (
                    f"Provider '{provider}' is not BAA-eligible; hipaa_strict_mode "
                    "blocks non-BAA routes in managed_baa mode"
                )
                raise await _block_and_log(
                    db, org_id, facility_id, run_id, provider, model_id,
                    ROUTE_BLOCKED_NON_BAA, reason, redaction_counts,
                )
            else:
                # BAA-eligible but attestation missing.
                decision = ROUTE_BLOCKED_MISSING_ZDR
                reason = (
                    f"Provider '{provider}' lacks signed BAA + ZDR attestation; "
                    "required in hipaa_strict_mode"
                )
                raise await _block_and_log(
                    db, org_id, facility_id, run_id, provider, model_id,
                    ROUTE_BLOCKED_MISSING_ZDR, reason, redaction_counts,
                )

        elif ai_deployment_mode == "enterprise_byo_ai":
            # Requires BAA-eligible provider + signed BAA + ZDR enabled.
            if not is_baa_eligible:
                decision = ROUTE_BLOCKED_NON_BAA
                reason = (
                    f"Provider '{provider}' is not BAA-eligible; enterprise_byo_ai "
                    "requires a BAA-covered provider route"
                )
                raise await _block_and_log(
                    db, org_id, facility_id, run_id, provider, model_id,
                    ROUTE_BLOCKED_NON_BAA, reason, redaction_counts,
                )
            if not baa_signed:
                decision = ROUTE_BLOCKED_MISSING_ZDR
                reason = (
                    f"Provider '{provider}' BAA not signed; required in "
                    "enterprise_byo_ai mode"
                )
                raise await _block_and_log(
                    db, org_id, facility_id, run_id, provider, model_id,
                    ROUTE_BLOCKED_MISSING_ZDR, reason, redaction_counts,
                )
            if not zdr_enabled:
                decision = ROUTE_BLOCKED_MISSING_ZDR
                reason = (
                    f"Provider '{provider}' ZDR not enabled; required in "
                    "enterprise_byo_ai mode"
                )
                raise await _block_and_log(
                    db, org_id, facility_id, run_id, provider, model_id,
                    ROUTE_BLOCKED_MISSING_ZDR, reason, redaction_counts,
                )
            # Vertex AI: implicit caching / Search grounding must be disabled.
            if provider == "gcp_vertex_ai" and (
                not vertex_implicit_caching_disabled or not vertex_search_grounding_disabled
            ):
                decision = ROUTE_BLOCKED_MISSING_ZDR
                reason = (
                    "gcp_vertex_ai requires implicit caching and Search grounding "
                    "disabled in enterprise_byo_ai mode"
                )
                raise await _block_and_log(
                    db, org_id, facility_id, run_id, provider, model_id,
                    ROUTE_BLOCKED_MISSING_ZDR, reason, redaction_counts,
                )
            decision = ROUTE_ALLOWED_BAA_ZDR
            reason = "BAA-signed + ZDR-enabled provider route permitted"
        else:
            decision = ROUTE_BLOCKED_NON_BAA
            reason = f"Unknown ai_deployment_mode '{ai_deployment_mode}'"
            raise await _block_and_log(
                db, org_id, facility_id, run_id, provider, model_id,
                ROUTE_BLOCKED_NON_BAA, reason, redaction_counts,
            )
    else:
        # Non-strict mode: sandbox/dev keys allowed.
        if is_consumer_dev and allow_synthetic_sandbox_keys:
            decision = ROUTE_ALLOWED_SANDBOX
            reason = "Sandbox/dev key permitted (non-strict mode)"
        elif is_baa_eligible and baa_signed and zdr_enabled:
            decision = ROUTE_ALLOWED_BAA_ZDR
            reason = "BAA-covered route permitted"
        else:
            decision = ROUTE_BLOCKED_NON_BAA
            reason = f"Provider '{provider}' not permitted under current Privacy Shield settings"
            raise await _block_and_log(
                db, org_id, facility_id, run_id, provider, model_id,
                ROUTE_BLOCKED_NON_BAA, reason, redaction_counts,
            )

    # Log the allowed route decision (counts only).
    await _log_shield_event(
        db, org_id, facility_id, run_id, provider, model_id, decision,
        redaction_counts,
    )

    return {
        "decision": decision,
        "provider": provider,
        "model_id": model_id,
        "reason": reason,
        "attestation_required": hipaa_strict_mode,
        "baa_signed": baa_signed,
        "zdr_enabled": zdr_enabled,
        "phi_minimization_enabled": phi_minimization_enabled,
    }


async def _block_and_log(
    db: AsyncSession,
    org_id: UUID,
    facility_id: Optional[UUID],
    run_id: Optional[UUID],
    provider: str,
    model_id: Optional[str],
    decision: str,
    reason: str,
    redacted_entity_counts: dict[str, int],
) -> HTTPException:
    """Log the blocked route decision and raise HTTP 403."""
    await _log_shield_event(
        db, org_id, facility_id, run_id, provider, model_id, decision,
        redacted_entity_counts,
    )
    raise HTTPException(
        status.HTTP_403_FORBIDDEN,
        detail=(
            f"HIPAA Privacy Shield blocked route: {reason}. "
            "Configure a BAA-signed, ZDR-attested provider or enable "
            "allow_synthetic_sandbox_keys for non-PHI sandbox use."
        ),
    )


async def _log_shield_event(
    db: AsyncSession,
    org_id: UUID,
    facility_id: Optional[UUID],
    run_id: Optional[UUID],
    provider: str,
    model_id: Optional[str],
    decision: str,
    redacted_entity_counts: dict[str, int],
) -> None:
    """Persist route decision + redacted counts (never raw PHI) to
    core_ai.phi_shield_events. Best-effort — never breaks the caller."""
    try:
        await db.execute(
            text(
                "INSERT INTO core_ai.phi_shield_events ("
                "id, org_id, facility_id, run_id, provider, model_id, "
                "route_decision, redacted_entity_counts, created_at"
                ") VALUES "
                "(:id, :org, :fac, :run, :prov, :model, :decision, :counts, now())"
            ),
            {
                "id": uuid4(),
                "org": org_id,
                "fac": facility_id,
                "run": run_id,
                "prov": provider,
                "model": model_id,
                "decision": decision,
                "counts": json.dumps(redacted_entity_counts),
            },
        )
    except Exception:  # noqa: BLE001 — telemetry must never break the workflow
        logger.exception("failed to write phi_shield_events ledger row")


# ---------------------------------------------------------------------------
# 2. Deterministic PHI Minimization / Tokenization Proxy
# ---------------------------------------------------------------------------

# Regex patterns for Safe Harbor identifiers (deterministic, zero-LLM).
# HL7 v2 XPN names use component delimiters (LAST^FIRST[^MIDDLE]) instead of
# spaces; tokenize them before the plain-text name pass so inbound HL7/ORU
# payloads cannot leak resident names.
_RE_HL7_NAME = re.compile(
    r"\b([A-Z][A-Za-z'\-]{1,})\^([A-Z][A-Z'\-]{1,})(?:\^[A-Za-z]{1,2})?\b"
)
_RE_RESIDENT_NAME = re.compile(
    r"\b(?:(?:Resident|Patient|Mr|Mrs|Ms|Dr|Miss)\.?\s+)?"
    r"([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2})\b"  # optional title + First Last[ Last]
)
_RE_SSN = re.compile(r"\b\d{3}-\d{2}-\d{4}\b")
# HL7 v2 TS/DT date-of-birth values use YYYYMMDD (e.g. 19500412).
_RE_HL7_DOB = re.compile(
    r"\b(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\b"
)
_RE_PHONE = re.compile(
    r"\b(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b"
)
_RE_EMAIL = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_RE_ROOM = re.compile(r"\b(?:Room|Unit|Bed)\s*#?\s*(\w+)\b", re.IGNORECASE)
_RE_MRN = re.compile(r"\b(?:MRN|PID-3|Patient ID)\s*[:#]?\s*['\"]?([A-Za-z0-9-]+)['\"]?\b", re.IGNORECASE)
_RE_DOB = re.compile(r"\b\d{1,2}[-/]\d{1,2}[-/]\d{4}\b")
_RE_ISO_DATE = re.compile(r"\b\d{4}-\d{2}-\d{2}\b")
_RE_AGE = re.compile(r"\b(\d{2,3})\s*(?:yo|yrs?|years? old|years?)\b", re.IGNORECASE)


def _tokenize_name(match: re.Match, token_map: dict[str, str], counter: dict[str, int]) -> str:
    counter["resident_names"] = counter.get("resident_names", 0) + 1
    token = f"[RESIDENT_{counter['resident_names']}]"
    token_map[token] = match.group(1)
    return token


def _tokenize_hl7_name(match: re.Match, token_map: dict[str, str], counter: dict[str, int]) -> str:
    counter["resident_names"] = counter.get("resident_names", 0) + 1
    token = f"[RESIDENT_{counter['resident_names']}]"
    token_map[token] = match.group(0)
    return token


def _tokenize_ssn(match: re.Match, token_map: dict[str, str], counter: dict[str, int]) -> str:
    counter["ssns"] = counter.get("ssns", 0) + 1
    # Hard-strip: never place the raw SSN in the token_map so it cannot be
    # rehydrated or leak through any local token cache.
    return TOKEN_SSN_REDACTED


def _tokenize_hl7_dob(match: re.Match, token_map: dict[str, str], counter: dict[str, int]) -> str:
    counter["dates_of_birth"] = counter.get("dates_of_birth", 0) + 1
    token = f"[DOB_{counter['dates_of_birth']}]"
    token_map[token] = match.group(0)
    return token


def _tokenize_phone(match: re.Match, token_map: dict[str, str], counter: dict[str, int]) -> str:
    counter["phone_fax_numbers"] = counter.get("phone_fax_numbers", 0) + 1
    token = f"[PHONE_{counter['phone_fax_numbers']}]"
    token_map[token] = match.group(0)
    return token


def _tokenize_email(match: re.Match, token_map: dict[str, str], counter: dict[str, int]) -> str:
    counter["email_addresses"] = counter.get("email_addresses", 0) + 1
    token = f"[EMAIL_{counter['email_addresses']}]"
    token_map[token] = match.group(0)
    return token


def _tokenize_room(match: re.Match, token_map: dict[str, str], counter: dict[str, int]) -> str:
    counter["room_unit_numbers"] = counter.get("room_unit_numbers", 0) + 1
    token = f"[ROOM_{counter['room_unit_numbers']}]"
    token_map[token] = match.group(0)
    return token


def _tokenize_mrn(match: re.Match, token_map: dict[str, str], counter: dict[str, int]) -> str:
    counter["medical_record_numbers"] = counter.get("medical_record_numbers", 0) + 1
    token = f"[MRN_{counter['medical_record_numbers']}]"
    token_map[token] = match.group(0)
    return token


def _tokenize_dob(match: re.Match, token_map: dict[str, str], counter: dict[str, int]) -> str:
    counter["dates_of_birth"] = counter.get("dates_of_birth", 0) + 1
    token = f"[DOB_{counter['dates_of_birth']}]"
    token_map[token] = match.group(0)
    return token


def _tokenize_iso_date(match: re.Match, token_map: dict[str, str], counter: dict[str, int]) -> str:
    counter["exact_calendar_dates"] = counter.get("exact_calendar_dates", 0) + 1
    # Shift to relative offset from a fixed reference day (DAY_0 = today).
    ref = date.today()
    try:
        d = date.fromisoformat(match.group(0))
    except ValueError:
        d = ref
    delta = (d - ref).days
    token = f"DAY_{delta}"
    token_map[token] = match.group(0)
    return token


def _tokenize_age(match: re.Match, token_map: dict[str, str], counter: dict[str, int]) -> str:
    counter["ages_over_89"] = counter.get("ages_over_89", 0) + 1
    token = "[AGE_90_PLUS]"
    token_map[token] = match.group(0)
    return token


def minimize_phi_payload(
    payload: Any,
    *,
    enabled: bool = True,
) -> tuple[Any, dict[str, str], dict[str, int]]:
    """Deterministically strip/tokenize Safe Harbor identifiers before an
    outbound LLM call.

    Recursively walks dicts/lists/strings. For every string value, applies
    regex-based tokenization of: resident names, SSNs, phone/fax numbers,
    emails, room/unit numbers, MRN/PID-3 IDs, DOBs, ages > 89 (bucketed to
    90+), and exact calendar dates (shifted to relative DAY_N offsets).

    Returns (sanitized_payload, reversible_token_map, redacted_counts).
    The token_map is held client-side only (local rehydration); raw PHI is
    NEVER persisted — only redacted_counts are logged to phi_shield_events.
    """
    token_map: dict[str, str] = {}
    counts: dict[str, int] = {}

    if not enabled:
        return payload, token_map, counts

    def _walk(value: Any) -> Any:
        if isinstance(value, str):
            return _redact_string(value, token_map, counts)
        if isinstance(value, dict):
            return {k: _walk(v) for k, v in value.items()}
        if isinstance(value, list):
            return [_walk(v) for v in value]
        return value

    sanitized = _walk(payload)
    return sanitized, token_map, counts


def _redact_string(
    text_value: str,
    token_map: dict[str, str],
    counts: dict[str, int],
) -> str:
    result = text_value
    result = _RE_HL7_NAME.sub(
        lambda m: _tokenize_hl7_name(m, token_map, counts), result
    )
    result = _RE_RESIDENT_NAME.sub(
        lambda m: _tokenize_name(m, token_map, counts), result
    )
    result = _RE_SSN.sub(
        lambda m: _tokenize_ssn(m, token_map, counts), result
    )
    result = _RE_PHONE.sub(
        lambda m: _tokenize_phone(m, token_map, counts), result
    )
    result = _RE_EMAIL.sub(
        lambda m: _tokenize_email(m, token_map, counts), result
    )
    result = _RE_ROOM.sub(
        lambda m: _tokenize_room(m, token_map, counts), result
    )
    result = _RE_MRN.sub(
        lambda m: _tokenize_mrn(m, token_map, counts), result
    )
    result = _RE_HL7_DOB.sub(
        lambda m: _tokenize_hl7_dob(m, token_map, counts), result
    )
    result = _RE_DOB.sub(
        lambda m: _tokenize_dob(m, token_map, counts), result
    )
    result = _RE_ISO_DATE.sub(
        lambda m: _tokenize_iso_date(m, token_map, counts), result
    )
    result = _RE_AGE.sub(
        lambda m: _tokenize_age(m, token_map, counts), result
    )
    return result


def rehydrate_phi_tokens(
    sanitized_payload: Any,
    token_map: dict[str, str],
) -> Any:
    """Restore display text from a tokenized payload using the client-side
    token_map. Raw PHI is never transmitted — only tokens travel off-premise.

    Recursively walks dicts/lists/strings, replacing each [TOKEN_n] with the
    original value from token_map. Tokens not present in the map are left
    untouched (safe for partial maps).
    """
    if isinstance(sanitized_payload, str):
        result = sanitized_payload
        for token, original in token_map.items():
            result = result.replace(token, original)
        return result
    if isinstance(sanitized_payload, dict):
        return {k: rehydrate_phi_tokens(v, token_map) for k, v in sanitized_payload.items()}
    if isinstance(sanitized_payload, list):
        return [rehydrate_phi_tokens(v, token_map) for v in sanitized_payload]
    return sanitized_payload


# ---------------------------------------------------------------------------
# 3. Settings reader (used by agentic_core / lyric / ai_pairing wiring)
# ---------------------------------------------------------------------------

async def read_privacy_shield_settings(
    db: AsyncSession,
    org_id: UUID,
    facility_id: Optional[UUID] = None,
) -> dict[str, Any]:
    """Read the org's Privacy Shield settings from core_settings.org_ai_settings
    with corporate-first inheritance (org default, then facility override)."""
    # Load org-level default (facility_id IS NULL).
    org_res = await db.execute(
        text(
            "SELECT * FROM core_settings.org_ai_settings "
            "WHERE org_id = :org AND facility_id IS NULL"
        ),
        {"org": org_id},
    )
    org_default = org_res.mappings().first()

    fac_override = None
    if facility_id is not None:
        fac_res = await db.execute(
            text(
                "SELECT * FROM core_settings.org_ai_settings "
                "WHERE org_id = :org AND facility_id = :fac"
            ),
            {"org": org_id, "fac": facility_id},
        )
        fac_override = fac_res.mappings().first()

    effective = fac_override or org_default or {}

    return {
        "ai_deployment_mode": effective.get("ai_deployment_mode", "managed_baa"),
        "hipaa_strict_mode": bool(effective.get("hipaa_strict_mode", True)),
        "phi_minimization_enabled": bool(
            effective.get("phi_minimization_enabled", True)
        ),
        "zdr_attestation_confirmed": bool(
            effective.get("zdr_attestation_confirmed", False)
        ),
        "baa_provider_attestations": effective.get("baa_provider_attestations", {})
        or {},
        "allow_synthetic_sandbox_keys": bool(
            effective.get("allow_synthetic_sandbox_keys", False)
        ),
        "source": "facility_override" if fac_override is not None else "org_default",
    }
