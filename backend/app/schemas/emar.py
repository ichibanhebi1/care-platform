# backend/app/schemas/emar.py
# Symphony (care-platform) - eMAR schemas
# Step 10A: eMAR Pass, Receive Meds HL7 Intake Queue, Deterministic PID-3 Resident Linking,
# and Manual/Sliding-Scale Order Entry

from datetime import date, datetime
from typing import Any, Dict, List, Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class AdministerMedication(BaseModel):
    """Administer medication payload with med-pass guardrails."""
    medication_order_id: UUID = Field(..., description="Medication order UUID to administer")
    order_part_id: Optional[UUID] = Field(None, description="Optional medication order part UUID")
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
    witness_id: Optional[UUID] = Field(None, description="Witness UUID for controlled dual-sign")
    witness_pin: Optional[str] = Field(None, description="Witness shift PIN (Argon2id-verified against core_auth.users.pin_hash)")
    witness_name: Optional[str] = Field(None, description="Display name of the 2nd controlled-substance witness")
    status: Optional[str] = Field(
        "given",
        description="Administration status: given, held, refused, missed, late",
    )
    waste_qty: Optional[str] = Field(
        None, description="Controlled-substance waste quantity (e.g. '2.5 mg')"
    )
    waste_reason: Optional[str] = Field(
        None, description="Reason for controlled-substance waste/disposal"
    )
    inventory_id: Optional[UUID] = Field(None, description="Facility inventory item to decrement on administered dose")
    override_id: Optional[UUID] = Field(None, description="Active controlled override reference for this administration")
    hold_override_reason: Optional[str] = Field(None, description="Clinical override reason when a vitals hold rule is triggered")
    administered_by_name: Optional[str] = Field(None, description="Display name of administering clinician")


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
    medication_id: Optional[UUID] = None
    dose_given: str
    route: str
    administered_at: str
    was_held: bool
    hold_reason: str | None = None
    was_refused: bool
    refusal_reason: str | None = None
    witnessed_by: UUID | None = None
    witness_name: str | None = None
    waste_qty: str | None = None
    waste_reason: str | None = None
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


# =============================================================================
# Step 10A: eMAR Pass, Receive Meds, PID-3 Linking Schemas
# =============================================================================

class PharmacyResidentLinkRead(BaseModel):
    id: UUID
    org_id: UUID
    facility_id: UUID
    pharmacy_source: str
    external_patient_id: str
    resident_id: UUID
    linked_by: UUID
    linked_at: datetime
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class PharmacyResidentLinkCreate(BaseModel):
    facility_id: UUID
    pharmacy_source: str
    external_patient_id: str
    resident_id: UUID
    linked_by: UUID


class InboundPharmacyOrderRead(BaseModel):
    id: UUID
    org_id: UUID
    facility_id: UUID
    pharmacy_source: str
    hl7_message_type: str
    external_order_id: str
    external_patient_id: str
    patient_name_raw: str
    resident_id: Optional[UUID] = None
    matched_resident_name: Optional[str] = None
    matched_resident_preferred_name: Optional[str] = None
    matched_resident_mrn: Optional[str] = None
    matched_room_label: Optional[str] = None
    medication_name: str
    ndc: Optional[str] = None
    strength: str
    dosage: str
    route: str
    frequency: str
    raw_sig: str
    structured_schedules: list[Any] = []
    sliding_scale: Optional[list[Any]] = None
    is_controlled: bool = False
    dea_schedule: Optional[str] = None
    status: str
    match_conflict: Optional[str] = None
    raw_hl7_payload: Optional[str] = None
    rx_number: Optional[str] = None
    reviewed_by: Optional[UUID] = None
    reviewed_at: Optional[datetime] = None
    rejection_reason: Optional[str] = None
    reviewed_by_name: Optional[str] = None
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class IngestPharmacyOrder(BaseModel):
    pharmacy_source: str
    hl7_message_type: str
    external_order_id: str
    external_patient_id: str
    patient_name_raw: str
    patient_dob_raw: Optional[str] = None
    medication_name: str
    ndc: Optional[str] = None
    strength: str
    dosage: str
    route: str
    frequency: str
    raw_sig: str
    structured_schedules: list[Any] = []
    sliding_scale: Optional[list[Any]] = None
    is_controlled: bool = False
    dea_schedule: Optional[str] = None
    raw_hl7_payload: Optional[str] = None


