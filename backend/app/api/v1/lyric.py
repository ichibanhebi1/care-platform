# backend/app/api/v1/lyric.py
# Symphony (care-platform) - Conversational Mode-Aware Lyric Co-Pilot API (Step 8E-A)
# Provides clinical/residential mode-aware context and conversational chat with
# HIPAA/SOX Privacy Airlock tokenization and structured medication order parsing.

from __future__ import annotations

import json
import re
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Any, Optional
from uuid import UUID

import httpx
import logging
from fastapi import APIRouter, Depends, HTTPException, Query, status

logger = logging.getLogger("lyric")

from backend.app.services.phi_shield import (
    enforce_hipaa_route,
    minimize_phi_payload,
    read_privacy_shield_settings,
)


def _coerce_nullable_list(v: Any) -> Any:
    """Coerce explicit JSON null / blank into a clean list for list-typed fields.

    - None -> []
    - single non-empty string -> [val]
    - list -> strip None / blank elements
    """
    if v is None:
        return []
    if isinstance(v, str):
        return [v] if v.strip() else []
    if isinstance(v, list):
        return [x for x in v if x is not None and str(x).strip() != ""]
    return v


def _coerce_optional_number(v: Any) -> Any:
    """Coerce a NIM-returned value into an optional number.

    NIM may emit strings like \"10 mg\" or \"5\" for numeric fields. Extract the
    leading numeric token; None/blank -> None.
    """
    if v is None:
        return None
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return v
    if isinstance(v, str):
        m = re.search(r'-?\d+(?:\.\d+)?', v.strip())
        if m:
            try:
                return float(m.group(0))
            except ValueError:
                return None
    return None


from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select, text, func
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.config import settings
from backend.app.core.ai_crypto import (
    decrypt_api_key,
)
from backend.app.core.ai_governance import record_ai_usage, resolve_facility_ai_config
from cryptography.fernet import InvalidToken
from backend.app.core.rbac import get_current_context, AuthContext, require_any_role
from backend.app.db.session import get_db, apply_audit_context
from backend.app.models import Facility, Bed
from backend.app.models.census import CensusResident
from backend.app.models.core_audit import LedgerEntry
from backend.app.models.core_ai import RegulatoryUpdate
from backend.app.models.core_auth import User

router = APIRouter(prefix="/api/v1/lyric", tags=["lyric"])


async def _resolve_lyric_ai_state(
    db: AsyncSession,
    ctx: AuthContext,
    facility_id: Optional[UUID] = None,
) -> dict[str, Any]:
    """Resolve the effective org/facility AI configuration and the authoritative
    org AI enabled switch used to gate every Lyric LLM call.

    Precedence follows ``resolve_facility_ai_config`` (facility override when
    permitted -> org default -> platform default credentials). ``is_enabled`` is
    the org/facility enable switch: when FALSE, Lyric endpoints must stay in a
    clearly-labeled deterministic/offline mode and never call an LLM provider.
    """
    org_raw = getattr(ctx, "org_id", None)
    fac_raw = facility_id or getattr(ctx, "facility_id", None)
    if not org_raw:
        return {
            "enabled": False,
            "cfg": {},
            "provider": "local",
            "model": "",
            "has_live_key": False,
            "offline": True,
        }
    try:
        cfg = await resolve_facility_ai_config(
            db,
            UUID(str(org_raw)),
            UUID(str(fac_raw)) if fac_raw else None,
        )
    except Exception:
        cfg = {}
    provider = str(cfg.get("provider") or "local")
    has_live_key = bool(cfg.get("has_live_llm_key", False))
    enabled = bool(cfg.get("is_enabled"))
    return {
        "enabled": enabled,
        "cfg": cfg,
        "provider": provider,
        "model": str(cfg.get("model") or ""),
        "has_live_key": has_live_key,
        "offline": (not enabled) or provider == "local" or not has_live_key,
    }


def _lyric_org_credentials(state: dict[str, Any]) -> dict[str, Any]:
    """Extract provider/model/base_url/api_key/reasoning/threshold/baa from a
    resolved AI state when org AI is enabled; otherwise return all-None creds."""
    cfg = state.get("cfg") or {}
    if not state.get("enabled"):
        return {
            "provider": None,
            "model": None,
            "base_url": None,
            "api_key": None,
            "reasoning_effort": None,
            "hitl_confidence_threshold": None,
            "baa_verified": False,
            "allowed_region": None,
        }
    api_key = None
    enc_key = cfg.get("api_key_encrypted")
    if enc_key:
        try:
            api_key = decrypt_api_key(enc_key)
        except InvalidToken:
            api_key = None
    return {
        "provider": cfg.get("provider"),
        "model": cfg.get("model"),
        "base_url": cfg.get("base_url"),
        "api_key": api_key,
        "reasoning_effort": cfg.get("reasoning_effort"),
        "hitl_confidence_threshold": cfg.get("hitl_confidence_threshold"),
        "baa_verified": bool(cfg.get("baa_verified", False)),
        "allowed_region": cfg.get("allowed_region"),
    }


def _deterministic_theme_fallback(prompt: str) -> dict[str, Any]:
    """Offline deterministic theme synthesis used when AI is disabled/offline."""
    try:
        from frontend.src.data.themes import synthesizeThemeFromPrompt  # type: ignore

        theme = synthesizeThemeFromPrompt(prompt)
        if isinstance(theme, dict):
            return theme
    except Exception:
        pass
    return {
        "id": "lyric-offline-deterministic",
        "name": "Symphony Offline Deterministic",
        "mode": "dark",
        "description": "Deterministic fallback theme (AI disabled or offline).",
        "tokens": {
            "bgCanvas": "#0B1120",
            "bgElevated": "#0F172A",
            "bgCard": "#131C31",
            "bgSubtle": "#1A2642",
            "bgInput": "#0F172A",
            "borderSubtle": "#27354F",
            "borderStrong": "#384B6E",
            "textPrimary": "#F8FAFC",
            "textSecondary": "#94A3B8",
            "textMuted": "#64748B",
            "accentPrimary": "#6366F1",
            "accentPrimaryHover": "#818CF8",
            "accentPrimarySoft": "rgba(99, 102, 241, 0.16)",
            "accentWarm": "#F59E0B",
            "accentWarmSoft": "rgba(245, 158, 11, 0.15)",
            "accentSuccess": "#10B981",
            "accentSuccessSoft": "rgba(16, 185, 129, 0.15)",
            "accentDanger": "#F43F5E",
            "accentDangerSoft": "rgba(244, 63, 94, 0.16)",
        },
    }

# ---------------------------------------------------------------------------
# Request / Response Schemas
# ---------------------------------------------------------------------------


class LyricContextRead(BaseModel):
    mode: str  # "clinical" | "residential"
    facility_id: Optional[UUID] = None
    facility_name: Optional[str] = None
    clinical_enabled: bool = False
    # Clinical mode fields
    live_census_counts: Optional[dict] = None
    staging_queue_items: Optional[list[dict]] = None
    clinical_holds: Optional[list[dict]] = None
    # Residential mode fields
    unit_occupancy: Optional[dict] = None
    make_ready_turn_counts: Optional[dict] = None
    maintenance_tickets: Optional[list[dict]] = None
    # Effective AI governance state (honest offline/deterministic labeling)
    ai_enabled: bool = False
    offline_mode: bool = True
    ai_provider: str = "local"
    ai_model: Optional[str] = None

    model_config = ConfigDict(from_attributes=True)


class LyricMessage(BaseModel):
    role: str = Field(..., description="user or assistant")
    content: str


class LyricChatRequest(BaseModel):
    messages: list[LyricMessage]
    facility_id: Optional[UUID] = None
    intent: Optional[str] = None


class ParsedOrder(BaseModel):
    medication: Optional[str] = None
    strength: Optional[str] = None
    dosage: Optional[str] = None
    route: Optional[str] = None
    frequency: Optional[str] = None
    schedules: list[str] = []
    weekly_weekdays: Optional[list[str]] = None
    yearly_date: Optional[str] = None
    sliding_scale: Optional[list[dict]] = None
    sliding_scale_ranges: Optional[list[dict]] = None
    instructions: Optional[str] = None
    parts: Optional[list[dict]] = None
    prn_repeat_hold_rules: Optional[str] = None
    requires_clinician_signoff: bool = False
    provider_used: Optional[str] = None
    fallback_reason: Optional[str] = None
    multi_medication: bool = False
    vitals_hold_rules: Optional[list[dict]] = None
    hold_match: str = "any"


class LyricChatRead(BaseModel):
    mode: str
    reply: str
    tokenized_prompt: str
    parsed_order: Optional[ParsedOrder] = None
    suggested_followups: list[str] = []
    model_route: str = "lyric-local"
    privacy_tier: str = "hipaa_sox_airlock"
    # Chat replies are deterministic (no outbound LLM call); expose the org AI
    # enable switch + offline state so the UI can label deterministic/offline mode.
    ai_enabled: bool = False
    deterministic: bool = True
    offline_mode: bool = True

    model_config = ConfigDict(from_attributes=True)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

_TOKEN_COUNTER: dict[str, int] = {}


def _reset_token_counter() -> None:
    _TOKEN_COUNTER.clear()


_PROMPT_WRAPPER_RE = re.compile(
    r"^(?:parse\s+this\s+sig\s+into\s+a\s+structured\s+order\s*:\s*)",
    re.IGNORECASE,
)


def _strip_prompt_wrapper(text: Optional[str]) -> str:
    """Strip any leaked \"Parse this sig into a structured order: \" wrapper from
    instruction/instructions text before it is saved or displayed."""
    if not text:
        return ""
    return _PROMPT_WRAPPER_RE.sub("", text).strip()


def _format_strength_num(num_val: float) -> str:
    """Format a parsed numeric strength/dose without a trailing \".0\" for whole
    numbers (10.0 -> \"10\", 2.5 -> \"2.5\") so output is \"10 mg\" never \"10.0 mg\"."""
    if num_val == int(num_val):
        return str(int(num_val))
    return str(num_val)


def _metric_key(text: str) -> Optional[str]:
    """Map a vital-sign mention to a canonical metric key, or None if non-vital."""
    t = text.lower()
    if "sbp" in t or "systolic" in t or "blood pressure" in t or t.startswith("bp"):
        return "sbp"
    if "dbp" in t or "diastolic" in t:
        return "dbp"
    if "hr" in t or "heart rate" in t or "pulse" in t:
        return "hr"
    if "bg" in t or "blood glucose" in t:
        return "bg"
    if "temp" in t or "temperature" in t:
        return "temp"
    return None


def _parse_vital_hold_rule(text: str) -> Optional[dict]:
    """Parse a vital hold rule like 'systolic BP < 100 mmHg' into
    {metric, operator, threshold}. Returns None for non-vital holds
    (e.g. 'WBC < 3.5', 'active infection')."""
    m = re.search(
        r"\b(systolic\s+blood\s+pressure|blood\s+pressure|sbp|bp|dbp|diastolic|heart\s+rate|hr|pulse|bg|blood\s+glucose|temperature|temp)\s*(<|>|<=|>=|==)\s*(\d+(?:\.\d+)?)",
        text,
        re.IGNORECASE,
    )
    if not m:
        return None
    metric = _metric_key(m.group(1))
    if not metric:
        return None
    return {"metric": metric, "operator": m.group(2), "threshold": float(m.group(3))}


def _coerce_hold_rules(val: Any) -> Optional[list[dict]]:
    """Coerce LLM hold_rules into a list of dicts.

    Each dict is either a structured vital criterion
    {metric, operator, threshold} (e.g. systolic BP < 100) or a free-text
    clinical hold {"free_text": ...} (e.g. WBC < 3.5, active infection).
    Vital criteria are separated out into the top-level vitals_hold_rules
    by the response builder; non-vital holds stay here for instructions.
    """
    if val is None:
        return None
    items: list[str] = []
    if isinstance(val, str):
        if val.strip():
            items = [val]
    elif isinstance(val, list):
        for item in val:
            if isinstance(item, str) and item.strip():
                items.append(item)
            elif isinstance(item, dict):
                # Already structured; keep as-is.
                items.append(json.dumps(item))
    if not items:
        return None
    out: list[dict] = []
    for text in items:
        try:
            parsed = json.loads(text)
        except (json.JSONDecodeError, TypeError):
            parsed = None
        if isinstance(parsed, dict):
            out.append(parsed)
            continue
        vital = _parse_vital_hold_rule(text)
        if vital:
            out.append(vital)
        else:
            out.append({"free_text": text})
    return out


