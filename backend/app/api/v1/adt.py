# backend/app/api/v1/adt.py
# Symphony (care-platform) - Conditional HL7 ADT API (Step 8A)
# Admit (A01), Transfer (A02), Discharge (A03/A04) — hl7_adt_trigger NULL when clinical_enabled=FALSE

from datetime import datetime, timezone
from typing import Optional
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select, func, text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.rbac import require_any_role
from backend.app.db.session import get_db, apply_audit_context
from backend.app.models import Facility
from backend.app.models.census import Bed, CensusResident, OccupancyEvent
from backend.app.models.emar import EmarMedicationOrder
from backend.app.models.core_auth import User
from backend.app.models.core_audit import LedgerEntry
from backend.app.schemas.adt import AdmitRequest, TransferRequest, DischargeRequest, AdtEventRead

router = APIRouter(prefix="/api/v1/adt", tags=["adt"])

ADT_CLINICAL_ROLES = [
    "super_admin",
    "platform_super_admin",
    "platform_impl",
    "corp_admin",
    "org_admin",
    "executive_director",
    "facility_admin",
    "director_nursing",
    "rn",
    "lpn",
    "np",
    "pa",
    "md",
    "do",
    "rph",
    "cna",
    "med_aide",
    "caregiver",
    "pharmacy_tech",
    "maintenance",
]


def _require_ctx_fields(ctx: dict) -> tuple[str, str, str]:
    user_id = ctx.get("user_id")
    org_id = ctx.get("org_id")
    facility_id = ctx.get("facility_id")
    if not user_id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="user_id missing from request context")
    if not org_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="org_id missing from request context")
    if not facility_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="facility_id missing from request context")
    return user_id, org_id, facility_id


async def _get_resident_or_404(db: AsyncSession, resident_id: UUID, facility_id: UUID) -> CensusResident:
    result = await db.execute(
        select(CensusResident).where(CensusResident.id == resident_id, CensusResident.facility_id == facility_id)
    )
    res = result.scalar_one_or_none()
    if not res:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Resident not found")
    return res


async def _get_bed_or_404(db: AsyncSession, bed_id: UUID, facility_id: UUID) -> Bed:
    result = await db.execute(
        select(Bed).where(Bed.id == bed_id, Bed.facility_id == facility_id)
    )
    bed = result.scalar_one_or_none()
    if not bed:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Bed not found")
    return bed


def _adt_trigger_for_event(event_category: str, clinical_enabled: bool) -> Optional[str]:
    """Return hl7_adt_trigger only when clinical_enabled=TRUE, else None."""
    if not clinical_enabled:
        return None
    mapping = {
        "move_in": "A01",
        "transfer": "A02",
        "move_out": "A03",
        "profile_update": "A08",
    }
    return mapping.get(event_category)


