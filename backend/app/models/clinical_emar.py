# backend/app/models/clinical_emar.py
# Symphony (care-platform) - clinical eMAR models

from datetime import datetime, date
from uuid import UUID
from typing import Any

from sqlalchemy.dialects.postgresql import UUID as PG_UUID, JSONB
from sqlalchemy import JSON, ForeignKey, Index, Integer, Numeric, Text, func, Boolean, UniqueConstraint, CHAR, text, Computed
from sqlalchemy.orm import Mapped, mapped_column, relationship

from backend.app.db.base import Base
from backend.app.models.core_auth import User
from backend.app.models.core_org import Facility, Organization, Building
from backend.app.models.mod_org_census import Resident


class Medication(Base):
    """Facility formulary medications."""
    __tablename__ = "medications"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    org_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("organizations.id", ondelete="RESTRICT"),
        nullable=False,
    )
    facility_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("facilities.id", ondelete="RESTRICT"),
        nullable=False,
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    generic_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    strength: Mapped[str | None] = mapped_column(Text, nullable=True)
    dosage_form: Mapped[str | None] = mapped_column(Text, nullable=True)
    route: Mapped[str | None] = mapped_column(Text, nullable=True)
    ndc: Mapped[str | None] = mapped_column(Text, nullable=True)
    dea_schedule: Mapped[str | None] = mapped_column(Text, nullable=True)
    rxcui: Mapped[str | None] = mapped_column(Text, nullable=True, index=True)
    is_controlled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    requires_witness: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    max_dose_per_admin: Mapped[Any | None] = mapped_column(Numeric(10, 3), nullable=True)
    max_dose_per_day: Mapped[Any | None] = mapped_column(Numeric(10, 3), nullable=True)
    hold_parameters: Mapped[dict] = mapped_column(JSON, nullable=False, default={})
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now(), onupdate=func.now())

    __table_args__ = (
        UniqueConstraint("facility_id", "name", "strength", "dosage_form", name="uq_medications_form"),
        Index("ix_medications_facility", "facility_id", "is_active"),
    )

    organization: Mapped["Organization"] = relationship(lazy="joined")
    orders: Mapped[list["MedicationOrder"]] = relationship(lazy="select", back_populates="medication")
    administrations: Mapped[list["Administration"]] = relationship(lazy="select", back_populates="medication")


class MedicationOrder(Base):
    """Prescription medication orders."""
    __tablename__ = "medication_orders"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    org_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("organizations.id", ondelete="RESTRICT"),
        nullable=False,
    )
    facility_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("facilities.id", ondelete="RESTRICT"),
        nullable=False,
    )
    resident_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("residents.id", ondelete="RESTRICT"),
        nullable=False,
    )
    medication_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("medications.id", ondelete="RESTRICT"),
        nullable=False,
    )
    prescriber_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    dose: Mapped[str] = mapped_column(Text, nullable=False)
    route: Mapped[str] = mapped_column(Text, nullable=False)
    frequency: Mapped[str] = mapped_column(Text, nullable=False)
    prn_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    start_date: Mapped[date] = mapped_column(nullable=False)
    end_date: Mapped[date | None] = mapped_column(nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    hold_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    verified_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("users.id"), nullable=True
    )
    verified_at: Mapped[datetime | None] = mapped_column(nullable=True)
    created_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now(), onupdate=func.now())

    __table_args__ = (
        Index("ix_med_orders_resident", "resident_id", "is_active"),
        Index("ix_med_orders_med", "medication_id"),
    )

    resident: Mapped["Resident"] = relationship(lazy="joined")
    medication: Mapped["Medication"] = relationship(lazy="joined", back_populates="orders")
    prescriber: Mapped["User"] = relationship(lazy="joined", foreign_keys=[prescriber_id])


