# backend/app/api/v1/compliance.py
# Symphony (care-platform) - State-Indexed Regulatory Change Log & Compliance Attestation (Step 9A)

from datetime import date, datetime, timedelta, timezone
from typing import List, Optional
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select, func, and_, or_
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.rbac import get_current_context, AuthContext, require_any_role
from backend.app.db.session import get_db, apply_audit_context
from backend.app.models import Facility, Organization
from backend.app.models.compliance import RegulatoryChange, RegulatoryAttestation
from backend.app.models.core_audit import LedgerEntry
from backend.app.schemas.compliance import (
    RegulatoryChangeCreate,
    RegulatoryChangeRead,
    RegulatoryChangeUpdate,
    RegulatoryAttestationCreate,
    RegulatoryAttestationRead,
    ComplianceSummary,
)

router = APIRouter(prefix="/api/v1/compliance", tags=["compliance"])

COMPLIANCE_ROLES = ["super_admin", "org_admin", "facility_admin", "director_nursing", "rph", "platform_super_admin"]


def _require_compliance_role(ctx: AuthContext):
    if not (
        ctx.user.is_platform_staff and ctx.user.platform_role == "platform_super_admin"
    ) and ctx.role not in COMPLIANCE_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Compliance role required",
        )


async def _is_clinical_property(ctx: AuthContext, db: AsyncSession, facility_id: Optional[UUID] = None) -> bool:
    """Check if the target facility is clinical (clinical_enabled=TRUE)."""
    target_facility_id = facility_id or ctx.facility_id
    if isinstance(target_facility_id, str):
        target_facility_id = UUID(target_facility_id)
    fac_result = await db.execute(
        select(Facility.clinical_enabled).where(Facility.id == target_facility_id)
    )
    row = fac_result.first()
    return bool(row[0]) if row else False


