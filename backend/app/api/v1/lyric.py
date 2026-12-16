# backend/app/api/v1/lyric.py
# Symphony (care-platform) - Conversational Mode-Aware Lyric Co-Pilot API (Step 8E-A)
# Provides clinical/residential mode-aware context and conversational chat with
# HIPAA/SOX Privacy Airlock tokenization and structured medication order parsing.

from __future__ import annotations

import re
import uuid
from datetime import datetime, timezone
from typing import Any, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select, text, func
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.rbac import get_current_context, AuthContext, require_any_role
from backend.app.db.session import get_db, apply_audit_context
from backend.app.models import Facility, Bed
from backend.app.models.census import CensusResident
from backend.app.models.core_audit import LedgerEntry
from backend.app.models.core_ai import RegulatoryUpdate
from backend.app.models.core_auth import User

router = APIRouter(prefix="/api/v1/lyric", tags=["lyric"])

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
    sliding_scale: Optional[list[dict]] = None
    parts: Optional[list[dict]] = None
    requires_clinician_signoff: bool = False


class LyricChatRead(BaseModel):
    mode: str
    reply: str
    tokenized_prompt: str
    parsed_order: Optional[ParsedOrder] = None
    suggested_followups: list[str] = []
    model_route: str = "lyric-local"
    privacy_tier: str = "hipaa_sox_airlock"

    model_config = ConfigDict(from_attributes=True)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

_TOKEN_COUNTER: dict[str, int] = {}


def _reset_token_counter() -> None:
    _TOKEN_COUNTER.clear()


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
    sliding_scale: Optional[list[dict]] = None
    parts: Optional[list[dict]] = None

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
                    "sliding_scale": part_parsed.get("sliding_scale"),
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
            sliding_scale = parsed.get("sliding_scale")

    requires_signoff = bool(med or strength or sliding_scale or parts)

    return ParsedOrder(
        medication=med,
        strength=strength,
        dosage=dosage,
        route=route,
        frequency=frequency,
        schedules=schedules,
        sliding_scale=sliding_scale,
        parts=parts,
        requires_clinician_signoff=requires_signoff,
    )


def _parse_single_medication_sig(text: str) -> Optional[dict]:
    """Parse a single medication Sig instruction part."""
    if not text:
        return None

    t = text.strip()

    # Try to extract medication name + strength (e.g., "Lisinopril 10mg")
    m = re.search(r"([A-Za-z][A-Za-z0-9\-]+)\s+(\d+(?:\.\d+)?)\s*(mg|mcg|g|ml|units?)\b", t, re.IGNORECASE)
    if m:
        med = m.group(1)
        strength = f"{m.group(2)}{m.group(3)}"
        dosage = strength
        remainder = t[m.end():].strip()
    else:
        # Try dosage-first (e.g., "1 tablet PO daily")
        m2 = re.match(r"(\d+(?:\.\d+)?\s*(?:tablet|cap|capsule|ml|mg|mcg|unit)s?)\s+(.+)", t, re.IGNORECASE)
        if m2:
            dosage = m2.group(1)
            remainder = m2.group(2).strip()
        else:
            remainder = t

    # Extract route (PO, IM, IV, SUBQ, SL, PR, TOP, INH)
    route = None
    route_match = re.search(r"\b(PO|IM|IV|SUBQ|SL|PR|TOP|INH|orally|by mouth)\b", remainder, re.IGNORECASE)
    if route_match:
        route = route_match.group(1).upper()
        if route == "ORALLY":
            route = "PO"
        remainder = remainder.replace(route_match.group(0), "", 1).strip()

    # Extract frequency
    frequency = None
    freq_patterns = [
        (r"\b(daily|qd|every day)\b", "daily"),
        (r"\b(bid|twice daily|every 12 hours|q12h)\b", "twice daily"),
        (r"\b(tid|three times daily|every 8 hours|q8h)\b", "three times daily"),
        (r"\b(qid|four times daily|every 6 hours|q6h)\b", "four times daily"),
        (r"\b(qhs|at bedtime|nightly)\b", "at bedtime"),
        (r"\b(qam|every morning)\b", "every morning"),
        (r"\b(qpm|every evening)\b", "every evening"),
        (r"\b(prn|as needed)\b", "as needed"),
    ]
    for pattern, freq_name in freq_patterns:
        fm = re.search(pattern, remainder, re.IGNORECASE)
        if fm:
            frequency = freq_name
            break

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

    # Sliding scale detection
    sliding_scale = None
    ss_match = re.search(
        r"sliding\s*scale[:\\s]+(.+)", remainder, re.IGNORECASE
    )
    if ss_match:
        ss_text = ss_match.group(1)
        tiers = []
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
        if tiers:
            sliding_scale = tiers

    return {
        "medication": med,
        "strength": strength,
        "dosage": dosage,
        "route": route,
        "frequency": frequency,
        "part_type": part_type,
        "schedules": schedules,
        "sliding_scale": sliding_scale,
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

    return LyricChatRead(
        mode=mode,
        reply=reply,
        tokenized_prompt=tokenized_prompt,
        parsed_order=parsed_order,
        suggested_followups=suggested_followups,
        model_route="lyric-local",
        privacy_tier="hipaa_sox_airlock",
    )
