# backend/app/api/v1/residents.py
# Symphony (care-platform) - Resident management endpoints

from typing import Optional, List
from uuid import UUID
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, or_

from backend.app.core.rbac import require_any_role, require_clinical_role
from backend.app.api.v1.hierarchy import (
    assert_pharmacy_resident_access,
    get_pharmacy_assigned_resident_ids,
    get_pharmacy_linked_facility_ids,
    is_pharmacy_context,
)
from backend.app.db.session import get_db
from backend.app.models import User
from backend.app.models.mod_org_census import Resident, Unit, RoomBed
from backend.app.models.core_org import Organization, Facility
from backend.app.models.emar import (
    MedAdministration,
    EmarMedicationOrder,
    InboundPharmacyOrder,
    VitalReading,
    VitalDefinition,
)
from backend.app.schemas.residents import ResidentRead, UnitRead, RoomBedRead


router = APIRouter(prefix="/api/v1/residents", tags=["residents"])


@router.get("", response_model=List[ResidentRead])
async def list_residents(
    facility_id: Optional[UUID] = None,
    unit_id: Optional[UUID] = None,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(["rn", "lpn", "np", "pa", "md", "do", "rph", "director_nursing", "org_admin", "facility_admin", "super_admin", "platform_super_admin"]),
):
    """
    List residents with optional facility/unit filtering.
    RBAC-enforced: only clinical/admin staff see residents.
    Pharmacy users (rph / pharm_tech / org_type='pharmacy') are strictly scoped
    to residents actively linked to their pharmacy_org_id in resident_pharmacy_links.
    """
    org_id = ctx.get("org_id", "")

    if is_pharmacy_context(ctx):
        pharmacy_org_id = UUID(str(org_id))
        linked_facs = await get_pharmacy_linked_facility_ids(db, pharmacy_org_id)
        if facility_id and facility_id not in linked_facs:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Pharmacy is not linked to this facility (FAC ID)",
            )
        assigned_ids = await get_pharmacy_assigned_resident_ids(
            db, pharmacy_org_id, facility_id=facility_id
        )
        if not assigned_ids:
            return []
        query = select(Resident).where(
            Resident.id.in_(assigned_ids),
            Resident.is_active == True,  # noqa: E712
        )
        if facility_id:
            query = query.where(Resident.facility_id == facility_id)
        if unit_id:
            query = query.where(Resident.unit_id == unit_id)
        result = await db.execute(query)
        residents = [r for r in result.scalars().all() if r.id in assigned_ids]
    else:
        query = select(Resident).where(Resident.org_id == org_id, Resident.is_active == True)

        if facility_id:
            query = query.where(Resident.facility_id == facility_id)
        if unit_id:
            query = query.where(Resident.unit_id == unit_id)

        result = await db.execute(query)
        residents = result.scalars().all()
    
    return [
        ResidentRead(
            id=r.id,
            mrn=r.mrn,
            first_name=r.first_name,
            last_name=r.last_name,
            preferred_name=r.preferred_name,
            date_of_birth=r.date_of_birth,
            sex=r.sex,
            primary_language=r.primary_language,
            facility_id=str(r.facility_id),
            unit_id=str(r.unit_id) if r.unit_id else None,
            room_bed_id=str(r.room_bed_id) if r.room_bed_id else None,
            is_active=r.is_active,
            admission_date=r.admission_date,
        )
        for r in residents
    ]


@router.get("/{resident_id}", response_model=ResidentRead)
async def get_resident(
    resident_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(["rn", "lpn", "np", "pa", "md", "do", "rph", "director_nursing", "org_admin", "facility_admin", "super_admin", "platform_super_admin"]),
):
    """
    Get a specific resident by ID.
    RBAC-enforced access control (including strict pharmacy resident-level scoping).
    """
    org_id = ctx.get("org_id", "")

    if is_pharmacy_context(ctx):
        pharmacy_org_id = UUID(str(org_id))
        await assert_pharmacy_resident_access(db, pharmacy_org_id, resident_id)
        result = await db.execute(
            select(Resident).where(
                Resident.id == resident_id,
                Resident.is_active == True,  # noqa: E712
            )
        )
    else:
        result = await db.execute(
            select(Resident).where(
                Resident.id == resident_id,
                Resident.org_id == org_id,
                Resident.is_active == True,
            )
        )
    resident = result.scalar_one_or_none()
    
    if not resident:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Resident not found",
        )
    
    return ResidentRead(
        id=resident.id,
        mrn=resident.mrn,
        first_name=resident.first_name,
        last_name=resident.last_name,
        preferred_name=resident.preferred_name,
        date_of_birth=resident.date_of_birth,
        sex=resident.sex,
        primary_language=resident.primary_language,
        facility_id=str(resident.facility_id),
        unit_id=str(resident.unit_id) if resident.unit_id else None,
        room_bed_id=str(resident.room_bed_id) if resident.room_bed_id else None,
        is_active=resident.is_active,
        admission_date=resident.admission_date,
    )