class LinkAndAcceptOrder(BaseModel):
    resident_id: UUID
    linked_by: UUID
    medication_name: Optional[str] = None
    strength: Optional[str] = None
    dosage: Optional[str] = None
    route: Optional[str] = None
    frequency: Optional[str] = None
    schedules: Optional[list[Any]] = None
    sliding_scale: Optional[list[Any]] = None
    vitals_hold_rule: Optional[dict[str, Any]] = None
    is_controlled: bool = False
    is_stat: bool = False
    dea_schedule: Optional[str] = None
    instructions: Optional[str] = None
    prescriber_name: Optional[str] = None
    start_date: Optional[date] = None
    end_date: Optional[date] = None
    parts: Optional[list["MedicationOrderPartCreate"]] = None
    rx_number: Optional[str] = None
    lyric_assisted: bool = False
    required_vital_ids: list[UUID] = []
    min_interval_minutes: Optional[int] = Field(None, ge=1)
    max_doses_per_24h: Optional[int] = Field(None, ge=1)


class RejectInboundOrder(BaseModel):
    reason: Optional[str] = None


class CreateMedicationOrder(BaseModel):
    resident_id: UUID
    inbound_order_id: Optional[UUID] = None
    order_source: str = "manual_entry"
    medication_name: str
    ndc: Optional[str] = None
    strength: str
    dosage: str
    route: str
    frequency: str
    order_type: str
    schedules: list[Any] = []
    sliding_scale: Optional[list[Any]] = None
    vitals_hold_rule: Optional[dict[str, Any]] = None
    is_controlled: bool = False
    is_stat: bool = False
    dea_schedule: Optional[str] = None
    instructions: Optional[str] = None
    prescriber_name: Optional[str] = None
    start_date: Optional[date] = None
    end_date: Optional[date] = None
    parts: Optional[list["MedicationOrderPartCreate"]] = None
    rx_number: Optional[str] = None
    lyric_assisted: bool = False
    reviewed_by: Optional[UUID] = None
    reviewed_at: Optional[datetime] = None
    required_vital_ids: list[UUID] = []
    min_interval_minutes: Optional[int] = Field(None, ge=1)
    max_doses_per_24h: Optional[int] = Field(None, ge=1)
    timing_mode: str = "standard"
    liberal_window_before_min: Optional[int] = Field(None, ge=5, le=360)
    liberal_window_after_min: Optional[int] = Field(None, ge=5, le=360)
    prn_max_frequency: Optional[str] = None
    prn_reason_for_admin: Optional[str] = None
    template_id: Optional[UUID] = None


class MedicationOrderRead(BaseModel):
    id: UUID
    org_id: UUID
    facility_id: UUID
    resident_id: UUID
    inbound_order_id: Optional[UUID] = None
    order_source: str
    medication_name: str
    ndc: Optional[str] = None
    strength: str
    dosage: str
    route: str
    frequency: str
    order_type: str
    schedules: list[Any] = []
    sliding_scale: Optional[list[Any]] = None
    vitals_hold_rule: Optional[dict[str, Any]] = None
    is_controlled: bool = False
    is_stat: bool = False
    dea_schedule: Optional[str] = None
    instructions: Optional[str] = None
    prescriber_name: Optional[str] = None
    start_date: date
    end_date: Optional[date] = None
    status: str
    rx_number: Optional[str] = None
    parts: list["MedicationOrderPartRead"] = []
    signed_off_by: Optional[UUID] = None
    signed_off_at: Optional[datetime] = None
    weekly_weekdays: Optional[list[str]] = None
    lyric_assisted: bool = False
    reviewed_by: Optional[UUID] = None
    reviewed_at: Optional[datetime] = None
    required_vital_ids: list[UUID] = []
    min_interval_minutes: Optional[int] = None
    max_doses_per_24h: Optional[int] = None
    timing_mode: str = "standard"
    liberal_window_before_min: Optional[int] = None
    liberal_window_after_min: Optional[int] = None
    prn_max_frequency: Optional[str] = None
    prn_reason_for_admin: Optional[str] = None
    template_id: Optional[UUID] = None
    created_by: UUID
    created_at: datetime
    updated_at: datetime
    controlled_admin_witness_policy: Optional[str] = None

    model_config = ConfigDict(from_attributes=True)


class AdminVitalReadingInput(BaseModel):
    vital_definition_id: UUID
    value_numeric: Optional[float] = None
    value_text: Optional[str] = None
    unit: Optional[str] = None
    notes: Optional[str] = None


