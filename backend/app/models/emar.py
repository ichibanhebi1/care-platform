# backend/app/models/emar.py
# Symphony (care-platform) - core_emar models (Step 10A)
# eMAR Pass, Receive Meds HL7 Intake Queue, Deterministic PID-3 Resident Linking,
# and Manual/Sliding-Scale Order Entry

from datetime import date, datetime
from typing import Any
from uuid import UUID

from sqlalchemy.dialects.postgresql import UUID as PG_UUID, JSONB
from sqlalchemy import (
    ARRAY, CheckConstraint, DateTime, ForeignKey, Index, Text, func, Boolean,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from backend.app.db.base import Base

EMAR_SCHEMA = "core_emar"


class PharmacyResidentLink(Base):
    """Deterministic PID-3 resident cross-reference for pharmacy integration."""
    __tablename__ = "pharmacy_resident_links"
    __table_args__ = (
        Index("ix_pharmacy_resident_links_facility", "facility_id"),
        Index("ix_pharmacy_resident_links_external", "pharmacy_source", "external_patient_id"),
        {"schema": EMAR_SCHEMA},
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    org_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    facility_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    pharmacy_source: Mapped[str] = mapped_column(Text, nullable=False)
    external_patient_id: Mapped[str] = mapped_column(Text, nullable=False)
    resident_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    linked_by: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    linked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())


class InboundPharmacyOrder(Base):
    """HL7 inbound pharmacy order intake queue (OMP^O09, RDE^O11, etc.)."""
    __tablename__ = "inbound_pharmacy_orders"
    __table_args__ = (
        Index("ix_inbound_pharmacy_orders_facility", "facility_id"),
        Index("ix_inbound_pharmacy_orders_status", "status"),
        Index("ix_inbound_pharmacy_orders_external", "pharmacy_source", "external_order_id"),
        Index("ix_inbound_pharmacy_orders_patient", "pharmacy_source", "external_patient_id"),
        {"schema": EMAR_SCHEMA},
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    org_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    facility_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    pharmacy_source: Mapped[str] = mapped_column(Text, nullable=False)
    hl7_message_type: Mapped[str] = mapped_column(Text, nullable=False)
    external_order_id: Mapped[str] = mapped_column(Text, nullable=False)
    external_patient_id: Mapped[str] = mapped_column(Text, nullable=False)
    patient_name_raw: Mapped[str] = mapped_column(Text, nullable=False)
    resident_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    medication_name: Mapped[str] = mapped_column(Text, nullable=False)
    ndc: Mapped[str | None] = mapped_column(Text, nullable=True)
    rx_number: Mapped[str | None] = mapped_column(Text, nullable=True)
    strength: Mapped[str] = mapped_column(Text, nullable=False)
    dosage: Mapped[str] = mapped_column(Text, nullable=False)
    route: Mapped[str] = mapped_column(Text, nullable=False)
    frequency: Mapped[str] = mapped_column(Text, nullable=False)
    raw_sig: Mapped[str] = mapped_column(Text, nullable=False)
    structured_schedules: Mapped[list[Any]] = mapped_column(JSONB, nullable=False, default=list)
    sliding_scale: Mapped[list[Any] | None] = mapped_column(JSONB, nullable=True)
    is_controlled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    dea_schedule: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(
        Text, nullable=False, default="unmatched",
    )  # 'unmatched', 'pending_review', 'accepted', 'rejected'
    match_conflict: Mapped[str | None] = mapped_column(Text, nullable=True)
    raw_hl7_payload: Mapped[str | None] = mapped_column(Text, nullable=True)
    reviewed_by: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    rejection_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())


class EmarMedicationOrder(Base):
    """Active MAR order sourced from HL7, manual entry, or Lyric OCR."""
    __tablename__ = "medication_orders"
    __table_args__ = (
        Index("ix_medication_orders_facility", "facility_id"),
        Index("ix_medication_orders_resident", "resident_id", "status"),
        Index("ix_medication_orders_inbound", "inbound_order_id"),
        {"schema": EMAR_SCHEMA},
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    org_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    facility_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    resident_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    inbound_order_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    rx_number: Mapped[str | None] = mapped_column(Text, nullable=True)
    order_source: Mapped[str] = mapped_column(Text, nullable=False)
    medication_name: Mapped[str] = mapped_column(Text, nullable=False)
    ndc: Mapped[str | None] = mapped_column(Text, nullable=True)
    rx_number: Mapped[str | None] = mapped_column(Text, nullable=True)
    strength: Mapped[str] = mapped_column(Text, nullable=False)
    dosage: Mapped[str] = mapped_column(Text, nullable=False)
    route: Mapped[str] = mapped_column(Text, nullable=False)
    frequency: Mapped[str] = mapped_column(Text, nullable=False)
    order_type: Mapped[str] = mapped_column(Text, nullable=False)
    schedules: Mapped[list[Any]] = mapped_column(JSONB, nullable=False, default=list)
    sliding_scale: Mapped[list[Any] | None] = mapped_column(JSONB, nullable=True)
    vitals_hold_rule: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    is_controlled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    dea_schedule: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_stat: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    instructions: Mapped[str | None] = mapped_column(Text, nullable=True)
    prescriber_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    start_date: Mapped[date] = mapped_column(nullable=False, default=func.current_date())
    end_date: Mapped[date | None] = mapped_column(nullable=True)
    weekly_weekdays: Mapped[list[str] | None] = mapped_column(
        ARRAY(Text), nullable=True
    )  # e.g. ['Mon'] for "once weekly on Monday"
    min_interval_minutes: Mapped[int | None] = mapped_column(nullable=True)
    max_doses_per_24h: Mapped[int | None] = mapped_column(nullable=True)
    timing_mode: Mapped[str] = mapped_column(Text, nullable=False, default="standard")
    liberal_window_before_min: Mapped[int | None] = mapped_column(nullable=True)
    liberal_window_after_min: Mapped[int | None] = mapped_column(nullable=True)
    prn_max_frequency: Mapped[str | None] = mapped_column(Text, nullable=True)
    prn_reason_for_admin: Mapped[str | None] = mapped_column(Text, nullable=True)
    template_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    status: Mapped[str] = mapped_column(
        Text, nullable=False, default="active",
    )  # 'active', 'held', 'discontinued', 'completed'
    is_related_med: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    signed_off_by: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    signed_off_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    reviewed_by: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    required_vital_ids: Mapped[list[UUID]] = mapped_column(
        ARRAY(PG_UUID(as_uuid=True)), nullable=False, default=list
    )
    lyric_assisted: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_by: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now(), onupdate=func.now())
    parts: Mapped[list["MedicationOrderPart"]] = relationship(
        lazy="select",
        primaryjoin="foreign(MedicationOrderPart.order_id) == EmarMedicationOrder.id",
        cascade="all, delete-orphan",
    )


class MedAdministration(Base):
    """Medication pass administration record (5-Rights)."""
    __tablename__ = "med_administrations"
    __table_args__ = (
        Index("ix_med_administrations_facility", "facility_id"),
        Index("ix_med_administrations_resident", "resident_id", "administered_at"),
        Index("ix_med_administrations_order", "order_id", "administered_at"),
        Index("ix_med_administrations_idempotency", "idempotency_key", unique=True),
        {"schema": EMAR_SCHEMA},
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    org_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    facility_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    resident_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    order_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    order_part_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    scheduled_time: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    administered_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
    client_recorded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    offline_recorded: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    idempotency_key: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), unique=True, default=func.gen_random_uuid())
    status: Mapped[str] = mapped_column(Text, nullable=False)
    dose_given: Mapped[str | None] = mapped_column(Text, nullable=True)
    vitals_snapshot: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    hold_override_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    witness_user_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    witness_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    witnessed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    waste_quantity: Mapped[str | None] = mapped_column(Text, nullable=True)
    waste_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    prn_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    prn_baseline_score: Mapped[int | None] = mapped_column(nullable=True)
    prn_followup_due_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    prn_followup_outcome: Mapped[str | None] = mapped_column(Text, nullable=True)
    prn_followup_score: Mapped[int | None] = mapped_column(nullable=True)
    prn_followup_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    prn_followup_by: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    prn_followup_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    prn_followup_overdue_notified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_late_entry: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    late_entry_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    cooldown_override: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    cooldown_override_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    med_cart_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    administered_by: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    administered_by_name: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
    order_part: Mapped["MedicationOrderPart | None"] = relationship(lazy="joined", primaryjoin="foreign(MedAdministration.order_part_id) == MedicationOrderPart.id")


