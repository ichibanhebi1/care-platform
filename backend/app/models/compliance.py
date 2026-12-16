# backend/app/models/compliance.py
# Symphony (care-platform) - core_compliance models (Step 9A)
# State-Indexed Regulatory Change Log & Compliance Attestation

from datetime import date, datetime
from uuid import UUID

from sqlalchemy import Date, DateTime, ForeignKey, Index, Text, func
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from backend.app.db.base import Base


class RegulatoryChange(Base):
    """State/federal regulatory change entry tracked for compliance."""
    __tablename__ = "regulatory_changes"
    __table_args__ = (
        Index("ix_regulatory_changes_org", "org_id"),
        Index("ix_regulatory_changes_jurisdiction", "jurisdiction_code"),
        Index("ix_regulatory_changes_domain", "domain_scope"),
        Index("ix_regulatory_changes_status", "status"),
        Index("ix_regulatory_changes_effective", "effective_date"),
        {"schema": "core_compliance"},
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    org_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        nullable=False,
    )
    jurisdiction_code: Mapped[str] = mapped_column(Text, nullable=False)  # e.g., 'ID', 'CA', 'WA', 'TX', 'FEDERAL'
    jurisdiction_name: Mapped[str] = mapped_column(Text, nullable=False)
    agency_code: Mapped[str] = mapped_column(Text, nullable=False)  # e.g., 'IDAPA 16.03.22', 'CMS-3442-F'
    citation_number: Mapped[str] = mapped_column(Text, nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    summary: Mapped[str] = mapped_column(Text, nullable=False)
    operational_impact: Mapped[str] = mapped_column(Text, nullable=False)
    domain_scope: Mapped[str] = mapped_column(Text, nullable=False)  # 'clinical', 'residential', 'all'
    severity: Mapped[str] = mapped_column(Text, nullable=False)  # 'critical', 'high', 'standard', 'informational'
    status: Mapped[str] = mapped_column(Text, nullable=False, default="upcoming")  # 'upcoming', 'action_required', 'in_review', 'attested', 'archived'
    published_date: Mapped[date] = mapped_column(Date, nullable=False)
    effective_date: Mapped[date] = mapped_column(Date, nullable=False)
    attestation_due_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    source_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now(), onupdate=func.now())


class RegulatoryAttestation(Base):
    """Compliance sign-off attestation for a regulatory change."""
    __tablename__ = "regulatory_attestations"
    __table_args__ = (
        Index("ix_regulatory_attestations_org", "org_id"),
        Index("ix_regulatory_attestations_change", "regulatory_change_id"),
        Index("ix_regulatory_attestations_attested_by", "attested_by"),
        {"schema": "core_compliance"},
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=func.gen_random_uuid())
    org_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        nullable=False,
    )
    facility_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        nullable=True,
    )
    regulatory_change_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        nullable=False,
    )
    attested_by: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    attested_by_name: Mapped[str] = mapped_column(Text, nullable=False)
    attested_by_role: Mapped[str] = mapped_column(Text, nullable=False)
    policy_reference: Mapped[str | None] = mapped_column(Text, nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    attested_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=func.now())