class CreateMedAdministration(BaseModel):
    order_id: UUID
    order_part_id: Optional[UUID] = None
    scheduled_time: Optional[datetime] = None
    idempotency_key: Optional[UUID] = None
    status: str
    dose_given: Optional[str] = None
    vitals_snapshot: Optional[dict[str, Any]] = None
    vital_readings: Optional[list[AdminVitalReadingInput]] = None
    hold_override_reason: Optional[str] = None
    witness_user_id: Optional[UUID] = None
    witness_name: Optional[str] = None
    witness_pin: Optional[str] = None
    waste_quantity: Optional[str] = None
    waste_reason: Optional[str] = None
    prn_reason: Optional[str] = None
    prn_baseline_score: Optional[int] = Field(None, ge=0, le=10)
    prn_followup_minutes: int = Field(60, ge=15, le=240)
    prn_followup_note: Optional[str] = None
    notes: Optional[str] = None
    is_late_entry: bool = False
    late_entry_reason: Optional[str] = None
    cooldown_override: bool = False
    cooldown_override_reason: Optional[str] = None
    med_cart_id: Optional[UUID] = None
    administered_by: UUID
    administered_by_name: str
    client_recorded_at: Optional[datetime] = None
    offline_recorded: bool = False


class MedAdministrationRead(BaseModel):
    id: UUID
    org_id: UUID
    facility_id: UUID
    resident_id: UUID
    order_id: UUID
    order_part_id: Optional[UUID] = None
    scheduled_time: Optional[datetime] = None
    administered_at: datetime
    client_recorded_at: Optional[datetime] = None
    offline_recorded: bool = False
    idempotency_key: UUID
    status: str
    dose_given: Optional[str] = None
    vitals_snapshot: Optional[dict[str, Any]] = None
    hold_override_reason: Optional[str] = None
    witness_user_id: Optional[UUID] = None
    witness_name: Optional[str] = None
    witnessed_at: Optional[datetime] = None
    waste_quantity: Optional[str] = None
    waste_reason: Optional[str] = None
    prn_reason: Optional[str] = None
    prn_baseline_score: Optional[int] = None
    prn_followup_due_at: Optional[datetime] = None
    prn_followup_outcome: Optional[str] = None
    prn_followup_score: Optional[int] = None
    prn_followup_note: Optional[str] = None
    prn_followup_by: Optional[UUID] = None
    prn_followup_at: Optional[datetime] = None
    notes: Optional[str] = None
    is_late_entry: bool = False
    late_entry_reason: Optional[str] = None
    cooldown_override: bool = False
    cooldown_override_reason: Optional[str] = None
    med_cart_id: Optional[UUID] = None
    administered_by: UUID
    administered_by_name: str
    created_at: datetime
    controlled_admin_witness_policy: Optional[str] = None

    model_config = ConfigDict(from_attributes=True)


class PrnFollowup(BaseModel):
    prn_followup_outcome: Optional[str] = Field(
        "effective",
        pattern="^(effective|partially_effective|ineffective)$",
    )
    prn_followup_score: Optional[int] = Field(None, ge=0, le=10)
    prn_followup_note: str
    prn_followup_at: Optional[datetime] = None


class DuePrnFollowupRead(BaseModel):
    administration_id: UUID
    order_id: UUID
    resident_id: UUID
    resident_name: str
    resident_mrn: Optional[str] = None
    medication_name: str
    dose_given: Optional[str] = None
    prn_reason: Optional[str] = None
    prn_baseline_score: Optional[int] = None
    administered_at: datetime
    prn_followup_due_at: datetime
    is_overdue: bool
    overdue_minutes: int = 0


# =============================================================================
# Step 10D-A: Multi-Part / Multi-TQ1 Order Part Schemas
# =============================================================================

