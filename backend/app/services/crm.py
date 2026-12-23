# backend/app/services/crm.py
# Symphony (care-platform) - Track 3 Backend: CRM & Move-In Pipeline service layer
#
# Strict tenant/facility scoping on every query (org_id + facility_id). Public
# functions commit once at logical completion; internal helpers (prefixed _)
# join the caller's transaction so convert_prospect_to_resident stays atomic.
#
# Authorization (role checks) is enforced in the API router via
# backend/app/core.rbac dependencies; this layer enforces business rules and
# raises fastapi.HTTPException with the status codes the router propagates.

from __future__ import annotations

import json
import logging
from datetime import datetime, timezone
from typing import Any, Optional
from uuid import UUID, uuid4

from fastapi import HTTPException, status
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.services.ai_pairing import create_pairing_session, get_pairing_session, resolve_pairing_agent

logger = logging.getLogger("crm")

SOURCE_CHANNEL = "crm"

# Roles permitted to administer CRM data (mirrors rbac.require_admin_role()).
ADMIN_ROLES = frozenset(
    {"super_admin", "org_admin", "facility_admin", "director_nursing", "platform_super_admin"}
)

# Forward-only pipeline order (CRM actions never move a stage backward).
STAGE_ORDER = [
    "inquiry",
    "contacted",
    "tour_scheduled",
    "toured",
    "application",
    "deposit_hold",
    "move_in_ready",
    "moved_in",
    "lost",
]
STAGE_RANK = {name: i for i, name in enumerate(STAGE_ORDER)}

DEFAULT_MOVE_IN_CHECKLIST: list[tuple[str, str, str]] = [
    ("financial", "residency_agreement", "Residency Agreement Signed"),
    ("financial", "deposit_financial_clearance", "Deposit & Financial Clearance"),
    ("clinical", "physicians_report_tb_screen", "Physician's Report & TB Screen"),
    ("operations", "medication_list_pharmacy_selection", "Medication List & Pharmacy Selection"),
    ("legal", "emergency_contacts_poa", "Emergency Contacts & POA"),
    ("clinical", "pre_admission_nursing_assessment", "Pre-Admission Nursing Assessment"),
]


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _uuid_str(value: Optional[UUID]) -> str:
    return str(value) if value is not None else ""


async def _set_crm_gucs(
    db: AsyncSession,
    *,
    org_id: UUID,
    facility_id: Optional[UUID],
    user_id: UUID,
) -> None:
    """Set transaction-scoped RLS + audit GUCs for core_crm writes."""
    pairs = [
        ("app.tenant_id", _uuid_str(org_id)),
        ("app.org_id", _uuid_str(org_id)),
        ("app.facility_id", _uuid_str(facility_id)),
        ("app.actor_id", _uuid_str(user_id)),
        ("app.actor_role", "crm_client"),
        ("app.session_id", _uuid_str(uuid4())),
        ("app.source_channel", SOURCE_CHANNEL),
        ("app.acting_agent_id", ""),
        ("app.delegating_user_id", _uuid_str(user_id)),
        ("app.agent_trace_id", ""),
    ]
    sql = "SELECT " + ", ".join(
        f"set_config('{k}', '{v.replace(chr(39), chr(39) + chr(39))}', true)"
        for k, v in pairs
    )
    await db.execute(text(sql))


async def _require_prospect(
    db: AsyncSession, org_id: UUID, prospect_id: UUID
) -> dict[str, Any]:
    res = await db.execute(
        text(
            "SELECT id, org_id, facility_id, first_name, last_name, preferred_name, phone, email, "
            "primary_contact_name, primary_contact_relation, primary_contact_phone, "
            "care_level_interest, stage, priority, target_move_in_date, monthly_budget_cents, "
            "referral_source_id, assigned_user_id, lost_reason, intake_summary_json, "
            "pairing_session_id, converted_resident_id, converted_at, created_at, updated_at "
            "FROM core_crm.prospects WHERE id = :pid AND org_id = :org"
        ),
        {"pid": prospect_id, "org": org_id},
    )
    row = res.mappings().first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Prospect not found")
    return dict(row)


# ---------------------------------------------------------------------------
# Referral sources
# ---------------------------------------------------------------------------

async def list_referral_sources(
    db: AsyncSession,
    *,
    org_id: UUID,
    facility_id: Optional[UUID] = None,
    is_active: Optional[bool] = None,
    source_type: Optional[str] = None,
    limit: int = 100,
    offset: int = 0,
) -> list[dict[str, Any]]:
    conditions = ["org_id = :org"]
    params: dict[str, Any] = {"org": org_id, "limit": limit, "offset": offset}
    if facility_id is not None:
        conditions.append("(facility_id IS NULL OR facility_id = :fac)")
        params["fac"] = facility_id
    if is_active is not None:
        conditions.append("is_active = :is_active")
        params["is_active"] = is_active
    if source_type is not None:
        conditions.append("source_type = :source_type")
        params["source_type"] = source_type
    sql = (
        "SELECT id, org_id, facility_id, name, source_type, contact_name, contact_phone, "
        "contact_email, commission_notes, is_active, created_at, updated_at "
        "FROM core_crm.referral_sources WHERE " + " AND ".join(conditions)
        + " ORDER BY name LIMIT :limit OFFSET :offset"
    )
    res = await db.execute(text(sql), params)
    return [dict(r) for r in res.mappings().all()]