def _coerce_require_vitals(val: Any) -> Optional[list[dict]]:
    """Coerce LLM require_vitals into a list of {metric, indication} dicts.

    The LLM may return a free-text string, a list of strings, or already
    structured {metric, indication} dicts. Normalizes everything into the
    structured form so the frontend can render a Require Vitals picker.
    """
    if val is None:
        return None
    items: list[str] = []
    if isinstance(val, str):
        if val.strip():
            items = [val]
    elif isinstance(val, list):
        for item in val:
            if isinstance(item, str) and item.strip():
                items.append(item)
            elif isinstance(item, dict):
                metric = item.get("metric") or item.get("vital") or ""
                indication = (
                    item.get("indication")
                    or item.get("text")
                    or item.get("label")
                    or json.dumps(item)
                )
                if metric or indication:
                    items.append(f"{metric}:{indication}")
    if not items:
        return None
    out: list[dict] = []
    for text in items:
        if ":" in text:
            metric, indication = text.split(":", 1)
            metric = metric.strip()
            indication = indication.strip()
        else:
            metric = ""
            indication = text.strip()
        out.append({"metric": metric, "indication": indication})
    return out


def _split_vital_rules(
    hold_rules: Optional[list[dict]],
) -> tuple[Optional[list[dict]], Optional[list[dict]]]:
    """Split coerced hold rules into (vital criteria, free-text rules).

    Vital criteria have {metric, operator, threshold}; free-text rules have
    {"free_text": ...}. Vital criteria feed vitals_hold_rules; free-text stays
    in part-level hold_rules / instructions.
    """
    vitals: list[dict] = []
    free_text: list[dict] = []
    for rule in (hold_rules or []):
        if not isinstance(rule, dict):
            continue
        if "metric" in rule and "operator" in rule and "threshold" in rule:
            vitals.append(rule)
        else:
            free_text.append(rule)
    return (vitals or None), (free_text or None)


def _tokenize_name(name: str) -> str:
    """Replace a resident/tenant name with a generic token like [RESIDENT_A]."""
    if not name:
        return name
    key = name.strip().lower()
    if key not in _TOKEN_COUNTER:
        _TOKEN_COUNTER[key] = len(_TOKEN_COUNTER) + 1
    idx = _TOKEN_COUNTER[key]
    return f"[RESIDENT_{chr(64 + idx)}]"


def _tokenize_unit(identifier: str) -> str:
    """Replace a unit/bed identifier with a generic token like [UNIT_1]."""
    if not identifier:
        return identifier
    key = identifier.strip().lower()
    if key not in _TOKEN_COUNTER:
        _TOKEN_COUNTER[key] = len(_TOKEN_COUNTER) + 1
    idx = _TOKEN_COUNTER[key]
    return f"[UNIT_{idx}]"


def _mask_phi_pii(text: str, residents: list[dict], units: list[str]) -> str:
    """Mask resident names and unit identifiers in free text."""
    result = text
    # Mask resident names (longest first to avoid partial overlaps)
    for r in sorted(residents, key=lambda x: len(x.get("full_name", "")), reverse=True):
        full = r.get("full_name", "")
        first = r.get("first_name", "")
        last = r.get("last_name", "")
        token = _tokenize_name(full)
        for variant in {full, first, last, f"{first} {last}", f"{last}, {first}"}:
            if variant and variant in result:
                result = result.replace(variant, token)
    # Mask unit identifiers
    for unit in sorted(units, key=len, reverse=True):
        if unit and unit in result:
            result = result.replace(unit, _tokenize_unit(unit))
    return result


def _parse_medication_sig(text: str) -> Optional[ParsedOrder]:
    """Parse medication Sig instructions into a structured order preview."""
    if not text:
        return None

    t = text.strip()
    med: Optional[str] = None
    strength: Optional[str] = None
    dosage: Optional[str] = None
    route: Optional[str] = None
    frequency: Optional[str] = None
    schedules: list[str] = []
    weekly_weekdays: Optional[list[str]] = None
    yearly_date: Optional[str] = None
    sliding_scale: Optional[list[dict]] = None
    sliding_scale_ranges: Optional[list[dict]] = None
    instructions: Optional[str] = None
    parts: Optional[list[dict]] = None
    prn_repeat_hold_rules: Optional[str] = None

    # Check for multi-part Sig (e.g., "Take 1 tab PO daily and 1 tab Q6H PRN pain")
    # Split on " and " to detect multiple parts
    part_markers = [" and ", " AND ", " And "]
    has_multiple_parts = any(marker in t for marker in part_markers)

    if has_multiple_parts:
        # Parse each part separately
        part_list = []
        # Split on " and " but be careful not to split inside parentheses
        raw_parts = re.split(r"\s+and\s+", t, flags=re.IGNORECASE)
        for i, part_text in enumerate(raw_parts):
            part_text = part_text.strip()
            if not part_text:
                continue
            part_parsed = _parse_single_medication_sig(part_text)
            if part_parsed:
                part_list.append({
                    "part_number": i + 1,
                    "part_label": f"TQ1-{i + 1}",
                    "part_type": part_parsed.get("part_type", "scheduled"),
                    "medication": part_parsed.get("medication"),
                    "strength": part_parsed.get("strength"),
                    "dosage": part_parsed.get("dosage"),
                    "route": part_parsed.get("route"),
                    "frequency": part_parsed.get("frequency"),
                    "schedules": part_parsed.get("schedules", []),
                    "weekly_weekdays": part_parsed.get("weekly_weekdays"),
                    "yearly_date": part_parsed.get("yearly_date"),
                    "sliding_scale": part_parsed.get("sliding_scale"),
                    "prn_repeat_hold_rules": part_parsed.get("prn_repeat_hold_rules"),
                    "part_instructions": part_text,
                    "start_date": None,
                    "end_date": None,
                })

        if part_list:
            parts = part_list
            # Use the first part's data as the primary
            primary = part_list[0]
            med = primary.get("medication")
            strength = primary.get("strength")
            dosage = primary.get("dosage")
            route = primary.get("route")
            frequency = primary.get("frequency")
            schedules = primary.get("schedules", [])
            weekly_weekdays = primary.get("weekly_weekdays")
            yearly_date = primary.get("yearly_date")
            sliding_scale = primary.get("sliding_scale")
    else:
        # Single part - parse normally
        parsed = _parse_single_medication_sig(t)
        if parsed:
            med = parsed.get("medication")
            strength = parsed.get("strength")
            dosage = parsed.get("dosage")
            route = parsed.get("route")
            frequency = parsed.get("frequency")
            schedules = parsed.get("schedules", [])
            weekly_weekdays = parsed.get("weekly_weekdays")
            yearly_date = parsed.get("yearly_date")
            sliding_scale = parsed.get("sliding_scale")
            sliding_scale_ranges = parsed.get("sliding_scale_ranges")
            instructions = parsed.get("instructions")
            prn_repeat_hold_rules = parsed.get("prn_repeat_hold_rules")
        else:
            pass

    requires_signoff = bool(med or strength or sliding_scale or parts)

    return ParsedOrder(
        medication=med,
        strength=strength,
        dosage=dosage,
        route=route,
        frequency=frequency,
        schedules=schedules,
        weekly_weekdays=weekly_weekdays,
        yearly_date=yearly_date,
        sliding_scale=sliding_scale,
        sliding_scale_ranges=sliding_scale_ranges,
        instructions=_strip_prompt_wrapper(instructions) if instructions else None,
        parts=parts,
        prn_repeat_hold_rules=prn_repeat_hold_rules,
        requires_clinician_signoff=requires_signoff,
        provider_used="local",
    )


