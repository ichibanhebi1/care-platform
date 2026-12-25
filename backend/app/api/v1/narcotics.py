# backend/app/api/v1/narcotics.py
# Symphony (care-platform) - Shift Narcotic Counts & Waste Event Endpoints

from datetime import date
from decimal import Decimal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select, func, and_, cast, String
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.rbac import require_admin_role, require_clinical_role, require_any_role
from backend.app.core.security import verify_password
from backend.app.db.session import get_db, apply_audit_context
from backend.app.models import User, UserFacilityRole
from backend.app.models.clinical_emar import (
    FacilityInventory,
    NarcoticShiftCount,
    NarcoticWasteEvent,
)
from backend.app.schemas.narcotics import (
    NarcoticShiftCountBase,
    NarcoticShiftCountCreate,
    NarcoticShiftCountRead,
    NarcoticShiftCountResolve,
    NarcoticWasteEventBase,
    NarcoticWasteEventCreate,
    NarcoticWasteEventRead,
    DiscrepancySummary,
)

router = APIRouter(prefix="/api/v1/narcotics", tags=["narcotics"])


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


async def _verify_witness(
    db: AsyncSession,
    witness_id: UUID,
    facility_id: UUID,
    witness_pin: str,
    witness_roles: list[str],
) -> User:
    """Verify witness: active, clinical role, same facility, valid PIN (Argon2id)."""
    result = await db.execute(
        select(User).join(UserFacilityRole, User.id == UserFacilityRole.user_id).where(
            User.id == witness_id,
            User.is_active == True,  # noqa: E712
            UserFacilityRole.facility_id == facility_id,
            UserFacilityRole.is_active == True,  # noqa: E712
            cast(UserFacilityRole.role, String).in_(witness_roles),
        )
    )
    witness = result.scalar_one_or_none()
    if not witness:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Witness must be active clinical staff assigned to this facility",
        )

    # Cryptographically verify witness PIN against stored Argon2id hash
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


async def _verify_inventory_belongs_to_facility(
    db: AsyncSession,
    inventory_id: UUID,
    facility_id: UUID,
) -> FacilityInventory:
    """Verify inventory item exists and belongs to this facility."""
    result = await db.execute(
        select(FacilityInventory).where(
            FacilityInventory.id == inventory_id,
            FacilityInventory.facility_id == facility_id,
        )
    )
    inventory = result.scalar_one_or_none()
    if not inventory:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Inventory item not found in this facility",
        )
    return inventory


async def _verify_same_facility_role(
    db: AsyncSession,
    user_id: UUID,
    facility_id: UUID,
) -> None:
    """Verify a user holds an active UserFacilityRole at the given facility."""
    result = await db.execute(
        select(User).join(UserFacilityRole, User.id == UserFacilityRole.user_id).where(
            User.id == user_id,
            User.is_active == True,  # noqa: E712
            UserFacilityRole.facility_id == facility_id,
            UserFacilityRole.is_active == True,  # noqa: E712
        )
    )
    if not result.scalar_one_or_none():
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="User must have an active role at this facility",
        )


# Narcotic roles that can witness (same as C-II witness roles)
NARCOTIC_WITNESS_ROLES = ["rn", "lpn", "np", "pa", "md", "do", "rph", "director_nursing"]

# Roles that can resolve discrepancies
DISCREPANCY_RESOLVER_ROLES = ["director_nursing", "rph", "org_admin", "super_admin", "platform_super_admin"]


# ---------------------------------------------------------------------------
# Narcotic Shift Count Endpoints
# ---------------------------------------------------------------------------

@router.post("/shift-counts", response_model=NarcoticShiftCountRead, status_code=status.HTTP_201_CREATED)
async def create_shift_count(
    count: NarcoticShiftCountCreate,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_clinical_role(),
):
    """Record a shift-change narcotic count.

    Self-witnessing is rejected (403) before any witness lookup or PIN verification.
    Witness must be active clinical staff at the same facility with a valid Argon2id PIN.
    """
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    clinician_id = UUID(user_id_raw)
    facility_id = UUID(facility_id_raw)

    # Self-witnessing check BEFORE any witness lookup / PIN verification
    if count.incoming_witness_id == clinician_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Clinician cannot witness their own narcotic count (Segregation of Duties)",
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
        # Verify inventory belongs to this facility
        await _verify_inventory_belongs_to_facility(db, count.inventory_id, facility_id)

        # Verify witness (role, facility, PIN)
        witness = await _verify_witness(
            db, count.incoming_witness_id, facility_id, count.witness_pin, NARCOTIC_WITNESS_ROLES
        )

        # Flag discrepancy if actual != expected
        discrepancy_status = "unresolved" if count.actual_count != count.expected_count else "resolved"
        discrepancy_delta = count.actual_count - count.expected_count

        count_id = uuid4()
        shift_count = NarcoticShiftCount(
            id=count_id,
            facility_id=facility_id,
            inventory_id=count.inventory_id,
            rxcui=count.rxcui,
            medication_name=count.medication_name,
            controlled_schedule=count.controlled_schedule,
            shift_label=count.shift_label,
            outgoing_clinician_id=clinician_id,
            incoming_witness_id=count.incoming_witness_id,
            expected_count=count.expected_count,
            actual_count=count.actual_count,
            discrepancy_delta=discrepancy_delta,
            discrepancy_status=discrepancy_status,
            waste_amount=count.waste_amount,
            clinical_reason=count.clinical_reason,
        )
        db.add(shift_count)
        await db.commit()
        await db.refresh(shift_count)
        return shift_count