async def create_referral_source(
    db: AsyncSession,
    *,
    org_id: UUID,
    facility_id: Optional[UUID],
    user_id: UUID,
    data: dict[str, Any],
) -> dict[str, Any]:
    await _set_crm_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id)
    source_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_crm.referral_sources ("
            "id, org_id, facility_id, name, source_type, contact_name, contact_phone, "
            "contact_email, commission_notes, is_active, created_at, updated_at"
            ") VALUES (:id, :org, :fac, :name, :type, :cname, :cphone, :cemail, :notes, TRUE, now(), now()) "
            "RETURNING *"
        ),
        {
            "id": source_id,
            "org": org_id,
            "fac": facility_id,
            "name": data["name"],
            "type": data["source_type"],
            "cname": data.get("contact_name"),
            "cphone": data.get("contact_phone"),
            "cemail": data.get("contact_email"),
            "notes": data.get("commission_notes"),
        },
    )
    await db.commit()
    res = await db.execute(
        text("SELECT * FROM core_crm.referral_sources WHERE id = :id AND org_id = :org"),
        {"id": source_id, "org": org_id},
    )
    row = res.mappings().first()
    logger.info("referral source created source=%s org=%s", str(source_id), str(org_id))
    return dict(row)


async def update_referral_source(
    db: AsyncSession,
    *,
    org_id: UUID,
    source_id: UUID,
    data: dict[str, Any],
    user_id: UUID,
) -> dict[str, Any]:
    await _set_crm_gucs(db, org_id=org_id, facility_id=None, user_id=user_id)
    sets = []
    params: dict[str, Any] = {"sid": source_id, "org": org_id}
    allowed = (
        "name", "source_type", "contact_name", "contact_phone", "contact_email",
        "commission_notes", "is_active", "facility_id",
    )
    for i, key in enumerate(allowed):
        if key in data:
            sets.append(f"{key} = :k{i}")
            params[f"k{i}"] = data[key]
    if not sets:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="No fields to update")
    sets.append("updated_at = now()")
    sql = (
        "UPDATE core_crm.referral_sources SET " + ", ".join(sets)
        + " WHERE id = :sid AND org_id = :org RETURNING *"
    )
    res = await db.execute(text(sql), params)
    row = res.mappings().first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Referral source not found")
    await db.commit()
    return dict(row)


# ---------------------------------------------------------------------------
# Prospects & pipeline
# ---------------------------------------------------------------------------

async def list_prospects(
    db: AsyncSession,
    *,
    org_id: UUID,
    facility_id: UUID,
    stage: Optional[str] = None,
    priority: Optional[str] = None,
    assigned_user_id: Optional[UUID] = None,
    search: Optional[str] = None,
    limit: int = 100,
    offset: int = 0,
) -> list[dict[str, Any]]:
    conditions = ["org_id = :org", "facility_id = :fac"]
    params: dict[str, Any] = {"org": org_id, "fac": facility_id, "limit": limit, "offset": offset}
    if stage:
        conditions.append("stage = :stage")
        params["stage"] = stage
    if priority:
        conditions.append("priority = :priority")
        params["priority"] = priority
    if assigned_user_id is not None:
        conditions.append("assigned_user_id = :assigned")
        params["assigned"] = assigned_user_id
    if search:
        conditions.append(
            "(first_name ILIKE :q OR last_name ILIKE :q OR preferred_name ILIKE :q "
            "OR phone ILIKE :q OR email ILIKE :q)"
        )
        params["q"] = f"%{search}%"
    sql = (
        "SELECT id, org_id, facility_id, first_name, last_name, preferred_name, phone, email, "
        "primary_contact_name, primary_contact_relation, primary_contact_phone, "
        "care_level_interest, stage, priority, target_move_in_date, monthly_budget_cents, "
        "referral_source_id, assigned_user_id, lost_reason, intake_summary_json, "
        "pairing_session_id, converted_resident_id, converted_at, created_at, updated_at "
        "FROM core_crm.prospects WHERE " + " AND ".join(conditions)
        + " ORDER BY updated_at DESC LIMIT :limit OFFSET :offset"
    )
    res = await db.execute(text(sql), params)
    return [dict(r) for r in res.mappings().all()]


