# backend/app/api/v1/reports.py
# Symphony (care-platform) — Governed Medication & Clinical Reports (Wave B)
#
# All endpoints enforce strict RBAC, facility/org scoping, and log PHI_READ +
# REPORT_EXPORT entries to core_audit.ledger in the same transaction (AGENTS.md §4, §6).

import calendar
from datetime import date, datetime, time, timedelta, timezone
from typing import Any, Optional
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel
from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.api.v1.emar import _evaluate_vitals_hold_rule, _require_ctx_fields
from backend.app.core.rbac import require_any_role
from backend.app.core.shifts_and_cooldowns import resolve_facility_shift_config
from backend.app.db.session import apply_audit_context, get_db
from backend.app.models import Facility
from backend.app.models.core_org import MedCart
from backend.app.models.census import CensusResident
from backend.app.models.core_audit import LedgerEntry
from backend.app.models.emar import (
    EmarMedicationOrder,
    MedAdministration,
    MedicationOrderPart,
    VitalDefinition,
    VitalReading,
)

# Roles allowed to view standard clinical/medication reports
CLINICAL_REPORT_ROLES = [
    "director_nursing",
    "rph",
    "rn",
    "lpn",
    "np",
    "pa",
    "md",
    "do",
    "med_aide",
    "org_admin",
    "platform_super_admin",
    "super_admin",
]

# Controlled substance report strictly excludes med_aide and non-clinical roles
CONTROLLED_REPORT_ROLES = [
    "director_nursing",
    "rph",
    "rn",
    "lpn",
    "np",
    "pa",
    "md",
    "do",
    "org_admin",
    "platform_super_admin",
    "super_admin",
]

router = APIRouter(prefix="/api/v1/reports", tags=["reports"])


# ---------------------------------------------------------------------------
# Response Schemas
# ---------------------------------------------------------------------------


class MarGridCell(BaseModel):
    day: int
    administration_id: Optional[str] = None
    status: str  # given | held | refused | missed | late
    code: str  # G | H | R | M | L | PRN
    initials: str
    administered_by_name: str
    administered_at: datetime
    dose_given: Optional[str] = None
    hold_reason: Optional[str] = None
    notes: Optional[str] = None
    witness_name: Optional[str] = None
    witnessed_at: Optional[datetime] = None
    waste_quantity: Optional[str] = None
    waste_reason: Optional[str] = None


class MarGridRow(BaseModel):
    resident_id: str
    resident_name: str
    resident_mrn: Optional[str] = None
    order_id: str
    medication_name: str
    strength: Optional[str] = None
    dosage: Optional[str] = None
    route: Optional[str] = None
    frequency: Optional[str] = None
    order_type: str
    scheduled_time: str  # "08:00" or "PRN"
    is_controlled: bool = False
    dea_schedule: Optional[str] = None
    vitals_hold_rule: Optional[dict[str, Any]] = None
    cells: dict[int, MarGridCell] = {}


class MonthlyMarReportRead(BaseModel):
    facility_id: str
    year: int
    month: int
    days_in_month: int
    rows: list[MarGridRow]


class ExceptionReportItem(BaseModel):
    administration_id: str
    order_id: str
    resident_id: str
    resident_name: str
    resident_mrn: Optional[str] = None
    medication_name: str
    strength: Optional[str] = None
    status: str
    administered_at: datetime
    administered_by_name: str
    vitals_hold_rule: Optional[dict[str, Any]] = None
    vitals_snapshot: Optional[dict[str, Any]] = None
    hold_rule_tripped: bool = False
    hold_rule_reason: Optional[str] = None
    hold_rule_overridden: bool = False
    hold_override_reason: Optional[str] = None
    notes: Optional[str] = None


class ExceptionReportRead(BaseModel):
    facility_id: str
    start_date: date
    end_date: date
    total: int
    missed: int
    late: int
    held: int
    refused: int
    hold_rule_tripped_count: int
    hold_rule_overridden_count: int
    items: list[ExceptionReportItem]


class PrnEffectivenessItem(BaseModel):
    administration_id: str
    order_id: str
    resident_id: str
    resident_name: str
    resident_mrn: Optional[str] = None
    medication_name: str
    dose_given: Optional[str] = None
    administered_at: datetime
    administered_by_name: str
    prn_reason: Optional[str] = None
    prn_baseline_score: Optional[int] = None
    prn_followup_due_at: Optional[datetime] = None
    prn_followup_at: Optional[datetime] = None
    prn_followup_outcome: Optional[str] = None
    prn_followup_score: Optional[int] = None
    prn_followup_note: Optional[str] = None
    is_overdue: bool = False
    completed_on_time: Optional[bool] = None


class PrnEffectivenessReportRead(BaseModel):
    facility_id: str
    start_date: date
    end_date: date
    total_prn: int
    completed_count: int
    pending_count: int
    overdue_count: int
    on_time_count: int
    compliance_rate_pct: float
    outcome_counts: dict[str, int]
    items: list[PrnEffectivenessItem]


class ControlledAdminReportItem(BaseModel):
    administration_id: str
    order_id: str
    rx_number: Optional[str] = None
    resident_id: str
    resident_name: str
    resident_mrn: Optional[str] = None
    medication_name: str
    dea_schedule: Optional[str] = None
    status: str
    dose_given: Optional[str] = None
    administered_at: datetime
    administered_by_name: str
    witness_user_id: Optional[str] = None
    witness_name: Optional[str] = None
    witnessed_at: Optional[datetime] = None
    waste_quantity: Optional[str] = None
    waste_reason: Optional[str] = None


class ControlledDiscrepancyItem(BaseModel):
    event_id: str
    event_type: str
    created_at: datetime
    actor_role: Optional[str] = None
    details: dict[str, Any] = {}


