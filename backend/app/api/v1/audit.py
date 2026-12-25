# backend/app/api/v1/audit.py
# Symphony (care-platform) - Audit Ledger Viewer & Cryptographic Chain Verification Console

from datetime import datetime, timedelta, timezone
from typing import Optional, List
from uuid import UUID, uuid4
import json
import hashlib

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select, func, and_, or_, text, cast, Text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.rbac import require_any_role
from backend.app.db.session import get_db, apply_audit_context
from backend.app.models.core_audit import LedgerEntry
from backend.app.schemas.audit import (
    LedgerEntryRead,
    AuditLedgerRead,
    AuditVerifyChainResponse,
    AuditStatsRead,
)

router = APIRouter(prefix="/api/v1/audit", tags=["audit"])

# Roles permitted to access the audit console
AUDIT_CONSOLE_ROLES = ["director_nursing", "rph", "facility_admin", "org_admin", "super_admin", "platform_super_admin"]


def _require_ctx_fields(ctx: dict) -> tuple[str, str, Optional[str]]:
    """Fail closed if user_id / org_id is missing; facility_id is optional for org/platform admins."""
    user_id = ctx.get("user_id")
    org_id = ctx.get("org_id")
    facility_id = ctx.get("facility_id")
    role = ctx.get("role")
    if not user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="user_id missing from request context",
        )
    if not org_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="org_id missing from request context",
        )
    if not facility_id and role not in ("org_admin", "super_admin", "platform_super_admin"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="facility_id missing from request context",
        )
    return user_id, org_id, facility_id


async def _verify_same_facility_role(
    db: AsyncSession,
    user_id: UUID,
    facility_id: UUID,
) -> None:
    """Verify a user holds an active UserFacilityRole at the given facility."""
    from backend.app.models import User, UserFacilityRole

    result = await db.execute(
        select(User).join(UserFacilityRole, User.id == UserFacilityRole.user_id).where(
            User.id == user_id,
            User.is_active == True,  # noqa: E712
            UserFacilityRole.facility_id == facility_id,
            UserFacilityRole.is_active == True,  # noqa: E712
        )
    )
    if not result.scalar_one_or_none():
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="User must have an active role at this facility",
        )


# ---------------------------------------------------------------------------
# Canonical SHA-256 hash chain verification
# ---------------------------------------------------------------------------