async def get_prospect_detail(db: AsyncSession, *, org_id: UUID, prospect_id: UUID) -> dict[str, Any]:
    prospect = await _require_prospect(db, org_id, prospect_id)
    pid = prospect["id"]

    activities_res = await db.execute(
        text(
            "SELECT id, activity_type, title, notes, scheduled_at, completed_at, outcome, "
            "actor_user_id, created_at FROM core_crm.prospect_activities "
            "WHERE prospect_id = :pid AND org_id = :org ORDER BY created_at DESC LIMIT 50"
        ),
        {"pid": pid, "org": org_id},
    )
    activities = [dict(r) for r in activities_res.mappings().all()]

    hold_res = await db.execute(
        text(
            "SELECT id, bed_id, hold_type, deposit_amount_cents, status, expires_at, "
            "placed_by_user_id, released_at, created_at, updated_at "
            "FROM core_crm.unit_holds WHERE prospect_id = :pid AND org_id = :org "
            "AND status = 'active' ORDER BY created_at DESC LIMIT 1"
        ),
        {"pid": pid, "org": org_id},
    )
    hold = hold_res.mappings().first()

    checklist_res = await db.execute(
        text(
            "SELECT id, category, item_key, label, is_required, status, document_ref, notes, "
            "completed_by_user_id, completed_at, created_at, updated_at "
            "FROM core_crm.move_in_checklists WHERE prospect_id = :pid AND org_id = :org "
            "ORDER BY category, item_key"
        ),
        {"pid": pid, "org": org_id},
    )
    checklist = [dict(r) for r in checklist_res.mappings().all()]

    pairing_res = await db.execute(
        text(
            "SELECT id, status, active_turn, version, updated_at, committed_at "
            "FROM core_ai.pairing_sessions WHERE org_id = :org AND entity_type = 'crm_move_in' "
            "AND entity_id = :pid AND status <> 'abandoned' ORDER BY updated_at DESC LIMIT 1"
        ),
        {"org": org_id, "pid": pid},
    )
    pairing = pairing_res.mappings().first()

    result = dict(prospect)
    result["activities"] = activities
    result["active_hold"] = dict(hold) if hold else None
    result["checklist"] = checklist
    result["pairing_session"] = dict(pairing) if pairing else None
    return result


async def create_prospect(
    db: AsyncSession,
    *,
    org_id: UUID,
    facility_id: UUID,
    user_id: UUID,
    data: dict[str, Any],
) -> dict[str, Any]:
    await _set_crm_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id)
    prospect_id = uuid4()
    stage = data.get("stage") or "inquiry"
    await db.execute(
        text(
            "INSERT INTO core_crm.prospects ("
            "id, org_id, facility_id, first_name, last_name, preferred_name, phone, email, "
            "primary_contact_name, primary_contact_relation, primary_contact_phone, "
            "care_level_interest, stage, priority, target_move_in_date, monthly_budget_cents, "
            "referral_source_id, assigned_user_id, lost_reason, intake_summary_json, "
            "pairing_session_id, converted_resident_id, converted_at, created_at, updated_at"
            ") VALUES "
            "(:id, :org, :fac, :first, :last, :pref, :phone, :email, :pcname, :pcrel, :pcphone, "
            ":care, :stage, :priority, :tmi, :budget, :rsrc, :assigned, :lost, :summary, "
            "NULL, NULL, NULL, now(), now()) RETURNING *"
        ),
        {
            "id": prospect_id,
            "org": org_id,
            "fac": facility_id,
            "first": data["first_name"],
            "last": data["last_name"],
            "pref": data.get("preferred_name"),
            "phone": data.get("phone"),
            "email": data.get("email"),
            "pcname": data.get("primary_contact_name"),
            "pcrel": data.get("primary_contact_relation"),
            "pcphone": data.get("primary_contact_phone"),
            "care": data["care_level_interest"],
            "stage": stage,
            "priority": data.get("priority") or "warm",
            "tmi": data.get("target_move_in_date"),
            "budget": data.get("monthly_budget_cents"),
            "rsrc": data.get("referral_source_id"),
            "assigned": data.get("assigned_user_id"),
            "lost": data.get("lost_reason"),
            "summary": json.dumps(data.get("intake_summary_json") or {}),
        },
    )

    # Auto-seed the default 6-item move-in checklist.
    for category, item_key, label in DEFAULT_MOVE_IN_CHECKLIST:
        await db.execute(
            text(
                "INSERT INTO core_crm.move_in_checklists ("
                "id, org_id, facility_id, prospect_id, category, item_key, label, "
                "is_required, status, created_at, updated_at"
                ") VALUES (:id, :org, :fac, :pid, :category, :key, :label, TRUE, 'pending', now(), now())"
            ),
            {
                "id": uuid4(),
                "org": org_id,
                "fac": facility_id,
                "pid": prospect_id,
                "category": category,
                "key": item_key,
                "label": label,
            },
        )

    await _insert_activity(
        db,
        org_id=org_id,
        facility_id=facility_id,
        prospect_id=prospect_id,
        user_id=user_id,
        activity_type="inquiry_logged",
        title="Inquiry logged",
        notes="Prospect created and default move-in checklist seeded",
    )
    await db.commit()
    logger.info(
        "prospect created prospect=%s org=%s facility=%s",
        str(prospect_id), str(org_id), str(facility_id),
    )
    return await get_prospect_detail(db, org_id=org_id, prospect_id=prospect_id)