class ControlledSubstanceReportRead(BaseModel):
    facility_id: str
    start_date: date
    end_date: date
    total_controlled_doses: int
    witnessed_count: int
    waste_events_count: int
    discrepancy_count: int
    administrations: list[ControlledAdminReportItem]
    discrepancies: list[ControlledDiscrepancyItem]


class VitalReportItem(BaseModel):
    reading_id: str
    resident_id: str
    resident_name: str
    resident_mrn: Optional[str] = None
    vital_definition_id: str
    vital_code: str
    vital_name: str
    value_numeric: Optional[float] = None
    value_text: Optional[str] = None
    unit: Optional[str] = None
    bp_display: Optional[str] = None
    order_id: Optional[str] = None
    medication_name: Optional[str] = None
    recorded_at: datetime
    notes: Optional[str] = None


class VitalsReportRead(BaseModel):
    facility_id: str
    start_date: date
    end_date: date
    total_readings: int
    items: list[VitalReportItem]


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _clinician_initials(name: Optional[str]) -> str:
    if not name or not name.strip():
        return "--"
    parts = [p for p in name.replace(",", " ").split() if p]
    if len(parts) == 1:
        return parts[0][:2].upper()
    return (parts[0][0] + parts[-1][0]).upper()


def _status_code(status_val: str, is_prn: bool) -> str:
    s = (status_val or "").lower()
    if s == "given":
        return "PRN" if is_prn else "G"
    if s == "held":
        return "H"
    if s == "refused":
        return "R"
    if s == "missed":
        return "M"
    if s == "late":
        return "L"
    return s[:1].upper() or "?"


def _date_bounds(
    start_date: Optional[date], end_date: Optional[date]
) -> tuple[date, date, datetime, datetime]:
    today = datetime.now(timezone.utc).date()
    end_d = end_date or today
    start_d = start_date or (end_d - timedelta(days=30))
    if start_d > end_d:
        start_d, end_d = end_d, start_d
    start_dt = datetime.combine(start_d, time.min, tzinfo=timezone.utc)
    end_dt = datetime.combine(end_d + timedelta(days=1), time.min, tzinfo=timezone.utc)
    return start_d, end_d, start_dt, end_dt


async def _resolve_clinical_facility(
    db: AsyncSession, ctx: dict, requested_facility_id: Optional[UUID]
) -> tuple[UUID, UUID, UUID]:
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    user_id = UUID(user_id_raw)
    org_id = UUID(org_id_raw)
    role = str(ctx.get("role") or "").lower()

    if requested_facility_id and str(requested_facility_id) != facility_id_raw:
        if role not in ("org_admin", "platform_super_admin", "super_admin"):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Cannot access reports for another facility",
            )
        target_facility_id = requested_facility_id
    else:
        target_facility_id = UUID(facility_id_raw)

    fac_res = await db.execute(
        select(Facility.clinical_enabled, Facility.org_id).where(
            Facility.id == target_facility_id
        )
    )
    row = fac_res.first()
    if not row or str(row[1]) != str(org_id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Facility not found in your organization",
        )
    if not row[0]:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Clinical reports are not available for non-clinical properties",
        )
    return user_id, org_id, target_facility_id


def _log_report_audit(
    db: AsyncSession,
    *,
    ctx: dict,
    user_id: UUID,
    org_id: UUID,
    facility_id: UUID,
    report_name: str,
    filters: dict[str, Any],
    row_count: int,
) -> None:
    """Log both PHI_READ and REPORT_EXPORT in core_audit.ledger (AGENTS.md §4, §6)."""
    session_id = UUID(ctx.get("session_id", "00000000-0000-0000-0000-000000000000"))
    actor_role = str(ctx.get("role") or "")
    channel = str(ctx.get("source_channel") or "api")
    meta = {"report": report_name, "filters": filters, "row_count": row_count}

    for ev_type in ("PHI_READ", "REPORT_EXPORT"):
        db.add(
            LedgerEntry(
                event_id=uuid4(),
                event_type=ev_type,
                actor_id=user_id,
                actor_role=actor_role,
                session_id=session_id,
                org_id=org_id,
                facility_id=facility_id,
                source_channel=channel,
                table_name="core_reports",
                record_id=facility_id,
                operation="READ",
                new_values=meta,
            )
        )


# ---------------------------------------------------------------------------
# 1. Monthly MAR / MAR History Grid
# ---------------------------------------------------------------------------