class Administration(Base):
    """eMAR medication administrations."""
    __tablename__ = "administrations"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    org_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("organizations.id", ondelete="RESTRICT"),
        nullable=False,
    )
    facility_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("facilities.id", ondelete="RESTRICT"),
        nullable=False,
    )
    resident_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("residents.id", ondelete="RESTRICT"),
        nullable=False,
    )
    medication_order_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("medication_orders.id", ondelete="RESTRICT"),
        nullable=False,
    )
    medication_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("medications.id", ondelete="RESTRICT"),
        nullable=False,
    )
    administered_by: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    witnessed_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )
    dose_given: Mapped[str] = mapped_column(Text, nullable=False)
    route: Mapped[str] = mapped_column(Text, nullable=False)
    site: Mapped[str | None] = mapped_column(Text, nullable=True)
    administered_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())
    systolic_bp: Mapped[int | None] = mapped_column(Integer, nullable=True)
    diastolic_bp: Mapped[int | None] = mapped_column(Integer, nullable=True)
    heart_rate: Mapped[int | None] = mapped_column(Integer, nullable=True)
    temperature: Mapped[Numeric | None] = mapped_column(Numeric(4, 1), nullable=True)
    oxygen_saturation: Mapped[int | None] = mapped_column(Integer, nullable=True)
    was_held: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    hold_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    was_refused: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    refusal_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    verified_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("users.id"), nullable=True
    )
    verified_at: Mapped[datetime | None] = mapped_column(nullable=True)
    # Med-Pass: inventory decrement link + controlled override reference
    inventory_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("facility_inventory.id", ondelete="SET NULL"),
        nullable=True,
    )
    override_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("controlled_overrides.id", ondelete="SET NULL"),
        nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now(), onupdate=func.now())

    __table_args__ = (
        Index("ix_administrations_resident", "resident_id", text("administered_at DESC")),
        Index("ix_administrations_order", "medication_order_id", text("administered_at DESC")),
        Index("ix_administrations_inventory", "inventory_id"),
        Index("ix_administrations_override", "override_id"),
    )

    resident: Mapped["Resident"] = relationship(lazy="joined")
    medication_order: Mapped["MedicationOrder"] = relationship(lazy="joined")
    medication: Mapped["Medication"] = relationship(lazy="joined")
    witness: Mapped["User | None"] = relationship(lazy="joined", foreign_keys=[witnessed_by])
    inventory: Mapped["FacilityInventory | None"] = relationship(lazy="joined", foreign_keys=[inventory_id])
    override: Mapped["ControlledOverride | None"] = relationship(lazy="joined", foreign_keys=[override_id])


class InboundInterfaceMessage(Base):
    """Idempotent log of inbound pharmacy interface messages (HL7/NCPDP)."""

    __tablename__ = "inbound_interface_messages"
    __table_args__ = (
        Index("ix_inbound_interface_messages_facility", "facility_id", text("created_at DESC")),
        Index("ix_inbound_interface_messages_external", "external_message_id"),
        Index("ix_inbound_interface_messages_status", "processing_status"),
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    facility_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("facilities.id", ondelete="RESTRICT"),
        nullable=False,
    )
    source_channel: Mapped[str] = mapped_column(Text, nullable=False)
    message_type: Mapped[str] = mapped_column(Text, nullable=False)
    external_message_id: Mapped[str] = mapped_column(Text, nullable=False)
    sending_pharmacy_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    sending_pharmacy_ncpdp_id: Mapped[str | None] = mapped_column(Text, nullable=True)
    raw_payload_hash: Mapped[str] = mapped_column(Text, nullable=False)
    parsed_summary_jsonb: Mapped[dict] = mapped_column(JSON, nullable=False, default={})
    processing_status: Mapped[str] = mapped_column(Text, nullable=False, default="processed")
    error_detail: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())

    facility: Mapped["Facility"] = relationship(lazy="joined")


