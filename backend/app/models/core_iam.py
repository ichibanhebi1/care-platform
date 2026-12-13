from datetime import datetime
from uuid import UUID

from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy import JSON, ForeignKey, Index, Text, func, Boolean
from sqlalchemy.orm import Mapped, mapped_column, relationship

from backend.app.db.base import Base


class RolePreset(Base):
    """Standard Role Presets - immutable permission matrices."""
    __tablename__ = "role_presets"

    role_key: Mapped[str] = mapped_column(
        Text,
        primary_key=True,
        comment="Standard RBAC role key (maps to core_auth.role_key enum)",
    )
    display_name: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    permission_set: Mapped[dict] = mapped_column(JSON, nullable=False, default={})
    is_clinical: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    is_admin: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    sort_order: Mapped[int] = mapped_column(default=100)
    created_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now(), onupdate=func.now())


class CustomRole(Base):
    """Tenant-scoped custom roles with JSONB permission matrix."""
    __tablename__ = "custom_roles"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    org_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("core_org.organizations.id", ondelete="CASCADE"),
        nullable=False,
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    permission_set: Mapped[dict] = mapped_column(JSON, nullable=False, default={})
    based_on_role: Mapped[str | None] = mapped_column(
        Text,
        ForeignKey("core_iam.role_presets.role_key", ondelete="SET NULL"),
        nullable=True,
    )
    created_by: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("core_auth.users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now(), onupdate=func.now())

    organization: Mapped["Organization"] = relationship(lazy="joined")
    based_on_preset: Mapped["RolePreset"] = relationship(
        lazy="joined",
        foreign_keys=[based_on_role],
    )


class UserCustomRole(Base):
    """User-CustomRole assignments (tenant/facility scoped)."""
    __tablename__ = "user_custom_roles"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    user_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("core_auth.users.id", ondelete="CASCADE"),
        nullable=False,
    )
    custom_role_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("core_iam.custom_roles.id", ondelete="CASCADE"),
        nullable=False,
    )
    facility_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("core_org.facilities.id", ondelete="CASCADE"),
        nullable=False,
    )
    granted_by: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("core_auth.users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    granted_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())
    expires_at: Mapped[datetime | None] = mapped_column(nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)

    user: Mapped["User"] = relationship(lazy="joined")
    custom_role: Mapped["CustomRole"] = relationship(lazy="joined")