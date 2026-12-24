# backend/app/api/v1/inventory.py
# Symphony (care-platform) - Medication Inventory & Cycle-Fill Reconciliation Endpoints

from datetime import date
from decimal import Decimal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select, func
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.rbac import require_admin_role, require_any_role, require_clinical_role
from backend.app.db.session import get_db, apply_audit_context
from backend.app.models.clinical_emar import (
    FacilityInventory,
    CycleFillBatch,
    CycleFillItem,
)
from backend.app.models.core_org import Facility
from backend.app.schemas.inventory import (
    FacilityInventoryCreate,
    FacilityInventoryRead,
    FacilityInventoryUpdate,
    InventoryAdjustment,
    CycleFillBatchCreate,
    CycleFillBatchRead,
    CycleFillBatchUpdate,
    CycleFillItemCreate,
    CycleFillItemRead,
    CycleFillReconcile,
    InventoryReorderAlert,
)

router = APIRouter(prefix="/api/v1/inventory", tags=["inventory"])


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


# ---------------------------------------------------------------------------
# Facility Inventory Endpoints
# ---------------------------------------------------------------------------

@router.get("", response_model=list[FacilityInventoryRead])
async def list_inventory(
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_clinical_role(),
):
    """List facility-scoped medication inventory."""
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
            select(FacilityInventory).where(
                FacilityInventory.facility_id == facility_id,
                FacilityInventory.is_active == True,  # noqa: E712
            )
        )
        return result.scalars().all()


@router.post("", response_model=FacilityInventoryRead, status_code=status.HTTP_201_CREATED)
async def create_inventory_item(
    item: FacilityInventoryCreate,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_clinical_role(),
):
    """Create a new facility inventory item."""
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
        # Verify the facility belongs to this org
        fac_result = await db.execute(
            select(Facility).where(Facility.id == facility_id, Facility.org_id == UUID(org_id_raw))
        )
        if not fac_result.scalar_one_or_none():
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Facility not found in this organization",
            )

        item_id = uuid4()
        inventory = FacilityInventory(
            id=item_id,
            facility_id=facility_id,
            resident_id=item.resident_id,
            rxcui=item.rxcui,
            ndc=item.ndc,
            medication_name=item.medication_name,
            controlled_schedule=item.controlled_schedule,
            lot_number=item.lot_number,
            expiration_date=item.expiration_date,
            quantity_on_hand=item.quantity_on_hand,
            unit_of_measure=item.unit_of_measure,
            reorder_threshold=item.reorder_threshold,
            storage_location=item.storage_location,
            is_active=item.is_active,
        )
        db.add(inventory)
        await db.commit()
        await db.refresh(inventory)
        return inventory


@router.get("/reorder-alerts", response_model=list[InventoryReorderAlert])
async def get_reorder_alerts(
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_clinical_role(),
):
    """Get inventory items below reorder threshold."""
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
            select(FacilityInventory).where(
                FacilityInventory.facility_id == facility_id,
                FacilityInventory.is_active == True,  # noqa: E712
                FacilityInventory.quantity_on_hand <= FacilityInventory.reorder_threshold,
            )
        )
        return result.scalars().all()


# ---------------------------------------------------------------------------
# Cycle-Fill Batch Endpoints (placed before /{item_id} to avoid shadowing)
# ---------------------------------------------------------------------------