class VitalSigns(Base):
    """Standalone vital signs observations."""
    __tablename__ = "vital_signs"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    org_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("organizations.id", ondelete="RESTRICT"),
        nullable=False,
    )
    facility_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("facilities.id", ondelete="RESTRICT"),
        nullable=False,
    )
    resident_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("residents.id", ondelete="RESTRICT"),
        nullable=False,
    )
    recorded_by: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    systolic_bp: Mapped[int | None] = mapped_column(Integer, nullable=True)
    diastolic_bp: Mapped[int | None] = mapped_column(Integer, nullable=True)
    heart_rate: Mapped[int | None] = mapped_column(Integer, nullable=True)
    temperature: Mapped[Numeric | None] = mapped_column(Numeric(4, 1), nullable=True)
    oxygen_saturation: Mapped[int | None] = mapped_column(Integer, nullable=True)
    respiratory_rate: Mapped[int | None] = mapped_column(Integer, nullable=True)
    pain_scale: Mapped[int | None] = mapped_column(Integer, nullable=True, default=0)
    weight_kg: Mapped[Numeric | None] = mapped_column(Numeric(6, 2), nullable=True)
    height_cm: Mapped[Numeric | None] = mapped_column(Numeric(5, 2), nullable=True)
    bmi: Mapped[Numeric | None] = mapped_column(Numeric(5, 2), nullable=True)
    recorded_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())

    __table_args__ = (
        Index("ix_vitals_resident", "resident_id", text("recorded_at DESC")),
    )

    resident: Mapped["Resident"] = relationship(lazy="joined")

class ControlledOverride(Base):
    """Clinician-initiated controlled substance schedule overrides for a facility."""
    __tablename__ = "controlled_overrides"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    facility_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("facilities.id", ondelete="RESTRICT"),
        nullable=False,
    )
    medication_rxcui: Mapped[str] = mapped_column(Text, nullable=False)
    medication_name: Mapped[str] = mapped_column(Text, nullable=False)
    state_code: Mapped[str] = mapped_column(CHAR(2), nullable=False)
    default_schedule: Mapped[str] = mapped_column(Text, nullable=False)
    override_schedule: Mapped[str] = mapped_column(Text, nullable=False)
    clinical_reason: Mapped[str] = mapped_column(Text, nullable=False)
    clinician_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    witness_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    signed_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())
    expires_at: Mapped[datetime | None] = mapped_column(nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now(), onupdate=func.now())

    __table_args__ = (
        Index("ix_controlled_overrides_facility", "facility_id", "is_active"),
        Index("ix_controlled_overrides_medication", "medication_rxcui", "state_code"),
        Index("ix_controlled_overrides_clinician", "clinician_id", "signed_at"),
    )

    facility: Mapped["Facility"] = relationship(lazy="joined")
    clinician: Mapped["User"] = relationship(lazy="joined", foreign_keys=[clinician_id])
    witness: Mapped["User"] = relationship(lazy="joined", foreign_keys=[witness_id])


class FacilityInventory(Base):
    """Facility-scoped medication stock (house/E-kit or resident-specific)."""

    __tablename__ = "facility_inventory"
    __table_args__ = (
        Index("ix_facility_inventory_facility", "facility_id", "is_active"),
        Index("ix_facility_inventory_rxcui", "rxcui"),
        Index("ix_facility_inventory_storage", "storage_location"),
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    facility_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("facilities.id", ondelete="RESTRICT"),
        nullable=False,
    )
    resident_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("residents.id", ondelete="SET NULL"),
        nullable=True,
    )
    rxcui: Mapped[str] = mapped_column(Text, nullable=False)
    ndc: Mapped[str | None] = mapped_column(Text, nullable=True)
    medication_name: Mapped[str] = mapped_column(Text, nullable=False)
    controlled_schedule: Mapped[str | None] = mapped_column(Text, nullable=True)
    lot_number: Mapped[str | None] = mapped_column(Text, nullable=True)
    expiration_date: Mapped[date | None] = mapped_column(nullable=True)
    quantity_on_hand: Mapped[Numeric] = mapped_column(Numeric(10, 3), nullable=False, default=0)
    unit_of_measure: Mapped[str] = mapped_column(Text, nullable=False, default="tablet")
    reorder_threshold: Mapped[Numeric] = mapped_column(Numeric(10, 3), nullable=False, default=0)
    storage_location: Mapped[str] = mapped_column(Text, nullable=False, default="med_cart_a")
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now(), onupdate=func.now())

    facility: Mapped["Facility"] = relationship(lazy="joined")
    resident: Mapped["Resident | None"] = relationship(lazy="joined")