def _parse_single_medication_sig(text: str) -> Optional[dict]:
    """Parse a single medication Sig instruction part."""
    if not text:
        return None

    t = text.strip()

    # Strip any internal prompt wrapper (e.g., "Parse this sig into a structured order: ")
    t = re.sub(r"^(?:parse\s+this\s+sig\s+into\s+a\s+structured\s+order\s*:\s*)", "", t, flags=re.IGNORECASE).strip()

    med: Optional[str] = None
    strength: Optional[str] = None
    dosage: Optional[str] = None
    route: Optional[str] = None
    frequency: Optional[str] = None
    schedules: list[str] = []
    weekly_weekdays: Optional[list[str]] = None
    yearly_date: Optional[str] = None

    # Word fraction mapping
    word_fraction_map = {
        "half": 0.5,
        "a half": 0.5,
        "one half": 0.5,
        "quarter": 0.25,
        "a quarter": 0.25,
        "one quarter": 0.25,
        "three quarters": 0.75,
    }

    # Try to match <med> <num_or_word> <unit> (e.g., "lispro 100 units/mL", "tablet half a")
    m = re.search(
        r"([A-Za-z][A-Za-z0-9\-]+)\s+(\d+(?:\.\d+)?|half|a half|one half|quarter|a quarter|one quarter)\s*(?:a\s+|an\s+)?(mg|mcg|g|ml|units?|tablet|cap|capsule)\b",
        t,
        re.IGNORECASE,
    )
    if m:
        med = m.group(1)
        num_str = m.group(2).lower()
        if num_str in word_fraction_map:
            num_val = word_fraction_map[num_str]
        else:
            num_val = float(num_str)
        unit = m.group(3)
        strength = f"{_format_strength_num(num_val)} {unit}"
        dosage = f"{_format_strength_num(num_val)} {unit}"
        remainder = t[m.end():].strip()
    else:
        # Try dosage-first (e.g., "1 tablet PO daily", "half a tablet PO daily")
        # Use search (not match) so dose can appear anywhere in the text
        m2 = re.search(
            r"(\d+(?:\.\d+)?|half|a half|one half|quarter|a quarter|one quarter)\s*(?:a\s+|an\s+)?(?:tablet|cap|capsule|ml|mg|mcg|unit)s?\b",
            t,
            re.IGNORECASE,
        )
        if m2:
            num_str = m2.group(1).lower()
            if num_str in word_fraction_map:
                num_val = word_fraction_map[num_str]
            else:
                num_val = float(num_str)
            # Capture unit if present
            unit_match = re.search(
                r"\s*(tablet|cap|capsule|ml|mg|mcg|unit)s?\b",
                t[m2.end():m2.end()+10],
                re.IGNORECASE,
            )
            unit = unit_match.group(1) if unit_match else ""
            dosage = f"{_format_strength_num(num_val)} {unit}".strip()
            strength = dosage
            # Remove the matched dose from remainder
            remainder = t[:m2.start()] + t[m2.end():]
            remainder = remainder.strip()
        else:
            remainder = t

    # Extract route (PO, IM, IV, SUBQ, SL, PR, TOP, INH)
    route = None
    route_match = re.search(
        r"\b(PO|IM|IV|SUBQ|SL|PR|TOP|INH|orally|by mouth)\b", remainder, re.IGNORECASE
    )
    if route_match:
        route = route_match.group(1).upper()
        if route == "ORALLY":
            route = "PO"
        remainder = remainder.replace(route_match.group(0), "", 1).strip()

    # Extract frequency — PRN/as-needed takes priority over scheduled frequencies
    frequency = None
    is_prn = False
    # Check PRN first
    prn_match = re.search(r"\b(prn|as needed)\b", remainder, re.IGNORECASE)
    if prn_match:
        frequency = "as needed"
        is_prn = True
    else:
        freq_patterns = [
            (r"\b(daily|qd|every day)\b", "daily"),
            (r"\b(bid|twice daily|every 12 hours|q12h)\b", "twice daily"),
            (r"\b(tid|three times daily|every 8 hours|q8h)\b", "three times daily"),
            (r"\b(qid|four times daily|every 6 hours|q6h)\b", "four times daily"),
            (r"\b(qhs|at bedtime|nightly)\b", "at bedtime"),
            (r"\b(qam|every morning)\b", "every morning"),
            (r"\b(qpm|every evening)\b", "every evening"),
        ]
        for pattern, freq_name in freq_patterns:
            fm = re.search(pattern, remainder, re.IGNORECASE)
            if fm:
                frequency = freq_name
                break

    # Detect compound time phrases (e.g., "in the morning and at bedtime" -> BID)
    compound_time_patterns = [
        (r"morning\s*(?:and|&)\s*(?:at\s+)?bedtime", "twice daily", ["08:00", "21:00"]),
        (r"morning\s*(?:and|&)\s*evening", "twice daily", ["08:00", "20:00"]),
        (r"morning,\s*noon,\s*and\s*night", "three times daily", ["08:00", "14:00", "20:00"]),
        (r"morning,\s*afternoon,\s*and\s*evening", "three times daily", ["08:00", "14:00", "20:00"]),
        (r"breakfast\s*(?:and|&)\s*dinner", "twice daily", ["08:00", "18:00"]),
        (r"breakfast\s*(?:and|&)\s*lunch\s*(?:and|&)\s*dinner", "three times daily", ["08:00", "12:00", "18:00"]),
    ]
    if not frequency or frequency in ("every morning", "every evening", "at bedtime"):
        for pattern, freq_name, schedules in compound_time_patterns:
            cm = re.search(pattern, remainder, re.IGNORECASE)
            if cm:
                frequency = freq_name
                # Override schedules with compound schedule
                break

    # Detect "hold if ..." phrases -> prn_repeat_hold_rules
    prn_repeat_hold_rules = None
    hold_match = re.search(
        r"hold\s+if\s+(.+?)(?:\s*\.|$|\s*(?:and|,|\.))",
        remainder,
        re.IGNORECASE,
    )
    if hold_match:
        prn_repeat_hold_rules = hold_match.group(1).strip()

    # Determine part_type based on frequency
    part_type = "scheduled"
    if frequency and ("prn" in frequency.lower() or "as needed" in frequency.lower()):
        part_type = "prn"

    # Build schedules from frequency
    schedules = []
    if frequency:
        freq_lower = frequency.lower()
        if "daily" in freq_lower or "qd" in freq_lower or "every day" in freq_lower:
            schedules = ["08:00"]
        elif "twice" in freq_lower or "bid" in freq_lower or "q12h" in freq_lower:
            schedules = ["08:00", "20:00"]
        elif "three times" in freq_lower or "tid" in freq_lower or "q8h" in freq_lower:
            schedules = ["08:00", "14:00", "20:00"]
        elif "four times" in freq_lower or "qid" in freq_lower or "q6h" in freq_lower:
            schedules = ["06:00", "12:00", "18:00", "24:00"]
        elif "bedtime" in freq_lower or "qhs" in freq_lower:
            schedules = ["21:00"]
        elif "morning" in freq_lower or "qam" in freq_lower:
            schedules = ["08:00"]
        elif "evening" in freq_lower or "qpm" in freq_lower:
            schedules = ["18:00"]
        elif "as needed" in freq_lower or "prn" in freq_lower:
            schedules = ["PRN"]

    # Override schedules with compound time schedules if matched
    for pattern, freq_name, cschedules in compound_time_patterns:
        if re.search(pattern, remainder, re.IGNORECASE):
            schedules = cschedules
            break

    # Extract explicit 12-hour times (e.g., "9pm" -> "21:00", "8am" -> "08:00")
    time_patterns = re.findall(
        r"\b(\d{1,2})\s*(am|pm|a\.m\.|p\.m\.)\b", remainder, re.IGNORECASE
    )
    explicit_times = []
    for hour_str, am_pm in time_patterns:
        hour = int(hour_str)
        am_pm_lower = am_pm.lower().replace(".", "")
        if am_pm_lower == "pm" and hour != 12:
            hour += 12
        elif am_pm_lower == "am" and hour == 12:
            hour = 0
        explicit_times.append(f"{hour:02d}:00")

    # Detect yearly schedule (e.g., "once a year on July 28th", "annually on March 15")
    yearly_match = re.search(
        r"\b(?:once\s+a\s+year|annually|yearly)\s+(?:on\s+)?(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2})(?:st|nd|rd|th)?\b",
        remainder,
        re.IGNORECASE,
    )
    if yearly_match:
        month_names = {
            'january': 1, 'february': 2, 'march': 3, 'april': 4,
            'may': 5, 'june': 6, 'july': 7, 'august': 8,
            'september': 9, 'october': 10, 'november': 11, 'december': 12,
        }
        month = month_names[yearly_match.group(1).lower()]
        day = int(yearly_match.group(2))
        frequency = "yearly"
        schedules = [f"{month:02d}-{day:02d}"]
        yearly_date = f"{month:02d}-{day:02d}"
        part_type = "scheduled"
    elif explicit_times:
        schedules = explicit_times
    else:
        schedules = []

    # Detect weekly weekday schedules (e.g., "every Monday, Wed, Friday at 7am")
    weekly_match = re.search(
        r"\b(?:every\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)"
        r"(?:\s*,\s*|\s+and\s+|\s*,?\s*and\s+)?"
        r"(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)?"
        r"(?:\s*,\s*|\s+and\s+|\s*,?\s*and\s+)?"
        r"(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)?\b.*?"
        r"\b(\d{1,2})\s*(am|pm)\b",
        remainder,
        re.IGNORECASE,
    )
    if weekly_match:
        weekday_names = {
            'monday': 'Mon', 'tuesday': 'Tue', 'wednesday': 'Wed',
            'thursday': 'Thu', 'friday': 'Fri', 'saturday': 'Sat', 'sunday': 'Sun',
            'mon': 'Mon', 'tue': 'Tue', 'wed': 'Wed', 'thu': 'Thu',
            'fri': 'Fri', 'sat': 'Sat', 'sun': 'Sun',
        }
        days = []
        for i in range(1, 4):
            wd = weekly_match.group(i)
            if wd and wd.lower() in weekday_names:
                days.append(weekday_names[wd.lower()])
        hour = int(weekly_match.group(4))
        am_pm = weekly_match.group(5).lower()
        if am_pm == 'pm' and hour != 12:
            hour += 12
        elif am_pm == 'am' and hour == 12:
            hour = 0
        frequency = "weekly"
        schedules = [f"{hour:02d}:00"]
        part_type = "scheduled"
        # Store weekday info for schedule summary
        weekly_weekdays = days
    else:
        weekly_weekdays = []
        # Fallback: named weekday without an explicit am/pm time
        # (e.g. "every Sunday morning" / "every Monday"). Default to 08:00.
        wd_match = re.search(
            r"\b(?:every\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)\b",
            remainder,
            re.IGNORECASE,
        )
        if wd_match:
            wd_names = {
                'monday': 'Mon', 'tuesday': 'Tue', 'wednesday': 'Wed',
                'thursday': 'Thu', 'friday': 'Fri', 'saturday': 'Sat', 'sunday': 'Sun',
                'mon': 'Mon', 'tue': 'Tue', 'wed': 'Wed', 'thu': 'Thu',
                'fri': 'Fri', 'sat': 'Sat', 'sun': 'Sun',
            }
            day = wd_names[wd_match.group(1).lower()]
            weekly_weekdays = [day]
            frequency = "weekly"
            schedules = ["08:00"]
            part_type = "scheduled"

    # Sliding scale detection — pattern-based (works even without literal "sliding scale" phrase)
    sliding_scale = None
    sliding_scale_ranges = None

    # First try explicit "sliding scale" label
    ss_match = re.search(
        r"sliding\s*scale[:\\s]+(.+)", remainder, re.IGNORECASE
    )
    if ss_match:
        ss_text = ss_match.group(1)
        tiers = []
        range_list = []
        tier_parts = re.split(r"[;,]", ss_text)
        for part in tier_parts:
            part = part.strip()
            tier_match = re.match(
                r"(?:BG\s*)?(\d+)\s*[-–]\s*(\d+)\s*[:–]\s*(\d+(?:\.\d+)?)\s*(?:units?)?",
                part,
                re.IGNORECASE,
            )
            if tier_match:
                tiers.append({
                    "bg_low": int(tier_match.group(1)),
                    "bg_high": int(tier_match.group(2)),
                    "dose_units": float(tier_match.group(3)),
                })
                range_list.append({
                    "min_bg": int(tier_match.group(1)),
                    "max_bg": int(tier_match.group(2)),
                    "dose_units": float(tier_match.group(3)),
                    "action": "",
                })
        if tiers:
            sliding_scale = tiers
            sliding_scale_ranges = range_list

    # Pattern-based detection: BG ranges mapped to unit doses (even without "sliding scale" phrase)
    # Matches patterns like: "BG 151-200: 2 units", "201-250: 4 units", ">300: 8 units & call MD"
    if not sliding_scale_ranges:
        bg_range_pattern = re.finditer(
            r"(?:BG\s*)?(?:>\s*)?(\d+)\s*[-–]\s*(\d+)\s*[:–]\s*(\d+(?:\.\d+)?)\s*(?:units?)?",
            remainder,
            re.IGNORECASE,
        )
        gt_range_pattern = re.finditer(
            r">\s*(\d+)\s*[:–]\s*(\d+(?:\.\d+)?)\s*(?:units?)?",
            remainder,
            re.IGNORECASE,
        )
        tiers = []
        range_list = []
        seen = set()
        for m in list(bg_range_pattern) + list(gt_range_pattern):
            key = (m.group(1), m.group(2))
            if key in seen:
                continue
            seen.add(key)
            low = int(m.group(1))
            high = int(m.group(2))
            dose = float(m.group(3)) if m.lastindex >= 3 else None
            # For > patterns, group(2) is actually the dose
            if m.lastindex < 3:
                high = None
                dose = float(m.group(2))
            tiers.append({
                "bg_low": low,
                "bg_high": high,
                "dose_units": dose,
            })
            range_list.append({
                "min_bg": low,
                "max_bg": high,
                "dose_units": dose,
                "action": "",
            })
        if tiers:
            sliding_scale = tiers
            sliding_scale_ranges = range_list

    # Detect "call MD" / escalation actions and attach to the last range
    if sliding_scale_ranges:
        escalation_match = re.search(
            r"call\s+(?:MD|physician|doctor|provider)", remainder, re.IGNORECASE
        )
        if escalation_match and sliding_scale_ranges:
            sliding_scale_ranges[-1]["action"] = "call MD"

    # Detect timing phrases: AC & HS, before meals, at bedtime, etc.
    timing_parts = []
    ac_match = re.search(
        r"\bAC\s*[&]\s*HS\b|\bAC\s+and\s+HS\b|\bbefore meals\s*and\s*at\s+bedtime\b",
        remainder,
        re.IGNORECASE,
    )
    if ac_match:
        timing_parts.append("AC & HS")
    elif re.search(r"\bAC\b", remainder, re.IGNORECASE):
        timing_parts.append("AC (before meals)")
    if re.search(r"\bHS\b|\bat bedtime\b|\bqhs\b", remainder, re.IGNORECASE):
        if not any("HS" in t for t in timing_parts):
            timing_parts.append("HS (at bedtime)")

    # Build instructions / clinical Sig string
    instructions_parts = []
    if med:
        instructions_parts.append(med)
    if strength:
        instructions_parts.append(strength)
    if route:
        instructions_parts.append(route)
    if timing_parts:
        instructions_parts.append("; ".join(timing_parts))
    if sliding_scale_ranges:
        ss_desc = []
        for r in sliding_scale_ranges:
            if r.get("max_bg") is not None:
                ss_desc.append(f"BG {r['min_bg']}-{r['max_bg']}: {r['dose_units']} units")
            else:
                ss_desc.append(f">BG {r['min_bg']}: {r['dose_units']} units")
            if r.get("action"):
                ss_desc[-1] += f" & {r['action']}"
        instructions_parts.append("Sliding scale: " + "; ".join(ss_desc))
    if prn_repeat_hold_rules:
        instructions_parts.append(f"Hold if: {prn_repeat_hold_rules}")
    instructions = "; ".join(instructions_parts) if instructions_parts else None

    # Determine part_type based on frequency AND sliding scale presence
    part_type = "scheduled"
    if sliding_scale_ranges:
        part_type = "sliding_scale"
    elif is_prn:
        part_type = "prn"

    return {
        "medication": med,
        "strength": strength,
        "dosage": dosage,
        "route": route,
        "frequency": frequency,
        "part_type": part_type,
        "schedules": schedules,
        "weekly_weekdays": weekly_weekdays,
        "yearly_date": yearly_date,
        "sliding_scale": sliding_scale,
        "sliding_scale_ranges": sliding_scale_ranges,
        "instructions": instructions,
        "prn_repeat_hold_rules": prn_repeat_hold_rules,
    }


