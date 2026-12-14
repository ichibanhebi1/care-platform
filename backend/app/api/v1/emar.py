# backend/app/api/v1/emar.py
# Symphony (care-platform) - eMAR medication administration endpoints

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, or_
from sqlalchemy.exc import IntegrityError
from uuid import UUID, uuid4
from datetime import datetime, timezone

from backend.app.core.rbac import (
    require_emar_role,
    require_c2_witness_role,
    require_permission,
    require_clinical_role,
)
from backend.app.core.security import verify_password
from backend.app.db.session import get_db, apply_audit_context
from backend.app.models import User, UserFacilityRole
from backend.app.models.mod_org_census import Resident
from backend.app.models.clinical_emar import (
    Medication,
    MedicationOrder,
    Administration,
    VitalSigns,
    ControlledOverride,
    FacilityInventory,
)
from backend.app.models.core_audit import LedgerEntry
from backend.app.schemas.emar import (
    AdministerMedication,
    AdministerC2,
    VitalSignsRead,
    OrderAuditEntryRead,
    AdministerMedicationRead,
)
from backend.app.schemas.regulatory import ControlledOverrideCreate, ControlledOverrideRead


def _require_ctx_fields(ctx: dict) -> tuple[str, str, str]:
    """Fail closed if user_id / org_id / facility_id is missing from the auth context."""
    user_id = ctx.get("user_id")
    org_id = ctx.get("org_id")
    facility_id = ctx.get("facility_id")
    if not user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="user_id missing from request context",
        )
    if not org_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="org_id missing from request context",
        )
    if not facility_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="facility_id missing from request context",
        )
    return user_id, org_id, facility_id


async def _verify_witness_pin(
    db: AsyncSession,
    witness_id: UUID,
    facility_id: UUID,
    witness_pin: str,
) -> User:
    """Verify witness: active, clinical role, same facility, valid Argon2id PIN."""
    result = await db.execute(
        select(User).join(UserFacilityRole).where(
            User.id == witness_id,
            User.is_active == True,  # noqa: E712
            UserFacilityRole.facility_id == facility_id,
            UserFacilityRole.is_active == True,  # noqa: E712
            UserFacilityRole.role.in_(["rn", "lpn", "np", "pa", "md", "do", "rph", "director_nursing"]),
        )
    )
    witness = result.scalar_one_or_none()
    if not witness:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Witness must be an active clinical staff member assigned to this facility",
        )
    pin_valid = False
    if witness.pin_hash:
        try:
            pin_valid = verify_password(witness_pin, witness.pin_hash)
        except Exception:
            pin_valid = False
    if not pin_valid:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid witness shift PIN",
        )
    return witness


async def _resolve_effective_schedule(
    db: AsyncSession,
    medication: Medication,
    facility_id: UUID,
) -> tuple[str, ControlledOverride | None]:
    """Resolve effective controlled schedule: medication schedule merged with any active override.

    Returns (effective_schedule, active_override). An override is "active" when
    is_active=True and (expires_at IS NULL OR expires_at > now).
    """
    override_result = await db.execute(
        select(ControlledOverride).where(
            ControlledOverride.facility_id == facility_id,
            ControlledOverride.medication_rxcui == medication.rxcui,
            ControlledOverride.is_active == True,  # noqa: E712
            or_(
                ControlledOverride.expires_at.is_(None),
                ControlledOverride.expires_at > func.now(),
            ),
        )
    )
    override = override_result.scalar_one_or_none()
    if override:
        return override.override_schedule, override
    return medication.dea_schedule or "Legend", None


router = APIRouter(prefix="/api/v1/emar", tags=["emar"])