# ---------------------------------------------------------------------------
# Compliance Summary
# ---------------------------------------------------------------------------
@router.get("/summary", response_model=ComplianceSummary, status_code=status.HTTP_200_OK)
async def compliance_summary(
    include_all: bool = Query(False, description="Include all domain scopes for non-clinical properties"),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Return compliance summary counts, filtering domain_scope for non-clinical properties."""
    _require_compliance_role(ctx)

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(ctx.facility_id),
        source_channel=ctx.source_channel,
    ):
        target_facility_id = ctx.facility_id
        if isinstance(target_facility_id, str):
            target_facility_id = UUID(target_facility_id)
        is_clinical = await _is_clinical_property(ctx, db, target_facility_id)

        domain_filter = None
        if not is_clinical and not include_all:
            domain_filter = or_(
                RegulatoryChange.domain_scope == "residential",
                RegulatoryChange.domain_scope == "all",
            )

        base_q = select(RegulatoryChange).where(RegulatoryChange.org_id == ctx.org_id)
        if domain_filter is not None:
            base_q = base_q.where(domain_filter)

        total_result = await db.execute(select(func.count()).select_from(base_q.subquery()))
        total_rules = total_result.scalar_one() or 0

        ar_result = await db.execute(
            select(func.count()).select_from(
                base_q.where(RegulatoryChange.status == "action_required").subquery()
            )
        )
        action_required_count = ar_result.scalar_one() or 0

        thirty_days = datetime.now(timezone.utc).date() + timedelta(days=30)
        up_result = await db.execute(
            select(func.count()).select_from(
                base_q.where(
                    RegulatoryChange.status.in_(("upcoming", "action_required")),
                    RegulatoryChange.effective_date <= thirty_days,
                ).subquery()
            )
        )
        upcoming_count = up_result.scalar_one() or 0

        att_result = await db.execute(
            select(func.count()).select_from(
                base_q.where(RegulatoryChange.status == "attested").subquery()
            )
        )
        attested_count = att_result.scalar_one() or 0

        jur_result = await db.execute(
            select(RegulatoryChange.jurisdiction_code).select_from(
                base_q.subquery()
            ).distinct()
        )
        jurisdictions = [row[0] for row in jur_result.all()]

    return ComplianceSummary(
        total_rules=total_rules,
        action_required_count=action_required_count,
        upcoming_count=upcoming_count,
        attested_count=attested_count,
        jurisdictions=jurisdictions,
        domain_scope_filter=None if (is_clinical or include_all) else "residential+all",
    )


# ---------------------------------------------------------------------------
# Regulations List
# ---------------------------------------------------------------------------
@router.get("/regulations", response_model=List[RegulatoryChangeRead], status_code=status.HTTP_200_OK)
async def list_regulations(
    jurisdiction_code: Optional[str] = Query(None),
    domain_scope: Optional[str] = Query(None),
    severity: Optional[str] = Query(None),
    status: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """List regulatory changes with filtering and nested attestations."""
    _require_compliance_role(ctx)

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(ctx.facility_id),
        source_channel=ctx.source_channel,
    ):
        q = select(RegulatoryChange).where(RegulatoryChange.org_id == ctx.org_id)

        if jurisdiction_code:
            q = q.where(RegulatoryChange.jurisdiction_code == jurisdiction_code)
        if domain_scope:
            q = q.where(RegulatoryChange.domain_scope == domain_scope)
        if severity:
            q = q.where(RegulatoryChange.severity == severity)
        if status:
            q = q.where(RegulatoryChange.status == status)
        if search:
            like = f"%{search}%"
            q = q.where(
                or_(
                    RegulatoryChange.title.ilike(like),
                    RegulatoryChange.summary.ilike(like),
                    RegulatoryChange.citation_number.ilike(like),
                    RegulatoryChange.agency_code.ilike(like),
                )
            )

        q = q.order_by(RegulatoryChange.effective_date.asc())
        result = await db.execute(q)
        changes = result.scalars().all()

        reads = []
        for change in changes:
            att_result = await db.execute(
                select(RegulatoryAttestation).where(
                    RegulatoryAttestation.regulatory_change_id == change.id
                ).order_by(RegulatoryAttestation.attested_at.desc())
            )
            attestations = [
                RegulatoryAttestationRead.model_validate(a) for a in att_result.scalars().all()
            ]

            days_until = None
            if change.effective_date:
                eff_date = change.effective_date
                if isinstance(eff_date, datetime):
                    eff_date = eff_date.date()
                days_until = (eff_date - datetime.now(timezone.utc).date()).days

            reads.append(
                RegulatoryChangeRead(
                    id=change.id,
                    org_id=change.org_id,
                    jurisdiction_code=change.jurisdiction_code,
                    jurisdiction_name=change.jurisdiction_name,
                    agency_code=change.agency_code,
                    citation_number=change.citation_number,
                    title=change.title,
                    summary=change.summary,
                    operational_impact=change.operational_impact,
                    domain_scope=change.domain_scope,
                    severity=change.severity,
                    status=change.status,
                    published_date=change.published_date,
                    effective_date=change.effective_date,
                    attestation_due_date=change.attestation_due_date,
                    source_url=change.source_url,
                    created_by=change.created_by,
                    created_at=change.created_at,
                    updated_at=change.updated_at,
                    days_until_effective=days_until,
                    attestations=attestations,
                )
            )

        return reads


# ---------------------------------------------------------------------------
# Create Regulation
# ---------------------------------------------------------------------------
@router.post("/regulations", response_model=RegulatoryChangeRead, status_code=status.HTTP_201_CREATED)
async def create_regulation(
    reg: RegulatoryChangeCreate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Create a new regulatory change entry."""
    _require_compliance_role(ctx)

    new_id = uuid4()

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(ctx.facility_id),
        source_channel=ctx.source_channel,
    ):
        new_change = RegulatoryChange(
            id=new_id,
            org_id=ctx.org_id,
            jurisdiction_code=reg.jurisdiction_code,
            jurisdiction_name=reg.jurisdiction_name,
            agency_code=reg.agency_code,
            citation_number=reg.citation_number,
            title=reg.title,
            summary=reg.summary,
            operational_impact=reg.operational_impact,
            domain_scope=reg.domain_scope,
            severity=reg.severity,
            status=reg.status,
            published_date=reg.published_date,
            effective_date=reg.effective_date,
            attestation_due_date=reg.attestation_due_date,
            source_url=reg.source_url,
            created_by=ctx.user_id,
        )
        db.add(new_change)
        await db.flush()
        await db.refresh(new_change)

        ledger_entry = LedgerEntry(
            event_type="phi_write",
            actor_id=ctx.user_id,
            actor_role=ctx.role,
            session_id=str(ctx.session_id),
            org_id=ctx.org_id,
            facility_id=ctx.facility_id,
            source_channel=ctx.source_channel,
            table_name="core_compliance.regulatory_changes",
            record_id=new_id,
            operation="INSERT",
            new_values={"action": "create_regulation", "title": new_change.title},
        )
        db.add(ledger_entry)
        await db.commit()
        await db.refresh(new_change)

    return RegulatoryChangeRead(
        id=new_change.id,
        org_id=new_change.org_id,
        jurisdiction_code=new_change.jurisdiction_code,
        jurisdiction_name=new_change.jurisdiction_name,
        agency_code=new_change.agency_code,
        citation_number=new_change.citation_number,
        title=new_change.title,
        summary=new_change.summary,
        operational_impact=new_change.operational_impact,
        domain_scope=new_change.domain_scope,
        severity=new_change.severity,
        status=new_change.status,
        published_date=new_change.published_date,
        effective_date=new_change.effective_date,
        attestation_due_date=new_change.attestation_due_date,
        source_url=new_change.source_url,
        created_by=new_change.created_by,
        created_at=new_change.created_at,
        updated_at=new_change.updated_at,
        days_until_effective=None,
        attestations=[],
    )