@router.get("/monthly-mar", response_model=MonthlyMarReportRead)
async def get_monthly_mar_report(
    year: int = Query(..., ge=2020, le=2100),
    month: int = Query(..., ge=1, le=12),
    resident_id: Optional[UUID] = Query(None),
    facility_id: Optional[UUID] = Query(None),
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(CLINICAL_REPORT_ROLES),
):
    """Resident × Day-of-Month × Scheduled Time Monthly MAR grid."""
    user_id, org_id, target_facility_id = await _resolve_clinical_facility(
        db, ctx, facility_id
    )
    days_in_month = calendar.monthrange(year, month)[1]
    start_dt = datetime(year, month, 1, tzinfo=timezone.utc)
    end_dt = (
        datetime(year + 1, 1, 1, tzinfo=timezone.utc)
        if month == 12
        else datetime(year, month + 1, 1, tzinfo=timezone.utc)
    )

    async with apply_audit_context(
        db,
        actor_id=str(user_id),
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=str(org_id),
        facility_id=str(target_facility_id),
        source_channel=ctx.get("source_channel", "api"),
    ):
        ord_q = (
            select(EmarMedicationOrder, CensusResident)
            .join(CensusResident, CensusResident.id == EmarMedicationOrder.resident_id)
            .where(
                EmarMedicationOrder.facility_id == target_facility_id,
                EmarMedicationOrder.status.in_(["active", "held"]),
            )
        )
        if resident_id:
            ord_q = ord_q.where(EmarMedicationOrder.resident_id == resident_id)
        ord_res = await db.execute(
            ord_q.order_by(CensusResident.last_name, EmarMedicationOrder.medication_name)
        )
        order_pairs = ord_res.all()

        adm_q = select(MedAdministration).where(
            MedAdministration.facility_id == target_facility_id,
            MedAdministration.administered_at >= start_dt,
            MedAdministration.administered_at < end_dt,
        )
        if resident_id:
            adm_q = adm_q.where(MedAdministration.resident_id == resident_id)
        adm_res = await db.execute(adm_q.order_by(MedAdministration.administered_at.asc()))
        admins = adm_res.scalars().all()

        # Index administrations by (order_id, scheduled_slot)
        admins_by_order: dict[UUID, list[MedAdministration]] = {}
        for a in admins:
            admins_by_order.setdefault(a.order_id, []).append(a)

        rows: list[MarGridRow] = []
        for order, resident in order_pairs:
            is_prn = (order.order_type or "").lower() == "prn"
            slots = list(order.schedules or []) if not is_prn else ["PRN"]
            if not slots:
                slots = ["PRN" if is_prn else "08:00"]

            order_admins = admins_by_order.get(order.id, [])
            for slot in slots:
                cells: dict[int, MarGridCell] = {}
                for a in order_admins:
                    adm_slot = (
                        "PRN"
                        if is_prn
                        else (
                            a.scheduled_time.strftime("%H:%M")
                            if a.scheduled_time
                            else slots[0]
                        )
                    )
                    if adm_slot != slot and len(slots) > 1:
                        continue
                    day_num = a.administered_at.day
                    cells[day_num] = MarGridCell(
                        day=day_num,
                        administration_id=str(a.id),
                        status=a.status,
                        code=_status_code(a.status, is_prn),
                        initials=_clinician_initials(a.administered_by_name),
                        administered_by_name=a.administered_by_name,
                        administered_at=a.administered_at,
                        dose_given=a.dose_given,
                        hold_reason=a.hold_override_reason or (a.notes if a.status == "held" else None),
                        notes=a.notes,
                        witness_name=getattr(a, "witness_name", None),
                        witnessed_at=getattr(a, "witnessed_at", None),
                        waste_quantity=getattr(a, "waste_quantity", None),
                        waste_reason=getattr(a, "waste_reason", None),
                    )
                rows.append(
                    MarGridRow(
                        resident_id=str(resident.id),
                        resident_name=f"{resident.first_name} {resident.last_name}",
                        resident_mrn=resident.mrn,
                        order_id=str(order.id),
                        medication_name=order.medication_name,
                        strength=order.strength,
                        dosage=order.dosage,
                        route=order.route,
                        frequency=order.frequency,
                        order_type=order.order_type or "scheduled",
                        scheduled_time=str(slot),
                        is_controlled=bool(order.is_controlled),
                        dea_schedule=order.dea_schedule,
                        vitals_hold_rule=order.vitals_hold_rule,
                        cells=cells,
                    )
                )

        _log_report_audit(
            db,
            ctx=ctx,
            user_id=user_id,
            org_id=org_id,
            facility_id=target_facility_id,
            report_name="monthly_mar",
            filters={"year": year, "month": month, "resident_id": str(resident_id) if resident_id else None},
            row_count=len(rows),
        )
        await db.commit()

        return MonthlyMarReportRead(
            facility_id=str(target_facility_id),
            year=year,
            month=month,
            days_in_month=days_in_month,
            rows=rows,
        )


# ---------------------------------------------------------------------------
# 2. Exception & Hold-Rule Override Report
# ---------------------------------------------------------------------------


