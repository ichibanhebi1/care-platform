# backend/app/models/core_audit.py
# Symphony (care-platform) - core_audit models

from datetime import datetime
from uuid import UUID

from sqlalchemy import JSON, BigInteger, LargeBinary, ForeignKey, Index, Text, func, DateTime
from sqlalchemy.dialects.postgresql import UUID as PG_UUID, BYTEA
from sqlalchemy.orm import Mapped, mapped_column, relationship

from backend.app.db.base import Base


class LedgerEntry(Base):
    """Append-only hash-chained audit ledger."""
    __tablename__ = "ledger"
    __table_args__ = (
        Index("idx_ledger_chain", "created_at", "id"),
        Index("idx_ledger_actor", "actor_id", "created_at"),
        Index("idx_ledger_record", "table_name", "record_id"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    event_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False, default=func.gen_random_uuid())
    event_type: Mapped[str] = mapped_column(Text, nullable=False)
    actor_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    actor_role: Mapped[str | None] = mapped_column(Text, nullable=True)
    session_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    org_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    facility_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    source_channel: Mapped[str | None] = mapped_column(Text, nullable=True)
    table_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    record_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    operation: Mapped[str] = mapped_column(Text, nullable=False)
    old_values: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    new_values: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    prev_hash: Mapped[bytes | None] = mapped_column(BYTEA, nullable=True)
    self_hash: Mapped[bytes] = mapped_column(BYTEA, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
    reason_code: Mapped[str | None] = mapped_column(Text, nullable=True)
    approver_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    sox_grant_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)