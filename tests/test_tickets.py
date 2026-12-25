# tests/test_tickets.py
# Focused coverage for the persistent unified tickets API (core_ops.tickets).

import os
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import UUID, uuid4

import httpx
import pytest
from httpx import ASGITransport
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from backend.app.core.rbac import AuthContext, TokenPayload, get_current_context
from backend.app.db.session import get_db
from backend.app.main import app

DEFAULT_DATABASE_URL = "postgresql+asyncpg://symphony:***@postgres:5432/symphony"
DATABASE_URL = (
    os.environ.get("TEST_DATABASE_URL")
    or os.environ.get("DATABASE_URL")
    or DEFAULT_DATABASE_URL
)
ROOT_ORG_ID = UUID("00000000-0000-0000-0000-000000000001")


@pytest.fixture
async def db():
    engine = create_async_engine(DATABASE_URL)
    async with AsyncSession(engine, expire_on_commit=False) as session:
        yield session
        try:
            await session.rollback()
        except Exception:
            pass
    await engine.dispose()


def make_ctx(
    *,
    org_id: UUID,
    facility_id: UUID | None,
    user_id: UUID,
    role: str = "maintenance",
    permissions: list[str] | None = None,
    full_name: str = "Maint User",
    is_platform_staff: bool = False,
    platform_role: str | None = None,
) -> AuthContext:
    now = datetime.now(timezone.utc)
    token = TokenPayload(
        sub=str(user_id),
        session_id=str(uuid4()),
        org_id=str(org_id),
        facility_id=str(facility_id) if facility_id else None,
        role=role,
        permissions=permissions if permissions is not None else ["work_orders.*"],
        source_channel="api",
        phi_allowed=True,
        iat=int(now.timestamp()),
        exp=int((now + timedelta(hours=1)).timestamp()),
        type="access",
    )
    return AuthContext(
        token=token,
        user=SimpleNamespace(
            id=user_id,
            org_id=org_id,
            email=f"tickets-{user_id.hex[:8]}@test.local",
            full_name=full_name,
            is_active=True,
            is_platform_staff=is_platform_staff,
            platform_role=platform_role,
        ),
        ufr=SimpleNamespace(role=role, facility_id=facility_id),
        db=None,
    )


@asynccontextmanager
async def asgi_client(db: AsyncSession, ctx: AuthContext):
    async def _db_override():
        yield db

    async def _ctx_override():
        return ctx

    app.dependency_overrides[get_db] = _db_override
    app.dependency_overrides[get_current_context] = _ctx_override
    transport = ASGITransport(app=app)
    try:
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            yield client
    finally:
        app.dependency_overrides.clear()


async def _seed_org_facility_user(db: AsyncSession):
    org_id = uuid4()
    fac_id = uuid4()
    user_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_org.organizations (id, name, org_type, is_corporation, created_at, updated_at) "
            "VALUES (:id, :name, 'senior_living', FALSE, now(), now())"
        ),
        {"id": org_id, "name": f"Ticket Test Org {org_id.hex[:8]}"},
    )
    await db.execute(
        text(
            "INSERT INTO core_org.facilities (id, org_id, name, property_type, clinical_enabled, is_active, created_at, updated_at) "
            "VALUES (:id, :org, :name, 'assisted_living', TRUE, TRUE, now(), now())"
        ),
        {"id": fac_id, "org": org_id, "name": f"Ticket Test Facility {fac_id.hex[:6]}"},
    )
    await db.execute(
        text(
            "INSERT INTO core_auth.users (id, org_id, email, password_hash, full_name, is_active, is_platform_staff, created_at, updated_at) "
            "VALUES (:id, :org, :email, '$2a$10$dummy', 'Maint User', TRUE, FALSE, now(), now())"
        ),
        {"id": user_id, "org": org_id, "email": f"maint+{user_id.hex[:8]}@tickets.test"},
    )
    await db.execute(
        text(
            "INSERT INTO core_auth.user_facility_roles "
            "(id, user_id, facility_id, role, granted_by, is_active, created_at, updated_at) "
            "VALUES (:id, :uid, :fac, 'maintenance', :uid, TRUE, now(), now())"
        ),
        {"id": uuid4(), "uid": user_id, "fac": fac_id},
    )
    await db.commit()
    return org_id, fac_id, user_id