@router.get("/exceptions", response_model=ExceptionReportRead)
async def get_exception_report(
    start_date: Optional[date] = Query(None),
    end_date: Optional[date] = Query(None),
    resident_id: Optional[UUID] = Query(None),
    facility_id: Optional[UUID] = Query(None),
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(CLINICAL_REPORT_ROLES),
):
    """Lists missed, late, held, refused administrations and vitals hold-rule overrides."""
    user_id, org_id, target_facility_id = await _resolve_clinical_facility(
        db, ctx, facility_id
    )
    start_d, end_d, start_dt, end_dt = _date_bounds(start_date, end_date)

    async with apply_audit_context(
        db,
        actor_id=str(user_id),
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=str(org_id),
        facility_id=str(target_facility_id),
        source_channel=ctx.get("source_channel", "api"),
    ):
        q = (
            select(MedAdministration, EmarMedicationOrder, CensusResident)
            .join(EmarMedicationOrder, EmarMedicationOrder.id == MedAdministration.order_id)
            .join(CensusResident, CensusResident.id == MedAdministration.resident_id)
            .where(
                MedAdministration.facility_id == target_facility_id,
                MedAdministration.administered_at >= start_dt,
                MedAdministration.administered_at < end_dt,
                or_(
                    MedAdministration.status.in_(["missed", "late", "held", "refused"]),
                    MedAdministration.hold_override_reason.is_not(None),
                ),
            )
        )
        if resident_id:
            q = q.where(MedAdministration.resident_id == resident_id)
        res = await db.execute(q.order_by(MedAdministration.administered_at.desc()))
        rows = res.all()

        counts = {"missed": 0, "late": 0, "held": 0, "refused": 0}
        tripped_count = 0
        overridden_count = 0
        items: list[ExceptionReportItem] = []

        for admin, order, resident in rows:
            st = (admin.status or "").lower()
            if st in counts:
                counts[st] += 1
            tripped, reason = _evaluate_vitals_hold_rule(
                order.vitals_hold_rule, admin.vitals_snapshot
            )
            overridden = bool(
                admin.hold_override_reason and admin.hold_override_reason.strip()
            ) or bool(tripped and st == "given")
            if tripped:
                tripped_count += 1
            if overridden:
                overridden_count += 1
            items.append(
                ExceptionReportItem(
                    administration_id=str(admin.id),
                    order_id=str(order.id),
                    resident_id=str(resident.id),
                    resident_name=f"{resident.first_name} {resident.last_name}",
                    resident_mrn=resident.mrn,
                    medication_name=order.medication_name,
                    strength=order.strength,
                    status=admin.status,
                    administered_at=admin.administered_at,
                    administered_by_name=admin.administered_by_name,
                    vitals_hold_rule=order.vitals_hold_rule,
                    vitals_snapshot=admin.vitals_snapshot,
                    hold_rule_tripped=tripped,
                    hold_rule_reason=reason,
                    hold_rule_overridden=overridden,
                    hold_override_reason=admin.hold_override_reason,
                    notes=admin.notes,
                )
            )

        _log_report_audit(
            db,
            ctx=ctx,
            user_id=user_id,
            org_id=org_id,
            facility_id=target_facility_id,
            report_name="exceptions",
            filters={
                "start_date": start_d.isoformat(),
                "end_date": end_d.isoformat(),
                "resident_id": str(resident_id) if resident_id else None,
            },
            row_count=len(items),
        )
        await db.commit()

        return ExceptionReportRead(
            facility_id=str(target_facility_id),
            start_date=start_d,
            end_date=end_d,
            total=len(items),
            missed=counts["missed"],
            late=counts["late"],
            held=counts["held"],
            refused=counts["refused"],
            hold_rule_tripped_count=tripped_count,
            hold_rule_overridden_count=overridden_count,
            items=items,
        )


# ---------------------------------------------------------------------------
# 3. PRN Effectiveness Report
# ---------------------------------------------------------------------------


@router.get("/prn-effectiveness", response_model=PrnEffectivenessReportRead)
async def get_prn_effectiveness_report(
    start_date: Optional[date] = Query(None),
    end_date: Optional[date] = Query(None),
    resident_id: Optional[UUID] = Query(None),
    facility_id: Optional[UUID] = Query(None),
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(CLINICAL_REPORT_ROLES),
):
    """PRN administrations with indication, baseline/follow-up scores, outcome, and compliance rate."""
    user_id, org_id, target_facility_id = await _resolve_clinical_facility(
        db, ctx, facility_id
    )
    start_d, end_d, start_dt, end_dt = _date_bounds(start_date, end_date)
    now = datetime.now(timezone.utc)

    async with apply_audit_context(
        db,
        actor_id=str(user_id),
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=str(org_id),
        facility_id=str(target_facility_id),
        source_channel=ctx.get("source_channel", "api"),
    ):
        q = (
            select(MedAdministration, EmarMedicationOrder, CensusResident)
            .join(EmarMedicationOrder, EmarMedicationOrder.id == MedAdministration.order_id)
            .join(CensusResident, CensusResident.id == MedAdministration.resident_id)
            .where(
                MedAdministration.facility_id == target_facility_id,
                MedAdministration.administered_at >= start_dt,
                MedAdministration.administered_at < end_dt,
                or_(
                    EmarMedicationOrder.order_type == "prn",
                    MedAdministration.prn_reason.is_not(None),
                    MedAdministration.prn_followup_due_at.is_not(None),
                ),
            )
        )
        if resident_id:
            q = q.where(MedAdministration.resident_id == resident_id)
        res = await db.execute(q.order_by(MedAdministration.administered_at.desc()))
        rows = res.all()

        completed_count = 0
        pending_count = 0
        overdue_count = 0
        on_time_count = 0
        outcome_counts = {"effective": 0, "partially_effective": 0, "ineffective": 0}
        items: list[PrnEffectivenessItem] = []

        for admin, order, resident in rows:
            due_at = admin.prn_followup_due_at
            fu_at = admin.prn_followup_at
            outcome = getattr(admin, "prn_followup_outcome", None)
            if fu_at is not None:
                completed_count += 1
                on_time = bool(due_at is None or fu_at <= due_at)
                if on_time:
                    on_time_count += 1
                is_overdue = False
                if outcome in outcome_counts:
                    outcome_counts[outcome] += 1
            else:
                pending_count += 1
                on_time = None
                is_overdue = bool(due_at and due_at < now)
                if is_overdue:
                    overdue_count += 1

            items.append(
                PrnEffectivenessItem(
                    administration_id=str(admin.id),
                    order_id=str(order.id),
                    resident_id=str(resident.id),
                    resident_name=f"{resident.first_name} {resident.last_name}",
                    resident_mrn=resident.mrn,
                    medication_name=order.medication_name,
                    dose_given=admin.dose_given,
                    administered_at=admin.administered_at,
                    administered_by_name=admin.administered_by_name,
                    prn_reason=admin.prn_reason,
                    prn_baseline_score=getattr(admin, "prn_baseline_score", None),
                    prn_followup_due_at=due_at,
                    prn_followup_at=fu_at,
                    prn_followup_outcome=outcome,
                    prn_followup_score=getattr(admin, "prn_followup_score", None),
                    prn_followup_note=admin.prn_followup_note,
                    is_overdue=is_overdue,
                    completed_on_time=on_time,
                )
            )

        total_prn = len(items)
        compliance_rate_pct = (
            round((completed_count / total_prn) * 100.0, 1) if total_prn > 0 else 100.0
        )

        _log_report_audit(
            db,
            ctx=ctx,
            user_id=user_id,
            org_id=org_id,
            facility_id=target_facility_id,
            report_name="prn_effectiveness",
            filters={
                "start_date": start_d.isoformat(),
                "end_date": end_d.isoformat(),
                "resident_id": str(resident_id) if resident_id else None,
            },
            row_count=total_prn,
        )
        await db.commit()

        return PrnEffectivenessReportRead(
            facility_id=str(target_facility_id),
            start_date=start_d,
            end_date=end_d,
            total_prn=total_prn,
            completed_count=completed_count,
            pending_count=pending_count,
            overdue_count=overdue_count,
            on_time_count=on_time_count,
            compliance_rate_pct=compliance_rate_pct,
            outcome_counts=outcome_counts,
            items=items,
        )


