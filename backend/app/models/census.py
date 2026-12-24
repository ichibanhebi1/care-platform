# backend/app/models/census.py
# Symphony (care-platform) - core_census models (Wing, Bed, Resident, OccupancyEvent)
# Multi-Mode Properties, Units/Beds, Resident Census & Conditional HL7 ADT (Step 8A)

from datetime import date, datetime
from typing import List
from uuid import UUID

from sqlalchemy import (
    ARRAY,
    Boolean,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Text,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from backend.app.db.base import Base

CENSUS_SCHEMA = "core_census"


class Wing(Base):
    """Wing on a clinical campus or building/phase on a residential property."""
    __tablename__ = "wings"
    __table_args__ = (
        Index("ix_census_wings_facility_active", "facility_id", "is_active"),
        {"schema": CENSUS_SCHEMA},
    )

    id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid()
    )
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
    care_level: Mapped[str | None] = mapped_column(Text, nullable=True)
    floor_label: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    med_cart_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    station_label: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now(), onupdate=func.now())

    facility: Mapped["Facility"] = relationship(lazy="joined")
    beds: Mapped[List["Bed"]] = relationship(lazy="select", back_populates="wing")


class Bed(Base):
    """Unit/bed within a wing."""
    __tablename__ = "beds"
    __table_args__ = (
        Index("ix_census_beds_facility_status", "facility_id", "status"),
        Index("ix_census_beds_wing", "wing_id"),
        Index("ix_census_beds_room", "room_number", "bed_label"),
        {"schema": CENSUS_SCHEMA},
    )

    id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid()
    )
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
    wing_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("core_census.wings.id", ondelete="SET NULL"),
        nullable=True,
    )
    room_number: Mapped[str] = mapped_column(Text, nullable=False)
    bed_label: Mapped[str | None] = mapped_column(Text, nullable=True)
    unit_type: Mapped[str] = mapped_column(Text, nullable=False, default="private")
    monthly_base_rate_cents: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0
    )
    status: Mapped[str] = mapped_column(
        Text, nullable=False, default="available"
    )  # available | occupied | reserved | isolation | maintenance
    turn_status: Mapped[str] = mapped_column(
        Text, nullable=False, default="ready"
    )  # ready | cleaning | maintenance_turn | inspection_pending
    turn_checklist: Mapped[list[dict]] = mapped_column(
        JSONB, nullable=False, server_default="[]::jsonb"
    )
    turn_started_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    precautions: Mapped[list[str]] = mapped_column(
        ARRAY(Text), nullable=False, server_default="{}"
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now(), onupdate=func.now())

    wing: Mapped["Wing | None"] = relationship(lazy="joined", back_populates="beds")
    resident: Mapped["CensusResident | None"] = relationship(lazy="joined", back_populates="current_bed")


class CensusResident(Base):
    """Current resident / tenant within a facility."""
    __tablename__ = "residents"
    __table_args__ = (
        Index("ix_census_residents_facility_status", "facility_id", "status"),
        Index("ix_census_residents_mrn", "facility_id", "mrn"),
        Index("ix_census_residents_bed", "current_bed_id"),
        {"schema": CENSUS_SCHEMA},
    )

    id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid()
    )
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
    mrn: Mapped[str] = mapped_column(Text, nullable=False)
    first_name: Mapped[str] = mapped_column(Text, nullable=False)
    last_name: Mapped[str] = mapped_column(Text, nullable=False)
    preferred_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    date_of_birth: Mapped[date] = mapped_column(Date, nullable=False)
    gender: Mapped[str | None] = mapped_column(Text, nullable=True)
    code_status: Mapped[str | None] = mapped_column(Text, nullable=True)
    care_level_tier: Mapped[str | None] = mapped_column(Text, nullable=True)
    payer_type: Mapped[str | None] = mapped_column(Text, nullable=True)
    lease_or_residency_type: Mapped[str | None] = mapped_column(Text, nullable=True)
    monthly_rate_cents: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    responsible_party: Mapped[dict] = mapped_column(
        JSONB, nullable=False, default={}
    )
    primary_physician: Mapped[str | None] = mapped_column(Text, nullable=True)
    pharmacy_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    allergies: Mapped[dict] = mapped_column(JSONB, nullable=False, default={})
    diagnoses: Mapped[dict] = mapped_column(JSONB, nullable=False, default={})
    diet_consistency: Mapped[str | None] = mapped_column(Text, nullable=True)
    fall_risk: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    isolation_precaution: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    status: Mapped[str] = mapped_column(
        Text, nullable=False, default="active"
    )  # active | loa | discharged
    current_bed_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("core_census.beds.id", ondelete="SET NULL"),
        nullable=True,
    )
    med_cart_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("core_org.med_carts.id", ondelete="SET NULL"),
        nullable=True,
    )
    external_pharmacy_id: Mapped[str | None] = mapped_column(Text, nullable=True)
    account_number: Mapped[str | None] = mapped_column(Text, nullable=True)
    photo_storage_key: Mapped[str | None] = mapped_column(Text, nullable=True)
    photo_content_type: Mapped[str | None] = mapped_column(Text, nullable=True)
    photo_updated_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    admitted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    discharged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now(), onupdate=func.now())

    facility: Mapped["Facility"] = relationship(lazy="joined")
    current_bed: Mapped["Bed | None"] = relationship(lazy="joined", back_populates="resident")
    occupancy_events: Mapped[List["OccupancyEvent"]] = relationship(
        lazy="select", back_populates="resident"
    )


class OccupancyEvent(Base):
    """Move-in / transfer / move-out / LOA / profile update event with conditional HL7 ADT trigger."""
    __tablename__ = "occupancy_events"
    __table_args__ = (
        Index("ix_census_occupancy_resident", "resident_id", "effective_at"),
        Index("ix_census_occupancy_facility", "facility_id", "effective_at"),
        Index(
            "ix_census_occupancy_hl7",
            "hl7_adt_trigger",
            postgresql_where=text("hl7_adt_trigger IS NOT NULL"),
        ),
        {"schema": CENSUS_SCHEMA},
    )

    id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid()
    )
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
        ForeignKey("core_census.residents.id", ondelete="RESTRICT"),
        nullable=False,
    )
    event_category: Mapped[str] = mapped_column(
        Text, nullable=False
    )  # move_in | transfer | move_out | loa_out | loa_return | profile_update
    hl7_adt_trigger: Mapped[str | None] = mapped_column(Text, nullable=True)
    from_bed_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("core_census.beds.id", ondelete="SET NULL"),
        nullable=True,
    )
    to_bed_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("core_census.beds.id", ondelete="SET NULL"),
        nullable=True,
    )
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    disposition: Mapped[str | None] = mapped_column(Text, nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    performed_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    effective_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())

    resident: Mapped["CensusResident"] = relationship(lazy="joined", back_populates="occupancy_events")
    facility: Mapped["Facility"] = relationship(lazy="joined")
