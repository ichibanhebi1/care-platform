# backend/app/schemas/adt.py
# Symphony (care-platform) - Conditional HL7 ADT schemas (Step 8A)

from datetime import datetime
from typing import Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class AdmitRequest(BaseModel):
    """Move-In / Admit. Sets hl7_adt_trigger='A01' only when clinical_enabled=TRUE."""
    resident_id: UUID
    facility_id: UUID
    bed_id: Optional[UUID] = None
    reason: Optional[str] = None
    notes: Optional[str] = None
    performed_by: Optional[UUID] = None
    effective_at: Optional[datetime] = None
    # Auto-generated IDs (Step 8F-A): mrn and account_number are optional
    mrn: Optional[str] = None
    account_number: Optional[str] = None


class TransferRequest(BaseModel):
    """Unit / Bed Transfer. Sets hl7_adt_trigger='A02' only when clinical_enabled=TRUE."""
    resident_id: UUID
    from_bed_id: Optional[UUID] = None
    to_bed_id: Optional[UUID] = None
    reason: Optional[str] = None
    disposition: Optional[str] = None
    notes: Optional[str] = None
    performed_by: Optional[UUID] = None
    effective_at: Optional[datetime] = None


class DischargeRequest(BaseModel):
    """Move-Out / Discharge. Sets hl7_adt_trigger='A03'/'A04' only when clinical_enabled=TRUE."""
    resident_id: UUID
    facility_id: UUID
    require_make_ready: bool = True
    discontinue_orders: bool = True  # default true on permanent discharge
    hospital_or_loa: bool = False  # True = hospital discharge (A04), False = move-out (A03)
    reason: Optional[str] = None
    notes: Optional[str] = None
    performed_by: Optional[UUID] = None
    effective_at: Optional[datetime] = None


class AdtEventRead(BaseModel):
    """ADT event read response."""
    id: UUID
    event_category: str
    hl7_adt_trigger: Optional[str] = None
    from_bed_id: Optional[UUID] = None
    to_bed_id: Optional[UUID] = None
    reason: Optional[str] = None
    disposition: Optional[str] = None
    notes: Optional[str] = None
    performed_by: Optional[UUID] = None
    effective_at: datetime
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)