# ---------------------------------------------------------------------------
# 4. Controlled Substance & Audit Ledger Report
# ---------------------------------------------------------------------------


@router.get("/controlled-substances", response_model=ControlledSubstanceReportRead)
async def get_controlled_substance_report(
    start_date: Optional[date] = Query(None),
    end_date: Optional[date] = Query(None),
    resident_id: Optional[UUID] = Query(None),
    facility_id: Optional[UUID] = Query(None),
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(CONTROLLED_REPORT_ROLES),
):
    """Controlled administrations, distinct witness co-signers, waste records, and count discrepancies."""
    user_id, org_id, target_facility_id = await _resolve_clinical_facility(
        db, ctx, facility_id
    )
    start_d, end_d, start_dt, end_dt = _date_bounds(start_date, end_date)

    async with apply_audit_context(
        db,
        actor_id=str(user_id),
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=str(org_id),
        facility_id=str(target_facility_id),
        source_channel=ctx.get("source_channel", "api"),
    ):
        q = (
            select(MedAdministration, EmarMedicationOrder, CensusResident)
            .join(EmarMedicationOrder, EmarMedicationOrder.id == MedAdministration.order_id)
            .join(CensusResident, CensusResident.id == MedAdministration.resident_id)
            .where(
                MedAdministration.facility_id == target_facility_id,
                EmarMedicationOrder.is_controlled == True,  # noqa: E712
                MedAdministration.administered_at >= start_dt,
                MedAdministration.administered_at < end_dt,
            )
        )
        if resident_id:
            q = q.where(MedAdministration.resident_id == resident_id)
        res = await db.execute(q.order_by(MedAdministration.administered_at.desc()))
        rows = res.all()

        administrations: list[ControlledAdminReportItem] = []
        witnessed_count = 0
        waste_events_count = 0

        for admin, order, resident in rows:
            if admin.witness_user_id or admin.witness_name:
                witnessed_count += 1
            waste_qty = getattr(admin, "waste_quantity", None)
            if waste_qty:
                waste_events_count += 1
            administrations.append(
                ControlledAdminReportItem(
                    administration_id=str(admin.id),
                    order_id=str(order.id),
                    rx_number=order.rx_number,
                    resident_id=str(resident.id),
                    resident_name=f"{resident.first_name} {resident.last_name}",
                    resident_mrn=resident.mrn,
                    medication_name=order.medication_name,
                    dea_schedule=order.dea_schedule,
                    status=admin.status,
                    dose_given=admin.dose_given,
                    administered_at=admin.administered_at,
                    administered_by_name=admin.administered_by_name,
                    witness_user_id=str(admin.witness_user_id) if admin.witness_user_id else None,
                    witness_name=admin.witness_name,
                    witnessed_at=getattr(admin, "witnessed_at", None),
                    waste_quantity=waste_qty,
                    waste_reason=getattr(admin, "waste_reason", None),
                )
            )

        # Controlled count discrepancies from core_audit.ledger
        disc_res = await db.execute(
            select(LedgerEntry)
            .where(
                LedgerEntry.facility_id == target_facility_id,
                LedgerEntry.created_at >= start_dt,
                LedgerEntry.created_at < end_dt,
                LedgerEntry.event_type.in_(
                    [
                        "narcotic_count_discrepancy",
                        "controlled_count_discrepancy",
                        "diversion_alert",
                    ]
                ),
            )
            .order_by(LedgerEntry.created_at.desc())
        )
        disc_rows = disc_res.scalars().all()
        discrepancies = [
            ControlledDiscrepancyItem(
                event_id=str(d.event_id),
                event_type=d.event_type,
                created_at=d.created_at,
                actor_role=d.actor_role,
                details=d.new_values or {},
            )
            for d in disc_rows
        ]

        _log_report_audit(
            db,
            ctx=ctx,
            user_id=user_id,
            org_id=org_id,
            facility_id=target_facility_id,
            report_name="controlled_substances",
            filters={
                "start_date": start_d.isoformat(),
                "end_date": end_d.isoformat(),
                "resident_id": str(resident_id) if resident_id else None,
            },
            row_count=len(administrations) + len(discrepancies),
        )
        await db.commit()

        return ControlledSubstanceReportRead(
            facility_id=str(target_facility_id),
            start_date=start_d,
            end_date=end_d,
            total_controlled_doses=len(administrations),
            witnessed_count=witnessed_count,
            waste_events_count=waste_events_count,
            discrepancy_count=len(discrepancies),
            administrations=administrations,
            discrepancies=discrepancies,
        )


# ---------------------------------------------------------------------------
# 5. Expanded Vitals Report (persisted vital_definition_id rows + composite BP)
# ---------------------------------------------------------------------------


