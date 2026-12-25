# backend/app/api/v1/tickets.py
# Symphony (care-platform) — Unified persistent operations tickets/cases API.
#
# One table (core_ops.tickets) backs Property work orders, Pharmacy requests,
# and Platform Support cases. All reads/writes are tenant-scoped from the JWT
# context and guarded by the existing work_orders.* RBAC permission.

from datetime import datetime, timezone
from typing import List, Optional
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select, desc
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.rbac import AuthContext, require_any_permission
from backend.app.db.session import apply_audit_context, get_db
from backend.app.models.core_audit import LedgerEntry
from backend.app.models.core_auth import User, UserFacilityRole
from backend.app.models.core_org import Facility
from backend.app.models.ops import OpsTicket
from backend.app.schemas.tickets import (
    TicketCreate,
    TicketPriority,
    TicketRead,
    TicketStatus,
    TicketTargetModule,
    TicketUpdate,
)

router = APIRouter(prefix="/api/v1/tickets", tags=["tickets"])

# Existing work-orders permission governs the unified ticket surface.
TICKET_PERMISSIONS = ["work_orders.*", "work_orders.read", "work_orders.create", "work_orders.update"]

PLATFORM_ROLES = {"platform_super_admin", "platform_impl", "platform_support"}
ORG_WIDE_ROLES = {"super_admin", "org_admin", "platform_super_admin", "platform_impl", "platform_support"}

# Allowed status transitions. Resolved tickets are terminal unless the caller
# explicitly sets reopen=True (prevents the UI's old Resolved -> Open cycle).
ALLOWED_TICKET_TRANSITIONS = {
    "open": {"in_progress", "resolved"},
    "in_progress": {"open", "resolved"},
    "resolved": set(),
}


def _ctx_val(ctx, key: str, default=None):
    if isinstance(ctx, dict):
        return ctx.get(key, default)
    return getattr(ctx, key, default)


def _require_user_org(ctx) -> tuple[str, str]:
    user_id = _ctx_val(ctx, "user_id")
    org_id = _ctx_val(ctx, "org_id")
    if not user_id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="user_id missing from request context")
    if not org_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="org_id missing from request context")
    return str(user_id), str(org_id)


def _role_lower(ctx) -> str:
    return str(_ctx_val(ctx, "role") or "").lower()


def _is_platform_staff(ctx) -> bool:
    if _role_lower(ctx) in PLATFORM_ROLES:
        return True
    user = _ctx_val(ctx, "user")
    return bool(getattr(user, "is_platform_staff", False)) or bool(_ctx_val(ctx, "is_platform_staff", False))


def _is_org_wide(ctx) -> bool:
    return _role_lower(ctx) in ORG_WIDE_ROLES or _is_platform_staff(ctx)


def _actor_name(ctx) -> str:
    user = _ctx_val(ctx, "user")
    name = getattr(user, "full_name", None) if user is not None else None
    return str(name or "")


def _audit_kwargs(ctx, *, org_id: str, facility_id: Optional[str]) -> dict:
    return {
        "actor_id": str(_ctx_val(ctx, "user_id")),
        "actor_role": _ctx_val(ctx, "role"),
        "session_id": str(_ctx_val(ctx, "session_id")) if _ctx_val(ctx, "session_id") else None,
        "org_id": org_id,
        "facility_id": facility_id,
        "source_channel": _ctx_val(ctx, "source_channel", "api") or "api",
    }


def _ticket_audit_values(ticket: OpsTicket) -> dict:
    return {
        "ticket_code": ticket.ticket_code,
        "org_id": str(ticket.org_id),
        "facility_id": str(ticket.facility_id) if ticket.facility_id else None,
        "target_module": ticket.target_module,
        "status": ticket.status,
        "priority": ticket.priority,
        "title": ticket.title,
        "assigned_to": str(ticket.assigned_to) if ticket.assigned_to else None,
    }


async def _validate_ticket_assignee(
    db: AsyncSession,
    *,
    ticket: OpsTicket,
    assignee_id: UUID,
) -> None:
    """Ensure assigned_to is an active user in the ticket's org (and facility)."""
    res = await db.execute(select(User).where(User.id == assignee_id))
    assignee = res.scalar_one_or_none()
    if assignee is None or not bool(getattr(assignee, "is_active", False)):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Assignee not found or inactive",
        )

    platform_assignee = bool(getattr(assignee, "is_platform_staff", False))
    same_org = str(assignee.org_id) == str(ticket.org_id)
    if not same_org and not (ticket.target_module == "platform_support" and platform_assignee):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Assignee must belong to the same organization",
        )

    if (
        ticket.facility_id is not None
        and not (ticket.target_module == "platform_support" and platform_assignee)
    ):
        role_res = await db.execute(
            select(UserFacilityRole.id)
            .where(
                UserFacilityRole.user_id == assignee_id,
                UserFacilityRole.facility_id == ticket.facility_id,
                UserFacilityRole.is_active == True,  # noqa: E712
            )
            .limit(1)
        )
        if role_res.first() is None:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Assignee must be assigned to the ticket facility",
            )