def _build_lyric_reply(
    mode: str,
    user_message: str,
    context: dict,
    parsed_order: Optional[ParsedOrder],
    intent: Optional[str],
) -> str:
    """Generate a conversational reply grounded in real database metrics."""
    parts: list[str] = []

    if mode == "clinical":
        census = context.get("live_census_counts", {}) or {}
        total = census.get("total_units", 0)
        occupied = census.get("occupied_units", 0)
        available = census.get("available_units", 0)
        staging = context.get("staging_queue_items", []) or []
        holds = context.get("clinical_holds", []) or []

        parts.append(
            f"Here's the clinical census for {context.get('facility_name', 'this facility')}:\n"
            f"- Total units: {total}\n"
            f"- Occupied: {occupied}\n"
            f"- Available: {available}\n"
            f"- Occupancy rate: {(occupied / total * 100) if total else 0:.1f}%\n"
        )

        if staging:
            parts.append(
                f"\nStaging queue items awaiting clinician sign-off: {len(staging)}\n"
                + "\n".join(
                    f"  - Item {s.get('id', '?')}: {s.get('intent_type', 'unknown')} "
                    f"(confidence: {s.get('confidence', 'N/A')})"
                    for s in staging[:5]
                )
            )

        if holds:
            parts.append(f"\nClinical holds/alerts: {len(holds)}")

        if intent and "sig" in intent.lower() or "medication" in user_message.lower():
            if parsed_order and parsed_order.requires_clinician_signoff:
                parts.append(
                    "\n\nMedication order parsed (requires clinician sign-off):\n"
                    f"  Medication: {parsed_order.medication or 'N/A'}\n"
                    f"  Strength: {parsed_order.strength or 'N/A'}\n"
                    f"  Dosage: {parsed_order.dosage or 'N/A'}\n"
                    f"  Route: {parsed_order.route or 'N/A'}\n"
                    f"  Frequency: {parsed_order.frequency or 'N/A'}\n"
                    f"  Schedules: {', '.join(parsed_order.schedules) if parsed_order.schedules else 'N/A'}\n"
                )
                if parsed_order.sliding_scale:
                    parts.append("  Sliding scale tiers:\n")
                    for tier in parsed_order.sliding_scale:
                        parts.append(
                            f"    BG {tier['bg_low']}-{tier['bg_high']}: "
                            f"{tier['dose_units']} units\n"
                        )
                parts.append("  ⚠ Requires clinician sign-off before administration.\n")

    else:  # residential
        occupancy = context.get("unit_occupancy", {}) or {}
        total = occupancy.get("total_units", 0)
        occupied = occupancy.get("occupied_units", 0)
        available = occupancy.get("available_units", 0)
        make_ready = context.get("make_ready_turn_counts", {}) or {}
        tickets = context.get("maintenance_tickets", []) or []

        parts.append(
            f"Here's the residential occupancy for {context.get('facility_name', 'this property')}:\n"
            f"- Total units: {total}\n"
            f"- Occupied: {occupied}\n"
            f"- Available: {available}\n"
            f"- Occupancy rate: {(occupied / total * 100) if total else 0:.1f}%\n"
        )

        if make_ready:
            parts.append(
                f"\nMake-ready turn status:\n"
                + "\n".join(
                    f"  - {k}: {v}" for k, v in make_ready.items()
                )
            )

        if tickets:
            parts.append(f"\nOpen maintenance tickets: {len(tickets)}")

    parts.append(
        "\n\nIs there anything specific you'd like me to help with regarding "
        "this property's census or operations?"
    )

    return "".join(parts)


def _build_suggested_followups(mode: str, intent: Optional[str]) -> list[str]:
    if mode == "clinical":
        return [
            "Show me staging queue items needing sign-off",
            "Parse a medication Sig for review",
            "Check clinical holds and alerts",
            "What is the current occupancy rate?",
        ]
    return [
        "Show me available units",
        "Check make-ready turn status",
        "List open maintenance tickets",
        "What is the current occupancy rate?",
    ]


# ---------------------------------------------------------------------------
# Provider-Agnostic LLM Client for Lyric
# ---------------------------------------------------------------------------