@router.get("/vitals", response_model=VitalsReportRead)
async def get_vitals_report(
    start_date: Optional[date] = Query(None),
    end_date: Optional[date] = Query(None),
    resident_id: Optional[UUID] = Query(None),
    vital_definition_id: Optional[UUID] = Query(None),
    facility_id: Optional[UUID] = Query(None),
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(CLINICAL_REPORT_ROLES),
):
    """Persisted vital_definition_id readings (including composite BP pairs & med-pass vitals)."""
    user_id, org_id, target_facility_id = await _resolve_clinical_facility(
        db, ctx, facility_id
    )
    start_d, end_d, start_dt, end_dt = _date_bounds(start_date, end_date)

    async with apply_audit_context(
        db,
        actor_id=str(user_id),
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=str(org_id),
        facility_id=str(target_facility_id),
        source_channel=ctx.get("source_channel", "api"),
    ):
        q = (
            select(VitalReading, VitalDefinition, CensusResident, EmarMedicationOrder)
            .join(VitalDefinition, VitalDefinition.id == VitalReading.vital_definition_id)
            .join(CensusResident, CensusResident.id == VitalReading.resident_id)
            .outerjoin(EmarMedicationOrder, EmarMedicationOrder.id == VitalReading.order_id)
            .where(
                VitalReading.facility_id == target_facility_id,
                VitalReading.recorded_at >= start_dt,
                VitalReading.recorded_at < end_dt,
            )
        )
        if resident_id:
            q = q.where(VitalReading.resident_id == resident_id)
        if vital_definition_id:
            q = q.where(VitalReading.vital_definition_id == vital_definition_id)

        res = await db.execute(q.order_by(VitalReading.recorded_at.desc()))
        rows = res.all()

        # Pair composite BP readings (sbp + dbp for same resident/order within 60s)
        dbp_lookup: list[tuple[UUID, Optional[UUID], datetime, float]] = []
        for vr, vd, _res_row, _ord_row in rows:
            if vd.code.lower() in ("dbp", "bp_diastolic") and vr.value_numeric is not None:
                dbp_lookup.append((vr.resident_id, vr.order_id, vr.recorded_at, float(vr.value_numeric)))

        items: list[VitalReportItem] = []
        for vr, vd, resident, order in rows:
            bp_display = None
            if vd.code.lower() in ("sbp", "bp_systolic") and vr.value_numeric is not None:
                for res_id, ord_id, rec_at, dbp_val in dbp_lookup:
                    if (
                        res_id == vr.resident_id
                        and ord_id == vr.order_id
                        and abs((rec_at - vr.recorded_at).total_seconds()) <= 60
                    ):
                        bp_display = f"{float(vr.value_numeric):g}/{dbp_val:g} {vr.unit or vd.unit or 'mmHg'}".strip()
                        break

            items.append(
                VitalReportItem(
                    reading_id=str(vr.id),
                    resident_id=str(resident.id),
                    resident_name=f"{resident.first_name} {resident.last_name}",
                    resident_mrn=resident.mrn,
                    vital_definition_id=str(vd.id),
                    vital_code=vd.code,
                    vital_name=vd.name,
                    value_numeric=vr.value_numeric,
                    value_text=vr.value_text,
                    unit=vr.unit or vd.unit,
                    bp_display=bp_display,
                    order_id=str(order.id) if order else None,
                    medication_name=order.medication_name if order else None,
                    recorded_at=vr.recorded_at,
                    notes=vr.notes,
                )
            )

        _log_report_audit(
            db,
            ctx=ctx,
            user_id=user_id,
            org_id=org_id,
            facility_id=target_facility_id,
            report_name="vitals",
            filters={
                "start_date": start_d.isoformat(),
                "end_date": end_d.isoformat(),
                "resident_id": str(resident_id) if resident_id else None,
                "vital_definition_id": str(vital_definition_id) if vital_definition_id else None,
            },
            row_count=len(items),
        )
        await db.commit()

        return VitalsReportRead(
            facility_id=str(target_facility_id),
            start_date=start_d,
            end_date=end_d,
            total_readings=len(items),
            items=items,
        )


# ---------------------------------------------------------------------------
# 6. Missed Meds & Variances (MAR Holes) Report
# ---------------------------------------------------------------------------


class MissedVariancesSummary(BaseModel):
    expected_slots: int
    charted_slots: int
    open_mar_holes: int
    documented_missed: int
    timing_variances: int
    completion_rate_pct: float


class MissedVarianceRow(BaseModel):
    variance_type: str  # "mar_hole" | "documented_missed" | "late" | "early"
    resident_id: str
    resident_name: str
    mrn: Optional[str] = None
    order_id: str
    order_part_id: Optional[str] = None
    medication_name: str
    rx_number: Optional[str] = None
    scheduled_date: date
    scheduled_time: str  # "HH:MM"
    administered_at: Optional[datetime] = None
    minutes_variance: Optional[int] = None
    clinician_name: Optional[str] = None
    reason: Optional[str] = None
    is_late_entry: bool = False


class MissedVariancesReportRead(BaseModel):
    facility_id: str
    start_date: date
    end_date: date
    summary: MissedVariancesSummary
    rows: list[MissedVarianceRow]


_WEEKDAY_ABBR = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")


def _parse_hhmm(slot: str) -> Optional[tuple[int, int]]:
    try:
        parts = str(slot).strip().split(":")
        h, m = int(parts[0]), int(parts[1])
        if 0 <= h <= 23 and 0 <= m <= 59:
            return h, m
    except Exception:
        pass
    return None


