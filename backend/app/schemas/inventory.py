# backend/app/schemas/inventory.py
# Symphony (care-platform) - Medication Inventory & Cycle-Fill Schemas

from datetime import date
from decimal import Decimal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class FacilityInventoryBase(BaseModel):
    facility_id: UUID
    resident_id: UUID | None = None
    rxcui: str = Field(..., description="RxNorm CUI for the medication")
    ndc: str | None = None
    medication_name: str = Field(..., min_length=1, description="Medication name")
    controlled_schedule: str | None = Field(None, description="DEA schedule (e.g., 'C-II', 'Legend')")
    lot_number: str | None = None
    expiration_date: date | None = None
    quantity_on_hand: Decimal = Field(default=0, ge=0, description="Current quantity on hand")
    unit_of_measure: str = Field(default="tablet", description="Unit of measure (e.g., 'tablet', 'ml', 'vial')")
    reorder_threshold: Decimal = Field(default=0, ge=0, description="Reorder threshold quantity")
    storage_location: str = Field(
        default="med_cart_a",
        description="Storage location (med_cart_a | narcotic_safe | emergency_kit)",
    )
    is_active: bool = True


class FacilityInventoryCreate(FacilityInventoryBase):
    pass


class FacilityInventoryUpdate(BaseModel):
    medication_name: str | None = None
    controlled_schedule: str | None = None
    lot_number: str | None = None
    expiration_date: date | None = None
    quantity_on_hand: Decimal | None = Field(None, ge=0)
    unit_of_measure: str | None = None
    reorder_threshold: Decimal | None = Field(None, ge=0)
    storage_location: str | None = None
    is_active: bool | None = None


class FacilityInventoryRead(FacilityInventoryBase):
    id: UUID
    quantity_on_hand: Decimal
    reorder_threshold: Decimal
    created_at: str
    updated_at: str

    model_config = ConfigDict(from_attributes=True)


class InventoryAdjustment(BaseModel):
    """Adjust inventory quantity (positive = add, negative = remove)."""
    quantity_delta: Decimal = Field(..., description="Quantity delta (positive adds, negative removes)")
    reason: str = Field(..., min_length=1, description="Reason for adjustment")
    source_channel: str = Field(default="api", description="Source channel: api | hl7_interface | ncpdp_interface")


class CycleFillBatchBase(BaseModel):
    facility_id: UUID
    external_batch_id: str = Field(..., description="External batch ID from pharmacy")
    pharmacy_name: str = Field(..., min_length=1, description="Pharmacy name")
    pharmacy_ncpdp_id: str = Field(..., min_length=1, description="Pharmacy NCPDP ID")
    source_channel: str = Field(
        default="manual",
        description="Source channel: hl7_interface | ncpdp_interface | manual",
    )
    cycle_start_date: date
    cycle_end_date: date
    expected_quantity: Decimal = Field(default=0, ge=0)
    received_quantity: Decimal = Field(default=0, ge=0)
    discrepancy_notes: str | None = None


class CycleFillBatchCreate(CycleFillBatchBase):
    pass


class CycleFillBatchUpdate(BaseModel):
    facility_id: UUID | None = None
    status: str | None = Field(
        None,
        description="Status: staged | reconciling | reconciled | discrepancy_hold",
    )
    received_quantity: Decimal | None = Field(None, ge=0)
    discrepancy_notes: str | None = None
    reconciled_by: UUID | None = None


class CycleFillBatchRead(CycleFillBatchBase):
    id: UUID
    facility_id: UUID
    status: str
    expected_quantity: Decimal
    received_quantity: Decimal
    reconciled_by: UUID | None = None
    reconciled_at: str | None = None
    created_at: str
    updated_at: str

    model_config = ConfigDict(from_attributes=True)


class CycleFillItemBase(BaseModel):
    rxcui: str = Field(..., description="RxNorm CUI for the medication")
    medication_name: str = Field(..., min_length=1, description="Medication name")
    controlled_schedule: str | None = None
    expected_quantity: Decimal = Field(default=0, ge=0)
    received_quantity: Decimal = Field(default=0, ge=0)
    discrepancy_notes: str | None = None


class CycleFillItemCreate(CycleFillItemBase):
    batch_id: UUID


class CycleFillItemRead(CycleFillItemBase):
    id: UUID
    batch_id: UUID
    expected_quantity: Decimal
    received_quantity: Decimal
    created_at: str

    model_config = ConfigDict(from_attributes=True)


class CycleFillReconcile(BaseModel):
    """Reconcile a cycle-fill batch."""
    received_quantity: Decimal = Field(..., ge=0, description="Total quantity received from pharmacy")
    discrepancy_notes: str | None = Field(None, description="Notes about discrepancies")


class InventoryReorderAlert(BaseModel):
    """Item that needs reordering."""
    id: UUID
    facility_id: UUID
    rxcui: str
    medication_name: str
    quantity_on_hand: Decimal
    reorder_threshold: Decimal
    storage_location: str

    model_config = ConfigDict(from_attributes=True)