async def update_prospect(
    db: AsyncSession,
    *,
    org_id: UUID,
    prospect_id: UUID,
    data: dict[str, Any],
    user_id: UUID,
) -> dict[str, Any]:
    prospect = await _require_prospect(db, org_id, prospect_id)
    facility_id = prospect["facility_id"]
    await _set_crm_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id)

    previous_stage = prospect["stage"]
    sets = []
    params: dict[str, Any] = {"pid": prospect_id, "org": org_id}
    allowed = (
        "first_name", "last_name", "preferred_name", "phone", "email",
        "primary_contact_name", "primary_contact_relation", "primary_contact_phone",
        "care_level_interest", "stage", "priority", "target_move_in_date",
        "monthly_budget_cents", "referral_source_id", "assigned_user_id",
        "lost_reason", "intake_summary_json",
    )
    for i, key in enumerate(allowed):
        if key in data:
            sets.append(f"{key} = :k{i}")
            params[f"k{i}"] = data[key]
    if not sets:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="No fields to update")
    sets.append("updated_at = now()")
    sql = (
        "UPDATE core_crm.prospects SET " + ", ".join(sets)
        + " WHERE id = :pid AND org_id = :org RETURNING *"
    )
    res = await db.execute(text(sql), params)
    row = res.mappings().first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Prospect not found")
    new_stage = data.get("stage")
    if new_stage and new_stage != previous_stage:
        await _log_stage_change(
            db,
            org_id=org_id,
            facility_id=facility_id,
            prospect_id=prospect_id,
            user_id=user_id,
            previous_stage=previous_stage,
            new_stage=new_stage,
        )
    await db.commit()
    return await get_prospect_detail(db, org_id=org_id, prospect_id=prospect_id)


async def _advance_stage(
    db: AsyncSession,
    *,
    org_id: UUID,
    facility_id: UUID,
    prospect_id: UUID,
    user_id: UUID,
    previous_stage: str,
    new_stage: str,
) -> None:
    """Flip the prospect stage and log the stage_change activity (no commit)."""
    await db.execute(
        text(
            "UPDATE core_crm.prospects SET stage = :ns, updated_at = now() "
            "WHERE id = :pid AND org_id = :org"
        ),
        {"ns": new_stage, "pid": prospect_id, "org": org_id},
    )
    await _log_stage_change(
        db,
        org_id=org_id,
        facility_id=facility_id,
        prospect_id=prospect_id,
        user_id=user_id,
        previous_stage=previous_stage,
        new_stage=new_stage,
    )


async def _log_stage_change(
    db: AsyncSession,
    *,
    org_id: UUID,
    facility_id: UUID,
    prospect_id: UUID,
    user_id: UUID,
    previous_stage: str,
    new_stage: str,
) -> None:
    await _insert_activity(
        db,
        org_id=org_id,
        facility_id=facility_id,
        prospect_id=prospect_id,
        user_id=user_id,
        activity_type="stage_change",
        title=f"Stage changed: {previous_stage} -> {new_stage}",
        notes=f"Prospect pipeline stage moved from {previous_stage} to {new_stage}",
    )


async def get_pipeline_summary(
    db: AsyncSession, *, org_id: UUID, facility_id: UUID
) -> dict[str, Any]:
    stage_res = await db.execute(
        text(
            "SELECT stage, count(*) AS count FROM core_crm.prospects "
            "WHERE org_id = :org AND facility_id = :fac GROUP BY stage"
        ),
        {"org": org_id, "fac": facility_id},
    )
    counts_by_stage = {str(r["stage"]): int(r["count"]) for r in stage_res.mappings().all()}

    total = sum(counts_by_stage.values())
    moved_in = counts_by_stage.get("moved_in", 0)
    conversion_rate = round((moved_in / total) * 100, 2) if total else 0.0

    hold_res = await db.execute(
        text(
            "SELECT count(*) FROM core_crm.unit_holds "
            "WHERE org_id = :org AND facility_id = :fac AND status = 'active'"
        ),
        {"org": org_id, "fac": facility_id},
    )
    active_holds = int(hold_res.scalar())

    tours_res = await db.execute(
        text(
            "SELECT count(*) FROM core_crm.prospect_activities "
            "WHERE org_id = :org AND facility_id = :fac AND activity_type = 'tour_scheduled' "
            "AND scheduled_at >= now() AND completed_at IS NULL"
        ),
        {"org": org_id, "fac": facility_id},
    )
    upcoming_tours = int(tours_res.scalar())

    return {
        "org_id": str(org_id),
        "facility_id": str(facility_id),
        "total_prospects": total,
        "counts_by_stage": counts_by_stage,
        "active_unit_holds": active_holds,
        "upcoming_scheduled_tours": upcoming_tours,
        "move_in_ready_count": counts_by_stage.get("move_in_ready", 0),
        "conversion_rate_percent": conversion_rate,
    }


