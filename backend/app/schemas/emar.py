# backend/app/schemas/emar.py
# Symphony (care-platform) - eMAR schemas

from datetime import datetime
from uuid import UUID
from typing import Optional, List, Dict, Any

from pydantic import BaseModel, ConfigDict, Field


class AdministerMedication(BaseModel):
    """Administer medication payload with med-pass guardrails."""
    medication_order_id: UUID = Field(..., description="Medication order UUID to administer")
    dose_given: str = Field(..., min_length=1, description="Dose administered (e.g., '10mg', '1 tablet')")
    site: Optional[str] = Field(None, max_length=64, description="Injection/ administration site")
    systolic_bp: Optional[int] = Field(None, ge=0, le=300, description="Systolic BP at administration")
    diastolic_bp: Optional[int] = Field(None, ge=0, le=200, description="Diastolic BP at administration")
    heart_rate: Optional[int] = Field(None, ge=20, le=250, description="Heart rate at administration")
    temperature: Optional[float] = Field(None, ge=35.0, le=42.0, description="Temperature in Celsius")
    oxygen_saturation: Optional[int] = Field(None, ge=70, le=100, description="SpO2 percentage")
    pain_scale: Optional[int] = Field(None, ge=0, le=10, description="Pain scale 0-10")
    notes: Optional[str] = Field(None, description="Free-text notes")
    was_refused: bool = Field(False, description="Whether the resident refused the dose")
    refusal_reason: Optional[str] = Field(None, description="Reason for refusal if was_refused is true")
    respiratory_rate: Optional[int] = Field(None, ge=5, le=60, description="Respiratory rate at administration")
    # Med-Pass guardrails
    witness_id: Optional[UUID] = Field(None, description="Witness UUID for C-II / controlled-override dual-sign")
    witness_pin: Optional[str] = Field(None, description="Witness shift PIN (Argon2id-verified against core_auth.users.pin_hash)")
    inventory_id: Optional[UUID] = Field(None, description="Facility inventory item to decrement on administered dose")
    override_id: Optional[UUID] = Field(None, description="Active controlled override reference for this administration")


class AdministerC2(BaseModel):
    """C-II controlled substance administration with witness."""
    medication_order_id: UUID = Field(..., description="Medication order UUID (must be C-II)")
    dose_given: str = Field(..., min_length=1, description="Dose administered")
    witness_id: UUID = Field(..., description="UUID of witnessing user (RN, RPh, MD, DO, NP, PA)")
    site: Optional[str] = Field(None, max_length=64, description="Administration site")
    systolic_bp: Optional[int] = Field(None, ge=0, le=300, description="Systolic BP")
    diastolic_bp: Optional[int] = Field(None, ge=0, le=200, description="Diastolic BP")
    heart_rate: Optional[int] = Field(None, ge=20, le=250, description="Heart rate")
    temperature: Optional[float] = Field(None, ge=35.0, le=42.0, description="Temperature Celsius")
    oxygen_saturation: Optional[int] = Field(None, ge=70, le=100, description="SpO2 percentage")
    pain_scale: Optional[int] = Field(None, ge=0, le=10, description="Pain scale 0-10")
    notes: Optional[str] = Field(None, description="Free-text notes")


class OrderAuditEntryRead(BaseModel):
    """Audit ledger entry for a medication order change history timeline."""
    id: int
    event_id: UUID
    event_type: str
    actor_id: UUID | None = None
    actor_role: str | None = None
    session_id: UUID | None = None
    org_id: UUID | None = None
    facility_id: UUID | None = None
    source_channel: str | None = None
    table_name: str | None = None
    record_id: UUID | None = None
    operation: str
    before_data: dict | None = None
    after_data: dict | None = None
    reason_code: str | None = None
    approver_id: UUID | None = None
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class AdministerMedicationRead(BaseModel):
    """Medication administration read response."""
    administration_id: UUID
    resident_id: UUID
    medication_id: UUID
    dose_given: str
    route: str
    administered_at: str
    was_held: bool
    hold_reason: str | None = None
    was_refused: bool
    refusal_reason: str | None = None
    witnessed_by: UUID | None = None
    systolic_bp: int | None = None
    diastolic_bp: int | None = None
    heart_rate: int | None = None
    temperature: str | None = None
    oxygen_saturation: int | None = None
    inventory_decremented: bool = False
    override_applied: bool = False
    audit_logged: bool = True

    model_config = ConfigDict(from_attributes=True)


class VitalSignsRead(BaseModel):
    """Vital signs read response."""
    id: UUID
    systolic_bp: Optional[int]
    diastolic_bp: Optional[int]
    heart_rate: Optional[int]
    temperature: Optional[float]
    oxygen_saturation: Optional[int]
    respiratory_rate: Optional[int]
    pain_scale: Optional[int]
    recorded_at: datetime
    notes: Optional[str]