class MedicationOrderPartBase(BaseModel):
    part_number: int = Field(1, description="Part sequence number within the order")
    tq1_sequence: int = Field(1, description="TQ1 segment sequence number")
    part_label: str = Field(..., description="Human-readable part label (system-derived from clinical purpose)")
    part_type: str = Field('scheduled', description="'scheduled', 'prn', 'titration', or 'sliding_scale'")
    dose: str = Field(..., description="Dose for this part")
    frequency: str = Field(..., description="Frequency for this part")
    scheduled_times: list[str] = Field([], description="Scheduled administration times")
    part_instructions: str = Field(..., description="Instructions specific to this part")
    prn_indication: Optional[str] = Field(None, description="PRN indication if part_type is prn")
    prn_max_doses_per_day: Optional[int] = Field(None, description="Max PRN doses per 24-hour period")
    prn_min_interval_minutes: Optional[int] = Field(None, description="Minimum minutes between PRN doses")
    min_interval_minutes: Optional[int] = Field(None, ge=1, description="Minimum minutes between doses (cooldown)")
    max_doses_per_24h: Optional[int] = Field(None, ge=1, description="Rolling 24-hour dose cap")
    prn_repeat_hold_rules: Optional[dict] = Field(None, description="Optional structured repeat/hold rules for PRN")
    max_24h_dose_amount: Optional[float] = Field(None, description="PRN max dose amount per 24 hours")
    max_24h_dose_unit: Optional[str] = Field(None, description="PRN max dose unit per 24 hours")
    hold_rules: Optional[list[dict]] = Field(None, description="Non-vital clinical / lab hold rules (free text), e.g. WBC < 3.5, active infection")
    start_date: Optional[date] = None
    end_date: Optional[date] = None
    status: str = Field('active', description="'active', 'upcoming', 'completed', 'held', 'discontinued'")


class MedicationOrderPartCreate(MedicationOrderPartBase):
    pass


class MedicationOrderPartRead(MedicationOrderPartBase):
    id: UUID
    org_id: UUID
    facility_id: UUID
    order_id: UUID
    created_at: datetime
    updated_at: datetime
    weekly_weekdays: Optional[list[str]] = None
    due_bucket: Optional[str] = None
    last_given_at: Optional[datetime] = None
    last_given_by: Optional[str] = None
    next_eligible_at: Optional[datetime] = None
    cooldown_total_seconds: int = 0
    cooldown_remaining_seconds: int = 0
    cooldown_active: bool = False
    doses_given_24h: int = 0
    cooldown_reason: Optional[str] = None

    model_config = ConfigDict(from_attributes=True)


class MarBoardSummary(BaseModel):
    facility_id: UUID
    due_now: int = 0
    holds_active: int = 0
    prn_followups_due: int = 0
    receive_meds_pending: int = 0
    controlled_count: int = 0
    controlled_admin_witness_policy: str = "c2_only"


class MarBoardOrder(BaseModel):
    order_id: UUID
    resident_id: UUID
    resident_mrn: Optional[str] = None
    medication_name: str
    strength: str
    dosage: str
    route: str
    frequency: str
    order_type: str
    schedules: list[Any] = []
    sliding_scale: Optional[list[Any]] = None
    vitals_hold_rule: Optional[dict[str, Any]] = None
    is_controlled: bool = False
    dea_schedule: Optional[str] = None
    status: str
    rx_number: Optional[str] = None
    wing_id: Optional[UUID] = None
    wing_name: Optional[str] = None
    med_cart_id: Optional[UUID] = None
    med_cart_name: Optional[str] = None
    station_name: Optional[str] = None
    weekly_weekdays: Optional[list[str]] = None
    resident_has_photo: bool = False
    resident_photo_url: Optional[str] = None
    parts: list["MedicationOrderPartRead"] = []
    last_administered_at: Optional[datetime] = None
    last_status: Optional[str] = None
    required_vital_ids: list[UUID] = []
    min_interval_minutes: Optional[int] = None
    max_doses_per_24h: Optional[int] = None
    timing_mode: str = "standard"
    liberal_window_before_min: Optional[int] = None
    liberal_window_after_min: Optional[int] = None
    prn_max_frequency: Optional[str] = None
    prn_reason_for_admin: Optional[str] = None
    template_id: Optional[UUID] = None
    last_given_at: Optional[datetime] = None
    last_given_by: Optional[str] = None
    next_eligible_at: Optional[datetime] = None
    cooldown_total_seconds: int = 0
    cooldown_remaining_seconds: int = 0
    cooldown_active: bool = False
    doses_given_24h: int = 0
    cooldown_reason: Optional[str] = None

    model_config = ConfigDict(from_attributes=True)


class RelatedMedicationCreate(BaseModel):
    resident_id: UUID
    primary_order_id: UUID
    related_order_id: UUID
    relationship_label: str = "Companion"
    relationship_note: Optional[str] = None


class RelatedMedicationRead(BaseModel):
    id: UUID
    org_id: UUID
    facility_id: UUID
    resident_id: UUID
    primary_order_id: UUID
    related_order_id: UUID
    relationship_label: str
    relationship_note: Optional[str] = None
    is_active: bool
    unlinked_at: Optional[datetime] = None
    created_by: UUID
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)


