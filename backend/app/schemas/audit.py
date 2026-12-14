# backend/app/schemas/audit.py
# Symphony (care-platform) - Audit ledger viewer and cryptographic chain verification schemas

from datetime import datetime
from typing import Optional, List, Dict, Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


# ---------------------------------------------------------------------------
# Audit Ledger Viewer
# ---------------------------------------------------------------------------

class LedgerEntryRead(BaseModel):
    """Single audit ledger entry."""
    id: int
    event_id: UUID
    event_type: str
    actor_id: Optional[UUID] = None
    actor_role: Optional[str] = None
    session_id: Optional[UUID] = None
    org_id: Optional[UUID] = None
    facility_id: Optional[UUID] = None
    source_channel: Optional[str] = None
    table_name: Optional[str] = None
    record_id: Optional[UUID] = None
    operation: str
    old_values: Optional[dict] = None
    new_values: Optional[dict] = None
    prev_hash: Optional[str] = None
    self_hash: Optional[str] = None
    created_at: datetime
    reason_code: Optional[str] = None
    approver_id: Optional[UUID] = None

    model_config = ConfigDict(from_attributes=True)


class AuditLedgerRead(BaseModel):
    """GET /api/v1/audit/ledger response."""
    entries: List[LedgerEntryRead]
    total: int
    limit: int
    offset: int
    facility_id: Optional[UUID] = None


# ---------------------------------------------------------------------------
# Audit Chain Verification
# ---------------------------------------------------------------------------

class AuditVerifyChainResponse(BaseModel):
    """POST /api/v1/audit/verify-chain response."""
    is_valid: bool
    entries_checked: int
    first_event_id: Optional[UUID] = None
    last_event_id: Optional[UUID] = None
    broken_event_id: Optional[int] = None
    failure_reason: Optional[str] = None
    verified_at: datetime


# ---------------------------------------------------------------------------
# Audit Stats
# ---------------------------------------------------------------------------

class AuditStatsRead(BaseModel):
    """GET /api/v1/audit/stats response."""
    total_entries: int
    events_last_24h: int
    unique_actors_last_24h: int
    events_by_source_channel: Dict[str, int]
    facility_id: Optional[UUID] = None
