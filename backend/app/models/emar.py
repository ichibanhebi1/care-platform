# backend/app/models/emar.py
# Symphony (care-platform) - core_emar models (Step 10A)
# eMAR Pass, Receive Meds HL7 Intake Queue, Deterministic PID-3 Resident Linking,
# and Manual/Sliding-Scale Order Entry

from datetime import date, datetime
from typing import Any
from uuid import UUID

from sqlalchemy.dialects.postgresql import UUID as PG_UUID, JSONB
from sqlalchemy import (
    CheckConstraint, DateTime, ForeignKey, Index, Text, func, Boolean,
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
    raw_hl7_payload: Mapped[str | None] = mapped_column(Text, nullable=True)
    reviewed_by: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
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
    instructions: Mapped[str | None] = mapped_column(Text, nullable=True)
    prescriber_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    start_date: Mapped[date] = mapped_column(nullable=False, default=func.current_date())
    end_date: Mapped[date | None] = mapped_column(nullable=True)
    status: Mapped[str] = mapped_column(
        Text, nullable=False, default="active",
    )  # 'active', 'held', 'discontinued', 'completed'
    signed_off_by: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    signed_off_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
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
    prn_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    prn_followup_due_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    prn_followup_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    prn_followup_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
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
    start_date: Mapped[date] = mapped_column(nullable=False, default=func.current_date())
    end_date: Mapped[date | None] = mapped_column(nullable=True)
    status: Mapped[str] = mapped_column(Text, nullable=False, default='active')
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now(), onupdate=func.now())

    order: Mapped["EmarMedicationOrder"] = relationship(
        lazy="joined",
        primaryjoin="foreign(MedicationOrderPart.order_id) == EmarMedicationOrder.id",
        overlaps="parts",
        viewonly=True,
    )