class RelatedMedicationUpdate(BaseModel):
    is_active: Optional[bool] = None
    relationship_label: Optional[str] = None
    relationship_note: Optional[str] = None


class MarBoardRead(BaseModel):
    summary: MarBoardSummary
    orders: list[MarBoardOrder]


class VitalDefinitionCreate(BaseModel):
    org_id: Optional[UUID] = None
    code: str
    name: str
    unit: str = ""
    input_type: str = "numeric"
    normal_range_low: Optional[float] = None
    normal_range_high: Optional[float] = None
    is_composite: bool = False
    is_active: bool = True


class VitalDefinitionUpdate(BaseModel):
    """Partial update for a vital definition (PATCH). All fields optional."""
    code: Optional[str] = None
    name: Optional[str] = None
    unit: Optional[str] = None
    input_type: Optional[str] = None
    normal_range_low: Optional[float] = None
    normal_range_high: Optional[float] = None
    is_composite: Optional[bool] = None
    is_active: Optional[bool] = None


class VitalDefinitionRead(BaseModel):
    id: UUID
    org_id: Optional[UUID] = None
    code: str
    name: str
    unit: str
    input_type: str
    normal_range_low: Optional[float] = None
    normal_range_high: Optional[float] = None
    is_composite: bool
    is_active: bool
    created_by: UUID
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)


class VitalReadingCreate(BaseModel):
    resident_id: UUID
    vital_definition_id: UUID
    value_numeric: Optional[float] = None
    value_text: Optional[str] = None
    unit: Optional[str] = None
    order_id: Optional[UUID] = None
    order_part_id: Optional[UUID] = None
    notes: Optional[str] = None


class VitalReadingRead(BaseModel):
    id: UUID
    org_id: UUID
    facility_id: UUID
    resident_id: UUID
    vital_definition_id: UUID
    value_numeric: Optional[float] = None
    value_text: Optional[str] = None
    unit: Optional[str] = None
    recorded_at: datetime
    recorded_by: UUID
    order_id: Optional[UUID] = None
    order_part_id: Optional[UUID] = None
    notes: Optional[str] = None
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


# =============================================================================
# Step 10F: Order Schedule Update (PATCH /emar/orders/{order_id}/schedule)
# =============================================================================

class EmarScheduleUpdate(BaseModel):
    scheduled_times: Optional[list[str]] = Field(
        None,
        description="HH:MM administration slots. Duplicates are normalized; invalid values are rejected.",
    )
    weekly_weekdays: Optional[list[str]] = Field(
        None,
        description="Weekday short names ['Mon'..'Sun'] for weekly recurring schedules.",
    )
    start_date: Optional[date] = Field(None, description="Order start date (ISO).")
    end_date: Optional[date] = Field(None, description="Order end date (ISO).")
    min_interval_minutes: Optional[int] = Field(None, ge=1, description="Minimum interval between doses in minutes.")
    max_doses_per_24h: Optional[int] = Field(None, ge=1, description="Maximum doses allowed in any rolling 24-hour window.")
    reason: str = Field(
        ...,
        min_length=1,
        description="Required reason/note written to core_audit.ledger for the schedule change.",
    )

    model_config = ConfigDict(from_attributes=True)


class OrderFieldChange(BaseModel):
    field: str
    from_value: Optional[Any] = None
    to_value: Optional[Any] = None


class OrderChangeLogEntry(BaseModel):
    event_id: str
    timestamp: datetime
    actor_type: str  # "pharmacy_interface" | "manual_user" | "system"
    actor_label: str
    action: str
    reason: Optional[str] = None
    changes: list[OrderFieldChange] = []


class EmarOrderUpdate(BaseModel):
    medication_name: Optional[str] = None
    strength: Optional[str] = None
    dosage: Optional[str] = None
    route: Optional[str] = None
    frequency: Optional[str] = None
    rx_number: Optional[str] = None
    ndc: Optional[str] = None
    prescriber_name: Optional[str] = None
    instructions: Optional[str] = None
    sig: Optional[str] = None
    dea_schedule: Optional[str] = None
    vitals_hold_rule: Optional[dict[str, Any]] = None
    is_related_med: Optional[bool] = None
    reason: Optional[str] = None


class OrderDetailRead(BaseModel):
    order: MedicationOrderRead
    is_related_med: bool = False
    administration_count: int = 0
    is_clinically_locked: bool = False
    change_log: list[OrderChangeLogEntry] = []
    admin_history: list[MedAdministrationRead] = []