class CycleFillBatch(Base):
    """Pharmacy cycle-fill manifest staging."""

    __tablename__ = "cycle_fill_batches"
    __table_args__ = (
        Index("ix_cycle_fill_batches_external", "external_batch_id"),
        Index("ix_cycle_fill_batches_status", "status"),
        Index("ix_cycle_fill_batches_pharmacy", "pharmacy_ncpdp_id"),
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    facility_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("facilities.id", ondelete="RESTRICT"),
        nullable=False,
    )
    external_batch_id: Mapped[str] = mapped_column(Text, nullable=False)
    pharmacy_name: Mapped[str] = mapped_column(Text, nullable=False)
    pharmacy_ncpdp_id: Mapped[str] = mapped_column(Text, nullable=False)
    source_channel: Mapped[str] = mapped_column(Text, nullable=False)
    cycle_start_date: Mapped[date] = mapped_column(nullable=False)
    cycle_end_date: Mapped[date] = mapped_column(nullable=False)
    status: Mapped[str] = mapped_column(Text, nullable=False, default="staged")
    expected_quantity: Mapped[Numeric] = mapped_column(Numeric(10, 3), nullable=False, default=0)
    received_quantity: Mapped[Numeric] = mapped_column(Numeric(10, 3), nullable=False, default=0)
    discrepancy_notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    reconciled_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    reconciled_at: Mapped[datetime | None] = mapped_column(nullable=True)
    created_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now(), onupdate=func.now())

    reconciled_by_user: Mapped["User | None"] = relationship(lazy="joined", foreign_keys=[reconciled_by])


class CycleFillItem(Base):
    """Individual line item within a cycle-fill batch."""

    __tablename__ = "cycle_fill_items"
    __table_args__ = (
        Index("ix_cycle_fill_items_batch", "batch_id"),
        Index("ix_cycle_fill_items_rxcui", "rxcui"),
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    batch_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("cycle_fill_batches.id", ondelete="CASCADE"),
        nullable=False,
    )
    rxcui: Mapped[str] = mapped_column(Text, nullable=False)
    medication_name: Mapped[str] = mapped_column(Text, nullable=False)
    controlled_schedule: Mapped[str | None] = mapped_column(Text, nullable=True)
    expected_quantity: Mapped[Numeric] = mapped_column(Numeric(10, 3), nullable=False, default=0)
    received_quantity: Mapped[Numeric] = mapped_column(Numeric(10, 3), nullable=False, default=0)
    discrepancy_notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())

    batch: Mapped["CycleFillBatch"] = relationship(lazy="joined")


class NarcoticShiftCount(Base):
    """Perpetual C-II through C-V shift-change count log."""

    __tablename__ = "narcotic_shift_counts"
    __table_args__ = (
        Index("ix_narcotic_shift_counts_facility", "facility_id", text("created_at DESC")),
        Index("ix_narcotic_shift_counts_inventory", "inventory_id"),
        Index("ix_narcotic_shift_counts_discrepancy", "discrepancy_status"),
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    facility_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("facilities.id", ondelete="RESTRICT"),
        nullable=False,
    )
    inventory_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("facility_inventory.id", ondelete="RESTRICT"),
        nullable=False,
    )
    rxcui: Mapped[str] = mapped_column(Text, nullable=False)
    medication_name: Mapped[str] = mapped_column(Text, nullable=False)
    controlled_schedule: Mapped[str] = mapped_column(Text, nullable=False)
    shift_label: Mapped[str] = mapped_column(Text, nullable=False)
    outgoing_clinician_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    incoming_witness_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    expected_count: Mapped[Numeric] = mapped_column(Numeric(10, 3), nullable=False, default=0)
    actual_count: Mapped[Numeric] = mapped_column(Numeric(10, 3), nullable=False, default=0)
    discrepancy_delta: Mapped[Numeric] = mapped_column(
        Numeric(10, 3),
        Computed("actual_count - expected_count", persisted=True),
    )
    discrepancy_status: Mapped[str] = mapped_column(Text, nullable=False, default="unresolved")
    waste_amount: Mapped[Numeric] = mapped_column(Numeric(10, 3), nullable=False, default=0)
    clinical_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    resolved_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    resolved_at: Mapped[datetime | None] = mapped_column(nullable=True)
    resolution_notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())

    facility: Mapped["Facility"] = relationship(lazy="joined")
    inventory: Mapped["FacilityInventory"] = relationship(lazy="joined")
    outgoing_clinician: Mapped["User"] = relationship(lazy="joined", foreign_keys=[outgoing_clinician_id])
    incoming_witness: Mapped["User"] = relationship(lazy="joined", foreign_keys=[incoming_witness_id])