# ---------------------------------------------------------------------------
# Activities & tours
# ---------------------------------------------------------------------------

async def _insert_activity(
    db: AsyncSession,
    *,
    org_id: UUID,
    facility_id: UUID,
    prospect_id: UUID,
    user_id: UUID,
    activity_type: str,
    title: str,
    notes: Optional[str] = None,
    scheduled_at: Optional[datetime] = None,
    completed_at: Optional[datetime] = None,
    outcome: Optional[str] = None,
) -> dict[str, Any]:
    activity_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_crm.prospect_activities ("
            "id, org_id, facility_id, prospect_id, activity_type, title, notes, "
            "scheduled_at, completed_at, outcome, actor_user_id, created_at"
            ") VALUES (:id, :org, :fac, :pid, :type, :title, :notes, :sched, :done, :outcome, :actor, now()) "
            "RETURNING *"
        ),
        {
            "id": activity_id,
            "org": org_id,
            "fac": facility_id,
            "pid": prospect_id,
            "type": activity_type,
            "title": title,
            "notes": notes,
            "sched": scheduled_at,
            "done": completed_at,
            "outcome": outcome,
            "actor": user_id,
        },
    )
    res = await db.execute(
        text("SELECT * FROM core_crm.prospect_activities WHERE id = :id"),
        {"id": activity_id},
    )
    return dict(res.mappings().first())


async def log_activity(
    db: AsyncSession,
    *,
    org_id: UUID,
    facility_id: UUID,
    prospect_id: UUID,
    user_id: UUID,
    activity_type: str,
    title: str,
    notes: Optional[str] = None,
    scheduled_at: Optional[datetime] = None,
    completed_at: Optional[datetime] = None,
    outcome: Optional[str] = None,
) -> dict[str, Any]:
    await _set_crm_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id)
    activity = await _insert_activity(
        db,
        org_id=org_id,
        facility_id=facility_id,
        prospect_id=prospect_id,
        user_id=user_id,
        activity_type=activity_type,
        title=title,
        notes=notes,
        scheduled_at=scheduled_at,
        completed_at=completed_at,
        outcome=outcome,
    )
    await db.commit()
    return activity


async def schedule_tour(
    db: AsyncSession,
    *,
    org_id: UUID,
    facility_id: UUID,
    prospect_id: UUID,
    user_id: UUID,
    scheduled_at: datetime,
    notes: Optional[str] = None,
) -> dict[str, Any]:
    prospect = await _require_prospect(db, org_id, prospect_id)
    await _set_crm_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id)

    activity = await _insert_activity(
        db,
        org_id=org_id,
        facility_id=facility_id,
        prospect_id=prospect_id,
        user_id=user_id,
        activity_type="tour_scheduled",
        title="Tour scheduled",
        notes=notes,
        scheduled_at=scheduled_at,
    )
    if prospect["stage"] in ("inquiry", "contacted"):
        await _advance_stage(
            db,
            org_id=org_id,
            facility_id=facility_id,
            prospect_id=prospect_id,
            user_id=user_id,
            previous_stage=prospect["stage"],
            new_stage="tour_scheduled",
        )
    await db.commit()
    return activity


# ---------------------------------------------------------------------------
# Unit holds
# ---------------------------------------------------------------------------

