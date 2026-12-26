# backend/app/schemas/census.py
# Symphony (care-platform) - Census / Multi-Mode Property schemas (Step 8A)

from datetime import date, datetime
from typing import List, Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


# ---------------------------------------------------------------------------
# Property
# ---------------------------------------------------------------------------
class PropertyBase(BaseModel):
    name: str
    property_type: str = Field(
        "assisted_living",
        description="assisted_living | memory_care | skilled_nursing | ccrc | independent_living | multifamily | residential_portfolio",
    )
    clinical_enabled: bool = True
    license_number: Optional[str] = None
    cms_certification_number: Optional[str] = None
    address_line1: Optional[str] = None
    address_line2: Optional[str] = None
    city: Optional[str] = None
    state: Optional[str] = None
    postal_code: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    timezone: str = "America/Denver"
    enable_controlled_inventory_count: bool = True
    enable_ekits: bool = False
    is_active: bool = True


class PropertyCreate(PropertyBase):
    pass


class PropertyUpdate(BaseModel):
    name: Optional[str] = None
    property_type: Optional[str] = None
    clinical_enabled: Optional[bool] = None
    license_number: Optional[str] = None
    cms_certification_number: Optional[str] = None
    address_line1: Optional[str] = None
    address_line2: Optional[str] = None
    city: Optional[str] = None
    state: Optional[str] = None
    postal_code: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    timezone: Optional[str] = None
    enable_controlled_inventory_count: Optional[bool] = None
    enable_ekits: Optional[bool] = None
    is_active: Optional[bool] = None


class PropertyRead(PropertyBase):
    id: UUID
    org_id: UUID
    fac_code: Optional[str] = None
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)


# ---------------------------------------------------------------------------
# Wing
# ---------------------------------------------------------------------------
class WingBase(BaseModel):
    name: str
    care_level: Optional[str] = None
    floor_label: Optional[str] = None
    is_active: bool = True
    med_cart_name: Optional[str] = None
    station_label: Optional[str] = None


class WingCreate(WingBase):
    facility_id: UUID


class WingRead(WingBase):
    id: UUID
    org_id: UUID
    facility_id: UUID
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


# ---------------------------------------------------------------------------
# Bed
# ---------------------------------------------------------------------------
class BedBase(BaseModel):
    room_number: str
    bed_label: Optional[str] = None
    unit_type: str = "private"
    monthly_base_rate_cents: int = 0
    status: str = "available"
    turn_status: str = "ready"
    precautions: List[str] = []
    turn_checklist: list[dict] = []
    turn_started_at: Optional[datetime] = None


class BedCreate(BedBase):
    facility_id: UUID
    wing_id: Optional[UUID] = None


class BedUpdate(BaseModel):
    room_number: Optional[str] = None
    bed_label: Optional[str] = None
    unit_type: Optional[str] = None
    monthly_base_rate_cents: Optional[int] = None
    status: Optional[str] = None
    turn_status: Optional[str] = None
    precautions: Optional[List[str]] = None


class BedRead(BedBase):
    id: UUID
    org_id: UUID
    facility_id: UUID
    wing_id: Optional[UUID] = None
    created_at: datetime
    updated_at: datetime
    resident: Optional["ResidentSummary"] = None

    model_config = ConfigDict(from_attributes=True)


class BedTurnStatusUpdate(BaseModel):
    turn_status: str = Field(
        ..., description="ready | cleaning | maintenance_turn | inspection_pending"
    )


# ---------------------------------------------------------------------------
# Resident
# ---------------------------------------------------------------------------
class ResidentBase(BaseModel):
    mrn: str
    first_name: str
    last_name: str
    preferred_name: Optional[str] = None
    date_of_birth: date
    gender: Optional[str] = None
    code_status: Optional[str] = None
    care_level_tier: Optional[str] = None
    payer_type: Optional[str] = None
    lease_or_residency_type: Optional[str] = None
    monthly_rate_cents: int = 0
    responsible_party: dict = {}
    primary_physician: Optional[str] = None
    pharmacy_name: Optional[str] = None
    allergies: dict = {}
    diagnoses: dict = {}
    diet_consistency: Optional[str] = None
    fall_risk: bool = False
    isolation_precaution: bool = False
    status: str = "active"


class ResidentCreate(ResidentBase):
    facility_id: UUID
    current_bed_id: Optional[UUID] = None
    med_cart_id: Optional[UUID] = None
    external_pharmacy_id: Optional[str] = None
    account_number: Optional[str] = None
    reason: Optional[str] = None
    notes: Optional[str] = None