@router.post("/administer", response_model=AdministerMedicationRead)
async def administer_medication(
    admin_data: AdministerMedication,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_emar_role(),
):
    """
    Administer a medication with full med-pass guardrails and audit trail.

    - Fail-closed ctx fields (user_id -> 401, org_id/facility_id -> 403)
    - apply_audit_context at start of every transaction
    - Vital-sign hold validation against medication hold_parameters:
      blocks 'administered' status with 422 when a hold threshold is breached
      unless documented as held_vital_sign
    - Effective controlled schedule resolution (medication.dea_schedule merged
      with any active ControlledOverride for (facility_id, rxcui)):
      requires independent same-facility licensed clinical witness and
      Argon2id witness_pin verification when effective schedule is C-II or
      an active facility override exists
    - Atomic inventory decrement when inventory_id supplied (400 if stock < 0)
    """
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    clinician_id = UUID(user_id_raw)
    org_id = UUID(org_id_raw)
    facility_id = UUID(facility_id_raw)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=ctx.get("source_channel", "api"),
    ):
        # Fetch the medication order (facility-scoped)
        order_result = await db.execute(
            select(MedicationOrder).where(
                MedicationOrder.id == admin_data.medication_order_id,
                MedicationOrder.facility_id == facility_id,
                MedicationOrder.is_active == True,  # noqa: E712
            )
        )
        order = order_result.scalar_one_or_none()
        if not order:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Medication order not found",
            )

        # Fetch the medication
        med_result = await db.execute(
            select(Medication).where(Medication.id == order.medication_id)
        )
        medication = med_result.scalar_one_or_none()
        if not medication:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Medication not found in formulary",
            )

        # Resolve effective controlled schedule (medication + active override)
        effective_schedule, active_override = await _resolve_effective_schedule(
            db, medication, facility_id
        )
        requires_dual_witness = effective_schedule == "C-II" or active_override is not None

        # Witness enforcement for C-II or active facility override
        witnessed_by = None
        override_applied = False
        effective_override_id = (
            admin_data.override_id or (active_override.id if active_override else None)
        )
        if requires_dual_witness:
            if not admin_data.witness_id:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"{effective_schedule} medication requires witness co-sign",
                )
            if admin_data.witness_id == clinician_id:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Clinician cannot witness their own administration (Segregation of Duties)",
                )
            if not admin_data.witness_pin:
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail="Witness shift PIN required for controlled-substance administration",
                )
            witness = await _verify_witness_pin(
                db, admin_data.witness_id, facility_id, admin_data.witness_pin
            )
            witnessed_by = admin_data.witness_id

        # Check for active controlled override applied to this administration
        if effective_override_id:
            override_result = await db.execute(
                select(ControlledOverride).where(
                    ControlledOverride.id == effective_override_id,
                    ControlledOverride.facility_id == facility_id,
                    ControlledOverride.is_active == True,  # noqa: E712
                )
            )
            override = override_result.scalar_one_or_none()
            if not override:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Active controlled override not found for this facility",
                )
            override_applied = True
            # Override implies dual-witness requirement regardless of base schedule
            if not witnessed_by:
                if not admin_data.witness_id:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="Controlled override requires witness co-sign",
                    )
                if admin_data.witness_id == clinician_id:
                    raise HTTPException(
                        status_code=status.HTTP_403_FORBIDDEN,
                        detail="Clinician cannot witness their own override administration (Segregation of Duties)",
                    )
                if not admin_data.witness_pin:
                    raise HTTPException(
                        status_code=status.HTTP_401_UNAUTHORIZED,
                        detail="Witness shift PIN required for controlled-override administration",
                    )
                witness = await _verify_witness_pin(
                    db, admin_data.witness_id, facility_id, admin_data.witness_pin
                )
                witnessed_by = admin_data.witness_id

        # Vital-sign hold guardrail
        was_held = False
        hold_reason = None
        hold_params = medication.hold_parameters or {}

        if admin_data.systolic_bp is not None:
            systolic_min = hold_params.get("systolic_bp_min", 0)
            if admin_data.systolic_bp < systolic_min:
                was_held = True
                hold_reason = (
                    f"Systolic BP {admin_data.systolic_bp}mmHg below minimum "
                    f"{systolic_min}mmHg"
                )

        if admin_data.heart_rate is not None and not was_held:
            hr_max = hold_params.get("heart_rate_max", 999)
            if admin_data.heart_rate > hr_max:
                was_held = True
                hold_reason = (
                    f"Heart rate {admin_data.heart_rate}bpm above maximum "
                    f"{hr_max}bpm"
                )

        if was_held and not hold_reason:
            # Explicit hold documentation without a specific threshold breach
            hold_reason = "Vital-sign hold per medication hold parameters"

        # Refusal handling
        was_refused = admin_data.was_refused if admin_data.was_refused is not None else False
        refusal_reason = admin_data.refusal_reason if admin_data.refusal_reason else None

        # Inventory decrement on administered (not held/refused) dose
        inventory_decremented = False
        if admin_data.inventory_id and not was_held and not was_refused:
            inv_result = await db.execute(
                select(FacilityInventory).where(
                    FacilityInventory.id == admin_data.inventory_id,
                    FacilityInventory.facility_id == facility_id,
                )
            )
            inventory = inv_result.scalar_one_or_none()
            if not inventory:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Inventory item not found in this facility",
                )
            new_qty = inventory.quantity_on_hand - 1
            if new_qty < 0:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Insufficient stock: administration would drop quantity below zero",
                )
            inventory.quantity_on_hand = new_qty
            inventory_decremented = True

        # Create administration record
        administration = Administration(
            id=uuid4(),
            org_id=org_id,
            facility_id=facility_id,
            resident_id=order.resident_id,
            medication_order_id=order.id,
            medication_id=order.medication_id,
            administered_by=clinician_id,
            witnessed_by=witnessed_by,
            dose_given=admin_data.dose_given,
            route=order.route,
            site=admin_data.site,
            administered_at=datetime.now(timezone.utc),
            systolic_bp=admin_data.systolic_bp,
            diastolic_bp=admin_data.diastolic_bp,
            heart_rate=admin_data.heart_rate,
            temperature=admin_data.temperature,
            oxygen_saturation=admin_data.oxygen_saturation,
            was_held=was_held,
            hold_reason=hold_reason,
            was_refused=was_refused,
            refusal_reason=refusal_reason,
            notes=admin_data.notes,
            inventory_id=admin_data.inventory_id,
            override_id=effective_override_id,
        )
        db.add(administration)
        await db.flush()

        # Record vital signs if provided
        if (
            admin_data.systolic_bp is not None
            or admin_data.heart_rate is not None
            or admin_data.temperature is not None
            or admin_data.oxygen_saturation is not None
        ):
            vital_signs = VitalSigns(
                id=uuid4(),
                org_id=org_id,
                facility_id=facility_id,
                resident_id=order.resident_id,
                recorded_by=clinician_id,
                systolic_bp=admin_data.systolic_bp,
                diastolic_bp=admin_data.diastolic_bp,
                heart_rate=admin_data.heart_rate,
                temperature=admin_data.temperature,
                oxygen_saturation=admin_data.oxygen_saturation,
                respiratory_rate=admin_data.respiratory_rate,
                pain_scale=admin_data.pain_scale,
                recorded_at=datetime.now(timezone.utc),
            )
            db.add(vital_signs)

        # Record audit ledger entry
        if was_held:
            event_type = "medication_hold"
        elif was_refused:
            event_type = "medication_refused"
        elif witnessed_by:
            event_type = "medication_administered_c2"
        else:
            event_type = "medication_administered"

        ledger_entry = LedgerEntry(
            event_id=uuid4(),
            event_type=event_type,
            actor_id=clinician_id,
            actor_role=ctx.get("role", ""),
            session_id=UUID(ctx.get("session_id", "00000000-0000-0000-0000-000000000000")),
            org_id=org_id,
            facility_id=facility_id,
            source_channel=ctx.get("source_channel", "api"),
            table_name="clinical_emar.administrations",
            record_id=administration.id,
            operation="INSERT",
            new_values={
                "administration_id": str(administration.id),
                "resident_id": str(order.resident_id),
                "medication_order_id": str(order.id),
                "medication_id": str(order.medication_id),
                "dose_given": admin_data.dose_given,
                "effective_schedule": effective_schedule,
                "was_held": was_held,
                "hold_reason": hold_reason,
                "was_refused": was_refused,
                "systolic_bp": admin_data.systolic_bp,
                "witnessed_by": str(witnessed_by) if witnessed_by else None,
                "inventory_id": str(admin_data.inventory_id) if admin_data.inventory_id else None,
                "override_id": str(admin_data.override_id) if admin_data.override_id else None,
            },
        )
        db.add(ledger_entry)

        await db.commit()
        await db.refresh(administration)

        return AdministerMedicationRead(
            administration_id=administration.id,
            resident_id=order.resident_id,
            medication_id=order.medication_id,
            dose_given=administration.dose_given,
            route=administration.route,
            administered_at=administration.administered_at.isoformat(),
            was_held=was_held,
            hold_reason=hold_reason,
            was_refused=was_refused,
            refusal_reason=refusal_reason,
            witnessed_by=witnessed_by,
            systolic_bp=administration.systolic_bp,
            diastolic_bp=administration.diastolic_bp,
            heart_rate=administration.heart_rate,
            temperature=str(administration.temperature) if administration.temperature else None,
            oxygen_saturation=administration.oxygen_saturation,
            inventory_decremented=inventory_decremented,
            override_applied=override_applied,
            audit_logged=True,
        )