@router.get("/units", response_model=List[UnitRead])
async def list_units(
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(["rn", "lpn", "np", "pa", "md", "do", "rph", "director_nursing", "org_admin", "facility_admin", "super_admin", "platform_super_admin"]),
):
    """List units within the current org/facility."""
    org_id = ctx.get("org_id", "")
    facility_id = ctx.get("facility_id", "")
    
    query = select(Unit).where(Unit.org_id == org_id, Unit.is_active == True)
    if facility_id:
        query = query.where(Unit.facility_id == facility_id)
    
    result = await db.execute(query)
    units = result.scalars().all()
    
    return [
        UnitRead(
            id=u.id,
            name=u.name,
            code=u.code,
            unit_type=u.unit_type,
            floor=u.floor,
            capacity=u.capacity,
        )
        for u in units
    ]


@router.get("/units/{unit_id}", response_model=UnitRead)
async def get_unit(
    unit_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(["rn", "lpn", "np", "pa", "md", "do", "rph", "director_nursing", "org_admin", "facility_admin", "super_admin", "platform_super_admin"]),
):
    """Get a specific unit by ID."""
    org_id = ctx.get("org_id", "")
    
    result = await db.execute(
        select(Unit).where(Unit.id == unit_id, Unit.org_id == org_id, Unit.is_active == True)
    )
    unit = result.scalar_one_or_none()
    
    if not unit:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Unit not found",
        )
    
    return UnitRead(
        id=unit.id,
        name=unit.name,
        code=unit.code,
        unit_type=unit.unit_type,
        floor=unit.floor,
        capacity=unit.capacity,
    )


@router.get("/rooms-beds", response_model=List[RoomBedRead])
async def list_rooms_beds(
    unit_id: Optional[UUID] = None,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(["rn", "lpn", "np", "pa", "md", "do", "rph", "director_nursing", "org_admin", "facility_admin", "super_admin", "platform_super_admin"]),
):
    """List rooms/beds with occupancy status."""
    org_id = ctx.get("org_id", "")
    
    query = select(RoomBed).where(RoomBed.org_id == org_id, RoomBed.is_active == True)
    if unit_id:
        query = query.where(RoomBed.unit_id == unit_id)
    
    result = await db.execute(query)
    rooms = result.scalars().all()
    
    return [
        RoomBedRead(
            id=r.id,
            room_number=r.room_number,
            bed_label=r.bed_label,
            bed_type=r.bed_type,
            is_occupied=r.is_occupied,
            features=r.features,
        )
        for r in rooms
    ]


_CLINICAL_PULSE_ROLES = [
    "rn", "lpn", "np", "pa", "md", "do", "rph",
    "director_nursing", "don", "clinical_director",
    "org_admin", "facility_admin", "super_admin", "platform_super_admin",
]


def _risk_signals(admins, vitals, prn_admins, now, days):
    """Deterministic clinical risk signals for the unified Face Sheet / Lyric AI brief."""
    signals = []
    refusals = [a for a in admins if (a.get("status") or "").lower() == "refused"]
    if len(refusals) >= 3:
        signals.append({
            "signal": "repeated_refusals",
            "severity": "high",
            "detail": f"{len(refusals)} refused doses in the last {days} days",
        })
    prn_given = [a for a in prn_admins if (a.get("status") or "").lower() == "given"]
    if len(prn_given) >= 5:
        signals.append({
            "signal": "rising_prn_use",
            "severity": "moderate",
            "detail": f"{len(prn_given)} PRN doses administered in the last {days} days",
        })
    ineffective_prn = [a for a in prn_admins if (a.get("prn_effectiveness") or "").lower() == "ineffective"]
    if ineffective_prn:
        signals.append({
            "signal": "prn_ineffective",
            "severity": "moderate",
            "detail": f"{len(ineffective_prn)} PRN dose(s) logged ineffective",
        })
    # Trend: compare first vs last half of BP readings
    bps = [v for v in vitals if v.get("code") in ("sbp", "bp_systolic") and v.get("value") is not None]
    if len(bps) >= 4:
        mid = len(bps) // 2
        first_avg = sum(v["value"] for v in bps[:mid]) / mid
        last_avg = sum(v["value"] for v in bps[mid:]) / (len(bps) - mid)
        if last_avg > first_avg * 1.10:
            signals.append({
                "signal": "trending_high_bp",
                "severity": "moderate",
                "detail": f"Systolic BP trending up ({first_avg:.0f} -> {last_avg:.0f} mmHg)",
            })
        elif last_avg < first_avg * 0.90:
            signals.append({
                "signal": "trending_low_bp",
                "severity": "moderate",
                "detail": f"Systolic BP trending down ({first_avg:.0f} -> {last_avg:.0f} mmHg)",
            })
    return signals