# ---------------------------------------------------------------------------
# Update Regulation
# ---------------------------------------------------------------------------
@router.patch("/regulations/{reg_id}", response_model=RegulatoryChangeRead, status_code=status.HTTP_200_OK)
async def update_regulation(
    reg_id: UUID,
    reg_update: RegulatoryChangeUpdate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Update a regulatory change entry."""
    _require_compliance_role(ctx)

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(ctx.facility_id),
        source_channel=ctx.source_channel,
    ):
        result = await db.execute(
            select(RegulatoryChange).where(
                RegulatoryChange.id == reg_id,
                RegulatoryChange.org_id == ctx.org_id,
            )
        )
        change = result.scalar_one_or_none()
        if not change:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Regulatory change not found",
            )

        update_data = reg_update.model_dump(exclude_unset=True)
        for field, value in update_data.items():
            setattr(change, field, value)
        change.updated_at = datetime.now(timezone.utc)

        await db.commit()
        await db.refresh(change)

    return RegulatoryChangeRead(
        id=change.id,
        org_id=change.org_id,
        jurisdiction_code=change.jurisdiction_code,
        jurisdiction_name=change.jurisdiction_name,
        agency_code=change.agency_code,
        citation_number=change.citation_number,
        title=change.title,
        summary=change.summary,
        operational_impact=change.operational_impact,
        domain_scope=change.domain_scope,
        severity=change.severity,
        status=change.status,
        published_date=change.published_date,
        effective_date=change.effective_date,
        attestation_due_date=change.attestation_due_date,
        source_url=change.source_url,
        created_by=change.created_by,
        created_at=change.created_at,
        updated_at=change.updated_at,
        days_until_effective=None,
        attestations=[],
    )


# ---------------------------------------------------------------------------
# Attest Regulation
# ---------------------------------------------------------------------------
@router.post("/regulations/{reg_id}/attest", response_model=RegulatoryAttestationRead, status_code=status.HTTP_201_CREATED)
async def attest_regulation(
    reg_id: UUID,
    attest: RegulatoryAttestationCreate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = Depends(get_current_context),
):
    """Record a compliance sign-off attestation and transition status to 'attested'."""
    _require_compliance_role(ctx)

    async with apply_audit_context(
        db,
        actor_id=str(ctx.user_id),
        actor_role=ctx.role,
        session_id=str(ctx.session_id),
        org_id=str(ctx.org_id),
        facility_id=str(ctx.facility_id),
        source_channel=ctx.source_channel,
    ):
        result = await db.execute(
            select(RegulatoryChange).where(
                RegulatoryChange.id == reg_id,
                RegulatoryChange.org_id == ctx.org_id,
            )
        )
        change = result.scalar_one_or_none()
        if not change:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Regulatory change not found",
            )

        new_attestation = RegulatoryAttestation(
            org_id=ctx.org_id,
            facility_id=attest.facility_id or ctx.facility_id,
            regulatory_change_id=reg_id,
            attested_by=ctx.user_id,
            attested_by_name=attest.attested_by_name,
            attested_by_role=attest.attested_by_role,
            policy_reference=attest.policy_reference,
            notes=attest.notes,
        )
        db.add(new_attestation)
        await db.flush()
        await db.refresh(new_attestation)

        change.status = "attested"
        change.updated_at = datetime.now(timezone.utc)

        ledger_entry = LedgerEntry(
            event_type="phi_write",
            actor_id=ctx.user_id,
            actor_role=ctx.role,
            session_id=str(ctx.session_id),
            org_id=ctx.org_id,
            facility_id=ctx.facility_id,
            source_channel=ctx.source_channel,
            table_name="core_compliance.regulatory_attestations",
            record_id=new_attestation.id,
            operation="INSERT",
            new_values={
                "action": "attest_regulation",
                "regulatory_change_id": str(reg_id),
                "policy_reference": attest.policy_reference,
            },
        )
        db.add(ledger_entry)
        await db.commit()
        await db.refresh(new_attestation)

    return RegulatoryAttestationRead(
        id=new_attestation.id,
        org_id=new_attestation.org_id,
        regulatory_change_id=new_attestation.regulatory_change_id,
        attested_by=new_attestation.attested_by,
        attested_by_name=new_attestation.attested_by_name,
        attested_by_role=new_attestation.attested_by_role,
        policy_reference=new_attestation.policy_reference,
        notes=new_attestation.notes,
        attested_at=new_attestation.attested_at,
        created_at=new_attestation.created_at,
        facility_id=new_attestation.facility_id,
    )
