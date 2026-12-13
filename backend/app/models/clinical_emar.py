# backend/app/models/clinical_emar.py
# Symphony (care-platform) - clinical eMAR models

from datetime import datetime, date
from uuid import UUID

from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy import JSON, ForeignKey, Index, Integer, Numeric, Text, func, Boolean, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from backend.app.db.base import Base


class Medication(Base):
    """Facility formulary medications."""
    __tablename__ = "medications"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    org_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("core_org.organizations.id", ondelete="RESTRICT"),
        nullable=False,
    )
    facility_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("core_org.facilities.id", ondelete="RESTRICT"),
        nullable=False,
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    generic_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    strength: Mapped[str | None] = mapped_column(Text, nullable=True)
    dosage_form: Mapped[str | None] = mapped_column(Text, nullable=True)
    route: Mapped[str | None] = mapped_column(Text, nullable=True)
    ndc: Mapped[str | None] = mapped_column(Text, nullable=True)
    dea_schedule: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_controlled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    requires_witness: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    max_dose_per_admin: Mapped[Any | None] = mapped_column(Numeric(10, 3), nullable=True)
    max_dose_per_day: Mapped[Any | None] = mapped_column(Numeric(10, 3), nullable=True)
    hold_parameters: Mapped[dict] = mapped_column(JSON, nullable=False, default={})
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now(), onupdate=func.now())

    __table_args__ = (
        Index("ix_medications_facility", "facility_id", "is_active"),
        UniqueConstraint("facility_id", "name", "strength", "dosage_form", name="uq_medications_form"),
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
        ForeignKey("core_org.organizations.id", ondelete="RESTRICT"),
        nullable=False,
    )
    facility_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("core_org.facilities.id", ondelete="RESTRICT"),
        nullable=False,
    )
    resident_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("mod_org_census.residents.id", ondelete="RESTRICT"),
        nullable=False,
    )
    medication_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("clinical_emar.medications.id", ondelete="RESTRICT"),
        nullable=False,
    )
    prescriber_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("core_auth.users.id", ondelete="RESTRICT"),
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
        PG_UUID(as_uuid=True), ForeignKey("core_auth.users.id"), nullable=True
    )
    verified_at: Mapped[datetime | None] = mapped_column(nullable=True)
    created_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now(), onupdate=func.now())

    __table_args__ = (
        Index("ix_med_orders_resident", "resident_id", "is_active"),
        Index("ix_med_orders_med", "medication_id"),
    )

    resident: Mapped["Resident"] = relationship(lazy="joined", back_populates="medication_orders")
    medication: Mapped["Medication"] = relationship(lazy="joined", back_populates="orders")
    prescriber: Mapped["User"] = relationship(lazy="joined")


class Administration(Base):
    """eMAR medication administrations."""
    __tablename__ = "administrations"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    org_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("core_org.organizations.id", ondelete="RESTRICT"),
        nullable=False,
    )
    facility_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("core_org.facilities.id", ondelete="RESTRICT"),
        nullable=False,
    )
    resident_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("mod_org_census.residents.id", ondelete="RESTRICT"),
        nullable=False,
    )
    medication_order_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("clinical_emar.medication_orders.id", ondelete="RESTRICT"),
        nullable=False,
    )
    medication_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("clinical_emar.medications.id", ondelete="RESTRICT"),
        nullable=False,
    )
    administered_by: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("core_auth.users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    witnessed_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("core_auth.users.id"),
        nullable=True,
    )
    dose_given: Mapped[str] = mapped_column(Text, nullable=False)
    route: Mapped[str] = mapped_column(Text, nullable=False)
    site: Mapped[str | None] = mapped_column(Text, nullable=True)
    administered_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())
    systolic_bp: Mapped[int | None] = mapped_column(Integer, nullable=True)
    diastolic_bp: Mapped[int | None] = mapped_column(Integer, nullable=True)
    heart_rate: Mapped[int | None] = mapped_column(Integer, nullable=True)
    temperature: Mapped[Numeric(4, 1) | None] = mapped_column(Numeric(4, 1), nullable=True)
    oxygen_saturation: Mapped[int | None] = mapped_column(Integer, nullable=True)
    was_held: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    hold_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    was_refused: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    refusal_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    verified_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("core_auth.users.id"), nullable=True
    )
    verified_at: Mapped[datetime | None] = mapped_column(nullable=True)
    created_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now(), onupdate=func.now())

    __table_args__ = (
        Index("ix_administrations_resident", "resident_id", "administered_at DESC"),
        Index("ix_administrations_order", "medication_order_id", "administered_at DESC"),
    )

    resident: Mapped["Resident"] = relationship(lazy="joined", back_populates="administrations")
    medication_order: Mapped["MedicationOrder"] = relationship(
        lazy="joined", back_populates="administrations"
    )
    medication: Mapped["Medication"] = relationship(lazy="joined")
    witness: Mapped["User | None"] = relationship(lazy="joined", foreign_keys=[witnessed_by])


class VitalSigns(Base):
    """Standalone vital signs observations."""
    __tablename__ = "vital_signs"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    org_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("core_org.organizations.id", ondelete="RESTRICT"),
        nullable=False,
    )
    facility_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("core_org.facilities.id", ondelete="RESTRICT"),
        nullable=False,
    )
    resident_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("mod_org_census.residents.id", ondelete="RESTRICT"),
        nullable=False,
    )
    recorded_by: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("core_auth.users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    systolic_bp: Mapped[int | None] = mapped_column(Integer, nullable=True)
    diastolic_bp: Mapped[int | None] = mapped_column(Integer, nullable=True)
    heart_rate: Mapped[int | None] = mapped_column(Integer, nullable=True)
    temperature: Mapped[Numeric(4, 1) | None] = mapped_column(Numeric(4, 1), nullable=True)
    oxygen_saturation: Mapped[int | None] = mapped_column(Integer, nullable=True)
    respiratory_rate: Mapped[int | None] = mapped_column(Integer, nullable=True)
    pain_scale: Mapped[int | None] = mapped_column(Integer, nullable=True, default=0)
    weight_kg: Mapped[Numeric(6, 2) | None] = mapped_column(Numeric(6, 2), nullable=True)
    height_cm: Mapped[Numeric(5, 2) | None] = mapped_column(Numeric(5, 2), nullable=True)
    bmi: Mapped[Numeric(5, 2) | None] = mapped_column(
        Numeric(5, 2),
        nullable=True,
        round={"precision": 1, "method": "HALF_UP"},
    )
    recorded_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())

    __table_args__ = (
        Index("ix_vitals_resident", "resident_id", "recorded_at DESC"),
    )

    resident: Mapped["Resident"] = relationship(lazy="joined", back_populates="vital_signs")