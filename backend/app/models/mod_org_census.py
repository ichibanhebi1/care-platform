from datetime import date, datetime
from uuid import UUID

from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy import JSON, ForeignKey, Index, Integer, Text, func, Boolean, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from backend.app.db.base import Base


class Unit(Base):
    """Units within a building (e.g., Memory Care, Assisted Living, SNF)."""
    __tablename__ = "units"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    facility_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("core_org.facilities.id", ondelete="RESTRICT"),
        nullable=False,
    )
    building_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("core_org.buildings.id", ondelete="SET NULL"),
        nullable=True,
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    code: Mapped[str] = mapped_column(Text, nullable=False)
    unit_type: Mapped[str] = mapped_column(Text, nullable=False)
    floor: Mapped[int | None] = mapped_column(Integer, nullable=True)
    capacity: Mapped[int | None] = mapped_column(Integer, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now(), onupdate=func.now())

    __table_args__ = (
        Index("ix_units_facility", "facility_id", "is_active"),
        UniqueConstraint("facility_id", "code", name="uq_units_facility_code"),
    )

    facility: Mapped["Facility"] = relationship(lazy="joined")
    rooms_beds: Mapped[list["RoomBed"]] = relationship(lazy="select", back_populates="unit")
    residents: Mapped[list["Resident"]] = relationship(lazy="select", back_populates="unit")


class RoomBed(Base):
    """Rooms/beds within a unit."""
    __tablename__ = "rooms_beds"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    unit_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("mod_org_census.units.id", ondelete="RESTRICT"),
        nullable=False,
    )
    room_number: Mapped[str] = mapped_column(Text, nullable=False)
    bed_label: Mapped[str | None] = mapped_column(Text, nullable=True)
    bed_type: Mapped[str] = mapped_column(Text, nullable=False, default="standard")
    is_occupied: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    features: Mapped[dict] = mapped_column(JSON, nullable=False, default={})
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now(), onupdate=func.now())

    __table_args__ = (
        Index("ix_rooms_beds_unit", "unit_id", "is_active"),
        UniqueConstraint("unit_id", "room_number", "bed_label", name="uq_rooms_beds_unit_room_bed"),
    )

    unit: Mapped["Unit"] = relationship(lazy="joined", back_populates="rooms_beds")
    residents: Mapped[list["Resident"]] = relationship(lazy="select", back_populates="room_bed")


class Resident(Base):
    """Residents within a facility."""
    __tablename__ = "residents"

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
    unit_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("mod_org_census.units.id", ondelete="SET NULL"),
        nullable=True,
    )
    room_bed_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("mod_org_census.rooms_beds.id", ondelete="SET NULL"),
        nullable=True,
    )
    mrn: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    first_name: Mapped[str] = mapped_column(Text, nullable=False)
    middle_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    last_name: Mapped[str] = mapped_column(Text, nullable=False)
    preferred_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    date_of_birth: Mapped[datetime.date] = mapped_column(nullable=False)
    sex: Mapped[str | None] = mapped_column(Text, nullable=True)
    gender_identity: Mapped[str | None] = mapped_column(Text, nullable=True)
    primary_language: Mapped[str] = mapped_column(Text, nullable=False, default="en")
    marital_status: Mapped[str | None] = mapped_column(Text, nullable=True)
    religion: Mapped[str | None] = mapped_column(Text, nullable=True)
    admission_date: Mapped[datetime.date] = mapped_column(nullable=True)
    discharge_date: Mapped[datetime.date | None] = mapped_column(nullable=True)
    discharge_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now(), onupdate=func.now())

    __table_args__ = (
        Index("ix_residents_facility", "facility_id", "is_active"),
        Index("ix_residents_unit", "unit_id", "is_active"),
        Index("ix_residents_room_bed", "room_bed_id"),
    )

    organization: Mapped["Organization"] = relationship(lazy="joined")
    facility: Mapped["Facility"] = relationship(lazy="joined")
    unit: Mapped["Unit"] = relationship(lazy="joined", back_populates="residents")
    room_bed: Mapped["RoomBed"] = relationship(lazy="joined", back_populates="residents")
    adt_events: Mapped[list["AdtEvent"]] = relationship(lazy="select", back_populates="resident")


class AdtEvent(Base):
    """Admission-Discharge-Transfer events."""
    __tablename__ = "adt_events"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    resident_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("mod_org_census.residents.id", ondelete="RESTRICT"),
        nullable=False,
    )
    event_type: Mapped[str] = mapped_column(Text, nullable=False)
    from_unit_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("mod_org_census.units.id", ondelete="SET NULL"),
        nullable=True,
    )
    from_room_bed_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("mod_org_census.rooms_beds.id", ondelete="SET NULL"),
        nullable=True,
    )
    to_unit_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("mod_org_census.units.id", ondelete="SET NULL"),
        nullable=True,
    )
    to_room_bed_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("mod_org_census.rooms_beds.id", ondelete="SET NULL"),
        nullable=True,
    )
    occurred_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())
    recorded_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("core_auth.users.id", ondelete="SET NULL"),
        nullable=True,
    )
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())

    __table_args__ = (
        Index("ix_adt_resident", "resident_id", "occurred_at"),
    )

    resident: Mapped["Resident"] = relationship(lazy="joined", back_populates="adt_events")