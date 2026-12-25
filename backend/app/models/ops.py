# backend/app/models/ops.py
# Symphony (care-platform) — Unified persistent operations tickets (core_ops.tickets)

from datetime import datetime
from uuid import UUID

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, Text, func
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from backend.app.db.base import Base


class OpsTicket(Base):
    """Unified operations ticket/case row scoped to org (and optional facility)."""

    __tablename__ = "tickets"
    __table_args__ = (
        CheckConstraint(
            "target_module IN ('property', 'pharmacy', 'platform_support')",
            name="chk_ops_tickets_target_module",
        ),
        CheckConstraint(
            "priority IN ('Routine', 'Priority', 'Urgent')",
            name="chk_ops_tickets_priority",
        ),
        CheckConstraint(
            "status IN ('open', 'in_progress', 'resolved')",
            name="chk_ops_tickets_status",
        ),
        Index("ix_ops_tickets_org_module_status", "org_id", "target_module", "status", "updated_at"),
        Index("ix_ops_tickets_org_facility", "org_id", "facility_id", "updated_at"),
        {"schema": "core_ops"},
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    ticket_code: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    org_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    facility_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    target_module: Mapped[str] = mapped_column(Text, nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    priority: Mapped[str] = mapped_column(Text, nullable=False, default="Priority")
    status: Mapped[str] = mapped_column(Text, nullable=False, default="open")
    linked_entity_type: Mapped[str | None] = mapped_column(Text, nullable=True)
    linked_entity_id: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    created_by_name: Mapped[str] = mapped_column(Text, nullable=False, default="")
    assigned_to: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now(), onupdate=func.now())