async def _cleanup(db: AsyncSession, org_ids: list[UUID], user_ids: list[UUID], fac_ids: list[UUID]):
    for org_id in org_ids:
        await db.execute(text("DELETE FROM core_ops.tickets WHERE org_id = :o"), {"o": org_id})
    for fac_id in fac_ids:
        await db.execute(text("DELETE FROM core_org.facilities WHERE id = :f"), {"f": fac_id})
    for user_id in user_ids:
        await db.execute(text("DELETE FROM core_auth.users WHERE id = :u"), {"u": user_id})
    for org_id in org_ids:
        await db.execute(text("DELETE FROM core_org.organizations WHERE id = :o"), {"o": org_id})
    await db.commit()


@pytest.mark.asyncio
async def test_ticket_create_list_update_and_tenant_isolation(db):
    org_a, fac_a, user_a = await _seed_org_facility_user(db)
    org_b, fac_b, user_b = await _seed_org_facility_user(db)
    orgs = [org_a, org_b]
    facs = [fac_a, fac_b]
    users = [user_a, user_b]
    ticket_id = None
    try:
        ctx_a = make_ctx(org_id=org_a, facility_id=fac_a, user_id=user_a, permissions=["work_orders.*"])
        async with asgi_client(db, ctx_a) as client:
            created = await client.post(
                "/api/v1/tickets",
                json={
                    "target_module": "property",
                    "title": "Leaky faucet in AL-204",
                    "description": "Drip under sink",
                    "priority": "Priority",
                    "linked_entity_type": "room",
                    "linked_entity_id": "AL-204",
                },
            )
            assert created.status_code == 201, created.text
            body = created.json()
            ticket_id = body["id"]
            assert body["ticket_code"].startswith("TKT-")
            assert body["status"] == "open"
            assert body["target_module"] == "property"
            assert body["created_by"] == str(user_a)
            assert body["created_by_name"] == "Maint User"

            listed = await client.get("/api/v1/tickets", params={"target_module": "property", "status": "open"})
            assert listed.status_code == 200, listed.text
            assert [t["id"] for t in listed.json()] == [ticket_id]

            patched = await client.patch(
                f"/api/v1/tickets/{ticket_id}",
                json={"status": "in_progress", "assigned_to": str(user_a)},
            )
            assert patched.status_code == 200, patched.text
            assert patched.json()["status"] == "in_progress"
            assert patched.json()["assigned_to"] == str(user_a)

            filtered = await client.get(
                "/api/v1/tickets",
                params={"facility_id": str(fac_a), "status": "in_progress"},
            )
            assert filtered.status_code == 200
            assert [t["id"] for t in filtered.json()] == [ticket_id]

            # Audit ledger entries are real rows, not frontend-only state.
            ledger_res = await db.execute(
                text(
                    "SELECT event_type, record_id FROM core_audit.ledger "
                    "WHERE table_name = 'core_ops.tickets' AND record_id = :rid ORDER BY id"
                ),
                {"rid": UUID(ticket_id)},
            )
            events = [(r[0], str(r[1])) for r in ledger_res.all()]
            assert ("TICKET_CREATE", ticket_id) in events
            assert ("TICKET_UPDATE", ticket_id) in events

        # Tenant isolation: org B cannot list org A's ticket or query org A explicitly.
        ctx_b = make_ctx(org_id=org_b, facility_id=fac_b, user_id=user_b, permissions=["work_orders.*"])
        async with asgi_client(db, ctx_b) as client:
            cross_list = await client.get("/api/v1/tickets")
            assert cross_list.status_code == 200
            assert ticket_id not in [t["id"] for t in cross_list.json()]

            cross_org_filter = await client.get("/api/v1/tickets", params={"org_id": str(org_a)})
            assert cross_org_filter.status_code == 403

            cross_patch = await client.patch(f"/api/v1/tickets/{ticket_id}", json={"status": "resolved"})
            assert cross_patch.status_code in (403, 404)

            cross_create = await client.post(
                "/api/v1/tickets",
                json={"target_module": "property", "title": "Bad cross-org", "org_id": str(org_a)},
            )
            assert cross_create.status_code == 403

            # Signal-only RBAC: roles without work_orders.* are rejected.
            no_perm = make_ctx(
                org_id=org_b,
                facility_id=fac_b,
                user_id=user_b,
                role="rn",
                permissions=["residents.read"],
            )
            async with asgi_client(db, no_perm) as client_rn:
                denied = await client_rn.get("/api/v1/tickets")
                assert denied.status_code == 403

        # Platform Support cases are platform-staff only and may be org-level (facility_id null).
        async with asgi_client(db, ctx_a) as client:
            denied_support = await client.post(
                "/api/v1/tickets",
                json={"target_module": "platform_support", "title": "Not allowed"},
            )
            assert denied_support.status_code == 403

        platform_ctx = make_ctx(
            org_id=ROOT_ORG_ID,
            facility_id=None,
            user_id=user_a,
            role="platform_super_admin",
            permissions=["*"],
            full_name="Platform Operator",
            is_platform_staff=True,
            platform_role="platform_super_admin",
        )
        async with asgi_client(db, platform_ctx) as client:
            support = await client.post(
                "/api/v1/tickets",
                json={
                    "org_id": str(org_a),
                    "target_module": "platform_support",
                    "title": "Portal SSO issue",
                    "priority": "Urgent",
                },
            )
            assert support.status_code == 201, support.text
            support_body = support.json()
            assert support_body["facility_id"] is None
            assert support_body["target_module"] == "platform_support"

            support_list = await client.get(
                "/api/v1/tickets",
                params={"org_id": str(org_a), "target_module": "platform_support"},
            )
            assert support_list.status_code == 200
            assert [t["id"] for t in support_list.json()] == [support_body["id"]]
    finally:
        await _cleanup(db, orgs, users, facs)