@router.post("/cycle-fill-batches", response_model=CycleFillBatchRead, status_code=status.HTTP_201_CREATED)
async def create_cycle_fill_batch(
    batch: CycleFillBatchCreate,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role([
        "rn", "lpn", "np", "pa", "md", "do", "rph", "cna", "med_aide", "caregiver", "director_nursing",
        "platform_super_admin", "super_admin", "org_admin", "facility_admin",
    ]),
):
    """Create a new cycle-fill batch (pharmacy manifest staging)."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=batch.source_channel,
    ):
        batch_id = uuid4()
        cycle_batch = CycleFillBatch(
            id=batch_id,
            facility_id=facility_id,
            external_batch_id=batch.external_batch_id,
            pharmacy_name=batch.pharmacy_name,
            pharmacy_ncpdp_id=batch.pharmacy_ncpdp_id,
            source_channel=batch.source_channel,
            cycle_start_date=batch.cycle_start_date,
            cycle_end_date=batch.cycle_end_date,
            expected_quantity=batch.expected_quantity,
            received_quantity=batch.received_quantity,
            discrepancy_notes=batch.discrepancy_notes,
        )
        db.add(cycle_batch)
        await db.commit()
        await db.refresh(cycle_batch)
        return cycle_batch


@router.get("/cycle-fill-batches", response_model=list[CycleFillBatchRead])
async def list_cycle_fill_batches(
    status_filter: str | None = Query(None, description="Filter by status"),
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role([
        "rn", "lpn", "np", "pa", "md", "do", "rph", "cna", "med_aide", "caregiver", "director_nursing",
        "platform_super_admin", "super_admin", "org_admin", "facility_admin",
    ]),
):
    """List cycle-fill batches for the current facility."""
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
        query = select(CycleFillBatch).where(CycleFillBatch.facility_id == facility_id)
        if status_filter:
            query = query.where(CycleFillBatch.status == status_filter)
        query = query.order_by(CycleFillBatch.created_at.desc())
        result = await db.execute(query)
        return result.scalars().all()


@router.patch("/cycle-fill-batches/{batch_id}", response_model=CycleFillBatchRead)
async def update_cycle_fill_batch(
    batch_id: UUID,
    update: CycleFillBatchUpdate,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_admin_role(),
):
    """Update a cycle-fill batch (admin only)."""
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
            select(CycleFillBatch).where(
                CycleFillBatch.id == batch_id,
                CycleFillBatch.facility_id == facility_id,
            )
        )
        batch = result.scalar_one_or_none()
        if not batch:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Cycle fill batch not found",
            )

        update_data = update.model_dump(exclude_unset=True)
        for field, value in update_data.items():
            setattr(batch, field, value)

        if "status" in update_data and update_data["status"] == "reconciled":
            batch.reconciled_at = func.now()

        await db.commit()
        await db.refresh(batch)
        return batch


@router.post("/cycle-fill-batches/{batch_id}/reconcile", response_model=CycleFillBatchRead)
async def reconcile_cycle_fill_batch(
    batch_id: UUID,
    reconcile: CycleFillReconcile,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_admin_role(),
):
    """Reconcile a cycle-fill batch (admin only)."""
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
            select(CycleFillBatch).where(
                CycleFillBatch.id == batch_id,
                CycleFillBatch.facility_id == facility_id,
            )
        )
        batch = result.scalar_one_or_none()
        if not batch:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Cycle fill batch not found",
            )

        batch.received_quantity = reconcile.received_quantity
        batch.discrepancy_notes = reconcile.discrepancy_notes
        batch.reconciled_by = UUID(user_id_raw)
        batch.reconciled_at = func.now()
        batch.status = "reconciled"

        await db.commit()
        await db.refresh(batch)
        return batch


@router.post("/cycle-fill-items", response_model=CycleFillItemRead, status_code=status.HTTP_201_CREATED)
async def add_cycle_fill_item(
    item: CycleFillItemCreate,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_clinical_role(),
):
    """Add a line item to a cycle-fill batch."""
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
        # Verify batch exists and belongs to this facility
        batch_result = await db.execute(
            select(CycleFillBatch).where(
                CycleFillBatch.id == item.batch_id,
                CycleFillBatch.facility_id == facility_id,
            )
        )
        if not batch_result.scalar_one_or_none():
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Cycle fill batch not found",
            )

        item_id = uuid4()
        fill_item = CycleFillItem(
            id=item_id,
            batch_id=item.batch_id,
            rxcui=item.rxcui,
            medication_name=item.medication_name,
            controlled_schedule=item.controlled_schedule,
            expected_quantity=item.expected_quantity,
            received_quantity=item.received_quantity,
            discrepancy_notes=item.discrepancy_notes,
        )
        db.add(fill_item)
        await db.commit()
        await db.refresh(fill_item)
        return fill_item


# ---------------------------------------------------------------------------
# Single-Item Inventory Endpoints (placed after /cycle-fill-* to avoid shadowing)
# ---------------------------------------------------------------------------

@router.get("/{item_id}", response_model=FacilityInventoryRead)
async def get_inventory_item(
    item_id: UUID,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_clinical_role(),
):
    """Get a specific inventory item."""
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
            select(FacilityInventory).where(
                FacilityInventory.id == item_id,
                FacilityInventory.facility_id == facility_id,
            )
        )
        item = result.scalar_one_or_none()
        if not item:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Inventory item not found",
            )
        return item


@router.patch("/{item_id}", response_model=FacilityInventoryRead)
async def update_inventory_item(
    item_id: UUID,
    update: FacilityInventoryUpdate,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_clinical_role(),
):
    """Update an inventory item."""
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
            select(FacilityInventory).where(
                FacilityInventory.id == item_id,
                FacilityInventory.facility_id == facility_id,
            )
        )
        item = result.scalar_one_or_none()
        if not item:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Inventory item not found",
            )

        update_data = update.model_dump(exclude_unset=True)
        for field, value in update_data.items():
            setattr(item, field, value)

        await db.commit()
        await db.refresh(item)
        return item


@router.post("/{item_id}/adjust", response_model=FacilityInventoryRead)
async def adjust_inventory(
    item_id: UUID,
    adjustment: InventoryAdjustment,
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_clinical_role(),
):
    """Adjust inventory quantity (positive adds, negative removes)."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw)

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=ctx.get("role"),
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw,
        source_channel=adjustment.source_channel,
    ):
        result = await db.execute(
            select(FacilityInventory).where(
                FacilityInventory.id == item_id,
                FacilityInventory.facility_id == facility_id,
            )
        )
        item = result.scalar_one_or_none()
        if not item:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Inventory item not found",
            )

        new_qty = item.quantity_on_hand + adjustment.quantity_delta
        if new_qty < 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Adjustment would result in negative quantity on hand",
            )
        item.quantity_on_hand = new_qty

        await db.commit()
        await db.refresh(item)
        return item