async def place_unit_hold(
    db: AsyncSession,
    *,
    org_id: UUID,
    facility_id: UUID,
    prospect_id: UUID,
    user_id: UUID,
    bed_id: UUID,
    hold_type: str = "soft",
    deposit_amount_cents: int = 0,
    expires_at: Optional[datetime] = None,
) -> dict[str, Any]:
    prospect = await _require_prospect(db, org_id, prospect_id)
    if prospect["facility_id"] != facility_id:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            detail="Prospect is not assigned to this facility",
        )
    await _set_crm_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id)

    # Bed must exist in core_census for this org/facility and must not be occupied.
    bed_res = await db.execute(
        text(
            "SELECT id, status FROM core_census.beds "
            "WHERE id = :bid AND org_id = :org AND facility_id = :fac FOR UPDATE"
        ),
        {"bid": bed_id, "org": org_id, "fac": facility_id},
    )
    bed = bed_res.mappings().first()
    if bed is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Bed not found in this facility")
    if bed["status"] == "occupied":
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            detail="Bed is already occupied and cannot be held",
        )

    # Explicit pre-check plus the partial unique index as the backstop.
    existing = await db.execute(
        text(
            "SELECT id FROM core_crm.unit_holds WHERE bed_id = :bid AND status = 'active'"
        ),
        {"bid": bed_id},
    )
    if existing.mappings().first() is not None:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            detail="Bed already has an active hold",
        )

    hold_id = uuid4()
    try:
        await db.execute(
            text(
                "INSERT INTO core_crm.unit_holds ("
                "id, org_id, facility_id, prospect_id, bed_id, hold_type, "
                "deposit_amount_cents, status, expires_at, placed_by_user_id, "
                "created_at, updated_at"
                ") VALUES (:id, :org, :fac, :pid, :bid, :htype, :deposit, 'active', :expires, :actor, now(), now()) "
                "RETURNING *"
            ),
            {
                "id": hold_id,
                "org": org_id,
                "fac": facility_id,
                "pid": prospect_id,
                "bid": bed_id,
                "htype": hold_type,
                "deposit": int(deposit_amount_cents or 0),
                "expires": expires_at,
                "actor": user_id,
            },
        )
    except IntegrityError as exc:
        if getattr(getattr(exc, "orig", None), "pgcode", None) == "23505":
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                detail="Bed already has an active hold",
            ) from exc
        raise

    if hold_type == "deposit_hard" and STAGE_RANK.get(prospect["stage"], 0) < STAGE_RANK["deposit_hold"]:
        await _advance_stage(
            db,
            org_id=org_id,
            facility_id=facility_id,
            prospect_id=prospect_id,
            user_id=user_id,
            previous_stage=prospect["stage"],
            new_stage="deposit_hold",
        )

    await _insert_activity(
        db,
        org_id=org_id,
        facility_id=facility_id,
        prospect_id=prospect_id,
        user_id=user_id,
        activity_type="hold_placed",
        title=f"Unit hold placed ({hold_type})",
        notes=f"Bed {bed_id} held for prospect",
    )
    await db.commit()
    res = await db.execute(
        text("SELECT * FROM core_crm.unit_holds WHERE id = :id"),
        {"id": hold_id},
    )
    return dict(res.mappings().first())


async def release_unit_hold(
    db: AsyncSession,
    *,
    org_id: UUID,
    hold_id: UUID,
    user_id: UUID,
) -> dict[str, Any]:
    hold_res = await db.execute(
        text(
            "SELECT id, org_id, facility_id, prospect_id, status FROM core_crm.unit_holds "
            "WHERE id = :hid AND org_id = :org"
        ),
        {"hid": hold_id, "org": org_id},
    )
    hold = hold_res.mappings().first()
    if hold is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Hold not found")
    facility_id = hold["facility_id"]
    prospect_id = hold["prospect_id"]
    await _set_crm_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id)

    await db.execute(
        text(
            "UPDATE core_crm.unit_holds SET status = 'released', released_at = now(), "
            "updated_at = now() WHERE id = :hid AND status = 'active'"
        ),
        {"hid": hold_id},
    )
    await _insert_activity(
        db,
        org_id=org_id,
        facility_id=facility_id,
        prospect_id=prospect_id,
        user_id=user_id,
        activity_type="hold_released",
        title="Unit hold released",
        notes=f"Hold {hold_id} released",
    )
    await db.commit()
    res = await db.execute(
        text("SELECT * FROM core_crm.unit_holds WHERE id = :id"),
        {"id": hold_id},
    )
    return dict(res.mappings().first())


# ---------------------------------------------------------------------------
# Move-in checklist
# ---------------------------------------------------------------------------

async def update_checklist_item(
    db: AsyncSession,
    *,
    org_id: UUID,
    item_id: UUID,
    user_id: UUID,
    status: Optional[str] = None,
    notes: Optional[str] = None,
    document_ref: Optional[str] = None,
) -> dict[str, Any]:
    item_res = await db.execute(
        text(
            "SELECT id, org_id, facility_id, prospect_id, is_required, status FROM core_crm.move_in_checklists "
            "WHERE id = :iid AND org_id = :org"
        ),
        {"iid": item_id, "org": org_id},
    )
    item = item_res.mappings().first()
    if item is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Checklist item not found")
    facility_id = item["facility_id"]
    prospect_id = item["prospect_id"]
    await _set_crm_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id)

    sets = []
    params: dict[str, Any] = {"iid": item_id, "org": org_id}
    if status is not None:
        sets.append("status = :status")
        params["status"] = status
        if status == "completed":
            sets.append("completed_by_user_id = :actor, completed_at = now()")
            params["actor"] = user_id
    if notes is not None:
        sets.append("notes = :notes")
        params["notes"] = notes
    if document_ref is not None:
        sets.append("document_ref = :docref")
        params["docref"] = document_ref
    sets.append("updated_at = now()")
    if not sets:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="No fields to update")
    await db.execute(
        text(
            "UPDATE core_crm.move_in_checklists SET " + ", ".join(sets)
            + " WHERE id = :iid AND org_id = :org RETURNING *"
        ),
        params,
    )
    await db.commit()

    ready_for_conversion = False
    prospect = await _require_prospect(db, org_id, prospect_id)
    if (
        status in ("completed", "waived")
        and STAGE_RANK.get(prospect["stage"], 0) < STAGE_RANK["move_in_ready"]
    ):
        required = await db.execute(
            text(
                "SELECT count(*) FROM core_crm.move_in_checklists "
                "WHERE prospect_id = :pid AND org_id = :org AND is_required = TRUE "
                "AND status NOT IN ('completed', 'waived')"
            ),
            {"pid": prospect_id, "org": org_id},
        )
        if int(required.scalar()) == 0:
            await update_prospect(
                db, org_id=org_id, prospect_id=prospect_id,
                data={"stage": "move_in_ready"}, user_id=user_id,
            )
            ready_for_conversion = True

    return {"item_id": str(item_id), "status": status, "ready_for_conversion": ready_for_conversion}