class NarcoticWasteEvent(Base):
    """Partial-dose wastage record for controlled substances."""

    __tablename__ = "narcotic_waste_events"
    __table_args__ = (
        Index("ix_narcotic_waste_events_facility", "facility_id", text("created_at DESC")),
        Index("ix_narcotic_waste_events_inventory", "inventory_id"),
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    facility_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("facilities.id", ondelete="RESTRICT"),
        nullable=False,
    )
    inventory_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("facility_inventory.id", ondelete="RESTRICT"),
        nullable=False,
    )
    rxcui: Mapped[str] = mapped_column(Text, nullable=False)
    medication_name: Mapped[str] = mapped_column(Text, nullable=False)
    controlled_schedule: Mapped[str] = mapped_column(Text, nullable=False)
    shift_label: Mapped[str] = mapped_column(Text, nullable=False)
    outgoing_clinician_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    incoming_witness_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    waste_amount: Mapped[Numeric] = mapped_column(Numeric(10, 3), nullable=False, default=0)
    clinical_reason: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())

    facility: Mapped["Facility"] = relationship(lazy="joined")
    inventory: Mapped["FacilityInventory"] = relationship(lazy="joined")
    outgoing_clinician: Mapped["User"] = relationship(lazy="joined", foreign_keys=[outgoing_clinician_id])
    incoming_witness: Mapped["User"] = relationship(lazy="joined", foreign_keys=[incoming_witness_id])


class DiversionAlert(Base):
    """Detected controlled-substance diversion anomaly awaiting review."""

    __tablename__ = "diversion_alerts"
    __table_args__ = (
        Index("ix_diversion_alerts_facility_created", "facility_id", text("created_at DESC")),
        Index("ix_diversion_alerts_facility_status", "facility_id", "status"),
        Index("ix_diversion_alerts_subject_clinician", "subject_clinician_id"),
        Index("ix_diversion_alerts_alert_type", "alert_type"),
        Index("ix_diversion_alerts_severity", "severity"),
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    facility_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("facilities.id", ondelete="RESTRICT"),
        nullable=False,
    )
    alert_type: Mapped[str] = mapped_column(Text, nullable=False)
    severity: Mapped[str] = mapped_column(Text, nullable=False)
    subject_clinician_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    medication_rxcui: Mapped[str | None] = mapped_column(Text, nullable=True)
    metric_payload_jsonb: Mapped[dict] = mapped_column(JSON, nullable=False, default={})
    status: Mapped[str] = mapped_column(Text, nullable=False, default="open")
    reviewed_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    reviewed_at: Mapped[datetime | None] = mapped_column(nullable=True)
    review_notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now(), onupdate=func.now())

    facility: Mapped["Facility"] = relationship(lazy="joined")
    subject_clinician: Mapped["User | None"] = relationship(lazy="joined", foreign_keys=[subject_clinician_id])
    reviewer: Mapped["User | None"] = relationship(lazy="joined", foreign_keys=[reviewed_by])