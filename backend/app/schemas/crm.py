# backend/app/schemas/crm.py
# Symphony (care-platform) - CRM & Move-In Pipeline API schemas

from __future__ import annotations

from datetime import date, datetime
from typing import Any, Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


# ---------------------------------------------------------------------------
# Referral sources
# ---------------------------------------------------------------------------

class ReferralSourceBase(BaseModel):
    name: str = Field(..., min_length=1, max_length=200)
    source_type: str = Field(
        ...,
        description="hospital_discharge | placement_agency | family_referral | physician | digital_web | community_event | other",
    )
    contact_name: Optional[str] = None
    contact_phone: Optional[str] = None
    contact_email: Optional[str] = None
    commission_notes: Optional[str] = None
    is_active: bool = True


class ReferralSourceCreate(ReferralSourceBase):
    facility_id: Optional[UUID] = None


class ReferralSourceUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=200)
    source_type: Optional[str] = None
    contact_name: Optional[str] = None
    contact_phone: Optional[str] = None
    contact_email: Optional[str] = None
    commission_notes: Optional[str] = None
    is_active: Optional[bool] = None
    facility_id: Optional[UUID] = None


class ReferralSourceOut(ReferralSourceBase):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    org_id: UUID
    facility_id: Optional[UUID]
    created_at: datetime
    updated_at: datetime


# ---------------------------------------------------------------------------
# Prospects
# ---------------------------------------------------------------------------

class ProspectBase(BaseModel):
    first_name: str = Field(..., min_length=1)
    last_name: str = Field(..., min_length=1)
    preferred_name: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    primary_contact_name: Optional[str] = None
    primary_contact_relation: Optional[str] = None
    primary_contact_phone: Optional[str] = None
    care_level_interest: str = Field(..., description="IL | AL | MC | SNF | respite")
    stage: Optional[str] = Field(default="inquiry", description="inquiry | contacted | tour_scheduled | toured | application | deposit_hold | move_in_ready | moved_in | lost")
    priority: Optional[str] = Field(default="warm", description="hot | warm | cold")
    target_move_in_date: Optional[date] = None
    monthly_budget_cents: Optional[int] = Field(default=None, ge=0)
    referral_source_id: Optional[UUID] = None
    assigned_user_id: Optional[UUID] = None
    lost_reason: Optional[str] = None
    intake_summary_json: Optional[dict[str, Any]] = None


class ProspectCreate(ProspectBase):
    facility_id: UUID


class ProspectUpdate(BaseModel):
    first_name: Optional[str] = Field(default=None, min_length=1)
    last_name: Optional[str] = Field(default=None, min_length=1)
    preferred_name: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    primary_contact_name: Optional[str] = None
    primary_contact_relation: Optional[str] = None
    primary_contact_phone: Optional[str] = None
    care_level_interest: Optional[str] = None
    stage: Optional[str] = None
    priority: Optional[str] = None
    target_move_in_date: Optional[date] = None
    monthly_budget_cents: Optional[int] = Field(default=None, ge=0)
    referral_source_id: Optional[UUID] = None
    assigned_user_id: Optional[UUID] = None
    lost_reason: Optional[str] = None
    intake_summary_json: Optional[dict[str, Any]] = None


class ProspectOut(ProspectBase):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    org_id: UUID
    facility_id: UUID
    converted_resident_id: Optional[UUID]
    converted_at: Optional[datetime]
    created_at: datetime
    updated_at: datetime


class ProspectDetailOut(ProspectOut):
    activities: list[dict[str, Any]] = []
    active_hold: Optional[dict[str, Any]] = None
    checklist: list[dict[str, Any]] = []
    pairing_session: Optional[dict[str, Any]] = None


# ---------------------------------------------------------------------------
# Activities & tours
# ---------------------------------------------------------------------------

class ActivityIn(BaseModel):
    activity_type: str = Field(..., description="inquiry_logged | call | email | tour_scheduled | tour_completed | stage_change | hold_placed | hold_released | checklist_update | converted | note")
    title: str = Field(..., min_length=1)
    notes: Optional[str] = None
    scheduled_at: Optional[datetime] = None
    completed_at: Optional[datetime] = None
    outcome: Optional[str] = None


class ActivityOut(ActivityIn):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    org_id: UUID
    facility_id: UUID
    prospect_id: UUID
    actor_user_id: Optional[UUID]
    created_at: datetime


class TourScheduleIn(BaseModel):
    scheduled_at: datetime
    notes: Optional[str] = None


# ---------------------------------------------------------------------------
# Unit holds
# ---------------------------------------------------------------------------

class HoldPlaceIn(BaseModel):
    bed_id: UUID
    hold_type: str = Field(default="soft", description="soft | deposit_hard")
    deposit_amount_cents: int = Field(default=0, ge=0)
    expires_at: Optional[datetime] = None


class HoldOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    org_id: UUID
    facility_id: UUID
    prospect_id: UUID
    bed_id: UUID
    hold_type: str
    deposit_amount_cents: int
    status: str
    expires_at: Optional[datetime]
    placed_by_user_id: Optional[UUID]
    released_at: Optional[datetime]
    created_at: datetime
    updated_at: datetime


class HoldReleaseOut(BaseModel):
    hold_id: UUID
    status: str = "released"
    released_at: datetime


# ---------------------------------------------------------------------------
# Move-in checklist
# ---------------------------------------------------------------------------

class ChecklistItemUpdate(BaseModel):
    status: Optional[str] = Field(default=None, description="pending | in_progress | completed | waived")
    notes: Optional[str] = None
    document_ref: Optional[str] = None


class ChecklistItemOut(BaseModel):
    item_id: UUID
    status: str
    ready_for_conversion: bool


# ---------------------------------------------------------------------------
# AI pairing (crm_move_in)
# ---------------------------------------------------------------------------

class PairingSessionStartOut(BaseModel):
    session_id: UUID
    org_id: UUID
    facility_id: Optional[UUID]
    entity_type: str = "crm_move_in"
    entity_id: UUID
    status: str
    active_turn: str
    version: int


# ---------------------------------------------------------------------------
# Conversion
# ---------------------------------------------------------------------------

class ConvertIn(BaseModel):
    bed_id: Optional[UUID] = None
    override_incomplete_checklist: bool = False
    resident_overrides: Optional[dict[str, Any]] = None


class ConvertOut(BaseModel):
    resident_id: UUID
    bed_id: UUID
    hold_id: Optional[UUID]
    prospect_id: UUID
    mrn: str
    stage: str = "moved_in"


# ---------------------------------------------------------------------------
# Pipeline summary
# ---------------------------------------------------------------------------

class PipelineSummaryOut(BaseModel):
    org_id: UUID
    facility_id: UUID
    total_prospects: int
    counts_by_stage: dict[str, int]
    active_unit_holds: int
    upcoming_scheduled_tours: int
    move_in_ready_count: int
    conversion_rate_percent: float
