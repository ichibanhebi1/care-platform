# backend/app/core/domain_events.py
# Symphony (care-platform) — Lightweight, non-breaking domain-event helper.
#
# Emits structured domain events into the append-only SHA-256 hash-chained
# core_audit.ledger in the caller's active transaction and notifies any
# registered in-process subscribers (foundation for Phase 3 Scoped Triggers).

from collections import defaultdict
from inspect import isawaitable
from typing import Any, Callable
from uuid import UUID, uuid4

from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.models.core_audit import LedgerEntry

EVENT_INBOUND_ORDER_RECEIVED = "inbound_order.received"
EVENT_MED_PASS_MISSED_OR_HELD = "med_pass.missed_or_held"
EVENT_PRN_FOLLOWUP_OVERDUE = "prn.followup_overdue"
EVENT_RESIDENT_ADMITTED = "resident.admitted"
EVENT_RESIDENT_DISCHARGED = "resident.discharged"

DomainEventHandler = Callable[[str, dict[str, Any]], Any]

_SUBSCRIBERS: dict[str, list[DomainEventHandler]] = defaultdict(list)


def register_subscriber(event_name: str, handler: DomainEventHandler) -> None:
    """Register an in-process listener for a named domain event."""
    if handler not in _SUBSCRIBERS[event_name]:
        _SUBSCRIBERS[event_name].append(handler)


def clear_subscribers(event_name: str | None = None) -> None:
    """Clear registered subscribers (primarily for tests)."""
    if event_name is None:
        _SUBSCRIBERS.clear()
    else:
        _SUBSCRIBERS.pop(event_name, None)


async def emit_domain_event(
    db: AsyncSession,
    *,
    event_name: str,
    ctx: dict[str, Any],
    table_name: str,
    record_id: UUID,
    payload: dict[str, Any],
) -> LedgerEntry:
    """Record a structured domain event in core_audit.ledger and notify subscribers.

    Adds the LedgerEntry to the current AsyncSession without committing so it
    participates atomically in the caller's transaction.
    """
    actor_id_raw = ctx.get("user_id") or "00000000-0000-0000-0000-000000000000"
    session_id_raw = ctx.get("session_id") or "00000000-0000-0000-0000-000000000000"
    org_id_raw = ctx.get("org_id")
    facility_id_raw = ctx.get("facility_id")

    event_payload = {"domain_event": event_name, **payload}
    entry = LedgerEntry(
        event_id=uuid4(),
        event_type=f"domain_event:{event_name}",
        actor_id=UUID(str(actor_id_raw)),
        actor_role=str(ctx.get("role") or ""),
        session_id=UUID(str(session_id_raw)),
        org_id=UUID(str(org_id_raw)) if org_id_raw else None,
        facility_id=UUID(str(facility_id_raw)) if facility_id_raw else None,
        source_channel=str(ctx.get("source_channel") or "api"),
        table_name=table_name,
        record_id=record_id,
        operation="INSERT",
        new_values=event_payload,
    )
    db.add(entry)

    for handler in list(_SUBSCRIBERS.get(event_name, [])):
        res = handler(event_name, event_payload)
        if isawaitable(res):
            await res

    return entry