@router.get("/missed-variances", response_model=MissedVariancesReportRead)
async def get_missed_variances_report(
    start_date: Optional[date] = Query(None),
    end_date: Optional[date] = Query(None),
    resident_id: Optional[UUID] = Query(None),
    med_cart_id: Optional[UUID] = Query(None),
    station_id: Optional[UUID] = Query(None),
    variance_type: str = Query("all", pattern="^(all|hole|missed|timing_variance)$"),
    grace_minutes: Optional[int] = Query(None, ge=0, le=240),
    facility_id: Optional[UUID] = Query(None),
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(CLINICAL_REPORT_ROLES),
):
    """Detect open MAR holes (uncharted past scheduled slots), documented missed doses,
    and timing variances (early/late outside grace window) across active scheduled orders."""
    user_id, org_id, target_facility_id = await _resolve_clinical_facility(
        db, ctx, facility_id
    )
    start_d, end_d, start_dt, end_dt = _date_bounds(start_date, end_date)
    now = datetime.now(timezone.utc)

    # Resolve active FAC ID's pass-window grace minutes (early / late)
    explicit_grace = grace_minutes if isinstance(grace_minutes, int) else None
    if explicit_grace is not None:
        early_grace_minutes = explicit_grace
        late_grace_minutes = explicit_grace
    else:
        shift_cfg = await resolve_facility_shift_config(db, org_id, target_facility_id)
        early_grace_minutes = int(shift_cfg.get("early_grace_minutes", 60))
        late_grace_minutes = int(shift_cfg.get("late_grace_minutes", 60))

    async with apply_audit_context(
        db,
        actor_id=str(user_id),
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=str(org_id),
        facility_id=str(target_facility_id),
        source_channel=ctx.get("source_channel", "api"),
    ):
        ord_q = (
            select(EmarMedicationOrder, CensusResident)
            .join(CensusResident, CensusResident.id == EmarMedicationOrder.resident_id)
            .where(
                EmarMedicationOrder.facility_id == target_facility_id,
                EmarMedicationOrder.status.in_(["active", "held"]),
            )
        )
        if resident_id:
            ord_q = ord_q.where(EmarMedicationOrder.resident_id == resident_id)
        if med_cart_id:
            ord_q = ord_q.where(CensusResident.med_cart_id == med_cart_id)
        if station_id:
            ord_q = ord_q.where(
                CensusResident.med_cart_id.in_(
                    select(MedCart.id).where(
                        MedCart.station_id == station_id,
                        MedCart.is_active == True,  # noqa: E712
                    )
                )
            )
        ord_res = await db.execute(ord_q)
        order_pairs = ord_res.all()

        order_ids = [o.id for o, _r in order_pairs]
        parts_by_order: dict[UUID, list[MedicationOrderPart]] = {}
        if order_ids:
            parts_res = await db.execute(
                select(MedicationOrderPart).where(
                    MedicationOrderPart.order_id.in_(order_ids),
                    MedicationOrderPart.status == "active",
                )
            )
            for p in parts_res.scalars().all():
                parts_by_order.setdefault(p.order_id, []).append(p)

        # Fetch administrations in window (plus 1-day buffer for late entries charted later)
        adm_q = select(MedAdministration).where(
            MedAdministration.facility_id == target_facility_id,
            or_(
                and_(
                    MedAdministration.scheduled_time.is_not(None),
                    MedAdministration.scheduled_time >= start_dt,
                    MedAdministration.scheduled_time < end_dt,
                ),
                and_(
                    MedAdministration.administered_at >= start_dt,
                    MedAdministration.administered_at < end_dt + timedelta(days=1),
                ),
            ),
        )
        if resident_id:
            adm_q = adm_q.where(MedAdministration.resident_id == resident_id)
        adm_res = await db.execute(adm_q)
        admins = adm_res.scalars().all()

        admins_by_order: dict[UUID, list[MedAdministration]] = {}
        for a in admins:
            admins_by_order.setdefault(a.order_id, []).append(a)

        expected_slots = 0
        charted_slots = 0
        open_mar_holes = 0
        documented_missed = 0
        timing_variances = 0
        all_rows: list[MissedVarianceRow] = []

        for order, resident in order_pairs:
            order_parts = parts_by_order.get(order.id, [])
            # Build schedule specs from parts if present, else fall back to parent order
            specs: list[dict[str, Any]] = []
            if order_parts:
                for p in order_parts:
                    if (p.part_type or "").lower() == "prn":
                        continue
                    times = list(p.scheduled_times or [])
                    if not times:
                        continue
                    specs.append(
                        {
                            "part_id": p.id,
                            "times": times,
                            "start_date": p.start_date or order.start_date,
                            "end_date": p.end_date or order.end_date,
                            "weekdays": list(p.weekly_weekdays or order.weekly_weekdays or []),
                        }
                    )
            else:
                if (order.order_type or "").lower() != "prn":
                    times = list(order.schedules or [])
                    if times:
                        specs.append(
                            {
                                "part_id": None,
                                "times": times,
                                "start_date": order.start_date,
                                "end_date": order.end_date,
                                "weekdays": list(order.weekly_weekdays or []),
                            }
                        )

            order_admins = admins_by_order.get(order.id, [])
            used_admin_ids: set[UUID] = set()

            cur_day = start_d
            while cur_day <= end_d:
                day_abbr = _WEEKDAY_ABBR[cur_day.weekday()]
                for spec in specs:
                    if spec["start_date"] and cur_day < spec["start_date"]:
                        continue
                    if spec["end_date"] and cur_day > spec["end_date"]:
                        continue
                    if spec["weekdays"] and day_abbr not in spec["weekdays"]:
                        continue

                    for slot_str in spec["times"]:
                        hm = _parse_hhmm(slot_str)
                        if not hm:
                            continue
                        slot_dt = datetime(
                            cur_day.year, cur_day.month, cur_day.day, hm[0], hm[1], tzinfo=timezone.utc
                        )
                        # Exclude future slots and slots still within the late pass grace window
                        if slot_dt + timedelta(minutes=late_grace_minutes) > now:
                            continue

                        expected_slots += 1
                        hhmm_norm = f"{hm[0]:02d}:{hm[1]:02d}"

                        # Match an administration for this expected slot
                        matched_admin: Optional[MedAdministration] = None
                        for a in order_admins:
                            if a.id in used_admin_ids:
                                continue
                            if spec["part_id"] and a.order_part_id and a.order_part_id != spec["part_id"]:
                                continue
                            ref_dt = a.scheduled_time or a.administered_at
                            if ref_dt.date() != cur_day:
                                continue
                            if a.scheduled_time is not None:
                                if a.scheduled_time.strftime("%H:%M") == hhmm_norm:
                                    matched_admin = a
                                    break
                            else:
                                # Match nearest administration within +/- 4 hours of slot
                                if abs((a.administered_at - slot_dt).total_seconds()) <= 4 * 3600:
                                    matched_admin = a
                                    break

                        if matched_admin is None:
                            open_mar_holes += 1
                            all_rows.append(
                                MissedVarianceRow(
                                    variance_type="mar_hole",
                                    resident_id=str(resident.id),
                                    resident_name=f"{resident.first_name} {resident.last_name}",
                                    mrn=resident.mrn,
                                    order_id=str(order.id),
                                    order_part_id=str(spec["part_id"]) if spec["part_id"] else None,
                                    medication_name=order.medication_name,
                                    rx_number=order.rx_number,
                                    scheduled_date=cur_day,
                                    scheduled_time=hhmm_norm,
                                    administered_at=None,
                                    minutes_variance=None,
                                    clinician_name=None,
                                    reason="Uncharted past scheduled dose",
                                    is_late_entry=False,
                                )
                            )
                        else:
                            used_admin_ids.add(matched_admin.id)
                            charted_slots += 1
                            st_lower = (matched_admin.status or "").lower()
                            diff_min = int(
                                round((matched_admin.administered_at - slot_dt).total_seconds() / 60.0)
                            )
                            if st_lower == "missed":
                                documented_missed += 1
                                all_rows.append(
                                    MissedVarianceRow(
                                        variance_type="documented_missed",
                                        resident_id=str(resident.id),
                                        resident_name=f"{resident.first_name} {resident.last_name}",
                                        mrn=resident.mrn,
                                        order_id=str(order.id),
                                        order_part_id=str(spec["part_id"]) if spec["part_id"] else None,
                                        medication_name=order.medication_name,
                                        rx_number=order.rx_number,
                                        scheduled_date=cur_day,
                                        scheduled_time=hhmm_norm,
                                        administered_at=matched_admin.administered_at,
                                        minutes_variance=diff_min,
                                        clinician_name=matched_admin.administered_by_name,
                                        reason=getattr(matched_admin, "late_entry_reason", None) or matched_admin.notes,
                                        is_late_entry=bool(getattr(matched_admin, "is_late_entry", False)),
                                    )
                                )
                            elif (
                                (diff_min > late_grace_minutes or diff_min < -early_grace_minutes)
                                and not getattr(matched_admin, "is_late_entry", False)
                            ):
                                timing_variances += 1
                                all_rows.append(
                                    MissedVarianceRow(
                                        variance_type="late" if diff_min > late_grace_minutes else "early",
                                        resident_id=str(resident.id),
                                        resident_name=f"{resident.first_name} {resident.last_name}",
                                        mrn=resident.mrn,
                                        order_id=str(order.id),
                                        order_part_id=str(spec["part_id"]) if spec["part_id"] else None,
                                        medication_name=order.medication_name,
                                        rx_number=order.rx_number,
                                        scheduled_date=cur_day,
                                        scheduled_time=hhmm_norm,
                                        administered_at=matched_admin.administered_at,
                                        minutes_variance=diff_min,
                                        clinician_name=matched_admin.administered_by_name,
                                        reason=matched_admin.notes,
                                        is_late_entry=False,
                                    )
                                )
                cur_day += timedelta(days=1)

        if variance_type == "hole":
            filtered_rows = [r for r in all_rows if r.variance_type == "mar_hole"]
        elif variance_type == "missed":
            filtered_rows = [r for r in all_rows if r.variance_type == "documented_missed"]
        elif variance_type == "timing_variance":
            filtered_rows = [r for r in all_rows if r.variance_type in ("late", "early")]
        else:
            filtered_rows = all_rows

        filtered_rows.sort(key=lambda r: (r.scheduled_date, r.scheduled_time), reverse=True)
        completion_rate_pct = (
            round((charted_slots / expected_slots) * 100.0, 1) if expected_slots > 0 else 100.0
        )

        _log_report_audit(
            db,
            ctx=ctx,
            user_id=user_id,
            org_id=org_id,
            facility_id=target_facility_id,
            report_name="missed_variances",
            filters={
                "start_date": start_d.isoformat(),
                "end_date": end_d.isoformat(),
                "resident_id": str(resident_id) if resident_id else None,
                "variance_type": variance_type,
            },
            row_count=len(filtered_rows),
        )
        await db.commit()

        return MissedVariancesReportRead(
            facility_id=str(target_facility_id),
            start_date=start_d,
            end_date=end_d,
            summary=MissedVariancesSummary(
                expected_slots=expected_slots,
                charted_slots=charted_slots,
                open_mar_holes=open_mar_holes,
                documented_missed=documented_missed,
                timing_variances=timing_variances,
                completion_rate_pct=completion_rate_pct,
            ),
            rows=filtered_rows,
        )