class MedicationOrderPart(Base):
    """Multi-part (TQ1) medication order part with per-part instructions and dates."""
    __tablename__ = "medication_order_parts"
    __table_args__ = (
        Index("ix_medication_order_parts_order", "order_id"),
        Index("ix_medication_order_parts_facility", "facility_id"),
        Index("ix_medication_order_parts_part_type", "part_type"),
        {"schema": EMAR_SCHEMA},
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    org_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    facility_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    order_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    part_number: Mapped[int] = mapped_column(nullable=False, default=1)
    tq1_sequence: Mapped[int] = mapped_column(nullable=False, default=1)
    part_label: Mapped[str] = mapped_column(Text, nullable=False)
    part_type: Mapped[str] = mapped_column(Text, nullable=False, default='scheduled')
    dose: Mapped[str] = mapped_column(Text, nullable=False)
    frequency: Mapped[str] = mapped_column(Text, nullable=False)
    scheduled_times: Mapped[list[Any]] = mapped_column(JSONB, nullable=False, default=list)
    part_instructions: Mapped[str] = mapped_column(Text, nullable=False)
    prn_indication: Mapped[str | None] = mapped_column(Text, nullable=True)
    prn_max_doses_per_day: Mapped[int | None] = mapped_column(nullable=True)
    prn_min_interval_minutes: Mapped[int | None] = mapped_column(nullable=True)
    min_interval_minutes: Mapped[int | None] = mapped_column(nullable=True)
    max_doses_per_24h: Mapped[int | None] = mapped_column(nullable=True)
    prn_repeat_hold_rules: Mapped[dict | None] = mapped_column(JSONB, nullable=True, default={})
    max_24h_dose_amount: Mapped[float | None] = mapped_column(nullable=True)
    max_24h_dose_unit: Mapped[str | None] = mapped_column(Text, nullable=True)
    hold_rules: Mapped[list[Any] | None] = mapped_column(JSONB, nullable=True)
    start_date: Mapped[date] = mapped_column(nullable=False, default=func.current_date())
    end_date: Mapped[date | None] = mapped_column(nullable=True)
    weekly_weekdays: Mapped[list[str] | None] = mapped_column(
        ARRAY(Text), nullable=True
    )  # e.g. ['Mon'] for "once weekly on Monday"
    min_interval_minutes: Mapped[int | None] = mapped_column(nullable=True)
    max_doses_per_24h: Mapped[int | None] = mapped_column(nullable=True)
    status: Mapped[str] = mapped_column(Text, nullable=False, default='active')
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now(), onupdate=func.now())

    order: Mapped["EmarMedicationOrder"] = relationship(
        lazy="joined",
        primaryjoin="foreign(MedicationOrderPart.order_id) == EmarMedicationOrder.id",
        overlaps="parts",
        viewonly=True,
    )


