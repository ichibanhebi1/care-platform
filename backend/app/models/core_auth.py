# backend/app/models/core_auth.py
# Symphony (care-platform) - core_auth models (User)

from datetime import datetime
from uuid import UUID

from sqlalchemy import Boolean, CHAR, DateTime, ForeignKey, Index, Text, func, text
from sqlalchemy.dialects.postgresql import UUID as PG_UUID, JSONB, ARRAY, ENUM as PG_ENUM
from sqlalchemy.orm import Mapped, mapped_column, relationship

from backend.app.db.base import Base


class User(Base):
    """System user account (tenant scoped in core_auth)."""
    __tablename__ = "users"
    __table_args__ = (
        Index("ix_users_org_email", "org_id", "email", unique=True),
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    org_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("organizations.id", ondelete="RESTRICT"),
        nullable=False,
    )
    email: Mapped[str] = mapped_column(Text, nullable=False)
    password_hash: Mapped[str] = mapped_column(Text, nullable=False)
    pin_hash: Mapped[str | None] = mapped_column(Text, nullable=True)
    full_name: Mapped[str] = mapped_column(Text, nullable=False)
    phone: Mapped[str | None] = mapped_column(Text, nullable=True)
    title_credential: Mapped[str | None] = mapped_column(Text, nullable=True)
    address: Mapped[str | None] = mapped_column(Text, nullable=True)
    emergency_contact_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    emergency_contact_relationship: Mapped[str | None] = mapped_column(Text, nullable=True)
    emergency_contact_phone: Mapped[str | None] = mapped_column(Text, nullable=True)
    license_number: Mapped[str | None] = mapped_column(Text, nullable=True)
    license_state: Mapped[str | None] = mapped_column(CHAR(2), nullable=True)
    npi: Mapped[str | None] = mapped_column(Text, nullable=True)
    dea_number: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    mfa_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # Platform staff + SOX support access
    is_platform_staff: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    platform_role: Mapped[str | None] = mapped_column(Text, nullable=True)
    platform_scope_profile: Mapped[str] = mapped_column(Text, nullable=False, default="full")
    # Password policy tracking
    password_changed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
    password_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    password_history: Mapped[dict] = mapped_column(JSONB, nullable=False, default={})
    force_password_change: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Per-user geo-security
    geo_restriction_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    geo_enforcement_mode: Mapped[str] = mapped_column(Text, nullable=False, default="enforce")
    geo_allowed_countries: Mapped[list[str]] = mapped_column(ARRAY(Text), nullable=False, server_default=text("ARRAY['US']"))
    geo_allowed_states: Mapped[list[str]] = mapped_column(ARRAY(Text), nullable=False, server_default=text("'{}'::text[]"))
    geo_allowed_cidrs: Mapped[list[str]] = mapped_column(ARRAY(Text), nullable=False, server_default=text("'{}'::text[]"))
    geo_allow_private_lan: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now(), onupdate=func.now())

    organization: Mapped["Organization"] = relationship("Organization", lazy="joined")


class Session(Base):
    """Authenticated user session (core_auth)."""

    __tablename__ = "sessions"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    user_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    token_hash: Mapped[str | None] = mapped_column(Text, nullable=True)
    source_channel: Mapped[str] = mapped_column(Text, nullable=False, default="api")
    phi_allowed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())

    user: Mapped["User"] = relationship(lazy="joined")


class UserFacilityRole(Base):
    """User role assignment at a facility (core_auth)."""

    __tablename__ = "user_facility_roles"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    user_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    facility_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("facilities.id", ondelete="CASCADE"),
        nullable=False,
    )
    role: Mapped[str] = mapped_column(
        PG_ENUM(
            "super_admin", "org_admin", "facility_admin", "director_nursing",
            "rn", "lpn", "np", "pa", "md", "do", "rph", "cna", "med_aide",
            "caregiver", "pharmacy_tech", "billing", "maintenance", "family",
            "resident", "platform_super_admin",
            name="role_key",
            create_type=False,
        ),
        nullable=False,
    )
    granted_by: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    granted_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=func.now()
    )
    expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now(), onupdate=func.now())

    user: Mapped["User"] = relationship(lazy="joined", foreign_keys=[user_id])