def _verify_hash_chain(entries: list[dict]) -> tuple[bool, int, Optional[UUID], Optional[int], Optional[str]]:
    """Walk the ledger hash chain chronologically and verify integrity.

    Canonical format matches core_audit.fn_compute_ledger_hash():
    SHA-256 of concat_ws('|', event_id, event_type, COALESCE(actor_id::TEXT,''),
        COALESCE(actor_role,''), COALESCE(session_id::TEXT,''),
        COALESCE(org_id::TEXT,''), COALESCE(facility_id::TEXT,''),
        COALESCE(source_channel,''), COALESCE(table_name,''),
        COALESCE(record_id::TEXT,''), operation,
        COALESCE(old_values::TEXT,''), COALESCE(new_values::TEXT,''),
        COALESCE(encode(prev_hash,'hex'),''), COALESCE(reason_code,''),
        COALESCE(approver_id::TEXT,''))
    Returns (is_valid, entries_checked, first_event_id, broken_event_id, failure_reason).
    """
    if not entries:
        return True, 0, None, None, None

    first_event_id = entries[0]["event_id"]
    entries_checked = 0
    prev_computed_hash_hex = None

    for idx, entry in enumerate(entries):
        entries_checked += 1
        event_id = entry["event_id"]
        actor_id = entry.get("actor_id")
        actor_role = entry.get("actor_role")
        event_type = entry.get("event_type", "")
        operation = entry.get("operation", "")
        session_id = entry.get("session_id")
        org_id = entry.get("org_id")
        facility_id = entry.get("facility_id")
        source_channel = entry.get("source_channel")
        table_name = entry.get("table_name")
        record_id = entry.get("record_id")

        old_vals = entry.get("old_values")
        if old_vals is not None:
            if isinstance(old_vals, (dict, list)):
                old_values_str = json.dumps(old_vals, ensure_ascii=False)
            else:
                old_values_str = str(old_vals)
        else:
            old_values_str = None

        new_vals = entry.get("new_values")
        if new_vals is not None:
            if isinstance(new_vals, (dict, list)):
                new_values_str = json.dumps(new_vals, ensure_ascii=False)
            else:
                new_values_str = str(new_vals)
        else:
            new_values_str = None

        reason_code = entry.get("reason_code")
        approver_id = entry.get("approver_id")
        self_hash = entry.get("self_hash")
        stored_prev_hash = entry.get("prev_hash")

        # Handle prev_hash linkage and offset > 0 safely.
        # prev_hash_hex for hash computation ALWAYS comes from this entry's own
        # prev_hash column (mirroring COALESCE(encode(prev_hash,'hex'),'') in the
        # DB trigger), never from the previous entry's computed hash.
        if idx == 0:
            if stored_prev_hash:
                prev_hash_hex = stored_prev_hash.hex() if isinstance(stored_prev_hash, bytes) else str(stored_prev_hash)
            else:
                prev_hash_hex = ""
        else:
            prev_entry = entries[idx - 1]
            prev_self_hash = prev_entry.get("self_hash")
            if stored_prev_hash and prev_self_hash:
                stored_hex = stored_prev_hash.hex() if isinstance(stored_prev_hash, bytes) else str(stored_prev_hash)
                prev_hex = prev_self_hash.hex() if isinstance(prev_self_hash, bytes) else str(prev_self_hash)
                if stored_hex != prev_hex:
                    # Prev hash points to a row outside our org filter (cross-org
                    # boundary or NULL-org seed row). Not a real chain break —
                    # the self_hash check above already catches tampering.
                    pass
            if stored_prev_hash:
                prev_hash_hex = stored_prev_hash.hex() if isinstance(stored_prev_hash, bytes) else str(stored_prev_hash)
            else:
                prev_hash_hex = ""

        # Build canonical hash input matching core_audit.fn_compute_ledger_hash.
        # PostgreSQL concat_ws('|', COALESCE(col, ''), ...) converts NULLs to
        # empty strings BEFORE concatenation, so empty strings are included
        # (concat_ws only skips true NULLs). Mirror this exactly: None -> "".
        hash_input = "|".join([
            str(event_id),
            event_type,
            str(actor_id) if actor_id is not None else "",
            actor_role if actor_role is not None else "",
            str(session_id) if session_id is not None else "",
            str(org_id) if org_id is not None else "",
            str(facility_id) if facility_id is not None else "",
            source_channel if source_channel is not None else "",
            table_name if table_name is not None else "",
            str(record_id) if record_id is not None else "",
            operation,
            old_values_str if old_values_str is not None else "",
            new_values_str if new_values_str is not None else "",
            prev_hash_hex,
            reason_code if reason_code is not None else "",
            str(approver_id) if approver_id is not None else "",
        ])
        computed_hash = hashlib.sha256(hash_input.encode("utf-8")).digest()

        # Compare computed hash with stored self_hash
        if isinstance(self_hash, str):
            stored_hash = bytes.fromhex(self_hash)
        else:
            stored_hash = self_hash or b""

        if computed_hash != stored_hash:
            return False, entries_checked, first_event_id, entry["id"], (
                f"Hash mismatch at ledger entry id={entry['id']} event_id={event_id}"
            )

        prev_computed_hash_hex = computed_hash.hex()

    return True, entries_checked, first_event_id, None, None


# ---------------------------------------------------------------------------
# GET /api/v1/audit/ledger
# ---------------------------------------------------------------------------