@pytest.mark.asyncio
async def test_ticket_status_transitions_and_assignee_scope_validation(db):
    org_a, fac_a, user_a = await _seed_org_facility_user(db)
    org_b, fac_b, user_b = await _seed_org_facility_user(db)
    unassigned_user = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_auth.users (id, org_id, email, password_hash, full_name, "
            "is_active, is_platform_staff, created_at, updated_at) "
            "VALUES (:id, :org, :email, '$2a$10$dummy', 'Unassigned Org User', TRUE, FALSE, now(), now())"
        ),
        {"id": unassigned_user, "org": org_a, "email": f"unassigned+{unassigned_user.hex[:8]}@tickets.test"},
    )
    await db.commit()
    orgs = [org_a, org_b]
    facs = [fac_a, fac_b]
    users = [user_a, user_b, unassigned_user]
    ticket_id = None
    try:
        ctx_a = make_ctx(
            org_id=org_a,
            facility_id=fac_a,
            user_id=user_a,
            role="org_admin",
            permissions=["work_orders.*"],
        )
        async with asgi_client(db, ctx_a) as client:
            created = await client.post(
                "/api/v1/tickets",
                json={
                    "facility_id": str(fac_a),
                    "target_module": "property",
                    "title": "Ticket transition test",
                },
            )
            assert created.status_code == 201, created.text
            ticket_id = created.json()["id"]

            # Same-org active assignee with facility role is allowed.
            ok_assign = await client.patch(
                f"/api/v1/tickets/{ticket_id}",
                json={"assigned_to": str(user_a)},
            )
            assert ok_assign.status_code == 200, ok_assign.text

            # Cross-org assignee is rejected.
            cross_org = await client.patch(
                f"/api/v1/tickets/{ticket_id}",
                json={"assigned_to": str(user_b)},
            )
            assert cross_org.status_code == 403, cross_org.text

            # Same-org user without an active role at the ticket facility is rejected.
            no_facility = await client.patch(
                f"/api/v1/tickets/{ticket_id}",
                json={"assigned_to": str(unassigned_user)},
            )
            assert no_facility.status_code == 403, no_facility.text

            in_progress = await client.patch(
                f"/api/v1/tickets/{ticket_id}", json={"status": "in_progress"}
            )
            assert in_progress.status_code == 200, in_progress.text
            resolved = await client.patch(
                f"/api/v1/tickets/{ticket_id}", json={"status": "resolved"}
            )
            assert resolved.status_code == 200, resolved.text

            # Resolved tickets cannot silently cycle back to open.
            silent_reopen = await client.patch(
                f"/api/v1/tickets/{ticket_id}", json={"status": "open"}
            )
            assert silent_reopen.status_code == 409, silent_reopen.text
            still_resolved = await client.get(
                "/api/v1/tickets", params={"facility_id": str(fac_a)}
            )
            assert still_resolved.status_code == 200
            assert still_resolved.json()[0]["status"] == "resolved"

            reopened = await client.patch(
                f"/api/v1/tickets/{ticket_id}",
                json={"status": "open", "reopen": True},
            )
            assert reopened.status_code == 200, reopened.text
            assert reopened.json()["status"] == "open"
    finally:
        await _cleanup(db, orgs, users, facs)