# ---------------------------------------------------------------------------
# Admit / Move-In (A01)
# ---------------------------------------------------------------------------
@router.post("/admit", response_model=AdtEventRead, status_code=status.HTTP_201_CREATED)
async def adt_admit(
    admit: AdmitRequest,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(ADT_CLINICAL_ROLES),
):
    """Move-In / Admit. Sets hl7_adt_trigger='A01' only when clinical_enabled=TRUE."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=ctx.get("source_channel", "api"),
    ):
        resident = await _get_resident_or_404(db, admit.resident_id, UUID(facility_id_raw))

        fac_result = await db.execute(
            select(Facility.clinical_enabled).where(Facility.id == UUID(facility_id_raw))
        )
        clinical_enabled = fac_result.scalar_one() or False

        # Auto-generate mrn if missing (Step 8F-A)
        if admit.mrn:
            resident.mrn = admit.mrn
        elif not resident.mrn:
            prefix = "RES-" if clinical_enabled else "TEN-"
            mrn_result = await db.execute(
                text(f"SELECT nextval('core_census.resident_mrn_seq')")
            )
            mrn_seq = mrn_result.scalar_one()
            resident.mrn = f"{prefix}{mrn_seq}"

        # Auto-generate account_number if missing (Step 8F-A)
        if admit.account_number:
            resident.account_number = admit.account_number
        elif not resident.account_number:
            acct_result = await db.execute(
                text(f"SELECT nextval('core_census.resident_account_seq')")
            )
            acct_seq = acct_result.scalar_one()
            resident.account_number = f"ACCT-{acct_seq}"

        hl7_trigger = "A01" if clinical_enabled else None

        # Update resident
        resident.status = "active"
        resident.admitted_at = datetime.now(timezone.utc)
        resident.updated_at = datetime.now(timezone.utc)
        if admit.bed_id:
            bed = await _get_bed_or_404(db, admit.bed_id, UUID(facility_id_raw))
            resident.current_bed_id = bed.id
            bed.status = "occupied"
            bed.updated_at = datetime.now(timezone.utc)

        await db.flush()
        await db.refresh(resident)

        event = OccupancyEvent(
            org_id=UUID(org_id_raw),
            facility_id=UUID(facility_id_raw),
            resident_id=resident.id,
            event_category="move_in",
            hl7_adt_trigger=hl7_trigger,
            from_bed_id=None,
            to_bed_id=admit.bed_id,
            reason=admit.reason or "Admission",
            disposition="admitted",
            notes=admit.notes,
            performed_by=admit.performed_by or UUID(user_id_raw),
            effective_at=admit.effective_at or datetime.now(timezone.utc),
        )
        db.add(event)

        ledger_entry = LedgerEntry(
            event_type="phi_write",
            actor_id=UUID(user_id_raw),
            actor_role=ctx.get("role"),
            session_id=ctx.get("session_id"),
            org_id=UUID(org_id_raw),
            facility_id=UUID(facility_id_raw),
            source_channel=ctx.get("source_channel", "api"),
            table_name="core_census.occupancy_events",
            record_id=event.id,
            operation="INSERT",
            new_values={"action": "admit", "hl7_adt_trigger": hl7_trigger, "resident_id": str(resident.id)},
        )
        db.add(ledger_entry)
        await db.commit()
        await db.refresh(event)
        # Ensure id/created_at are set (DB populates in production; FakeSession does not)
        if event.id is None:
            event.id = uuid4()
        if event.created_at is None:
            event.created_at = datetime.now(timezone.utc)

        return AdtEventRead.model_validate(event)


# ---------------------------------------------------------------------------
# Transfer (A02)
# ---------------------------------------------------------------------------
@router.post("/transfer", response_model=AdtEventRead, status_code=status.HTTP_200_OK)
async def adt_transfer(
    transfer: TransferRequest,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(ADT_CLINICAL_ROLES),
):
    """Unit / Bed Transfer. Sets hl7_adt_trigger='A02' only when clinical_enabled=TRUE."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=ctx.get("source_channel", "api"),
    ):
        resident = await _get_resident_or_404(db, transfer.resident_id, UUID(facility_id_raw))

        fac_result = await db.execute(
            select(Facility.clinical_enabled).where(Facility.id == UUID(facility_id_raw))
        )
        clinical_enabled = fac_result.scalar_one() or False

        hl7_trigger = "A02" if clinical_enabled else None

        old_bed_id = resident.current_bed_id

        # Release old bed
        if old_bed_id:
            old_bed_result = await db.execute(select(Bed).where(Bed.id == old_bed_id))
            old_bed = old_bed_result.scalar_one_or_none()
            if old_bed:
                old_bed.status = "available"
                old_bed.updated_at = datetime.now(timezone.utc)

        # Assign new bed
        new_bed = None
        if transfer.to_bed_id:
            new_bed = await _get_bed_or_404(db, transfer.to_bed_id, UUID(facility_id_raw))
            if new_bed.status != "available":
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=f"Bed {transfer.to_bed_id} is not available (status: {new_bed.status})",
                )
            new_bed.status = "occupied"
            new_bed.updated_at = datetime.now(timezone.utc)
            resident.current_bed_id = new_bed.id

        resident.updated_at = datetime.now(timezone.utc)
        await db.flush()
        await db.refresh(resident)

        event = OccupancyEvent(
            org_id=UUID(org_id_raw),
            facility_id=UUID(facility_id_raw),
            resident_id=resident.id,
            event_category="transfer",
            hl7_adt_trigger=hl7_trigger,
            from_bed_id=old_bed_id,
            to_bed_id=transfer.to_bed_id,
            reason=transfer.reason or "Bed transfer",
            disposition="transferred",
            notes=transfer.notes,
            performed_by=transfer.performed_by or UUID(user_id_raw),
            effective_at=transfer.effective_at or datetime.now(timezone.utc),
        )
        db.add(event)

        ledger_entry = LedgerEntry(
            event_type="phi_write",
            actor_id=UUID(user_id_raw),
            actor_role=ctx.get("role"),
            session_id=ctx.get("session_id"),
            org_id=UUID(org_id_raw),
            facility_id=UUID(facility_id_raw),
            source_channel=ctx.get("source_channel", "api"),
            table_name="core_census.occupancy_events",
            record_id=event.id,
            operation="INSERT",
            new_values={"action": "transfer", "hl7_adt_trigger": hl7_trigger, "from_bed": str(old_bed_id) if old_bed_id else None, "to_bed": str(transfer.to_bed_id) if transfer.to_bed_id else None},
        )
        db.add(ledger_entry)
        await db.commit()
        await db.refresh(event)
        # Ensure id/created_at are set (DB populates in production; FakeSession does not)
        if event.id is None:
            event.id = uuid4()
        if event.created_at is None:
            event.created_at = datetime.now(timezone.utc)

        return AdtEventRead.model_validate(event)