class RelatedMedication(Base):
    """Links related medication orders (companion drugs, co-therapy, combined dose).

    Soft-unlink via is_active=False + unlinked_at. No hard DELETE.
    """
    __tablename__ = "related_medications"
    __table_args__ = (
        Index("ix_related_medications_resident", "resident_id"),
        Index("ix_related_medications_primary_order", "primary_order_id"),
        Index("ix_related_medications_related_order", "related_order_id"),
        {"schema": EMAR_SCHEMA},
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    org_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    facility_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    resident_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    primary_order_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    related_order_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    relationship_label: Mapped[str] = mapped_column(Text, nullable=False, default="Companion")
    relationship_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    unlinked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now(), onupdate=func.now())


class VitalDefinition(Base):
    """Catalog of vital sign definitions — standard seeded vitals plus custom vitals."""
    __tablename__ = "vital_definitions"
    __table_args__ = (
        Index("ix_vital_definitions_code", "code", unique=True),
        Index("ix_vital_definitions_org", "org_id"),
        Index("ix_vital_definitions_active", "is_active"),
        {"schema": "core_vitals"},
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    org_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    code: Mapped[str] = mapped_column(Text, nullable=False)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    unit: Mapped[str] = mapped_column(Text, nullable=False, default="")
    input_type: Mapped[str] = mapped_column(Text, nullable=False, default="numeric")
    normal_range_low: Mapped[float | None] = mapped_column(nullable=True)
    normal_range_high: Mapped[float | None] = mapped_column(nullable=True)
    is_composite: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_by: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now(), onupdate=func.now())


class VitalReading(Base):
    """Vital sign reading captured during med pass or clinical review."""
    __tablename__ = "vital_readings"
    __table_args__ = (
        Index("ix_vital_readings_resident", "resident_id"),
        Index("ix_vital_readings_definition", "vital_definition_id"),
        Index("ix_vital_readings_order", "order_id"),
        {"schema": EMAR_SCHEMA},
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    org_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    facility_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    resident_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    vital_definition_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    value_numeric: Mapped[float | None] = mapped_column(nullable=True)
    value_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    unit: Mapped[str | None] = mapped_column(Text, nullable=True)
    recorded_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
    recorded_by: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    order_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    order_part_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