class ResidentUpdate(BaseModel):
    first_name: Optional[str] = None
    last_name: Optional[str] = None
    preferred_name: Optional[str] = None
    date_of_birth: Optional[date] = None
    gender: Optional[str] = None
    code_status: Optional[str] = None
    care_level_tier: Optional[str] = None
    payer_type: Optional[str] = None
    lease_or_residency_type: Optional[str] = None
    monthly_rate_cents: Optional[int] = None
    responsible_party: Optional[dict] = None
    primary_physician: Optional[str] = None
    pharmacy_name: Optional[str] = None
    allergies: Optional[dict] = None
    diagnoses: Optional[dict] = None
    diet_consistency: Optional[str] = None
    fall_risk: Optional[bool] = None
    isolation_precaution: Optional[bool] = None
    status: Optional[str] = None
    current_bed_id: Optional[UUID] = None


class ResidentRead(ResidentBase):
    id: UUID
    org_id: UUID
    facility_id: UUID
    current_bed_id: Optional[UUID] = None
    med_cart_id: Optional[UUID] = None
    external_pharmacy_id: Optional[str] = None
    account_number: Optional[str] = None
    admitted_at: Optional[datetime] = None
    discharged_at: Optional[datetime] = None
    created_at: datetime
    updated_at: datetime
    has_photo: bool = False
    photo_url: Optional[str] = None
    photo_content_type: Optional[str] = None

    model_config = ConfigDict(from_attributes=True)


class ResidentSummary(BaseModel):
    """Lightweight resident summary for nested wing/bed views."""
    id: UUID
    mrn: str
    external_pharmacy_id: Optional[str] = None
    account_number: Optional[str] = None
    first_name: str
    last_name: str
    preferred_name: Optional[str] = None
    status: str
    care_level_tier: Optional[str] = None
    fall_risk: bool = False
    isolation_precaution: bool = False

    model_config = ConfigDict(from_attributes=True)


# ---------------------------------------------------------------------------
# Occupancy Event
# ---------------------------------------------------------------------------
class OccupancyEventBase(BaseModel):
    event_category: str = Field(
        ..., description="move_in | transfer | move_out | loa_out | loa_return | profile_update"
    )
    hl7_adt_trigger: Optional[str] = Field(
        None, description="A01 | A02 | A03 | A04 | A05 | A08 (NULL for residential-only)"
    )
    from_bed_id: Optional[UUID] = None
    to_bed_id: Optional[UUID] = None
    reason: Optional[str] = None
    disposition: Optional[str] = None
    notes: Optional[str] = None
    performed_by: Optional[UUID] = None
    effective_at: Optional[datetime] = None


class OccupancyEventCreate(OccupancyEventBase):
    resident_id: UUID
    facility_id: UUID


class OccupancyEventRead(OccupancyEventBase):
    id: UUID
    org_id: UUID
    facility_id: UUID
    resident_id: UUID
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


# ---------------------------------------------------------------------------
# Census Summary
# ---------------------------------------------------------------------------
class CensusSummary(BaseModel):
    facility_id: UUID
    clinical_enabled: bool
    total_units: int
    occupied_units: int
    available_units: int
    maintenance_units: int
    isolation_units: int
    occupied_residents: int
    loa_residents: int
    fall_risk_count: int
    isolation_precaution_count: int
    occupancy_pct: float

    model_config = ConfigDict(from_attributes=True)


# ---------------------------------------------------------------------------
# Wing with nested beds
# ---------------------------------------------------------------------------
class WingWithBeds(WingRead):
    beds: List[BedRead] = []

    model_config = ConfigDict(from_attributes=True)


# ---------------------------------------------------------------------------
# Resident Photo
# ---------------------------------------------------------------------------
class ResidentPhotoRead(BaseModel):
    resident_id: UUID
    has_photo: bool
    photo_url: Optional[str] = None
    photo_content_type: Optional[str] = None
    photo_updated_at: Optional[datetime] = None


# ---------------------------------------------------------------------------
# Bed Turn Checklist
# ---------------------------------------------------------------------------
class BedTurnChecklistUpdate(BaseModel):
    turn_checklist: list[dict] = Field(..., description="Array of {item, done, note} checklist entries")


class BedMarkReady(BaseModel):
    note: Optional[str] = None


class BedTurnReadyRead(BaseModel):
    bed_id: UUID
    status: str
    turn_status: str
    turn_started_at: Optional[datetime] = None
    turn_checklist: list[dict] = []
    marked_ready_at: Optional[datetime] = None