@router.get("", response_model=List[TicketRead], status_code=status.HTTP_200_OK)
async def list_tickets(
    org_id: Optional[UUID] = Query(None, description="Filter by organization (platform staff only)"),
    facility_id: Optional[UUID] = Query(None, description="Filter by facility"),
    target_module: Optional[TicketTargetModule] = Query(None, description="property | pharmacy | platform_support"),
    status_filter: Optional[TicketStatus] = Query(None, alias="status", description="open | in_progress | resolved"),
    limit: int = Query(200, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = require_any_permission(TICKET_PERMISSIONS),
):
    """List tickets visible to the caller, optionally filtered."""
    user_id, ctx_org = _require_user_org(ctx)
    platform = _is_platform_staff(ctx)
    org_wide = _is_org_wide(ctx)
    role = _role_lower(ctx)

    # Strict tenant isolation: customer users may never request another org.
    if not platform:
        if org_id is not None and str(org_id) != str(ctx_org):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Cross-organization access denied")
        target_org = UUID(str(ctx_org))
    else:
        target_org = org_id if org_id is not None else None

    # Facility isolation for facility-scoped roles.
    ctx_facility = _ctx_val(ctx, "facility_id")
    target_facility = facility_id
    if not org_wide:
        if not ctx_facility:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="facility_id missing from request context",
            )
        if facility_id is not None and str(facility_id) != str(ctx_facility):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Cross-facility access denied")
        target_facility = UUID(str(ctx_facility))

    audit_org = str(target_org or ctx_org)
    async with apply_audit_context(
        db,
        **_audit_kwargs(
            ctx,
            org_id=audit_org,
            facility_id=str(target_facility) if target_facility else None,
        ),
    ):
        stmt = select(OpsTicket)
        if target_org is not None:
            stmt = stmt.where(OpsTicket.org_id == target_org)
        if target_facility is not None:
            stmt = stmt.where(OpsTicket.facility_id == target_facility)
        if target_module is not None:
            stmt = stmt.where(OpsTicket.target_module == target_module)
        if status_filter is not None:
            stmt = stmt.where(OpsTicket.status == status_filter)
        stmt = stmt.order_by(desc(OpsTicket.updated_at), desc(OpsTicket.created_at)).limit(limit)
        result = await db.execute(stmt)
        return list(result.scalars().all())


@router.post("", response_model=TicketRead, status_code=status.HTTP_201_CREATED)
async def create_ticket(
    payload: TicketCreate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = require_any_permission(TICKET_PERMISSIONS),
):
    """Create a ticket and write a TICKET_CREATE audit ledger entry."""
    user_id, ctx_org = _require_user_org(ctx)
    platform = _is_platform_staff(ctx)
    org_wide = _is_org_wide(ctx)
    role = _role_lower(ctx)

    if payload.target_module == "platform_support" and not platform:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Platform Support cases require platform staff access",
        )

    if not platform and payload.org_id is not None and str(payload.org_id) != str(ctx_org):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Cross-organization access denied")

    target_org = payload.org_id if (platform and payload.org_id) else UUID(str(ctx_org))
    ctx_facility = _ctx_val(ctx, "facility_id")
    if org_wide:
        target_facility = payload.facility_id or (UUID(str(ctx_facility)) if ctx_facility else None)
    else:
        if not ctx_facility:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="facility_id missing from request context",
            )
        if payload.facility_id is not None and str(payload.facility_id) != str(ctx_facility):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Cross-facility access denied")
        target_facility = UUID(str(ctx_facility))

    async with apply_audit_context(
        db,
        **_audit_kwargs(
            ctx,
            org_id=str(target_org),
            facility_id=str(target_facility) if target_facility else None,
        ),
    ):
        if target_facility is not None:
            fac_res = await db.execute(
                select(Facility.id).where(
                    Facility.id == target_facility,
                    Facility.org_id == target_org,
                )
            )
            if fac_res.first() is None:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Facility not found in organization")

        now = datetime.now(timezone.utc)
        ticket = OpsTicket(
            id=uuid4(),
            ticket_code=f"TKT-{uuid4().hex[:8].upper()}",
            org_id=target_org,
            facility_id=target_facility,
            target_module=payload.target_module,
            title=payload.title.strip(),
            description=payload.description.strip(),
            priority=payload.priority,
            status="open",
            linked_entity_type=payload.linked_entity_type,
            linked_entity_id=payload.linked_entity_id,
            created_by=UUID(user_id),
            created_by_name=_actor_name(ctx),
            created_at=now,
            updated_at=now,
        )
        db.add(ticket)
        await db.flush()

        ledger_entry = LedgerEntry(
            event_type="TICKET_CREATE",
            actor_id=UUID(user_id),
            actor_role=role or None,
            session_id=UUID(str(_ctx_val(ctx, "session_id"))) if _ctx_val(ctx, "session_id") else None,
            org_id=target_org,
            facility_id=target_facility,
            source_channel=_ctx_val(ctx, "source_channel", "api") or "api",
            table_name="core_ops.tickets",
            record_id=ticket.id,
            operation="INSERT",
            new_values=_ticket_audit_values(ticket),
        )
        db.add(ledger_entry)
        await db.commit()
        await db.refresh(ticket)
        return ticket