class LyricLLMClient:
    """Provider-agnostic LLM client for Lyric. Supports local, anthropic, google, openai, nvidia-nim.

    Resolution order for provider/model/base_url/api_key:
      1) Per-instance org settings (passed at construction from org DB row)
      2) .env settings (LYRIC_PROVIDER / LYRIC_MODEL / NVIDIA_NIM_* / provider API keys)
      3) local regex fallback (no provider)
    """

    def __init__(
        self,
        org_provider: Optional[str] = None,
        org_model: Optional[str] = None,
        org_base_url: Optional[str] = None,
        org_api_key: Optional[str] = None,
        org_reasoning_effort: Optional[str] = None,
    ):
        # Org DB settings take precedence
        self.org_provider = org_provider or settings.LYRIC_PROVIDER or "local"
        self.org_model = org_model or settings.LYRIC_MODEL
        self.org_base_url = org_base_url or settings.NVIDIA_NIM_BASE_URL
        self.org_api_key = org_api_key
        self.org_reasoning_effort = org_reasoning_effort or getattr(settings, "LYRIC_REASONING_EFFORT", "medium") or "medium"

    @property
    def provider(self) -> str:
        return self.org_provider

    @property
    def model(self) -> Optional[str]:
        return self.org_model

    @property
    def base_url(self) -> Optional[str]:
        return self.org_base_url

    @property
    def api_key(self) -> Optional[str]:
        return self.org_api_key

    @property
    def reasoning_effort(self) -> str:
        return self.org_reasoning_effort

    async def complete(
        self,
        messages: list[dict[str, str]],
        temperature: float = 0.1,
        max_tokens: int = 1000,
        disable_thinking: bool = False,
    ) -> str:
        """Complete a chat message using the configured provider."""
        if self.provider == "anthropic":
            return await self._complete_anthropic(messages, temperature, max_tokens)
        if self.provider == "google":
            return await self._complete_google(messages, temperature, max_tokens)
        if self.provider == "openai":
            return await self._complete_openai(messages, temperature, max_tokens)
        if self.provider == "nvidia-nim":
            return await self._complete_nvidia_nim(messages, temperature, max_tokens, disable_thinking=disable_thinking)
        # local: regex-based fallback (no LLM call)
        return ""

    async def _complete_anthropic(
        self, messages: list[dict[str, str]], temperature: float, max_tokens: int
    ) -> str:
        if not self.api_key:
            raise HTTPException(
                status_code=503, detail="Anthropic API key not configured"
            )
        url = "https://api.anthropic.com/v1/messages"
        system = ""
        user_msgs = []
        for m in messages:
            if m["role"] == "system":
                system = m["content"]
            else:
                user_msgs.append(m)
        payload = {
            "model": self.model or "claude-3-haiku-20240307",
            "max_tokens": max_tokens,
            "temperature": temperature,
            "system": system,
            "messages": user_msgs,
        }
        # Claude 3.7+ supports thinking mode
        if self.reasoning_effort == "high":
            payload["thinking"] = {"type": "enabled", "budget_tokens": 1024}
        elif self.reasoning_effort == "low":
            payload["thinking"] = {"type": "disabled"}
        async with httpx.AsyncClient(timeout=httpx.Timeout(65.0, connect=10.0)) as client:
            resp = await client.post(
                url,
                json=payload,
                headers={
                    "x-api-key": self.api_key,
                    "anthropic-version": "2023-06-01",
                    "content-type": "application/json",
                },
            )
            if resp.status_code != 200:
                raise HTTPException(
                    status_code=502, detail=f"Anthropic error: HTTP {resp.status_code}"
                )
            data = resp.json()
            return "".join(
                b.get("text", "")
                for b in data.get("content", [])
                if b.get("type") == "text"
            )

    async def _complete_google(
        self, messages: list[dict[str, str]], temperature: float, max_tokens: int
    ) -> str:
        if not self.api_key:
            raise HTTPException(
                status_code=503, detail="Google API key not configured"
            )
        model = self.model or "gemini-flash-latest"
        # Redact the full model name in logs (show first/last few chars only)
        model_log = model[:4] + "…" + model[-4:] if len(model) > 8 else "***"

        # Try v1beta first, fall back to v1 on 404 (some newer models are v1-only)
        api_versions = ["v1beta", "v1"]
        last_err = None

        for api_version in api_versions:
            url = f"https://generativelanguage.googleapis.com/{api_version}/models/{model}:generateContent"
            logger.debug(
                "[LYRIC GOOGLE] url=https://generativelanguage.googleapis.com/%s/models/%s:generateContent (redacted)",
                api_version,
                model_log,
            )
            contents = []
            for m in messages:
                role = "user" if m["role"] != "model" else "model"
                contents.append({"role": role, "parts": [{"text": m["content"]}]})
            payload = {
                "contents": contents,
                "generationConfig": {
                    "temperature": temperature,
                    "maxOutputTokens": max_tokens,
                },
            }
            # Gemini 2.5+ supports thinking budget
            effort_map = {"low": 0, "medium": 512, "high": 2048}
            payload["generationConfig"]["thinkingConfig"] = {
                "thinkingBudget": effort_map.get(self.reasoning_effort, 512)
            }
            # Retry up to 2 times on 429 / 503 / timeout with exponential backoff
            for attempt in range(3):
                try:
                    async with httpx.AsyncClient(timeout=httpx.Timeout(65.0, connect=10.0)) as client:
                        resp = await client.post(
                            url,
                            json=payload,
                            params={"key": self.api_key},
                        )
                        if resp.status_code == 200:
                            data = resp.json()
                            return data.get("candidates", [{}])[0].get("content", {}).get(
                                "parts", [{}]
                            )[0].get(
                                "text", ""
                            )
                        if resp.status_code == 404:
                            # Try next API version
                            last_err = f"Google API returned HTTP 404 (model '{model}' not found at {api_version})"
                            break
                        if resp.status_code in (429, 503):
                            last_err = f"Google API returned HTTP {resp.status_code} (temporary outage / rate limit)"
                            if attempt < 2:
                                import asyncio

                                await asyncio.sleep(1.5 * (2 ** attempt))
                                continue
                            raise HTTPException(
                                status_code=502, detail=last_err
                            )
                        raise HTTPException(
                            status_code=502, detail=f"Google error: HTTP {resp.status_code}"
                        )
                except httpx.TimeoutException:
                    last_err = "Google API request timed out"
                    if attempt < 2:
                        import asyncio

                        await asyncio.sleep(1.5 * (2 ** attempt))
                        continue
                    raise HTTPException(status_code=504, detail=last_err)
                except HTTPException:
                    raise
        if last_err:
            raise HTTPException(status_code=502, detail=last_err)
        raise HTTPException(status_code=502, detail="Google error: unknown")

    async def _complete_openai(
        self, messages: list[dict[str, str]], temperature: float, max_tokens: int
    ) -> str:
        if not self.api_key:
            raise HTTPException(
                status_code=503, detail="OpenAI API key not configured"
            )
        url = (
            self.base_url.rstrip("/") + "/v1/chat/completions"
            if self.base_url
            else "https://api.openai.com/v1/chat/completions"
        )
        payload = {
            "model": self.model or "gpt-4o-mini",
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        # OpenAI o-series models support reasoning_effort
        if self.reasoning_effort in ("low", "medium", "high"):
            payload["reasoning_effort"] = self.reasoning_effort
        for attempt in range(3):
            try:
                async with httpx.AsyncClient(timeout=httpx.Timeout(65.0, connect=10.0)) as client:
                    resp = await client.post(
                        url,
                        json=payload,
                        headers={
                            "Authorization": f"Bearer {self.api_key}",
                            "content-type": "application/json",
                        },
                    )
                    if resp.status_code in (429, 503) and attempt < 2:
                        import asyncio

                        await asyncio.sleep(1.5 * (2 ** attempt))
                        continue
                    if resp.status_code != 200:
                        raise HTTPException(
                            status_code=502, detail=f"OpenAI error: HTTP {resp.status_code}"
                        )
                    data = resp.json()
                    return data.get("choices", [{}])[0].get("message", {}).get("content", "")
            except httpx.TimeoutException:
                if attempt < 2:
                    import asyncio

                    await asyncio.sleep(1.5 * (2 ** attempt))
                    continue
                raise HTTPException(status_code=504, detail="OpenAI API request timed out")

    async def _complete_nvidia_nim(
        self, messages: list[dict[str, str]], temperature: float, max_tokens: int,
        disable_thinking: bool = False,
    ) -> str:
        if not self.api_key:
            raise HTTPException(
                status_code=503,
                detail="NVIDIA NIM API key not configured",
            )
        clean_base = (self.base_url or "https://integrate.api.nvidia.com/v1").strip().rstrip("/")
        url = f"{clean_base}/chat/completions" if clean_base.endswith("/v1") else f"{clean_base}/v1/chat/completions"
        payload = {
            "model": self.model or "nvidia/nemotron-3.5-lightning-30b-a3b",
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        # NVIDIA NIM supports reasoning_effort as an extra body field
        if self.reasoning_effort in ("low", "medium", "high"):
            payload["reasoning_effort"] = self.reasoning_effort
        # For structured-extraction (parse-order) on reasoning-capable NIM models,
        # disable thinking so the model emits raw JSON instead of a <think> block.
        use_chat_template_kwargs = disable_thinking
        chat_template_kwargs_payload = None
        if use_chat_template_kwargs:
            chat_template_kwargs_payload = {"chat_template_kwargs": {"enable_thinking": False}}

        for attempt in range(3):
            try:
                # Build a fresh payload each attempt so we can strip chat_template_kwargs on retry.
                attempt_payload = dict(payload)
                if chat_template_kwargs_payload is not None:
                    attempt_payload.update(chat_template_kwargs_payload)
                async with httpx.AsyncClient(timeout=httpx.Timeout(65.0, connect=10.0)) as client:
                    resp = await client.post(
                        url,
                        json=attempt_payload,
                        headers={
                            "Authorization": f"Bearer {self.api_key}",
                            "content-type": "application/json",
                        },
                    )
                    # If NIM rejects chat_template_kwargs for this model, retry once without it.
                    if resp.status_code in (400, 422) and chat_template_kwargs_payload is not None and attempt < 2:
                        try:
                            err_detail = resp.json().get("message", "") or ""
                        except Exception:
                            err_detail = ""
                        if "chat_template_kwargs" in err_detail or "enable_thinking" in err_detail:
                            logger.warning(
                                "NIM rejected chat_template_kwargs (HTTP %s): %s — retrying without thinking control",
                                resp.status_code,
                                err_detail,
                            )
                            chat_template_kwargs_payload = None
                            continue
                    if resp.status_code in (429, 503) and attempt < 2:
                        import asyncio

                        await asyncio.sleep(1.5 * (2 ** attempt))
                        continue
                    if resp.status_code != 200:
                        raise HTTPException(
                            status_code=502, detail=f"NVIDIA NIM error: HTTP {resp.status_code}"
                        )
                    data = resp.json()
                    choice = data.get("choices", [{}])[0]
                    message = choice.get("message", {}) or {}
                    # Coerce content safely: never return None when JSON content is null.
                    content = message.get("content") or ""
                    content = content.strip()
                    # If content is empty but reasoning_content was emitted, the model spent its
                    # budget reasoning and never produced JSON — surface a diagnostic.
                    reasoning_content = message.get("reasoning_content") or ""
                    if not content and reasoning_content:
                        logger.warning(
                            "NIM returned empty content with non-empty reasoning_content; model likely exhausted token budget before emitting JSON"
                        )
                    # Strip <think>...</think> blocks (and any unclosed <think>... prefix)
                    # before returning or parsing JSON downstream.
                    content = self._strip_think_blocks(content)
                    return content
            except httpx.TimeoutException:
                if attempt < 2:
                    import asyncio

                    await asyncio.sleep(1.5 * (2 ** attempt))
                    continue
                raise HTTPException(status_code=504, detail="NVIDIA NIM API request timed out")

    @staticmethod
    def _strip_think_blocks(text: str) -> str:
        """Strip think tags (```...```) from LLM output.

        Removes only the ``` fenced-code block markers (and optional language
        hint), preserving the JSON/content between them.
        """
        if not text:
            return text
        import re as _re

        # Remove opening ``` marker (optionally with a language hint like ```json)
        text = _re.sub(r"^```[a-zA-Z]*\s*$", "", text, flags=_re.MULTILINE)
        # Remove closing ``` marker
        text = _re.sub(r"^```\s*$", "", text, flags=_re.MULTILINE)
        # Remove any unclosed ``` prefix (everything from ``` to end of string)
        text = _re.sub(r"```\s*$", "", text, flags=_re.DOTALL)
        return text.strip()


# ---------------------------------------------------------------------------
# Structured Order Extraction Schemas
# ---------------------------------------------------------------------------


class ParseOrderRequest(BaseModel):
    instruction: str = Field(..., description="Plain-text medication order instruction")
    use_llm: bool = Field(
        True, description="Use LLM provider for extraction when available"
    )
    screen_context: Optional[str] = Field(
        None, description="JSON snapshot of current UI state (route, form values, etc.)"
    )
    start_date: Optional[str] = Field(
        None,
        description="Anchor date (ISO YYYY-MM-DD) used to compute sequential "
        "taper/step start & end dates; defaults to today",
    )


class ParsedOrderPartOut(BaseModel):
    part_number: int
    part_type: str  # 'scheduled', 'prn', 'titration', 'sliding_scale'
    part_label: str
    medication: Optional[str] = None
    strength: Optional[str] = None
    dosage: Optional[str] = None
    route: Optional[str] = None
    frequency: Optional[str] = None
    schedules: list[str] = []
    weekly_weekdays: Optional[list[str]] = None
    prn_max_doses_per_day: Optional[int] = None
    prn_min_interval_minutes: Optional[int] = None
    prn_repeat_hold_rules: Optional[str] = None
    max_24h_dose_amount: Optional[float] = None
    max_24h_dose_unit: Optional[str] = None
    hold_rules: Optional[list[dict]] = None
    sliding_scale: Optional[list[dict]] = None
    part_instructions: Optional[str] = None
    start_date: Optional[str] = None
    end_date: Optional[str] = None

    @field_validator(
        "schedules",
        "weekly_weekdays",
        "hold_rules",
        "sliding_scale",
        mode="before",
    )
    @classmethod
    def _coerce_nullable_part_lists(cls, v: Any) -> Any:
        """Coerce explicit JSON null / blank on part-level list fields."""
        return _coerce_nullable_list(v)

    @field_validator(
        "max_24h_dose_amount",
        "prn_max_doses_per_day",
        "prn_min_interval_minutes",
        mode="before",
    )
    @classmethod
    def _coerce_part_numbers(cls, v: Any) -> Any:
        """Coerce NIM numeric strings (e.g. \"10 mg\") into numbers."""
        return _coerce_optional_number(v)


class ParseOrderResponse(BaseModel):
    medication: Optional[str] = None
    strength: Optional[str] = None
    dosage: Optional[str] = None
    route: Optional[str] = None
    frequency: Optional[str] = None
    schedules: list[str] = []
    weekly_weekdays: Optional[list[str]] = None
    yearly_date: Optional[str] = None
    sliding_scale: Optional[list[dict]] = None
    sliding_scale_ranges: Optional[list[dict]] = None
    parts: list[ParsedOrderPartOut] = []
    prn_repeat_hold_rules: Optional[str] = None
    requires_clinician_signoff: bool = False
    provider_used: str = "local"
    raw_response: Optional[str] = None
    hitl_confidence_threshold: Optional[float] = None

    @field_validator(
        "schedules",
        "weekly_weekdays",
        "sliding_scale",
        "sliding_scale_ranges",
        "parts",
        mode="before",
    )
    @classmethod
    def _coerce_nullable_response_lists(cls, v: Any) -> Any:
        """Coerce explicit JSON null / blank on response-level list fields."""
        return _coerce_nullable_list(v)
    fallback_reason: Optional[str] = None
    instructions: Optional[str] = None
    multi_medication: bool = False
    vitals_hold_rules: Optional[list[dict]] = None
    hold_match: str = "any"
    require_vitals: Optional[list[dict]] = None


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------


@router.get("/context", response_model=LyricContextRead, status_code=status.HTTP_200_OK)
async def lyric_context(
    facility_id: Optional[UUID] = Query(None, description="Facility to inspect"),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Return mode-aware context (clinical vs residential) for the active property."""
    target_facility = facility_id or ctx.facility_id

    # Fetch facility
    fac_result = await db.execute(
        select(Facility).where(Facility.id == target_facility)
    )
    facility = fac_result.scalar_one_or_none()
    if not facility:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Facility not found",
        )

    clinical_enabled = bool(facility.clinical_enabled)
    mode = "clinical" if clinical_enabled else "residential"

    # Bed occupancy counts
    bed_stats = await db.execute(
        select(
            func.count(Bed.id).label("total"),
            func.count(Bed.id).filter(Bed.status == "occupied").label("occupied"),
            func.count(Bed.id).filter(Bed.status == "available").label("available"),
            func.count(Bed.id).filter(Bed.status == "maintenance").label("maintenance"),
            func.count(Bed.id).filter(Bed.status == "isolation").label("isolation"),
            func.count(Bed.id).filter(Bed.turn_status == "cleaning").label("cleaning"),
            func.count(Bed.id).filter(Bed.turn_status == "maintenance_turn").label("maintenance_turn"),
            func.count(Bed.id).filter(Bed.turn_status == "inspection_pending").label("inspection_pending"),
            func.count(Bed.id).filter(Bed.turn_status == "ready").label("ready"),
        ).where(Bed.facility_id == target_facility)
    )
    b = bed_stats.one()

    # Resident counts
    resident_stats = await db.execute(
        select(
            func.count(CensusResident.id).filter(CensusResident.status == "active").label("active"),
            func.count(CensusResident.id).filter(CensusResident.status == "loa").label("loa"),
        ).where(CensusResident.facility_id == target_facility)
    )
    r = resident_stats.one()

    live_census = {
        "total_units": b.total or 0,
        "occupied_units": b.occupied or 0,
        "available_units": b.available or 0,
        "maintenance_units": b.maintenance or 0,
        "isolation_units": b.isolation or 0,
        "occupied_residents": r.active or 0,
        "loa_residents": r.loa or 0,
        "occupancy_pct": round((b.occupied or 0) / (b.total or 1) * 100, 2),
    }

    make_ready = {
        "ready": b.ready or 0,
        "cleaning": b.cleaning or 0,
        "maintenance_turn": b.maintenance_turn or 0,
        "inspection_pending": b.inspection_pending or 0,
    }

    staging_items: list[dict] = []
    clinical_holds: list[dict] = []
    maintenance_tickets: list[dict] = []

    if clinical_enabled:
        # Query staging_queue for pending clinical review items
        sq_result = await db.execute(
            text("""
                SELECT id, intent_type, source_channel, confidence, status,
                       created_at, clinician_role
                FROM core_ai.staging_queue
                WHERE status = 'pending_clinical_review'
                  AND (source_facility_id = :fid OR :fid IS NULL)
                ORDER BY created_at DESC
                LIMIT 10
            """),
            {"fid": target_facility},
        )
        for row in sq_result.all():
            staging_items.append({
                "id": str(row[0]),
                "intent_type": row[1],
                "source_channel": row[2],
                "confidence": float(row[3]) if row[3] else None,
                "status": row[4],
                "created_at": row[5].isoformat() if row[5] else None,
                "clinician_role": row[6],
            })

        # Clinical holds from staging queue with holds/review flags
        ch_result = await db.execute(
            text("""
                SELECT id, intent_type, payload, created_at
                FROM core_ai.staging_queue
                WHERE (payload->>'clinical_hold')::boolean IS TRUE
                   OR (payload->>'hold')::boolean IS TRUE
                  AND (source_facility_id = :fid OR :fid IS NULL)
                ORDER BY created_at DESC
                LIMIT 5
            """),
            {"fid": target_facility},
        )
        for row in ch_result.all():
            clinical_holds.append({
                "id": str(row[0]),
                "intent_type": row[1],
                "payload": row[2],
                "created_at": row[3].isoformat() if row[3] else None,
            })
    else:
        # Residential mode: maintenance tickets from staging_queue (non-clinical)
        mt_result = await db.execute(
            text("""
                SELECT id, intent_type, payload, confidence, created_at
                FROM core_ai.staging_queue
                WHERE intent_type ILIKE '%maintenance%'
                   OR intent_type ILIKE '%ticket%'
                   OR intent_type ILIKE '%service%'
                  AND (source_facility_id = :fid OR :fid IS NULL)
                ORDER BY created_at DESC
                LIMIT 10
            """),
            {"fid": target_facility},
        )
        for row in mt_result.all():
            maintenance_tickets.append({
                "id": str(row[0]),
                "intent_type": row[1],
                "payload": row[2],
                "confidence": float(row[3]) if row[3] else None,
                "created_at": row[4].isoformat() if row[4] else None,
            })

    ai_state = await _resolve_lyric_ai_state(db, ctx, target_facility)
    return LyricContextRead(
        mode=mode,
        facility_id=target_facility,
        facility_name=facility.name,
        clinical_enabled=clinical_enabled,
        live_census_counts=live_census,
        staging_queue_items=staging_items if clinical_enabled else None,
        clinical_holds=clinical_holds if clinical_enabled else None,
        unit_occupancy=live_census if not clinical_enabled else None,
        make_ready_turn_counts=make_ready if not clinical_enabled else None,
        maintenance_tickets=maintenance_tickets if not clinical_enabled else None,
        ai_enabled=bool(ai_state["enabled"]),
        offline_mode=bool(ai_state["offline"]),
        ai_provider=str(ai_state["provider"]),
        ai_model=ai_state["model"] or None,
    )


def _extract_json_from_text(text: Optional[str]) -> Optional[dict[str, Any]]:
    """Try to extract a JSON object from LLM response text.

    Strips think tags (```...```) before searching for a JSON object, since
    reasoning-capable NIM models may wrap JSON inside a think block.
    """
    if not text:
        return None
    text = LyricLLMClient._strip_think_blocks(text)
    if not text:
        return None
    # Try to find a JSON block
    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end != -1 and end > start:
        try:
            return json.loads(text[start:end + 1])
        except Exception:
            pass
    return None


def _normalize_taper_dates(parts: list[dict], anchor: date) -> list[dict]:
    """Compute real ISO start/end dates for sequential titration/taper steps.

    Step 1 starts at `anchor`; each subsequent step starts the day after the
    previous step ends; end_date = start + (N - 1) days where N is the duration
    parsed from the step's part_instructions ("x N days" or "for N days").
    Non-titration parts are left unchanged. Replaces placeholder/relative end
    dates (e.g. "+3 days") with real calendar dates so finite tapers cannot run
    indefinitely.
    """
    if not parts:
        return parts
    cursor = anchor
    for p in parts:
        if (p.get("part_type") or "").lower() != "titration":
            continue
        instructions = p.get("part_instructions") or ""
        m = re.search(r"\b(?:x|for)\s*(\d+)\s*days?\b", instructions, re.IGNORECASE)
        n = int(m.group(1)) if m else 1
        start_raw = p.get("start_date") or ""
        try:
            start_d = date.fromisoformat(str(start_raw)) if start_raw else None
        except (ValueError, TypeError):
            start_d = None
        if not start_d:
            start_d = cursor
        end_d = start_d + timedelta(days=n - 1)
        p["start_date"] = start_d.isoformat()
        p["end_date"] = end_d.isoformat()
        cursor = end_d + timedelta(days=1)
    return parts


async def _parse_order_with_llm(
    instruction: str,
    org_provider: Optional[str] = None,
    org_model: Optional[str] = None,
    org_base_url: Optional[str] = None,
    org_api_key: Optional[str] = None,
    org_reasoning_effort: Optional[str] = None,
    screen_context: Optional[str] = None,
    start_date: Optional[str] = None,
) -> ParseOrderResponse:
    """Use the configured LLM provider to extract structured order fields."""
    client = LyricLLMClient(
        org_provider=org_provider,
        org_model=org_model,
        org_base_url=org_base_url,
        org_api_key=org_api_key,
        org_reasoning_effort=org_reasoning_effort,
    )
    system_prompt = """You are a clinical medication order parsing assistant. Extract structured fields from a plain-text medication order instruction.

SYMPHONY NAVIGATION MANIFEST (real routes only — never invent paths not listed here):
- Dashboard: property/hub overview with census, holds, and billing cards
- Lyric drawer (this chat): AI assistant for clinical & ops questions; includes a "Custom Reports" tab for ad-hoc resident/medication/billing reports
- eMAR / Med Pass: medication administration records and pass workflow
- Receive Meds: incoming pharmacy order queue (match/link residents, review & approve)
- Residents / Census: resident roster, rooms, vitals, care levels
- Admin: settings, AI models, users, roles, regulatory log
- Custom Reports: inside the Lyric drawer, export resident/medication/billing data as CSV, XLSX, DOCX, FHIR, or PDF

HARD RULE: Never invent menu paths, reports, or features not listed in the manifest above or in screen_context. If a capability isn't built yet, say so clearly.

CURRENT SCREEN CONTEXT (live UI snapshot):
{screen_context}

Use the screen context above to understand the current form state, active medications, and any values already filled in. Reference this context when resolving ambiguous medication names, routes, or dosages.

Return ONLY a JSON object with these fields:
- medication: drug name (string)
- strength: drug strength (string) — keep as "N mg" (e.g. "500 mg", never "500.0 mg")
- dosage: dose amount (string) — preserve ranges like "1–2 tablets (500–1000 mg)"
- route: administration route (PO, IM, IV, SUBQ, SL, PR, TOP, INH)
- frequency: how often (daily, twice daily, once weekly, every 6 hours, etc.)
- schedules: array of time strings (e.g., ["08:00", "20:00"])
- weekly_weekdays: array of weekday short names ["Mon".."Sun"] when a weekday is named (e.g. "every Monday" -> ["Mon"], "every Sunday" -> ["Sun"]); null if not a weekday schedule
- yearly_date: "MM-DD" for annual schedules
- sliding_scale: array of {bg_low, bg_high, dose_units} for insulin sliding scale
- sliding_scale_ranges: array of {min_bg, max_bg, dose_units, action} for sliding scale ranges
- parts: array of order parts, each with: part_number, part_type (scheduled/prn/titration/sliding_scale), part_label, medication, strength, dosage, route, frequency, schedules, weekly_weekdays, prn_max_doses_per_day, prn_min_interval_minutes, prn_repeat_hold_rules, max_24h_dose_amount, max_24h_dose_unit, hold_rules, sliding_scale, part_instructions, start_date, end_date
- instructions: complete administration sig string (drug, strength, route, timing, sliding-scale/escalation guidance). KEEP safety text verbatim — never drop words like "active", "infection", "then stop".
- requires_clinician_signoff: boolean
- multi_medication: boolean — true when more than one distinct drug appears in a single sig (e.g. Methotrexate + Folic acid). When true, create one part per medication (do NOT nest a second drug under the first as "Schedule 2").
- vitals_hold_rules: array of {metric, operator, threshold} for "hold if ..." clinical rules (e.g. [{"metric":"sbp","operator":"<","threshold":100},{"metric":"hr","operator":"<","threshold":60}]); null if none
- hold_match: "any" or "all" — whether ANY hold rule violation triggers a hold (default "any")
- require_vitals: array of {metric, indication} for PRN doses that require a vital-sign reading before administration (e.g. [{"metric":"temp","indication":"fever > 100.4°F"},{"metric":"pain","indication":"mild pain"}]); null if none. Distinct from vitals_hold_rules (hold thresholds like SBP < 100).

For sequential tapers ("x N days, then ... then stop"): compute real ISO start_date/end_date per step using the anchor start date (today if not provided). Step 1 starts at the anchor; each subsequent step starts the day after the previous step ends; end_date = start + (N-1) days. part_type = "titration".

Example input: "Lisinopril 10 mg PO daily"
Example output: {"medication":"Lisinopril","strength":"10mg","dosage":"10 mg","route":"PO","frequency":"daily","schedules":["08:00"],"parts":[{"part_number":1,"part_type":"scheduled","part_label":"Schedule 1 · Routine","medication":"Lisinopril","strength":"10mg","dosage":"10 mg","route":"PO","frequency":"daily","schedules":["08:00"]}],"requires_clinician_signoff":false}"""

    screen_context_text = screen_context or "No screen context available."
    full_system_prompt = system_prompt.replace("{screen_context}", screen_context_text)

    anchor_date = start_date or datetime.now(timezone.utc).date().isoformat()
    user_prompt = (
        "Parse this medication order: {instruction}\n"
        "Anchor start date for any sequential/taper steps: {anchor_date} (YYYY-MM-DD). "
        "Compute real ISO start_date/end_date per step for tapers."
    ).format(instruction=instruction, anchor_date=anchor_date)

    try:
        raw = await client.complete(
            messages=[
                {"role": "system", "content": full_system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            temperature=0.1,
            max_tokens=4096,
            disable_thinking=(org_provider == "nvidia-nim"),
        )
    except HTTPException as e:
        # LLM provider error (502/504) → graceful local fallback instead of red error banner.
        logger.warning(
            "Lyric parse-order LLM provider error (HTTP %s): %s — falling back to regex",
            e.status_code,
            e.detail,
        )
        if e.status_code in (502, 504):
            parsed = _parse_medication_sig(instruction)
            if parsed:
                return ParseOrderResponse(
                    medication=parsed.medication,
                    strength=parsed.strength,
                    dosage=parsed.dosage,
                    route=parsed.route,
                    frequency=parsed.frequency,
                    schedules=parsed.schedules,
                    weekly_weekdays=getattr(parsed, 'weekly_weekdays', None),
                    yearly_date=getattr(parsed, 'yearly_date', None),
                    sliding_scale=getattr(parsed, 'sliding_scale', None),
                    sliding_scale_ranges=getattr(parsed, 'sliding_scale_ranges', None),
                    instructions=_strip_prompt_wrapper(getattr(parsed, "instructions", None)),
                    prn_repeat_hold_rules=parsed.prn_repeat_hold_rules,
                    parts=[
                        ParsedOrderPartOut(
                            part_number=p.get("part_number", i + 1),
                            part_type=p.get("part_type", "scheduled"),
                            part_label=p.get("part_label", f"Schedule {i + 1}"),
                            medication=p.get("medication"),
                            strength=p.get("strength"),
                            dosage=p.get("dosage"),
                            route=p.get("route"),
                            frequency=p.get("frequency"),
                            schedules=p.get("schedules") or [],
                            sliding_scale=p.get("sliding_scale"),
                            part_instructions=p.get("part_instructions"),
                            start_date=p.get("start_date"),
                            end_date=p.get("end_date"),
                        )
                        for i, p in enumerate(parsed.parts or [])
                    ],
                    requires_clinician_signoff=parsed.requires_clinician_signoff,
                    provider_used="local_fallback",
                    raw_response=None,
                    fallback_reason=e.detail or "Google API unavailable",
                )
            return ParseOrderResponse(
                provider_used="local_fallback",
                raw_response=str(e.detail),
                sliding_scale_ranges=None,
                instructions=None,
                fallback_reason=e.detail or "Google API unavailable",
            )
        raise
    except Exception as e:
        # LLM failed, fall back to local regex parsing — log the exact cause so it's visible.
        logger.warning(
            "Lyric parse-order LLM exception (%s): %s — falling back to regex",
            type(e).__name__,
            str(e),
        )
        parsed = _parse_medication_sig(instruction)
        if parsed:
            return ParseOrderResponse(
                medication=parsed.medication,
                strength=parsed.strength,
                dosage=parsed.dosage,
                route=parsed.route,
                frequency=parsed.frequency,
                schedules=parsed.schedules,
                weekly_weekdays=getattr(parsed, 'weekly_weekdays', None),
                yearly_date=getattr(parsed, 'yearly_date', None),
                sliding_scale=getattr(parsed, 'sliding_scale', None),
                sliding_scale_ranges=getattr(parsed, 'sliding_scale_ranges', None),
                instructions=_strip_prompt_wrapper(getattr(parsed, "instructions", None)),
                prn_repeat_hold_rules=parsed.prn_repeat_hold_rules,
                parts=[
                    ParsedOrderPartOut(
                        part_number=p.get("part_number", i + 1),
                        part_type=p.get("part_type", "scheduled"),
                        part_label=p.get("part_label", f"Schedule {i + 1}"),
                        medication=p.get("medication"),
                        strength=p.get("strength"),
                        dosage=p.get("dosage"),
                        route=p.get("route"),
                        frequency=p.get("frequency"),
                        schedules=p.get("schedules") or [],
                        sliding_scale=p.get("sliding_scale"),
                        part_instructions=p.get("part_instructions"),
                        start_date=p.get("start_date"),
                        end_date=p.get("end_date"),
                    )
                    for i, p in enumerate(parsed.parts or [])
                ],
                requires_clinician_signoff=parsed.requires_clinician_signoff,
                provider_used="local",
                raw_response=None,
                fallback_reason=f"LLM unavailable ({type(e).__name__}) — regex fallback used",
            )
        return ParseOrderResponse(
            provider_used="local",
            raw_response=str(e),
            sliding_scale_ranges=None,
            instructions=None,
            fallback_reason=f"LLM unavailable ({type(e).__name__}) — regex fallback used",
        )

    extracted = _extract_json_from_text(raw)
    if extracted:
        # Normalize taper/sequential step dates deterministically (replaces "+3 days"
        # placeholders and blank end dates with real calendar dates).
        anchor = (
            date.fromisoformat(start_date)
            if start_date
            else datetime.now(timezone.utc).date()
        )
        parts = extracted.get("parts") or []
        if parts:
            extracted["parts"] = _normalize_taper_dates(parts, anchor)
    if not extracted:
        # Fall back to local regex
        parsed = _parse_medication_sig(instruction)
        if parsed:
            return ParseOrderResponse(
                medication=parsed.medication,
                strength=parsed.strength,
                dosage=parsed.dosage,
                route=parsed.route,
                frequency=parsed.frequency,
                schedules=parsed.schedules,
                weekly_weekdays=getattr(parsed, 'weekly_weekdays', None),
                yearly_date=getattr(parsed, 'yearly_date', None),
                sliding_scale=getattr(parsed, 'sliding_scale', None),
                sliding_scale_ranges=getattr(parsed, 'sliding_scale_ranges', None),
                instructions=_strip_prompt_wrapper(getattr(parsed, "instructions", None)),
                parts=[
                    ParsedOrderPartOut(
                        part_number=p.get("part_number", i + 1),
                        part_type=p.get("part_type", "scheduled"),
                        part_label=p.get("part_label", f"Schedule {i + 1}"),
                        medication=p.get("medication"),
                        strength=p.get("strength"),
                        dosage=p.get("dosage"),
                        route=p.get("route"),
                        frequency=p.get("frequency"),
                        schedules=p.get("schedules") or [],
                        weekly_weekdays=getattr(parsed, 'weekly_weekdays', None),
                        prn_max_doses_per_day=p.get("prn_max_doses_per_day"),
                        prn_min_interval_minutes=p.get("prn_min_interval_minutes"),
                        prn_repeat_hold_rules=p.get("prn_repeat_hold_rules"),
                        max_24h_dose_amount=p.get("max_24h_dose_amount"),
                        max_24h_dose_unit=p.get("max_24h_dose_unit"),
                        hold_rules=p.get("hold_rules"),
                        sliding_scale=p.get("sliding_scale"),
                        part_instructions=p.get("part_instructions"),
                        start_date=p.get("start_date"),
                        end_date=p.get("end_date"),
                    )
                    for i, p in enumerate(parsed.parts or [])
                ],
                requires_clinician_signoff=parsed.requires_clinician_signoff,
                provider_used="local",
                raw_response=raw,
                fallback_reason="LLM returned unparseable response — regex fallback used",
                multi_medication=False,
                vitals_hold_rules=None,
                hold_match="any",
                require_vitals=None,
            )
        return ParseOrderResponse(
            provider_used="local",
            raw_response=raw,
            sliding_scale_ranges=None,
            instructions=None,
            fallback_reason="LLM returned unparseable response — regex fallback used",
            weekly_weekdays=getattr(parsed, 'weekly_weekdays', None),
            yearly_date=getattr(parsed, 'yearly_date', None),
            sliding_scale=getattr(parsed, 'sliding_scale', None),
            multi_medication=False,
            vitals_hold_rules=None,
            hold_match="any",
            require_vitals=None,
        )

    parts_out = []
    all_vital_rules: list[dict] = []
    for i, p in enumerate(extracted.get("parts", [])):
        # Coerce hold_rules: split vital criteria (SBP < 100) from free-text
        # clinical holds (WBC < 3.5, active infection). Vital criteria feed the
        # top-level vitals_hold_rules; free-text stays in part-level hold_rules.
        hold_rules = _coerce_hold_rules(p.get("hold_rules"))
        vital_rules, free_text_rules = _split_vital_rules(hold_rules)
        if vital_rules:
            all_vital_rules.extend(vital_rules)
        parts_out.append(
            ParsedOrderPartOut(
                part_number=p.get("part_number", i + 1),
                part_type=p.get("part_type", "scheduled"),
                part_label=p.get("part_label", f"Schedule {i + 1}"),
                medication=p.get("medication"),
                strength=p.get("strength"),
                dosage=p.get("dosage"),
                route=p.get("route"),
                frequency=p.get("frequency"),
                schedules=p.get("schedules") or [],
                weekly_weekdays=p.get("weekly_weekdays"),
                prn_max_doses_per_day=p.get("prn_max_doses_per_day"),
                prn_min_interval_minutes=p.get("prn_min_interval_minutes"),
                prn_repeat_hold_rules=p.get("prn_repeat_hold_rules"),
                max_24h_dose_amount=p.get("max_24h_dose_amount"),
                max_24h_dose_unit=p.get("max_24h_dose_unit"),
                # Keep only free-text clinical holds at part level; vital criteria
                # live in the top-level vitals_hold_rules.
                hold_rules=free_text_rules,
                sliding_scale=p.get("sliding_scale"),
                part_instructions=p.get("part_instructions"),
                start_date=p.get("start_date"),
                end_date=p.get("end_date"),
            )
        )

    # Aggregate vital hold criteria across all parts into top-level
    # vitals_hold_rules (e.g. Lisinopril: SBP < 100 OR HR < 60).
    # Merge with any top-level vitals_hold_rules from the LLM response.
    top_level_vitals = _coerce_hold_rules(extracted.get("vitals_hold_rules"))
    top_level_vital_rules, _ = _split_vital_rules(top_level_vitals)
    if top_level_vital_rules:
        all_vital_rules.extend(top_level_vital_rules)
    # Deduplicate identical (metric, operator, threshold) criteria so the
    # same hold threshold from multiple parts/top-level renders once.
    seen_vital_rules: set[tuple[str, str, float | int]] = set()
    deduped_vital_rules: list[dict] = []
    for rule in all_vital_rules:
        key = (str(rule.get("metric", "")), str(rule.get("operator", "")), rule.get("threshold"))
        if key in seen_vital_rules:
            continue
        seen_vital_rules.add(key)
        deduped_vital_rules.append(rule)
    vitals_hold_rules = deduped_vital_rules or None

    require_vitals = _coerce_require_vitals(extracted.get("require_vitals"))

    return ParseOrderResponse(
        medication=extracted.get("medication"),
        strength=extracted.get("strength"),
        dosage=extracted.get("dosage"),
        route=extracted.get("route"),
        frequency=extracted.get("frequency"),
        schedules=extracted.get("schedules", []),
        weekly_weekdays=extracted.get("weekly_weekdays"),
        yearly_date=extracted.get("yearly_date"),
        sliding_scale=extracted.get("sliding_scale"),
        sliding_scale_ranges=extracted.get("sliding_scale_ranges"),
        prn_repeat_hold_rules=extracted.get("prn_repeat_hold_rules"),
        parts=parts_out,
        # Security: an adversarial note/sig must never let the model lower the
        # human-in-the-loop bar. Every AI-extracted medication order requires
        # clinician sign-off regardless of what the LLM returned.
        requires_clinician_signoff=True,
        provider_used=org_provider or settings.LYRIC_PROVIDER or "local",
        raw_response=raw,
        instructions=_strip_prompt_wrapper(extracted.get("instructions")),
        # Deterministic multi-medication flag: if more than one distinct drug
        # appears across parts, never let a second drug hide as "Schedule 2"
        # under the first. Trust the parts over the LLM's boolean.
        multi_medication=bool(extracted.get("multi_medication", False)) or (
            len({str(p.medication).lower() for p in parts_out if p.medication}) > 1
        ),
        vitals_hold_rules=vitals_hold_rules,
        hold_match=extracted.get("hold_match", "any"),
        require_vitals=require_vitals,
    )


@router.post(
    "/parse-order", response_model=ParseOrderResponse, status_code=status.HTTP_200_OK
)
async def parse_order(
    req: ParseOrderRequest,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Parse plain-text medication order instructions into structured fields.
    
    Uses the configured LLM provider (Claude, Gemini, OpenAI, NVIDIA NIM, or local regex fallback).
    Pre-populates the order form with extracted strength, route, frequency, PRN flags/intervals,
    sliding scale toggle, and titration steps.
    """
    # Resolve effective AI configuration (facility override -> org default ->
    # platform default) and enforce the authoritative org AI enabled switch.
    # When disabled (or lyric_staging toggle off) we stay in a clearly-labeled
    # deterministic offline mode and never call an external LLM provider.
    org_provider = None
    org_model = None
    org_base_url = None
    org_api_key = None
    org_reasoning_effort = None
    org_hitl_confidence_threshold = None
    org_baa_verified = False
    org_allowed_region = None
    ai_state: dict[str, Any] = {"enabled": False, "cfg": {}}
    staging_toggle_enabled = True
    local_fallback_reason: Optional[str] = None
    if req.use_llm and ctx.org_id:
        ai_state = await _resolve_lyric_ai_state(
            db, ctx, UUID(str(ctx.facility_id)) if ctx.facility_id else None
        )
        cfg = ai_state.get("cfg") or {}
        toggles = cfg.get("feature_toggles") if isinstance(cfg.get("feature_toggles"), dict) else {}
        staging_toggle_enabled = bool(toggles.get("lyric_staging", True))
        if not ai_state.get("enabled"):
            local_fallback_reason = (
                "AI disabled for this organization — deterministic regex fallback used"
            )
        elif not staging_toggle_enabled:
            local_fallback_reason = (
                "Lyric staging disabled in organization AI feature toggles — "
                "deterministic regex fallback used"
            )
        elif ai_state.get("enabled") and staging_toggle_enabled:
            creds = _lyric_org_credentials(ai_state)
            org_provider = creds["provider"]
            org_model = creds["model"]
            org_base_url = creds["base_url"]
            org_api_key = creds["api_key"]
            org_reasoning_effort = creds["reasoning_effort"]
            org_hitl_confidence_threshold = creds["hitl_confidence_threshold"]
            org_baa_verified = bool(creds["baa_verified"])
            org_allowed_region = creds["allowed_region"]

    will_attempt_llm = bool(
        req.use_llm
        and ctx.org_id
        and ai_state.get("enabled")
        and staging_toggle_enabled
        and (org_provider or settings.LYRIC_PROVIDER != "local")
    )

    # HIPAA Privacy Shield: enforce BAA/ZDR route lock and minimize PHI before
    # any outbound LLM call.
    if will_attempt_llm:
        org_uuid = UUID(str(ctx.org_id))
        fac_uuid = UUID(str(ctx.facility_id)) if ctx.facility_id else None
        shield = await read_privacy_shield_settings(db, org_uuid, fac_uuid)
        await enforce_hipaa_route(
            db,
            org_id=org_uuid,
            facility_id=fac_uuid,
            provider=shield.get("provider", "local") if isinstance(shield, dict) else "local",
            model_id=shield.get("model") if isinstance(shield, dict) else None,
            ai_deployment_mode=shield.get("ai_deployment_mode", "managed_baa")
            if isinstance(shield, dict)
            else "managed_baa",
            hipaa_strict_mode=shield.get("hipaa_strict_mode", True)
            if isinstance(shield, dict)
            else True,
            phi_minimization_enabled=shield.get("phi_minimization_enabled", True)
            if isinstance(shield, dict)
            else True,
            zdr_attestation_confirmed=shield.get("zdr_attestation_confirmed", False)
            if isinstance(shield, dict)
            else False,
            baa_provider_attestations=shield.get("baa_provider_attestations", {})
            if isinstance(shield, dict)
            else {},
            allow_synthetic_sandbox_keys=shield.get("allow_synthetic_sandbox_keys", False)
            if isinstance(shield, dict)
            else False,
            redacted_entity_counts=None,
        )
        # Minimize PHI in the instruction before it reaches the LLM.
        if shield.get("phi_minimization_enabled", True) if isinstance(shield, dict) else True:
            req.instruction, _, _ = minimize_phi_payload(req.instruction or "")

    if will_attempt_llm:
        result = await _parse_order_with_llm(
            req.instruction,
            org_provider=org_provider,
            org_model=org_model,
            org_base_url=org_base_url,
            org_api_key=org_api_key,
            org_reasoning_effort=org_reasoning_effort,
            screen_context=req.screen_context,
            start_date=req.start_date,
        )
        if ctx.org_id:
            await record_ai_usage(
                db,
                org_id=UUID(str(ctx.org_id)),
                facility_id=UUID(str(ctx.facility_id)) if ctx.facility_id else None,
                user_id=UUID(str(ctx.user_id)) if ctx.user_id else None,
                provider=result.provider_used or org_provider or "local",
                model=org_model or "",
                feature_key="lyric_staging",
                resource_type="medication_order_parse",
                prompt_tokens=max(1, len(req.instruction or "") // 4),
                completion_tokens=max(1, len(str(result.raw_response or "")) // 4),
                baa_verified=org_baa_verified,
                region=org_allowed_region,
            )
            try:
                await db.commit()
            except Exception:
                pass
        # Attach org HITL threshold to the response
        result.hitl_confidence_threshold = org_hitl_confidence_threshold
        if (
            result.provider_used == "local"
            and not result.raw_response
            and not result.fallback_reason
        ):
            result.fallback_reason = "LLM provider unavailable — regex fallback used"
        return result

    # Local regex-based parsing (no LLM)
    parsed = _parse_medication_sig(req.instruction)
    if parsed:
        return ParseOrderResponse(
            medication=parsed.medication,
            strength=parsed.strength,
            dosage=parsed.dosage,
            route=parsed.route,
            frequency=parsed.frequency,
            schedules=parsed.schedules,
            weekly_weekdays=getattr(parsed, 'weekly_weekdays', None),
            yearly_date=getattr(parsed, 'yearly_date', None),
            sliding_scale=getattr(parsed, 'sliding_scale', None),
            sliding_scale_ranges=getattr(parsed, 'sliding_scale_ranges', None),
            instructions=getattr(parsed, 'instructions', None),
            prn_repeat_hold_rules=parsed.prn_repeat_hold_rules,
            parts=[
                ParsedOrderPartOut(
                    part_number=p.get("part_number", i + 1),
                    part_type=p.get("part_type", "scheduled"),
                    part_label=p.get("part_label", f"Schedule {i + 1}"),
                    medication=p.get("medication"),
                    strength=p.get("strength"),
                    dosage=p.get("dosage"),
                    route=p.get("route"),
                    frequency=p.get("frequency"),
                    schedules=p.get("schedules") or [],
                    sliding_scale=p.get("sliding_scale"),
                    part_instructions=p.get("part_instructions"),
                )
                for i, p in enumerate(parsed.parts or [])
            ],
            requires_clinician_signoff=parsed.requires_clinician_signoff,
            provider_used="local",
            hitl_confidence_threshold=org_hitl_confidence_threshold,
            fallback_reason=local_fallback_reason or "LLM provider not configured — regex fallback used",
        )
    return ParseOrderResponse(
        provider_used="local",
        hitl_confidence_threshold=org_hitl_confidence_threshold,
        fallback_reason=local_fallback_reason or "LLM provider not configured — no fields extracted",
        weekly_weekdays=None,
        yearly_date=None,
    )


@router.post("/chat", response_model=LyricChatRead, status_code=status.HTTP_200_OK)
async def lyric_chat(
    chat: LyricChatRequest,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Conversational Lyric Co-Pilot with HIPAA/SOX Privacy Airlock tokenization."""
    target_facility = chat.facility_id or ctx.facility_id

    # Fetch facility for mode determination
    fac_result = await db.execute(
        select(Facility).where(Facility.id == target_facility)
    )
    facility = fac_result.scalar_one_or_none()
    if not facility:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Facility not found",
        )

    clinical_enabled = bool(facility.clinical_enabled)
    mode = "clinical" if clinical_enabled else "residential"

    # Gather context data for grounding
    bed_stats = await db.execute(
        select(
            func.count(Bed.id).label("total"),
            func.count(Bed.id).filter(Bed.status == "occupied").label("occupied"),
            func.count(Bed.id).filter(Bed.status == "available").label("available"),
        ).where(Bed.facility_id == target_facility)
    )
    b = bed_stats.one()

    resident_stats = await db.execute(
        select(
            func.count(CensusResident.id).label("total"),
        ).where(CensusResident.facility_id == target_facility)
    )
    rcount = resident_stats.one()

    # Fetch residents for PHI tokenization
    residents_result = await db.execute(
        select(CensusResident.id, CensusResident.mrn, CensusResident.first_name,
               CensusResident.last_name).where(CensusResident.facility_id == target_facility)
    )
    residents = [
        {
            "id": str(row[0]),
            "mrn": row[1],
            "first_name": row[2],
            "last_name": row[3],
            "full_name": f"{row[2]} {row[3]}",
        }
        for row in residents_result.all()
    ]

    # Fetch units for tokenization
    units_result = await db.execute(
        select(Bed.room_number, Bed.bed_label).where(Bed.facility_id == target_facility)
    )
    units = []
    for row in units_result.all():
        if row[0]:
            units.append(row[0])
        if row[1]:
            units.append(row[1])

    # Build context dict for reply generation
    context = {
        "facility_id": str(target_facility),
        "facility_name": facility.name,
        "live_census_counts": {
            "total_units": b.total or 0,
            "occupied_units": b.occupied or 0,
            "available_units": b.available or 0,
            "occupancy_pct": round((b.occupied or 0) / (b.total or 1) * 100, 2),
        },
    }

    # Get the latest user message
    user_messages = [m for m in chat.messages if m.role == "user"]
    latest_user_msg = user_messages[-1].content if user_messages else ""

    # Tokenize the user prompt (PHI/PII masking)
    _reset_token_counter()
    tokenized_prompt = _mask_phi_pii(latest_user_msg, residents, units)

    # Parse medication Sig if clinical mode and intent/message suggests it
    parsed_order: Optional[ParsedOrder] = None
    if clinical_enabled and (
        chat.intent and "sig" in chat.intent.lower()
        or "sig" in latest_user_msg.lower()
        or "medication" in latest_user_msg.lower()
        or "sliding scale" in latest_user_msg.lower()
    ):
        parsed_order = _parse_medication_sig(latest_user_msg)

    # Generate conversational reply grounded in real data
    reply = _build_lyric_reply(
        mode=mode,
        user_message=latest_user_msg,
        context=context,
        parsed_order=parsed_order,
        intent=chat.intent,
    )

    # Build suggested followups
    suggested_followups = _build_suggested_followups(mode, chat.intent)

    # Log the interaction to core_audit.ledger
    session_id = getattr(ctx, "session_id", None) or uuid.uuid4()
    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(session_id),
        org_id=str(ctx.org_id),
        facility_id=str(target_facility),
        source_channel="api",
    ):
        ledger_entry = LedgerEntry(
            event_type="phi_read",
            actor_id=ctx.user_id,
            actor_role=ctx.role,
            session_id=session_id,
            org_id=ctx.org_id,
            facility_id=target_facility,
            source_channel="api",
            table_name="core_ai.staging_queue",
            record_id=target_facility,
            operation="READ",
            new_values={
                "action": "lyric_chat",
                "mode": mode,
                "intent": chat.intent,
                "parsed_order": parsed_order.model_dump() if parsed_order else None,
                "privacy_tier": "hipaa_sox_airlock",
            },
        )
        db.add(ledger_entry)
        await db.commit()

    chat_ai_state = await _resolve_lyric_ai_state(db, ctx, target_facility)
    return LyricChatRead(
        mode=mode,
        reply=reply,
        tokenized_prompt=tokenized_prompt,
        parsed_order=parsed_order,
        suggested_followups=suggested_followups,
        model_route=(parsed_order.provider_used if parsed_order else None)
        or ("lyric-local-deterministic" if chat_ai_state["enabled"] else "lyric-local-deterministic-offline"),
        privacy_tier="hipaa_sox_airlock",
        ai_enabled=bool(chat_ai_state["enabled"]),
        deterministic=True,
        offline_mode=bool(chat_ai_state["offline"]),
    )


# --------------------------------------------------------------------------- #
# New Schemas: Theme Compose + Ask Lyric                                      #
# --------------------------------------------------------------------------- #

class ThemeComposeRequest(BaseModel):
    prompt: str = Field(..., description="Natural language theme description")
    facility_id: Optional[UUID] = Field(None, description="Facility context for grounding")


class ThemeComposeResponse(BaseModel):
    theme: dict[str, Any]
    provider_used: str
    fallback: bool = False
    fallback_reason: Optional[str] = None


class LyricAskRequest(BaseModel):
    question: str = Field(..., description="Free-form question about the app/workflow/med orders")
    facility_id: Optional[UUID] = Field(None, description="Facility context")
    screen_context: Optional[str] = Field(
        None, description="JSON snapshot of current UI state (route, form values, etc.)"
    )


class LyricAskResponse(BaseModel):
    answer: str
    provider_used: str
    fallback: bool = False
    fallback_reason: Optional[str] = None
    ai_enabled: bool = False
    offline_mode: bool = False


# --------------------------------------------------------------------------- #
# Endpoint: AI Adaptive Theme Compose (real AI via LyricLLMClient)            #
# --------------------------------------------------------------------------- #

@router.post("/theme-compose", response_model=ThemeComposeResponse, status_code=status.HTTP_200_OK)
async def theme_compose(
    req: ThemeComposeRequest,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Compose a custom Symphony theme using the org's configured AI provider.

    Falls back to deterministic local synthesis if the provider is unreachable.
    """
    ai_state = await _resolve_lyric_ai_state(db, ctx, req.facility_id)
    if not ai_state.get("enabled"):
        return ThemeComposeResponse(
            theme=_deterministic_theme_fallback(req.prompt),
            provider_used="local",
            fallback=True,
            fallback_reason=(
                "AI disabled for this organization — deterministic local theme synthesis"
            ),
        )
    creds = _lyric_org_credentials(ai_state)
    org_provider = creds["provider"]
    org_model = creds["model"]
    org_base_url = creds["base_url"]
    org_api_key = creds["api_key"]

    client = LyricLLMClient(
        org_provider=org_provider,
        org_model=org_model,
        org_base_url=org_base_url,
        org_api_key=org_api_key,
    )

    system_prompt = """You are a UI/UX theme designer for a senior living clinical
    application (Symphony Care Platform). Convert the user's natural-language
    theme prompt into a JSON theme object with these exact keys:

    {
      "name": "string",
      "mode": "light" | "dark",
      "description": "string",
      "tokens": {
        "bgCanvas": "#hex",
        "bgElevated": "#hex",
        "bgCard": "#hex",
        "bgSubtle": "#hex",
        "bgInput": "#hex",
        "borderSubtle": "#hex",
        "borderStrong": "#hex",
        "textPrimary": "#hex",
        "textSecondary": "#hex",
        "textMuted": "#hex",
        "accentPrimary": "#hex",
        "accentPrimaryHover": "#hex",
        "accentPrimarySoft": "rgba(...)",
        "accentWarm": "#hex",
        "accentWarmSoft": "rgba(...)",
        "accentSuccess": "#hex",
        "accentSuccessSoft": "rgba(...)",
        "accentDanger": "#hex",
        "accentDangerSoft": "rgba(...)"
      }
    }

    Return ONLY the JSON object. No markdown, no explanation."""

    try:
        raw = await client.complete(
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": f"Theme prompt: {req.prompt}"},
            ],
            temperature=0.3,
            max_tokens=1500,
        )
        import json as _json
        theme = _json.loads(raw)
        return ThemeComposeResponse(
            theme=theme,
            provider_used=org_provider or settings.LYRIC_PROVIDER or "local",
            fallback=False,
        )
    except Exception:
        # Deterministic local fallback (never depends on external LLM/imports)
        return ThemeComposeResponse(
            theme=_deterministic_theme_fallback(req.prompt),
            provider_used="local",
            fallback=True,
            fallback_reason="AI provider unavailable — deterministic local theme synthesis",
        )


# --------------------------------------------------------------------------- #
# Endpoint: Ask Lyric (free-form Q&A)                                         #
# --------------------------------------------------------------------------- #

@router.post("/ask", response_model=LyricAskResponse, status_code=status.HTTP_200_OK)
async def lyric_ask(
    req: LyricAskRequest,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Answer free-form questions about the app, workflow, or med orders.

    Uses the org's configured AI provider via LyricLLMClient with safe fallback.
    """
    target_facility = req.facility_id or ctx.facility_id

    ai_state = await _resolve_lyric_ai_state(db, ctx, target_facility)
    if not ai_state.get("enabled"):
        return LyricAskResponse(
            answer=(
                "Lyric AI is disabled for this organization. Enable 'Lyric AI' in "
                "Settings → AI & Lyric Models to use live AI answers. Deterministic "
                "offline mode is active; no provider received PHI."
            ),
            provider_used="local",
            fallback=True,
            fallback_reason="AI disabled for this organization — deterministic offline mode",
            ai_enabled=False,
            offline_mode=True,
        )
    creds = _lyric_org_credentials(ai_state)
    org_provider = creds["provider"]
    org_model = creds["model"]
    org_base_url = creds["base_url"]
    org_api_key = creds["api_key"]

    client = LyricLLMClient(
        org_provider=org_provider,
        org_model=org_model,
        org_base_url=org_base_url,
        org_api_key=org_api_key,
    )

    system_prompt = """You are Lyric, the care platform assistant for Symphony.
Answer the user's question about the app, clinical workflows, medication orders, or facility operations.
Be concise, helpful, and professional. Do not fabricate medical advice. If you don't know, say so.

SYMPHONY NAVIGATION MANIFEST (real routes only — never invent paths not listed here):
- Dashboard: property/hub overview with census, holds, and billing cards
- Lyric drawer (this chat): AI assistant for clinical & ops questions; includes a "Custom Reports" tab for ad-hoc resident/medication/billing reports
- eMAR / Med Pass: medication administration records and pass workflow
- Receive Meds: incoming pharmacy order queue (match/link residents, review & approve)
- Residents / Census: resident roster, rooms, vitals, care levels
- Admin: settings, AI models, users, roles, regulatory log
- Custom Reports: inside the Lyric drawer, export resident/medication/billing data as CSV, XLSX, DOCX, FHIR, or PDF

HARD RULE: Never invent menu paths, reports, or features not listed in the manifest above or in screen_context. If a capability isn't built yet, say so clearly. Do not hallucinate "Reports > Clinical Reports > Medication Census" or any other non-existent navigation path.

CURRENT SCREEN CONTEXT (live UI snapshot):
{screen_context}

Use the screen context above to reference what the user is currently viewing, including active forms, field values, medication orders, and facility information. Reference specific data visible on screen when answering."""

    screen_context_text = req.screen_context or "No screen context available."
    full_system_prompt = system_prompt.replace("{screen_context}", screen_context_text)

    try:
        answer = await client.complete(
            messages=[
                {"role": "system", "content": full_system_prompt},
                {"role": "user", "content": req.question},
            ],
            temperature=0.3,
            max_tokens=800,
        )
        # If provider is local/no-op and returns empty, fall through to fallback
        if not answer or not answer.strip():
            logger.debug(
                "[LYRIC ASK] provider=%s model=%s returned empty answer — using local fallback",
                client.provider,
                client.model,
            )
            return LyricAskResponse(
                answer="I'm unable to reach the AI provider right now. No LLM provider is configured in org AI settings. Please contact your administrator to configure a provider (e.g., Google Gemini) in Settings > AI Models.",
                provider_used="local",
                fallback=True,
                fallback_reason="No LLM provider configured — local fallback only",
                ai_enabled=True,
                offline_mode=bool(ai_state.get("offline")),
            )
        return LyricAskResponse(
            answer=answer,
            provider_used=org_provider or settings.LYRIC_PROVIDER or "local",
            fallback=False,
            ai_enabled=True,
            offline_mode=bool(ai_state.get("offline")),
        )
    except Exception as e:
        provider = client.provider or settings.LYRIC_PROVIDER or "local"
        model = client.model or settings.LYRIC_MODEL or "default"
        error_detail = str(e)
        logger.warning(
            "[LYRIC ASK] provider=%s model=%s error=%s",
            provider,
            model,
            error_detail,
        )
        return LyricAskResponse(
            answer=f"I'm unable to reach the AI provider right now. "
                   f"Provider: {provider}, Model: {model}. "
                   f"Reason: {error_detail}. "
                   f"Please try again later or contact your administrator.",
            provider_used="local",
            fallback=True,
            fallback_reason=error_detail,
            ai_enabled=True,
            offline_mode=bool(ai_state.get("offline")),
        )
