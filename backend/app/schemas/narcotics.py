# backend/app/schemas/narcotics.py
# Symphony (care-platform) - Shift Narcotic Counts & Waste Event Schemas

from datetime import date
from decimal import Decimal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class NarcoticShiftCountBase(BaseModel):
    facility_id: UUID
    inventory_id: UUID
    rxcui: str = Field(..., description="RxNorm CUI for the medication")
    medication_name: str = Field(..., min_length=1, description="Medication name")
    controlled_schedule: str = Field(
        ...,
        description="Controlled substance schedule (C-II | C-III | C-IV | C-V)",
    )
    shift_label: str = Field(..., description="Shift label (e.g., '0700-1500')")
    outgoing_clinician_id: UUID = Field(
        ...,
        description="UUID of the outgoing clinician (must not equal incoming_witness_id)",
    )
    incoming_witness_id: UUID = Field(
        ...,
        description="UUID of the incoming witness (must not equal outgoing_clinician_id)",
    )
    witness_pin: str = Field(..., min_length=4, description="Witness shift PIN (verified against stored Argon2id hash)")
    expected_count: Decimal = Field(default=0, ge=0, description="Expected count from previous shift")
    actual_count: Decimal = Field(default=0, ge=0, description="Actual count verified this shift")
    waste_amount: Decimal = Field(default=0, ge=0, description="Waste amount documented this shift")
    clinical_reason: str | None = Field(None, description="Clinical reason for waste or discrepancy")


class NarcoticShiftCountCreate(NarcoticShiftCountBase):
    pass


class NarcoticShiftCountRead(NarcoticShiftCountBase):
    id: UUID
    discrepancy_delta: Decimal
    discrepancy_status: str
    waste_amount: Decimal
    clinical_reason: str | None
    created_at: str

    model_config = ConfigDict(from_attributes=True)


class NarcoticShiftCountResolve(BaseModel):
    """Resolve a discrepancy — requires DON/RPh/org_admin/super_admin."""
    discrepancy_status: str = Field(
        ...,
        description="Status: resolved (only allowed value for resolution)",
    )
    resolution_notes: str | None = Field(None, description="Resolution notes")


class NarcoticWasteEventBase(BaseModel):
    facility_id: UUID
    inventory_id: UUID
    rxcui: str = Field(..., description="RxNorm CUI for the medication")
    medication_name: str = Field(..., min_length=1, description="Medication name")
    controlled_schedule: str = Field(
        ...,
        description="Controlled substance schedule (C-II | C-III | C-IV | C-V)",
    )
    shift_label: str = Field(..., description="Shift label (e.g., '0700-1500')")
    outgoing_clinician_id: UUID = Field(
        ...,
        description="UUID of the clinician wasting the dose",
    )
    incoming_witness_id: UUID = Field(
        ...,
        description="UUID of the witnessing clinician",
    )
    witness_pin: str = Field(..., min_length=4, description="Witness shift PIN (verified against stored Argon2id hash)")
    waste_amount: Decimal = Field(..., gt=0, description="Amount wasted (must be > 0)")
    clinical_reason: str = Field(..., min_length=1, description="Clinical reason for waste")


class NarcoticWasteEventCreate(NarcoticWasteEventBase):
    pass


class NarcoticWasteEventRead(NarcoticWasteEventBase):
    id: UUID
    waste_amount: Decimal
    clinical_reason: str
    created_at: str

    model_config = ConfigDict(from_attributes=True)


class DiscrepancySummary(BaseModel):
    """Summary of unresolved discrepancies for a facility."""
    facility_id: UUID
    unresolved_count: int
    total_delta: Decimal

    model_config = ConfigDict(from_attributes=True)
