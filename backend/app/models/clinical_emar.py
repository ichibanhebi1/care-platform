# backend/app/models/clinical_emar.py
# Symphony (care-platform) - clinical eMAR models

from datetime import datetime, date
from uuid import UUID
from typing import Any

from sqlalchemy.dialects.postgresql import UUID as PG_UUID, JSONB
from sqlalchemy import JSON, ForeignKey, Index, Integer, Numeric, Text, func, Boolean, UniqueConstraint, CHAR, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from backend.app.db.base import Base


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
    created_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now(), onupdate=func.now())

    __table_args__ = (
        Index("ix_administrations_resident", "resident_id", text("administered_at DESC")),
        Index("ix_administrations_order", "medication_order_id", text("administered_at DESC")),
    )

    resident: Mapped["Resident"] = relationship(lazy="joined")
    medication_order: Mapped["MedicationOrder"] = relationship(lazy="joined")
    medication: Mapped["Medication"] = relationship(lazy="joined")
    witness: Mapped["User | None"] = relationship(lazy="joined", foreign_keys=[witnessed_by])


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