@router.get("/{resident_id}/clinical-pulse")
async def get_resident_clinical_pulse(
    resident_id: UUID,
    days: int = Query(30, ge=1, le=365, description="Lookback window in days"),
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(_CLINICAL_PULSE_ROLES),
):
    """Resident clinical command summary ("clinical pulse").

    Returns DB-backed vitals history series (last N days), 30-day medication
    adherence rate, PRN utilization & effectiveness, active / pending-review
    medication counts, and deterministic clinical risk signals — ready for the
    unified Face Sheet + Lyric AI brief.
    """
    org_id = ctx.get("org_id", "")
    now = datetime.now(timezone.utc)
    start_dt = now - timedelta(days=days)

    result = await db.execute(
        select(Resident).where(
            Resident.id == resident_id,
            Resident.org_id == org_id,
            Resident.is_active == True,  # noqa: E712
        )
    )
    resident = result.scalar_one_or_none()
    if not resident:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Resident not found",
        )
    facility_id = getattr(resident, "facility_id", None) or ctx.get("facility_id", "")

    # --- Vitals history series (last N days) ---
    vitals = []
    try:
        vr_res = await db.execute(
            select(VitalReading, VitalDefinition)
            .join(VitalDefinition, VitalDefinition.id == VitalReading.vital_definition_id)
            .where(
                VitalReading.resident_id == resident_id,
                VitalReading.recorded_at >= start_dt,
                VitalReading.recorded_at <= now,
            )
            .order_by(VitalReading.recorded_at.asc())
        )
        for vr, vd in vr_res.all():
            val = vr.value_numeric if vr.value_numeric is not None else vr.value_text
            vitals.append({
                "reading_id": str(vr.id),
                "recorded_at": vr.recorded_at.isoformat() if vr.recorded_at else None,
                "code": vd.code,
                "name": vd.name,
                "unit": vr.unit or vd.unit,
                "value": float(val) if isinstance(val, (int, float)) else val,
                "notes": vr.notes,
            })
    except Exception:
        vitals = []

    # --- Adherence: given / scheduled over the window ---
    admins = []
    try:
        a_res = await db.execute(
            select(MedAdministration).where(
                MedAdministration.resident_id == resident_id,
                MedAdministration.administered_at >= start_dt,
                MedAdministration.administered_at <= now,
            ).order_by(MedAdministration.administered_at.asc())
        )
        admins = [
            {
                "id": str(a.id),
                "order_id": str(a.order_id),
                "status": a.status,
                "administered_at": a.administered_at.isoformat() if a.administered_at else None,
                "dose_given": a.dose_given,
                "notes": a.notes,
                "is_late_entry": bool(a.is_late_entry),
                "prn_reason": a.prn_reason,
                "prn_effectiveness": a.prn_followup_outcome,
                "prn_followup_note": a.prn_followup_note,
                "waste_qty": a.waste_quantity,
                "waste_reason": a.waste_reason,
            }
            for a in a_res.scalars().all()
        ]
    except Exception:
        admins = []
    scheduled_count = len(admins)
    given_count = sum(1 for a in admins if (a.get("status") or "").lower() == "given")
    adherence_pct = (
        round((given_count / scheduled_count) * 100.0, 1) if scheduled_count > 0 else 100.0
    )

    # --- PRN utilization & effectiveness ---
    prn_admins = [a for a in admins if a.get("prn_reason")]
    prn_given = [a for a in admins if (a.get("status") or "").lower() == "given"]
    prn_total = len(prn_given)
    prn_outcomes = {}
    for a in prn_admins:
        oc = (a.get("prn_effectiveness") or "pending")
        prn_outcomes[oc] = prn_outcomes.get(oc, 0) + 1
    prn_effectiveness_pct = (
        round((prn_outcomes.get("effective", 0) / prn_total) * 100.0, 1) if prn_total > 0 else 100.0
    )

    # --- Active + pending-review medication counts ---
    active_meds = 0
    pending_meds = 0
    try:
        active_meds = int(
            (await db.execute(
                select(func.count(EmarMedicationOrder.id)).where(
                    EmarMedicationOrder.resident_id == resident_id,
                    EmarMedicationOrder.status == "active",
                )
            )).scalar_one() or 0
        )
    except Exception:
        active_meds = 0
    try:
        pending_meds = int(
            (await db.execute(
                select(func.count(InboundPharmacyOrder.id)).where(
                    InboundPharmacyOrder.resident_id == resident_id,
                    InboundPharmacyOrder.status == "pending_review",
                )
            )).scalar_one() or 0
        )
    except Exception:
        pending_meds = 0

    signals = _risk_signals(admins, vitals, prn_admins, now, days)

    return {
        "resident_id": str(resident.id),
        "resident_name": f"{resident.first_name} {resident.last_name}".strip(),
        "mrn": resident.mrn,
        "facility_id": str(facility_id) if facility_id else None,
        "lookback_days": days,
        "as_of": now.isoformat(),
        "vitals_history": vitals,
        "adherence": {
            "scheduled_count": scheduled_count,
            "given_count": given_count,
            "adherence_rate_pct": adherence_pct,
        },
        "prn": {
            "total_given": prn_total,
            "outcomes": prn_outcomes,
            "effectiveness_rate_pct": prn_effectiveness_pct,
        },
        "medications": {
            "active_count": active_meds,
            "pending_review_count": pending_meds,
        },
        "risk_signals": signals,
    }