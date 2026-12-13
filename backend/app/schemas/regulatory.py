# backend/app/schemas/regulatory.py
# Symphony (care-platform) - Regulatory Watchdog Schemas

from datetime import date
from typing import Annotated, Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

StateCode = Annotated[str, StringConstraints(min_length=2, max_length=2, strip_whitespace=True, to_upper=True)]


class RulebookRead(BaseModel):
    id: UUID
    state_code: str
    rule_category: str
    version_tag: str
    effective_date: date
    source_citation: str
    source_url: Optional[str] = None
    rules_jsonb: dict
    is_active: bool
    created_at: str
    updated_at: str

    model_config = ConfigDict(from_attributes=True)


class RegulatoryUpdateRead(BaseModel):
    id: UUID
    state_code: str
    watchdog_type: str
    summary: str
    diff_jsonb: dict
    source_citation: Optional[str] = None
    source_url: Optional[str] = None
    status: str
    reviewed_by: Optional[UUID] = None
    reviewed_at: Optional[str] = None
    review_notes: Optional[str] = None
    created_at: str
    updated_at: str

    model_config = ConfigDict(from_attributes=True)


class WatchdogRunRequest(BaseModel):
    state_codes: Optional[list[StateCode]] = None  # Defaults to tenant's facility states
    watchdog_types: Optional[list[str]] = None  # ['state_assessment', 'controlled_substance']


class WatchdogRunResponse(BaseModel):
    triggered: bool
    states_checked: list[str]
    updates_staged: int
    duplicates_skipped: int = 0
    findings: list[str] = []
    message: str


class AdoptUpdateRequest(BaseModel):
    version_tag: Optional[str] = None
    effective_date: Optional[date] = None
    review_notes: Optional[str] = None


class ControlledOverrideCreate(BaseModel):
    medication_rxcui: str = Field(..., description="RxNorm CUI for the medication")
    medication_name: Optional[str] = None
    state_code: str = Field(..., min_length=2, max_length=2)
    default_schedule: str = Field(..., description="Current system schedule (e.g., 'C-II', 'Legend')")
    override_schedule: str = Field(..., description="New schedule per state rule (e.g., 'C-V')")
    clinical_reason: str = Field(..., min_length=10, description="Mandatory clinical justification")
    witness_id: UUID = Field(..., description="Second-person witness (must be clinical staff at same facility)")
    witness_pin: str = Field(..., min_length=4, description="Witness shift PIN (verified against the witness's stored Argon2id hash in core_auth.users)")
    expires_at: Optional[str] = None


class ControlledOverrideRead(BaseModel):
    id: UUID
    facility_id: UUID
    medication_rxcui: str
    medication_name: str
    state_code: str
    default_schedule: str
    override_schedule: str
    clinical_reason: str
    clinician_id: UUID
    witness_id: UUID
    signed_at: str
    expires_at: Optional[str] = None
    is_active: bool
    created_at: str
    updated_at: str

    model_config = ConfigDict(from_attributes=True)