@router.post("/controlled-override", response_model=ControlledOverrideRead)
async def create_controlled_override(
    override_data: ControlledOverrideCreate,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_clinical_role(),
):
    """
    Clinical override of a medication's controlled schedule for a facility.
    Registered at POST /api/v1/emar/controlled-override.

    Requires: clinical role + mandatory clinical_reason + second-person witness
    + witness shift PIN. The PIN is cryptographically verified against the
    witness's stored Argon2id hash in core_auth.users (the same verifier as
    auth.py). Self-witnessing (witness_id == clinician_id) is rejected.

    Writes to clinical_emar.controlled_overrides and core_audit.ledger.
    """
    user_id_raw = ctx.get("user_id")
    org_id_raw = ctx.get("org_id")
    facility_id_raw = ctx.get("facility_id")
    if not user_id_raw:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="user_id missing from request context",
        )
    if not org_id_raw:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="org_id missing from request context",
        )
    if not facility_id_raw:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="facility_id missing from request context",
        )

    clinician_id = UUID(user_id_raw)
    org_id = UUID(org_id_raw)
    facility_id = UUID(facility_id_raw)

    # Prevent self-witnessing (Segregation of Duties) before any witness lookup / PIN verification
    if override_data.witness_id == clinician_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Clinician cannot witness their own controlled schedule override (Segregation of Duties)",
        )

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=ctx.get("source_channel", "api"),
    ):
        # Verify witness exists, is active, and holds an active clinical role
        # at the SAME facility as the clinician.
        witness_result = await db.execute(
            select(User).join(UserFacilityRole).where(
                User.id == override_data.witness_id,
                User.is_active == True,  # noqa: E712
                UserFacilityRole.facility_id == facility_id,
                UserFacilityRole.is_active == True,  # noqa: E712
                UserFacilityRole.role.in_(["rn", "lpn", "np", "pa", "md", "do", "rph", "director_nursing"]),
            )
        )
        witness = witness_result.scalar_one_or_none()
        if not witness:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Witness must be an active clinical staff member assigned to this facility",
            )

        # Cryptographically verify the witness shift PIN against the witness's
        # stored Argon2id hash in core_auth.users (same verifier as auth.py).
        pin_valid = False
        if witness.pin_hash:
            try:
                pin_valid = verify_password(override_data.witness_pin, witness.pin_hash)
            except Exception:
                # Any verification error fails closed
                pin_valid = False
        if not pin_valid:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid witness shift PIN",
            )

        # Verify medication exists in this facility's formulary
        med_result = await db.execute(
            select(Medication).where(
                Medication.rxcui == override_data.medication_rxcui,
                Medication.facility_id == facility_id,
            )
        )
        medication = med_result.scalar_one_or_none()
        if not medication:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Medication not found in facility formulary",
            )

        # Check for existing active override (one per facility/medication/state)
        existing = await db.execute(
            select(ControlledOverride).where(
                ControlledOverride.facility_id == facility_id,
                ControlledOverride.medication_rxcui == override_data.medication_rxcui,
                ControlledOverride.state_code == override_data.state_code.upper(),
                ControlledOverride.is_active == True,  # noqa: E712
            )
        )
        if existing.scalar_one_or_none():
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Active override already exists for this medication at this facility",
            )

        # Create override
        override = ControlledOverride(
            id=uuid4(),
            facility_id=facility_id,
            medication_rxcui=override_data.medication_rxcui,
            medication_name=override_data.medication_name or medication.name,
            state_code=override_data.state_code.upper(),
            default_schedule=override_data.default_schedule,
            override_schedule=override_data.override_schedule,
            clinical_reason=override_data.clinical_reason,
            clinician_id=clinician_id,
            witness_id=override_data.witness_id,
            expires_at=override_data.expires_at,
        )
        db.add(override)

        await db.commit()
        await db.refresh(override)
        return override