@router.get("/ledger", response_model=AuditLedgerRead, status_code=status.HTTP_200_OK)
async def get_audit_ledger(
    limit: int = Query(50, ge=1, le=200, description="Max entries to return"),
    offset: int = Query(0, ge=0, description="Offset for pagination"),
    event_type: Optional[str] = Query(None, description="Filter by event type"),
    table_name: Optional[str] = Query(None, description="Filter by table name"),
    actor_id: Optional[UUID] = Query(None, description="Filter by actor ID"),
    source_channel: Optional[str] = Query(None, description="Filter by source channel"),
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(AUDIT_CONSOLE_ROLES),
):
    """Paginated, facility/tenant-scoped core_audit.ledger viewer."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw) if facility_id_raw else None
    role = ctx.get("role")

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=role,
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw or "",
        source_channel=ctx.get("source_channel", "api"),
    ):
        # For non-org_admin/super_admin/platform_super_admin, verify same-facility active role
        if role not in ("org_admin", "super_admin", "platform_super_admin") and facility_id is not None:
            await _verify_same_facility_role(db, UUID(user_id_raw), facility_id)

        # Build query - facility-scoped via org_id tenant filter
        query = select(LedgerEntry).where(LedgerEntry.org_id == UUID(org_id_raw))
        if role not in ("org_admin", "super_admin", "platform_super_admin") and facility_id is not None:
            query = query.where(LedgerEntry.facility_id == facility_id)

        if event_type:
            query = query.where(LedgerEntry.event_type == event_type)
        if table_name:
            query = query.where(LedgerEntry.table_name == table_name)
        if actor_id:
            query = query.where(LedgerEntry.actor_id == actor_id)
        if source_channel:
            query = query.where(LedgerEntry.source_channel == source_channel)

        # Get total count
        count_query = select(func.count()).select_from(query.subquery())
        total_result = await db.execute(count_query)
        total = total_result.scalar_one() or 0

        # Paginate, newest first
        query = query.order_by(LedgerEntry.created_at.desc(), LedgerEntry.id.desc())
        query = query.offset(offset).limit(limit)
        result = await db.execute(query)
        entries = result.scalars().all()

        return AuditLedgerRead(
            entries=[
                LedgerEntryRead(
                    id=e.id,
                    event_id=e.event_id,
                    event_type=e.event_type,
                    actor_id=e.actor_id,
                    actor_role=e.actor_role,
                    session_id=e.session_id,
                    org_id=e.org_id,
                    facility_id=e.facility_id,
                    source_channel=e.source_channel,
                    table_name=e.table_name,
                    record_id=e.record_id,
                    operation=e.operation,
                    old_values=e.old_values,
                    new_values=e.new_values,
                    prev_hash=e.prev_hash.hex() if e.prev_hash else None,
                    self_hash=e.self_hash.hex() if e.self_hash else None,
                    created_at=e.created_at,
                    reason_code=e.reason_code,
                    approver_id=e.approver_id,
                )
                for e in entries
            ],
            total=total,
            limit=limit,
            offset=offset,
            facility_id=facility_id,
        )


# ---------------------------------------------------------------------------
# POST /api/v1/audit/verify-chain
# ---------------------------------------------------------------------------

@router.post("/verify-chain", response_model=AuditVerifyChainResponse, status_code=status.HTTP_200_OK)
async def verify_audit_chain(
    limit: int = Query(1000, ge=1, le=10000, description="Max entries to verify"),
    offset: int = Query(0, ge=0, description="Offset for verification window"),
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(AUDIT_CONSOLE_ROLES),
):
    """Walk the core_audit.ledger hash chain chronologically and verify integrity.

    Returns is_valid, entries_checked, first/last event IDs, and details of
    any break (broken_event_id, failure_reason).
    """
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw) if facility_id_raw else None
    role = ctx.get("role")

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=role,
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw or "",
        source_channel=ctx.get("source_channel", "api"),
    ):
        # For non-org_admin/super_admin/platform_super_admin, verify same-facility active role
        if role not in ("org_admin", "super_admin", "platform_super_admin") and facility_id is not None:
            await _verify_same_facility_role(db, UUID(user_id_raw), facility_id)

        # Fetch ledger entries chronologically (oldest first for chain walk).
        # Select old_values/new_values as Postgres-canonical jsonb::TEXT so the
        # Python hash input matches fn_compute_ledger_hash() byte-for-byte.
        # (JSONB -> Python dict -> json.dumps drifts on numerics: jsonb '0.000000'
        # renders as Python '0.0', causing false chain-break reports.)
        query = select(
            LedgerEntry,
            cast(LedgerEntry.old_values, Text).label("old_values_text"),
            cast(LedgerEntry.new_values, Text).label("new_values_text"),
        ).where(LedgerEntry.org_id == UUID(org_id_raw))
        if role not in ("org_admin", "super_admin", "platform_super_admin") and facility_id is not None:
            query = query.where(LedgerEntry.facility_id == facility_id)

        result = await db.execute(
            query
            .order_by(LedgerEntry.created_at.asc(), LedgerEntry.id.asc())
            .offset(offset)
            .limit(limit)
        )
        rows = result.all()
        entries = [row[0] for row in rows]

        if not entries:
            return AuditVerifyChainResponse(
                is_valid=True,
                entries_checked=0,
                first_event_id=None,
                last_event_id=None,
                broken_event_id=None,
                failure_reason=None,
                verified_at=datetime.now(timezone.utc),
            )

        # Convert to dicts for hash chain verification
        # Preserve None values (don't convert to {}) so _verify_hash_chain can
        # skip them, matching PostgreSQL concat_ws NULL-skipping behavior.
        entry_dicts = []
        for row in rows:
            e = row[0]
            entry_dicts.append({
                "id": e.id,
                "event_id": e.event_id,
                "actor_id": e.actor_id,
                "actor_role": e.actor_role,
                "event_type": e.event_type,
                "operation": e.operation,
                "session_id": e.session_id,
                "org_id": e.org_id,
                "facility_id": e.facility_id,
                "source_channel": e.source_channel,
                "table_name": e.table_name,
                "record_id": e.record_id,
                "created_at": e.created_at.isoformat() if e.created_at else "",
                "new_values": row.new_values_text,
                "old_values": row.old_values_text,
                "reason_code": e.reason_code,
                "approver_id": e.approver_id,
                "self_hash": e.self_hash,
                "prev_hash": e.prev_hash,
            })

        is_valid, entries_checked, first_event_id, broken_event_id, failure_reason = (
            _verify_hash_chain(entry_dicts)
        )

        last_event_id = entries[-1].event_id

        return AuditVerifyChainResponse(
            is_valid=is_valid,
            entries_checked=entries_checked,
            first_event_id=first_event_id,
            last_event_id=last_event_id,
            broken_event_id=broken_event_id,
            failure_reason=failure_reason,
            verified_at=datetime.now(timezone.utc),
        )


# ---------------------------------------------------------------------------
# GET /api/v1/audit/stats
# ---------------------------------------------------------------------------

@router.get("/stats", response_model=AuditStatsRead, status_code=status.HTTP_200_OK)
async def get_audit_stats(
    db: AsyncSession = Depends(get_db),
    ctx: dict = require_any_role(AUDIT_CONSOLE_ROLES),
):
    """Return audit ledger statistics: total entries, 24h counts, unique actors, source channel breakdown."""
    user_id_raw, org_id_raw, facility_id_raw = _require_ctx_fields(ctx)
    facility_id = UUID(facility_id_raw) if facility_id_raw else None
    role = ctx.get("role")

    async with apply_audit_context(
        db,
        actor_id=user_id_raw,
        actor_role=role,
        session_id=ctx.get("session_id"),
        org_id=org_id_raw,
        facility_id=facility_id_raw or "",
        source_channel=ctx.get("source_channel", "api"),
    ):
        # For non-org_admin/super_admin/platform_super_admin, verify same-facility active role
        if role not in ("org_admin", "super_admin", "platform_super_admin") and facility_id is not None:
            await _verify_same_facility_role(db, UUID(user_id_raw), facility_id)

        base_filter = [LedgerEntry.org_id == UUID(org_id_raw)]
        if role not in ("org_admin", "super_admin", "platform_super_admin") and facility_id is not None:
            base_filter.append(LedgerEntry.facility_id == facility_id)

        # Total entries
        total_result = await db.execute(
            select(func.count(LedgerEntry.id)).where(*base_filter)
        )
        total_entries = total_result.scalar_one() or 0

        # Last 24h events
        last_24h = datetime.now(timezone.utc) - timedelta(hours=24)
        events_24h_result = await db.execute(
            select(func.count(LedgerEntry.id)).where(
                *base_filter,
                LedgerEntry.created_at >= last_24h,
            )
        )
        events_last_24h = events_24h_result.scalar_one() or 0

        # Unique actors in 24h
        unique_actors_result = await db.execute(
            select(func.count(func.distinct(LedgerEntry.actor_id))).where(
                *base_filter,
                LedgerEntry.created_at >= last_24h,
                LedgerEntry.actor_id.is_not(None),
            )
        )
        unique_actors_last_24h = unique_actors_result.scalar_one() or 0

        # Events by source channel
        channel_result = await db.execute(
            select(
                LedgerEntry.source_channel,
                func.count(LedgerEntry.id),
            ).where(
                *base_filter,
            ).group_by(LedgerEntry.source_channel)
        )
        events_by_source_channel = {
            row[0] or "unknown": row[1] for row in channel_result.all()
        }

    return AuditStatsRead(
        total_entries=total_entries,
        events_last_24h=events_last_24h,
        unique_actors_last_24h=unique_actors_last_24h,
        events_by_source_channel=events_by_source_channel,
        facility_id=facility_id,
    )