# ---------------------------------------------------------------------------
# Shared-canvas AI pairing (crm_move_in)
# ---------------------------------------------------------------------------

async def start_or_get_crm_pairing_session(
    db: AsyncSession,
    *,
    org_id: UUID,
    facility_id: UUID,
    user_id: UUID,
    prospect_id: UUID,
) -> dict[str, Any]:
    """Return the active crm_move_in pairing session for a prospect, creating one
    seeded with the prospect's intake_summary_json if none exists."""
    prospect = await _require_prospect(db, org_id, prospect_id)
    await _set_crm_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id)

    existing_res = await db.execute(
        text(
            "SELECT id FROM core_ai.pairing_sessions WHERE org_id = :org AND facility_id = :fac "
            "AND entity_type = 'crm_move_in' AND entity_id = :pid AND status <> 'abandoned' "
            "ORDER BY updated_at DESC LIMIT 1"
        ),
        {"org": org_id, "fac": facility_id, "pid": prospect_id},
    )
    existing = existing_res.mappings().first()
    if existing:
        session_id = UUID(str(existing["id"]))
        return await get_pairing_session(db, org_id, session_id)

    agent_identity_id = await resolve_pairing_agent(db, org_id)
    canvas_state = {
        "prospect_id": str(prospect_id),
        "facility_id": str(facility_id),
        "intake_summary": prospect["intake_summary_json"] or {},
        "care_level_interest": None,
        "stage": prospect["stage"],
    }
    return await create_pairing_session(
        db,
        org_id=org_id,
        facility_id=facility_id,
        entity_type="crm_move_in",
        entity_id=prospect_id,
        resident_id=None,
        human_user_id=user_id,
        agent_identity_id=agent_identity_id,
        canvas_state=canvas_state,
        field_attributions={"prospect_id": "human", "facility_id": "human", "stage": "human"},
    )


# ---------------------------------------------------------------------------
# One-click atomic conversion: prospect -> resident
# ---------------------------------------------------------------------------

