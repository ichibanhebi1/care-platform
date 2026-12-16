# backend/app/schemas/compliance.py
# Symphony (care-platform) - Compliance schemas (Step 9A)
# State-Indexed Regulatory Change Log & Compliance Attestation

from datetime import date, datetime
from typing import List, Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


# ---------------------------------------------------------------------------
# Regulatory Change
# ---------------------------------------------------------------------------
class RegulatoryChangeBase(BaseModel):
    jurisdiction_code: str = Field(..., description="e.g., 'ID', 'CA', 'WA', 'TX', 'FEDERAL'")
    jurisdiction_name: str = Field(..., description="e.g., 'Idaho', 'California'")
    agency_code: str = Field(..., description="e.g., 'IDAPA 16.03.22', 'CMS-3442-F'")
    citation_number: str = Field(..., description="Regulatory citation number")
    title: str = Field(..., description="Regulation title")
    summary: str = Field(..., description="Summary of the regulatory change")
    operational_impact: str = Field(..., description="Operational impact description")
    domain_scope: str = Field(..., description="'clinical', 'residential', or 'all'")
    severity: str = Field(..., description="'critical', 'high', 'standard', 'informational'")
    status: str = Field(default="upcoming", description="'upcoming', 'action_required', 'in_review', 'attested', 'archived'")
    published_date: date
    effective_date: date
    attestation_due_date: Optional[date] = None
    source_url: Optional[str] = None


class RegulatoryChangeCreate(RegulatoryChangeBase):
    pass


class RegulatoryChangeUpdate(BaseModel):
    jurisdiction_code: Optional[str] = None
    jurisdiction_name: Optional[str] = None
    agency_code: Optional[str] = None
    citation_number: Optional[str] = None
    title: Optional[str] = None
    summary: Optional[str] = None
    operational_impact: Optional[str] = None
    domain_scope: Optional[str] = None
    severity: Optional[str] = None
    status: Optional[str] = None
    published_date: Optional[datetime] = None
    effective_date: Optional[datetime] = None
    attestation_due_date: Optional[datetime] = None
    source_url: Optional[str] = None


class RegulatoryChangeRead(RegulatoryChangeBase):
    id: UUID
    org_id: UUID
    created_by: UUID
    created_at: datetime
    updated_at: datetime
    days_until_effective: Optional[int] = None
    attestations: List["RegulatoryAttestationRead"] = []

    model_config = ConfigDict(from_attributes=True)


# ---------------------------------------------------------------------------
# Regulatory Attestation
# ---------------------------------------------------------------------------
class RegulatoryAttestationBase(BaseModel):
    regulatory_change_id: UUID
    facility_id: Optional[UUID] = None
    attested_by_name: str = Field(..., max_length=160)
    attested_by_role: str = Field(..., max_length=64)
    policy_reference: Optional[str] = Field(None, max_length=160)
    notes: Optional[str] = None


class RegulatoryAttestationCreate(RegulatoryAttestationBase):
    pass


class RegulatoryAttestationRead(RegulatoryAttestationBase):
    id: UUID
    org_id: UUID
    attested_by: UUID
    attested_at: datetime
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


# ---------------------------------------------------------------------------
# Compliance Summary
# ---------------------------------------------------------------------------
class ComplianceSummary(BaseModel):
    total_rules: int
    action_required_count: int
    upcoming_count: int
    attested_count: int
    jurisdictions: List[str]
    domain_scope_filter: Optional[str] = None

    model_config = ConfigDict(from_attributes=True)