@router.get("/shift-counts", response_model=list[NarcoticShiftCountRead])
async def list_shift_counts(
    shift_label: str | None = Query(None, description="Filter by shift label"),
    discrepancy_status: str | None = Query(None, description="Filter by discrepancy status"),
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_clinical_role(),
):
    """List narcotic shift counts for the facility."""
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
        query = select(NarcoticShiftCount).where(NarcoticShiftCount.facility_id == facility_id)
        if shift_label:
            query = query.where(NarcoticShiftCount.shift_label == shift_label)
        if discrepancy_status:
            query = query.where(NarcoticShiftCount.discrepancy_status == discrepancy_status)
        query = query.order_by(NarcoticShiftCount.created_at.desc())
        result = await db.execute(query)
        return result.scalars().all()


@router.patch("/shift-counts/{count_id}/resolve", response_model=NarcoticShiftCountRead)
async def resolve_discrepancy(
    count_id: UUID,
    resolve: NarcoticShiftCountResolve,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(DISCREPANCY_RESOLVER_ROLES),
):
    """Resolve a narcotic count discrepancy (DON/RPh/org_admin/super_admin only).

    For non-super_admin/org_admin roles, verifies the user holds an active
    same-facility UserFacilityRole. Records resolved_by, resolved_at, and
    resolution_notes from the request context and input.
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
        # For non-super_admin/org_admin roles, verify same-facility UserFacilityRole
        # (inside the audit context so RLS GUCs are set before querying)
        role = ctx.get("role")
        if role not in ("org_admin", "super_admin"):
            await _verify_same_facility_role(db, UUID(user_id_raw), facility_id)

        result = await db.execute(
            select(NarcoticShiftCount).where(
                NarcoticShiftCount.id == count_id,
                NarcoticShiftCount.facility_id == facility_id,
            )
        )
        shift_count = result.scalar_one_or_none()
        if not shift_count:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Narcotic shift count not found",
            )

        if resolve.discrepancy_status != "resolved":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Only 'resolved' status is allowed for discrepancy resolution",
            )

        shift_count.discrepancy_status = "resolved"
        shift_count.resolved_by = UUID(user_id_raw)
        shift_count.resolved_at = func.now()
        shift_count.resolution_notes = resolve.resolution_notes
        await db.commit()
        await db.refresh(shift_count)
        return shift_count


@router.get("/discrepancy-summary", response_model=DiscrepancySummary)
async def get_discrepancy_summary(
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_clinical_role(),
):
    """Get summary of unresolved discrepancies for the facility."""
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
        result = await db.execute(
            select(
                func.count(NarcoticShiftCount.id).label("unresolved_count"),
                func.coalesce(func.sum(NarcoticShiftCount.discrepancy_delta), 0).label("total_delta"),
            ).where(
                NarcoticShiftCount.facility_id == facility_id,
                NarcoticShiftCount.discrepancy_status == "unresolved",
            )
        )
        row = result.one()
        return DiscrepancySummary(
            facility_id=facility_id,
            unresolved_count=row.unresolved_count,
            total_delta=row.total_delta or Decimal("0"),
        )


# ---------------------------------------------------------------------------
# Narcotic Waste Event Endpoints
# ---------------------------------------------------------------------------

@router.post("/waste-events", response_model=NarcoticWasteEventRead, status_code=status.HTTP_201_CREATED)
async def create_waste_event(
    waste: NarcoticWasteEventCreate,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_clinical_role(),
):
    """Record a controlled-substance waste event.

    Self-witnessing is rejected (403) before any witness lookup or PIN verification.
    Witness must be active clinical staff at the same facility with a valid Argon2id PIN.
    """
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    clinician_id = UUID(user_id_raw)
    facility_id = UUID(facility_id_raw)

    # Self-witnessing check BEFORE any witness lookup / PIN verification
    if waste.incoming_witness_id == clinician_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Clinician cannot witness their own narcotic waste (Segregation of Duties)",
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
        # Verify inventory belongs to this facility
        await _verify_inventory_belongs_to_facility(db, waste.inventory_id, facility_id)

        # Verify witness (role, facility, PIN)
        witness = await _verify_witness(
            db, waste.incoming_witness_id, facility_id, waste.witness_pin, NARCOTIC_WITNESS_ROLES
        )

        waste_id = uuid4()
        waste_event = NarcoticWasteEvent(
            id=waste_id,
            facility_id=facility_id,
            inventory_id=waste.inventory_id,
            rxcui=waste.rxcui,
            medication_name=waste.medication_name,
            controlled_schedule=waste.controlled_schedule,
            shift_label=waste.shift_label,
            outgoing_clinician_id=clinician_id,
            incoming_witness_id=waste.incoming_witness_id,
            waste_amount=waste.waste_amount,
            clinical_reason=waste.clinical_reason,
        )
        db.add(waste_event)
        await db.commit()
        await db.refresh(waste_event)
        return waste_event


@router.get("/waste-events", response_model=list[NarcoticWasteEventRead])
async def list_waste_events(
    shift_label: str | None = Query(None, description="Filter by shift label"),
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_clinical_role(),
):
    """List narcotic waste events for the facility."""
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
        query = select(NarcoticWasteEvent).where(NarcoticWasteEvent.facility_id == facility_id)
        if shift_label:
            query = query.where(NarcoticWasteEvent.shift_label == shift_label)
        query = query.order_by(NarcoticWasteEvent.created_at.desc())
        result = await db.execute(query)
        return result.scalars().all()