# ---------------------------------------------------------------------------
# Discharge (A03 / A04)
# ---------------------------------------------------------------------------
@router.post("/discharge", response_model=AdtEventRead, status_code=status.HTTP_200_OK)
async def adt_discharge(
    discharge: DischargeRequest,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(ADT_CLINICAL_ROLES),
):
    """Move-Out / Discharge. Sets hl7_adt_trigger='A03'/'A04' only when clinical_enabled=TRUE."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=ctx.get("source_channel", "api"),
    ):
        resident = await _get_resident_or_404(db, discharge.resident_id, UUID(facility_id_raw))

        fac_result = await db.execute(
            select(Facility.clinical_enabled).where(Facility.id == UUID(facility_id_raw))
        )
        clinical_enabled = fac_result.scalar_one() or False

        if discharge.hospital_or_loa:
            event_category = "loa_out"
            hl7_trigger = "A04" if clinical_enabled else None
            resident.status = "loa"
        else:
            event_category = "move_out"
            hl7_trigger = "A03" if clinical_enabled else None
            resident.status = "discharged"
            resident.discharged_at = datetime.now(timezone.utc)

        resident.updated_at = datetime.now(timezone.utc)

        # Release bed and optionally mark for make-ready turnover
        old_bed_id = resident.current_bed_id
        if old_bed_id:
            bed_result = await db.execute(select(Bed).where(Bed.id == old_bed_id))
            old_bed = bed_result.scalar_one_or_none()
            if old_bed:
                if discharge.require_make_ready:
                    old_bed.status = "maintenance"
                    old_bed.turn_status = "cleaning"
                    old_bed.turn_started_at = datetime.now(timezone.utc)
                    # Mode-appropriate default turnover checklist
                    if clinical_enabled:
                        old_bed.turn_checklist = [
                            {"item": "Sanitize / deep clean", "done": False, "note": ""},
                            {"item": "Bed / mattress inspection", "done": False, "note": ""},
                            {"item": "Call-light check", "done": False, "note": ""},
                            {"item": "Maintenance touch-up", "done": False, "note": ""},
                            {"item": "Final DON / Admin release", "done": False, "note": ""},
                        ]
                    else:
                        old_bed.turn_checklist = [
                            {"item": "Walk-through inspection", "done": False, "note": ""},
                            {"item": "Deep clean", "done": False, "note": ""},
                            {"item": "Paint / carpet", "done": False, "note": ""},
                            {"item": "Lock rekey", "done": False, "note": ""},
                            {"item": "Appliances check", "done": False, "note": ""},
                            {"item": "Final PM release", "done": False, "note": ""},
                        ]
                else:
                    old_bed.status = "available"
                    old_bed.turn_status = "ready"
                old_bed.updated_at = datetime.now(timezone.utc)
            resident.current_bed_id = None

        # In clinical mode, flag active medication orders to reconcile/discontinue
        # on permanent discharge (move-out) unless discontinue_orders is False.
        if (
            clinical_enabled
            and discharge.discontinue_orders
            and not discharge.hospital_or_loa
            and resident.status == "discharged"
        ):
            order_result = await db.execute(
                select(EmarMedicationOrder).where(
                    EmarMedicationOrder.resident_id == resident.id,
                    EmarMedicationOrder.status == "active",
                )
            )
            for mo in order_result.scalars().all():
                mo.status = "discontinued"
                mo.end_date = (discharge.effective_at or datetime.now(timezone.utc)).date()

        await db.flush()
        await db.refresh(resident)

        event = OccupancyEvent(
            org_id=UUID(org_id_raw),
            facility_id=UUID(facility_id_raw),
            resident_id=resident.id,
            event_category=event_category,
            hl7_adt_trigger=hl7_trigger,
            from_bed_id=old_bed_id,
            to_bed_id=None,
            reason=discharge.reason or ("Hospital discharge" if discharge.hospital_or_loa else "Move-out"),
            disposition="discharged",
            notes=discharge.notes,
            performed_by=discharge.performed_by or UUID(user_id_raw),
            effective_at=discharge.effective_at or datetime.now(timezone.utc),
        )
        db.add(event)

        ledger_entry = LedgerEntry(
            event_type="phi_write",
            actor_id=UUID(user_id_raw),
            actor_role=ctx.get("role"),
            session_id=ctx.get("session_id"),
            org_id=UUID(org_id_raw),
            facility_id=UUID(facility_id_raw),
            source_channel=ctx.get("source_channel", "api"),
            table_name="core_census.occupancy_events",
            record_id=event.id,
            operation="INSERT",
            new_values={"action": "discharge", "hl7_adt_trigger": hl7_trigger, "require_make_ready": discharge.require_make_ready, "hospital_or_loa": discharge.hospital_or_loa},
        )
        db.add(ledger_entry)
        await db.commit()
        await db.refresh(event)
        # Ensure id/created_at are set (DB populates in production; FakeSession does not)
        if event.id is None:
            event.id = uuid4()
        if event.created_at is None:
            event.created_at = datetime.now(timezone.utc)

        return AdtEventRead.model_validate(event)