async def convert_prospect_to_resident(
    db: AsyncSession,
    *,
    org_id: UUID,
    facility_id: UUID,
    user_id: UUID,
    actor_role: str,
    prospect_id: UUID,
    bed_id: Optional[UUID] = None,
    override_incomplete_checklist: bool = False,
    resident_overrides: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Atomically convert a prospect into a core_census.residents row.

    Single transaction: resident insert, bed assignment, hold conversion,
    prospect stage flip, conversion activity log.
    """
    prospect = await _require_prospect(db, org_id, prospect_id)
    if prospect["converted_resident_id"] is not None or prospect["stage"] == "moved_in":
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            detail="Prospect is already converted to a resident",
        )
    if prospect["facility_id"] != facility_id:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            detail="Prospect is not assigned to this facility",
        )

    # Checklist gate: every is_required item must be completed or waived.
    if override_incomplete_checklist and actor_role not in ADMIN_ROLES:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            detail="Only admin roles may override an incomplete move-in checklist",
        )
    if not override_incomplete_checklist:
        incomplete_res = await db.execute(
            text(
                "SELECT count(*) FROM core_crm.move_in_checklists "
                "WHERE prospect_id = :pid AND org_id = :org AND is_required = TRUE "
                "AND status NOT IN ('completed', 'waived')"
            ),
            {"pid": prospect_id, "org": org_id},
        )
        if int(incomplete_res.scalar()) > 0:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                detail="Required move-in checklist items are incomplete; pass override_incomplete_checklist with an admin role to bypass",
            )

    # Resolve the target bed: explicit override or the prospect's active hold.
    target_bed_id = bed_id
    hold_id = None
    if target_bed_id is None:
        hold_res = await db.execute(
            text(
                "SELECT id, bed_id FROM core_crm.unit_holds "
                "WHERE prospect_id = :pid AND org_id = :org AND status = 'active' "
                "ORDER BY created_at DESC LIMIT 1 FOR UPDATE"
            ),
            {"pid": prospect_id, "org": org_id},
        )
        hold = hold_res.mappings().first()
        if hold is None:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                detail="No active unit hold to convert; pass bed_id to assign a specific bed",
            )
        hold_id = UUID(str(hold["id"]))
        target_bed_id = UUID(str(hold["bed_id"]))

    await _set_crm_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id)

    # Lock and validate the target bed within this transaction.
    bed_res = await db.execute(
        text(
            "SELECT id, status FROM core_census.beds "
            "WHERE id = :bid AND org_id = :org AND facility_id = :fac FOR UPDATE"
        ),
        {"bid": target_bed_id, "org": org_id, "fac": facility_id},
    )
    bed = bed_res.mappings().first()
    if bed is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Bed not found in this facility")
    if bed["status"] == "occupied":
        raise HTTPException(status.HTTP_409_CONFLICT, detail="Bed is already occupied")

    # Resident fields: prospect defaults, resident_overrides take precedence.
    overrides = resident_overrides or {}
    first_name = str(overrides.get("first_name") or prospect["first_name"] or "")
    last_name = str(overrides.get("last_name") or prospect["last_name"] or "")
    date_of_birth = overrides.get("date_of_birth")
    if not first_name or not last_name or date_of_birth is None:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            detail="first_name, last_name, and date_of_birth are required to create a resident",
        )

    # Generate an MRN if none supplied (unique per facility). Savepoint retry on
    # collision keeps the enclosing transaction intact.
    mrn = overrides.get("mrn")
    resident_id = None
    for _attempt in range(3):
        if mrn is None:
            mrn = f"MRN-{uuid4().hex[:10].upper()}"
        try:
            async with db.begin_nested():
                ins = await db.execute(
                    text(
                        "INSERT INTO core_census.residents ("
                        "id, org_id, facility_id, mrn, first_name, last_name, preferred_name, "
                        "date_of_birth, gender, code_status, care_level_tier, payer_type, "
                        "lease_or_residency_type, monthly_rate_cents, responsible_party, "
                        "primary_physician, pharmacy_name, allergies, diagnoses, diet_consistency, "
                        "fall_risk, isolation_precaution, status, current_bed_id, admitted_at, "
                        "created_at, updated_at"
                        ") VALUES "
                        "(:id, :org, :fac, :mrn, :first, :last, :pref, :dob, :gender, NULL, NULL, NULL, "
                        "'assisted_living', :rate, :party, NULL, NULL, '{}'::jsonb, '{}'::jsonb, NULL, "
                        "FALSE, FALSE, 'active', :bed, now(), now(), now()) RETURNING id"
                    ),
                    {
                        "id": uuid4(),
                        "org": org_id,
                        "fac": facility_id,
                        "mrn": mrn,
                        "first": first_name,
                        "last": last_name,
                        "pref": overrides.get("preferred_name") or prospect.get("preferred_name"),
                        "dob": date_of_birth,
                        "gender": overrides.get("gender"),
                        "rate": int(overrides.get("monthly_rate_cents") or prospect.get("monthly_budget_cents") or 0),
                        "party": json.dumps(
                            {
                                "name": prospect.get("primary_contact_name"),
                                "relation": prospect.get("primary_contact_relation"),
                                "phone": prospect.get("primary_contact_phone"),
                            }
                        ),
                        "bed": target_bed_id,
                    },
                )
                resident_id = UUID(str(ins.mappings().first()["id"]))
            break
        except IntegrityError as exc:
            if getattr(getattr(exc, "orig", None), "pgcode", None) != "23505":
                raise
            mrn = None  # regenerate and retry
    if resident_id is None:
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Could not generate a unique MRN after retries",
        )

    # Mark bed occupied.
    await db.execute(
        text(
            "UPDATE core_census.beds SET status = 'occupied', updated_at = now() "
            "WHERE id = :bid AND status <> 'occupied'"
        ),
        {"bid": target_bed_id},
    )

    # Convert the active hold (if any).
    if hold_id is not None:
        await db.execute(
            text(
                "UPDATE core_crm.unit_holds SET status = 'converted', released_at = now(), "
                "updated_at = now() WHERE id = :hid AND status = 'active'"
            ),
            {"hid": hold_id},
        )

    # Flip the prospect.
    await db.execute(
        text(
            "UPDATE core_crm.prospects SET stage = 'moved_in', converted_resident_id = :rid, "
            "converted_at = now(), updated_at = now() WHERE id = :pid AND stage <> 'moved_in'"
        ),
        {"rid": resident_id, "pid": prospect_id},
    )

    await _insert_activity(
        db,
        org_id=org_id,
        facility_id=facility_id,
        prospect_id=prospect_id,
        user_id=user_id,
        activity_type="converted",
        title="Prospect converted to resident",
        notes=f"Resident {resident_id} created and assigned to bed {target_bed_id}",
    )
    await db.commit()

    final_mrn = overrides.get("mrn") or mrn
    logger.info(
        "prospect converted prospect=%s resident=%s bed=%s org=%s",
        str(prospect_id), str(resident_id), str(target_bed_id), str(org_id),
    )
    return {
        "resident_id": str(resident_id),
        "bed_id": str(target_bed_id),
        "hold_id": str(hold_id) if hold_id else None,
        "prospect_id": str(prospect_id),
        "mrn": final_mrn,
        "stage": "moved_in",
    }