@pytest.mark.asyncio
async def test_ticket_same_org_cross_facility_isolation_and_facility_filter(db):
    org_c, fac_c1, user_c1 = await _seed_org_facility_user(db)
    fac_c2 = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_org.facilities (id, org_id, name, property_type, "
            "clinical_enabled, is_active, created_at, updated_at) "
            "VALUES (:id, :org, :name, 'assisted_living', TRUE, TRUE, now(), now())"
        ),
        {"id": fac_c2, "org": org_c, "name": f"Ticket Test Facility C2 {fac_c2.hex[:6]}"},
    )
    await db.commit()
    orgs = [org_c]
    facs = [fac_c1, fac_c2]
    users = [user_c1]
    ticket_fac1 = None
    ticket_fac2 = None
    try:
        ctx_fac1 = make_ctx(
            org_id=org_c,
            facility_id=fac_c1,
            user_id=user_c1,
            permissions=["work_orders.*"],
        )
        async with asgi_client(db, ctx_fac1) as client:
            created_a = await client.post(
                "/api/v1/tickets",
                json={"target_module": "property", "title": "Facility 1 leak"},
            )
            assert created_a.status_code == 201, created_a.text
            ticket_fac1 = created_a.json()["id"]

            # Facility-scoped caller only sees its own facility's tickets.
            own_list = await client.get("/api/v1/tickets")
            assert own_list.status_code == 200
            assert [t["id"] for t in own_list.json()] == [ticket_fac1]

            # Explicit cross-facility filter is rejected for a facility-scoped role.
            cross_filter = await client.get(
                "/api/v1/tickets", params={"facility_id": str(fac_c2)}
            )
            assert cross_filter.status_code == 403

        # Org-wide role can create a ticket in the second facility and filter by facility.
        ctx_org = make_ctx(
            org_id=org_c,
            facility_id=fac_c2,
            user_id=user_c1,
            role="org_admin",
            permissions=["work_orders.*"],
        )
        async with asgi_client(db, ctx_org) as client:
            created_b = await client.post(
                "/api/v1/tickets",
                json={
                    "facility_id": str(fac_c2),
                    "target_module": "property",
                    "title": "Facility 2 HVAC",
                },
            )
            assert created_b.status_code == 201, created_b.text
            ticket_fac2 = created_b.json()["id"]

            only_f1 = await client.get(
                "/api/v1/tickets", params={"facility_id": str(fac_c1)}
            )
            assert only_f1.status_code == 200
            assert [t["id"] for t in only_f1.json()] == [ticket_fac1]

            only_f2 = await client.get(
                "/api/v1/tickets", params={"facility_id": str(fac_c2)}
            )
            assert only_f2.status_code == 200
            assert [t["id"] for t in only_f2.json()] == [ticket_fac2]

            both = await client.get("/api/v1/tickets")
            assert both.status_code == 200
            assert {t["id"] for t in both.json()} == {ticket_fac1, ticket_fac2}

        # Facility-scoped role cannot patch another facility's ticket in the same org.
        async with asgi_client(db, ctx_fac1) as client:
            cross_patch = await client.patch(
                f"/api/v1/tickets/{ticket_fac2}", json={"status": "in_progress"}
            )
            assert cross_patch.status_code == 403, cross_patch.text
            own_ticket = await client.get("/api/v1/tickets")
            assert own_ticket.status_code == 200
            assert ticket_fac2 not in [t["id"] for t in own_ticket.json()]
    finally:
        await _cleanup(db, orgs, users, facs)
