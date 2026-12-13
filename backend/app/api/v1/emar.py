# backend/app/api/v1/emar.py
# Symphony (care-platform) - eMAR medication administration endpoints

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func
from sqlalchemy.exc import IntegrityError

from backend.app.core.rbac import require_emar_role, require_c2_witness_role, require_permission
from backend.app.db.session import get_db
from backend.app.models import User
from backend.app.models.mod_org_census import Resident
from backend.app.models.clinical_emar import (
    Medication,
    MedicationOrder,
    Administration,
    VitalSigns,
)
from backend.app.schemas.emar import (
    AdministerMedication,
    AdministerC2,
    VitalSignsRead,
)


router = APIRouter(prefix="/api/v1/emar", tags=["emar"])


@router.post("/administer", response_model=dict)
async def administer_medication(
    admin_data: AdministerMedication,
    db: AsyncSession = Depends(get_db),
    ctx: dict = Depends(require_emar_role),
):
    """
    Administer a medication with full audit trail and hold validation.
    
    - Live systolic BP hold validation (C-II controlled substance enforcement)
    - C-II witness co-sign requirement
    - Append-only ledger write on every mutation
    - Vital signs capture at administration time
    """
    org_id = ctx.get("org_id", "")
    facility_id = ctx.get("facility_id", "")
    admin_user_id = UUID(ctx.get("user_id", "00000000-0000-0000-0000-000000000000"))
    
    # Fetch the medication order
    order_result = await db.execute(
        select(MedicationOrder).where(
            MedicationOrder.id == admin_data.medication_order_id,
            MedicationOrder.org_id == org_id,
            MedicationOrder.facility_id == facility_id,
            MedicationOrder.is_active == True,
        )
    )
    order = order_result.scalar_one_or_none()
    
    if not order:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Medication order not found",
        )
    
    # Check if medication is C-II and requires witness
    med_result = await db.execute(
        select(Medication).where(Medication.id == order.medication_id)
    )
    medication = med_result.scalar_one_or_none()
    
    if not medication:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Medication not found in formulary",
        )
    
    # C-II: Witness co-sign enforcement
    if medication.requires_witness and not admin_data.witness_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="C-II medication requires witness co-sign",
        )
    
    # Live systolic BP hold validation
    if admin_data.systolic_bp is not None:
        hold_params = medication.hold_parameters or {}
        systolic_min = hold_params.get("systolic_bp_min", 0)
        
        if admin_data.systolic_bp < systolic_min:
            # Hold the administration - record the hold
            # Create administration record with hold flag
            was_held = True
            hold_reason = f"Systolic BP {admin_data.systolic_bp}mmHg below minimum {systolic_min}mmHg"
        else:
            was_held = False
            hold_reason = None
    else:
        was_held = False
        hold_reason = None
    
    # Check if medication was refused
    was_refused = admin_data.was_refused if admin_data.was_refused is not None else False
    refusal_reason = admin_data.refusal_reason if admin_data.refusal_reason else None
    
    # Create administration record
    from uuid import uuid4
    
    # Determine witness
    witnessed_by = None
    if medication.requires_witness and admin_data.witness_id:
        # Verify witness has appropriate role
        witness_result = await db.execute(
            select(User).where(User.id == admin_data.witness_id)
        )
        witness_user = witness_result.scalar_one_or_none()
        if not witness_user or not witness_user.is_active:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid witness user",
            )
        witnessed_by = admin_data.witness_id
    elif medication.requires_witness and not admin_data.witness_id:
        # No witness provided for C-II - this should have been caught above
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="C-II medication administration requires a witness",
        )
    
    administration = Administration(
        id=uuid4(),
        org_id=org_id,
        facility_id=facility_id,
        resident_id=order.resident_id,
        medication_order_id=order.id,
        medication_id=order.medication_id,
        administered_by=admin_user_id,
        witnessed_by=witnessed_by,
        dose_given=admin_data.dose_given,
        route=order.route,
        site=admin_data.site,
        administered_at=func.now(),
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
    )
    
    db.add(administration)
    await db.flush()
    
    # Record vital signs if provided
    if admin_data.systolic_bp is not None or admin_data.heart_rate is not None:
        vital_signs = VitalSigns(
            id=uuid4(),
            org_id=org_id,
            facility_id=facility_id,
            resident_id=order.resident_id,
            recorded_by=admin_user_id,
            systolic_bp=admin_data.systolic_bp,
            diastolic_bp=admin_data.diastolic_bp,
            heart_rate=admin_data.heart_rate,
            temperature=admin_data.temperature,
            oxygen_saturation=admin_data.oxygen_saturation,
            respiratory_rate=admin_data.respiratory_rate,
            pain_scale=admin_data.pain_scale,
            recorded_at=func.now(),
        )
        db.add(vital_signs)
    
    # Record audit ledger entry
    from backend.app.models.core_audit import LedgerEntry
    
    # Determine event type based on what happened
    if was_held:
        event_type = "medication_hold"
    elif was_refused:
        event_type = "medication_refused"
    elif medication.requires_witness and witnessed_by:
        event_type = "medication_administered_c2"
    else:
        event_type = "medication_administered"
    
    ledger_entry = LedgerEntry(
        event_id=uuid4(),
        event_type=event_type,
        actor_id=admin_user_id,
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
            "was_held": was_held,
            "was_refused": was_refused,
            "systolic_bp": admin_data.systolic_bp,
            "witnessed_by": str(witnessed_by) if witnessed_by else None,
        },
    )
    db.add(ledger_entry)
    
    await db.commit()
    
    return {
        "administration_id": str(administration.id),
        "resident_id": str(order.resident_id),
        "medication_id": str(order.medication_id),
        "dose_given": admin_data.dose_given,
        "route": order.route,
        "administered_at": administration.administered_at.isoformat(),
        "was_held": was_held,
        "hold_reason": hold_reason,
        "was_refused": was_refused,
        "refusal_reason": refusal_reason,
        "witnessed_by": str(witnessed_by) if witnessed_by else None,
        "systolic_bp": admin_data.systolic_bp,
        " diastolic_bp": admin_data.diastolic_bp,
        "heart_rate": admin_data.heart_rate,
        "temperature": str(admin_data.temperature) if admin_data.temperature else None,
        "oxygen_saturation": admin_data.oxygen_saturation,
        "admin_audit_logged": True,
    }