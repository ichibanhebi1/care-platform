# backend/app/models/core_ai.py
# Symphony (care-platform) - core_ai models (AI staging, regulatory updates)

from datetime import datetime
from uuid import UUID

from sqlalchemy.dialects.postgresql import UUID as PG_UUID, JSONB
from sqlalchemy import ForeignKey, Index, Text, func, Boolean, CHAR
from sqlalchemy.orm import Mapped, mapped_column, relationship

from backend.app.db.base import Base


class RegulatoryUpdate(Base):
    """Watchdog-discovered regulatory changes staged for human review."""
    __tablename__ = "regulatory_updates"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    state_code: Mapped[str] = mapped_column(CHAR(2), nullable=False)
    watchdog_type: Mapped[str] = mapped_column(Text, nullable=False)
    summary: Mapped[str] = mapped_column(Text, nullable=False)
    diff_jsonb: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    source_citation: Mapped[str | None] = mapped_column(Text, nullable=True)
    source_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(Text, nullable=False, default="pending_review")
    reviewed_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    reviewed_at: Mapped[datetime | None] = mapped_column(nullable=True)
    review_notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(nullable=False, default=func.now(), onupdate=func.now())

    __table_args__ = (
        Index("ix_regulatory_updates_state_status", "state_code", "status"),
        Index("ix_regulatory_updates_watchdog", "watchdog_type", "created_at"),
    )

    reviewer: Mapped["User | None"] = relationship(lazy="joined", foreign_keys=[reviewed_by])