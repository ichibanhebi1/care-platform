# backend/app/models/core_org.py
# Symphony (care-platform) - core_org models

from datetime import datetime, date
from uuid import UUID

from sqlalchemy import CHAR, ForeignKey, Index, Text, func, Boolean, Integer, DateTime, text
from sqlalchemy.dialects.postgresql import UUID as PG_UUID, JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from backend.app.db.base import Base


class Organization(Base):
    """Organizations (top-level tenant)."""
    __tablename__ = "organizations"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    name: Mapped[str] = mapped_column(Text, nullable=False)
    legal_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    ein: Mapped[str | None] = mapped_column(Text, nullable=True)
    npi: Mapped[str | None] = mapped_column(Text, nullable=True)
    address_line1: Mapped[str | None] = mapped_column(Text, nullable=True)
    address_line2: Mapped[str | None] = mapped_column(Text, nullable=True)
    city: Mapped[str | None] = mapped_column(Text, nullable=True)
    state: Mapped[str | None] = mapped_column(CHAR(2), nullable=True)
    zip_code: Mapped[str | None] = mapped_column(Text, nullable=True)
    phone: Mapped[str | None] = mapped_column(Text, nullable=True)
    email: Mapped[str | None] = mapped_column(Text, nullable=True)
    timezone: Mapped[str] = mapped_column(Text, nullable=False, default="America/Denver")
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # Organization type & account number (Step 8F-A)
    org_type: Mapped[str] = mapped_column(Text, nullable=False, default="senior_living")
    is_corporation: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    account_number: Mapped[str] = mapped_column(
        Text,
        nullable=False,
        unique=True,
        server_default=text("'SYM-' || nextval('core_org.org_account_number_seq')"),
    )
    corp_code: Mapped[str | None] = mapped_column(
        Text,
        nullable=True,
        unique=True,
        server_default=text("'CORP-' || nextval('core_org.corp_code_seq')"),
    )
    # Opt-in SOX access gate
    sox_access_gate_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    sox_max_grant_days: Mapped[int] = mapped_column(Integer, nullable=False, default=180)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now(), onupdate=func.now())


class Facility(Base):
    """Facilities within an organization."""
    __tablename__ = "facilities"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    org_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("organizations.id", ondelete="RESTRICT"),
        nullable=False,
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    fac_code: Mapped[str | None] = mapped_column(
        Text,
        nullable=True,
        unique=True,
        server_default=text("'FAC-' || nextval('core_org.fac_code_seq')"),
    )
    license_number: Mapped[str | None] = mapped_column(Text, nullable=True)
    cms_certification_number: Mapped[str | None] = mapped_column(Text, nullable=True)
    address_line1: Mapped[str | None] = mapped_column(Text, nullable=True)
    address_line2: Mapped[str | None] = mapped_column(Text, nullable=True)
    city: Mapped[str | None] = mapped_column(Text, nullable=True)
    state: Mapped[str | None] = mapped_column(CHAR(2), nullable=True)
    zip_code: Mapped[str | None] = mapped_column(Text, nullable=True)
    postal_code: Mapped[str | None] = mapped_column(Text, nullable=True)
    phone: Mapped[str | None] = mapped_column(Text, nullable=True)
    email: Mapped[str | None] = mapped_column(Text, nullable=True)
    timezone: Mapped[str] = mapped_column(Text, nullable=False, default="America/Denver")
    property_type: Mapped[str] = mapped_column(Text, nullable=False, default="assisted_living")
    clinical_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    enable_controlled_inventory_count: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    enable_ekits: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    require_second_person_review_manual_orders: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False
    )
    require_witness_controlled_admin: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False
    )
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now(), onupdate=func.now())

    organization: Mapped[Organization] = relationship(lazy="joined")