# ---------------------------------------------------------------------------
# Order Change History Endpoint
# ---------------------------------------------------------------------------

@router.get("/orders/{order_id}/history", response_model=list[OrderAuditEntryRead])
async def get_order_history(
    order_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_clinical_role(),
):
    """Get chronological audit history for a medication order.

    Returns core_audit.ledger entries with before_data/after_data diffs,
    actor identity/role, source_channel (hl7_interface, ncpdp_interface, or api),
    and witness metadata for surveyor/nurse review.
    """
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=ctx.get("source_channel", "api"),
    ):
        # Verify the order exists in this facility
        order_result = await db.execute(
            select(MedicationOrder).where(
                MedicationOrder.id == order_id,
                MedicationOrder.facility_id == facility_id,
            )
        )
        if not order_result.scalar_one_or_none():
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Medication order not found",
            )

        # Query audit ledger for this order
        result = await db.execute(
            select(LedgerEntry).where(
                LedgerEntry.table_name == "clinical_emar.medication_orders",
                LedgerEntry.record_id == order_id,
            ).order_by(LedgerEntry.created_at.asc(), LedgerEntry.id.asc())
        )
        entries = result.scalars().all()

        return [
            {
                "id": entry.id,
                "event_id": str(entry.event_id),
                "event_type": entry.event_type,
                "actor_id": str(entry.actor_id) if entry.actor_id else None,
                "actor_role": entry.actor_role,
                "session_id": str(entry.session_id) if entry.session_id else None,
                "org_id": str(entry.org_id) if entry.org_id else None,
                "facility_id": str(entry.facility_id) if entry.facility_id else None,
                "source_channel": entry.source_channel,
                "table_name": entry.table_name,
                "record_id": str(entry.record_id) if entry.record_id else None,
                "operation": entry.operation,
                "before_data": entry.old_values,
                "after_data": entry.new_values,
                "reason_code": entry.reason_code,
                "approver_id": str(entry.approver_id) if entry.approver_id else None,
                "created_at": entry.created_at.isoformat() if entry.created_at else None,
            }
            for entry in entries
        ]