@router.patch("/{ticket_id}", response_model=TicketRead, status_code=status.HTTP_200_OK)
async def update_ticket(
    ticket_id: UUID,
    payload: TicketUpdate,
    db: AsyncSession = Depends(get_db),
    ctx: AuthContext = require_any_permission(TICKET_PERMISSIONS),
):
    """Update ticket status/assignee (and lightweight fields); writes TICKET_UPDATE."""
    user_id, ctx_org = _require_user_org(ctx)
    platform = _is_platform_staff(ctx)
    org_wide = _is_org_wide(ctx)
    role = _role_lower(ctx)
    ctx_facility = _ctx_val(ctx, "facility_id")

    updates = payload.model_dump(exclude_unset=True)
    reopen = bool(updates.pop("reopen", False))
    if not updates:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="No ticket updates provided")

    async with apply_audit_context(
        db,
        **_audit_kwargs(
            ctx,
            org_id=str(ctx_org),
            facility_id=str(ctx_facility) if ctx_facility else None,
        ),
    ):
        result = await db.execute(select(OpsTicket).where(OpsTicket.id == ticket_id))
        ticket = result.scalar_one_or_none()
        if ticket is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Ticket not found")

        if not platform and str(ticket.org_id) != str(ctx_org):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Cross-organization access denied")
        if not org_wide:
            if not ctx_facility:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="facility_id missing from request context",
                )
            if ticket.facility_id is None or str(ticket.facility_id) != str(ctx_facility):
                raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Cross-facility access denied")

        before = _ticket_audit_values(ticket)
        changed: dict = {}
        if "status" in updates and updates["status"] is not None:
            new_status = updates["status"]
            if new_status != ticket.status:
                allowed = ALLOWED_TICKET_TRANSITIONS.get(ticket.status, set())
                if new_status not in allowed:
                    can_reopen = (
                        ticket.status == "resolved"
                        and reopen
                        and new_status in ("open", "in_progress")
                    )
                    if not can_reopen:
                        raise HTTPException(
                            status_code=status.HTTP_409_CONFLICT,
                            detail=(
                                f"Cannot transition ticket from '{ticket.status}' to "
                                f"'{new_status}' without an explicit reopen."
                            ),
                        )
        assignee_id = updates.get("assigned_to") if "assigned_to" in updates else None
        if "assigned_to" in updates and assignee_id is not None:
            await _validate_ticket_assignee(db, ticket=ticket, assignee_id=assignee_id)

        if "status" in updates and updates["status"] is not None:
            ticket.status = updates["status"]
            changed["status"] = updates["status"]
        if "assigned_to" in updates:
            ticket.assigned_to = assignee_id
            changed["assigned_to"] = str(assignee_id) if assignee_id else None
        if "priority" in updates and updates["priority"] is not None:
            ticket.priority = updates["priority"]
            changed["priority"] = updates["priority"]
        if "title" in updates and updates["title"] is not None:
            ticket.title = updates["title"].strip()
            changed["title"] = ticket.title
        if "description" in updates and updates["description"] is not None:
            ticket.description = updates["description"].strip()
            changed["description"] = ticket.description

        await db.flush()
        ledger_entry = LedgerEntry(
            event_type="TICKET_UPDATE",
            actor_id=UUID(user_id),
            actor_role=role or None,
            session_id=UUID(str(_ctx_val(ctx, "session_id"))) if _ctx_val(ctx, "session_id") else None,
            org_id=ticket.org_id,
            facility_id=ticket.facility_id,
            source_channel=_ctx_val(ctx, "source_channel", "api") or "api",
            table_name="core_ops.tickets",
            record_id=ticket.id,
            operation="UPDATE",
            old_values=before,
            new_values={**_ticket_audit_values(ticket), **changed},
        )
        db.add(ledger_entry)
        await db.commit()
        await db.refresh(ticket)
        return ticket