class Building(Base):
    """Buildings within a facility."""
    __tablename__ = "buildings"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    facility_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("facilities.id", ondelete="RESTRICT"),
        nullable=False,
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    code: Mapped[str | None] = mapped_column(Text, nullable=True)
    address_line1: Mapped[str | None] = mapped_column(Text, nullable=True)
    address_line2: Mapped[str | None] = mapped_column(Text, nullable=True)
    city: Mapped[str | None] = mapped_column(Text, nullable=True)
    state: Mapped[str | None] = mapped_column(CHAR(2), nullable=True)
    zip_code: Mapped[str | None] = mapped_column(Text, nullable=True)
    floors: Mapped[int] = mapped_column(default=1)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now(), onupdate=func.now())

    facility: Mapped[Facility] = relationship(lazy="joined")


class StateRulebook(Base):
    """Versioned state regulatory rulebooks."""
    __tablename__ = "state_rulebooks"
    __table_args__ = (
        Index("ix_state_rulebooks_state_category", "state_code", "rule_category", "is_active"),
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    state_code: Mapped[str] = mapped_column(CHAR(2), nullable=False)
    rule_category: Mapped[str] = mapped_column(Text, nullable=False)
    version_tag: Mapped[str] = mapped_column(Text, nullable=False)
    effective_date: Mapped[date] = mapped_column(nullable=False)
    source_citation: Mapped[str] = mapped_column(Text, nullable=False)
    source_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    rules_jsonb: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now(), onupdate=func.now())


class SecurityPolicy(Base):
    """Organization-level security policy (password expiration/complexity, session, MFA)."""
    __tablename__ = "security_policies"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    org_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("organizations.id", ondelete="CASCADE"),
        nullable=False,
    )
    min_password_length: Mapped[int] = mapped_column(Integer, nullable=False, default=10)
    require_uppercase: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    require_lowercase: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    require_number: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    require_special: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    password_max_age_days: Mapped[int] = mapped_column(Integer, nullable=False, default=90)
    password_history_count: Mapped[int] = mapped_column(Integer, nullable=False, default=5)
    session_idle_timeout_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=15)
    mfa_required: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now(), onupdate=func.now())

    organization: Mapped["Organization"] = relationship("Organization", lazy="joined")


class NursingStation(Base):
    """Nursing station within a clinical facility (Priority 3)."""
    __tablename__ = "nursing_stations"
    __table_args__ = (
        Index("ix_nursing_stations_facility_active", "facility_id", "is_active"),
        {"schema": "core_org"},
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    org_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("organizations.id", ondelete="RESTRICT"),
        nullable=False,
    )
    facility_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("facilities.id", ondelete="CASCADE"),
        nullable=False,
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    code: Mapped[str] = mapped_column(Text, nullable=False)
    floor_label: Mapped[str | None] = mapped_column(Text, nullable=True)
    wing_label: Mapped[str | None] = mapped_column(Text, nullable=True)
    care_level: Mapped[str] = mapped_column(Text, nullable=False, default="GENERAL")
    room_range: Mapped[str | None] = mapped_column(Text, nullable=True)
    location_notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now(), onupdate=func.now())


class MedCart(Base):
    """Medication cart scoped to a facility and optional nursing station (Priority 3)."""
    __tablename__ = "med_carts"
    __table_args__ = (
        Index("ix_med_carts_facility_active", "facility_id", "is_active"),
        {"schema": "core_org"},
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    org_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("organizations.id", ondelete="RESTRICT"),
        nullable=False,
    )
    facility_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("facilities.id", ondelete="CASCADE"),
        nullable=False,
    )
    station_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("core_org.nursing_stations.id", ondelete="SET NULL"),
        nullable=True,
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    code: Mapped[str] = mapped_column(Text, nullable=False)
    cart_type: Mapped[str] = mapped_column(Text, nullable=False, default="standard")
    lock_serial: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_controlled_equipped: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    assigned_nurse_user_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        nullable=True,
    )
    assigned_shift_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now(), onupdate=func.now())
