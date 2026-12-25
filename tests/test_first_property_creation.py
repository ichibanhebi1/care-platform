# tests/test_first_property_creation.py
# Regression: creating the FIRST property/facility in a brand-new organization
# (no facility_id in the request context) must succeed.
#
# POST /api/v1/census/properties previously called _require_ctx_fields(), which
# raised HTTP 403 "facility_id missing from request context" for an org_admin
# whose org has zero facilities yet. Facility creation is authorized at the
# org/platform level, so a pre-existing facility_id must not be required.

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


def make_ctx(org_id: UUID, user_id: UUID, role: str = "org_admin") -> AuthContext:
    """Session context for a brand-new org: facility_id is deliberately None."""
    now = datetime.now(timezone.utc)
    token = TokenPayload(
        sub=str(user_id),
        session_id=str(uuid4()),
        org_id=str(org_id),
        facility_id=None,
        role=role,
        permissions=["*"],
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
            email="firstadmin@neworg.test",
            full_name="First Property Admin",
            is_active=True,
            is_platform_staff=False,
            platform_role=None,
        ),
        ufr=SimpleNamespace(role=role),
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


@pytest.mark.asyncio
async def test_create_first_property_in_brand_new_org_without_facility_context(db):
    """org_admin with facility_id=None can create the first property; it lands in
    the org, is listed by GET /census/properties, and writes an audit ledger row."""
    org_id = uuid4()
    user_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_org.organizations (id, name, org_type, is_corporation, "
            "created_at, updated_at) VALUES (:id, :name, 'senior_living', FALSE, now(), now())"
        ),
        {"id": org_id, "name": f"Brand New Org {uuid4().hex[:6]}"},
    )
    await db.execute(
        text(
            "INSERT INTO core_auth.users (id, org_id, email, password_hash, full_name, "
            "is_active, is_platform_staff, created_at, updated_at) VALUES "
            "(:id, :org, :email, '$2a$10$dummy', 'First Property Admin', TRUE, FALSE, now(), now())"
        ),
        {"id": user_id, "org": org_id, "email": f"first+{uuid4().hex[:8]}@neworg.test"},
    )
    await db.commit()

    assert (
        await db.execute(
            text("SELECT count(*) FROM core_org.facilities WHERE org_id = :o"), {"o": org_id}
        )
    ).scalar_one() == 0

    ctx = make_ctx(org_id, user_id, "org_admin")
    try:
        async with asgi_client(db, ctx) as client:
            # Brand-new org: GET properties must not 403 even with no facility_id.
            pre = await client.get("/api/v1/census/properties")
            assert pre.status_code == 200, pre.text
            assert pre.json() == []

            created = await client.post(
                "/api/v1/census/properties",
                json={
                    "name": "First Community",
                    "property_type": "assisted_living",
                    "clinical_enabled": True,
                    "city": "Denver",
                    "state": "CO",
                },
            )
            assert created.status_code == 201, created.text
            body = created.json()
            assert body["name"] == "First Community"
            assert body["org_id"] == str(org_id)
            new_fac_id = UUID(body["id"])

            listed = await client.get("/api/v1/census/properties")
            assert listed.status_code == 200, listed.text
            assert [p["id"] for p in listed.json()] == [str(new_fac_id)]

        fac = (
            await db.execute(
                text("SELECT name, org_id, clinical_enabled FROM core_org.facilities WHERE id = :f"),
                {"f": new_fac_id},
            )
        ).mappings().first()
        assert fac is not None
        assert fac["name"] == "First Community"
        assert str(fac["org_id"]) == str(org_id)
        assert fac["clinical_enabled"] is True

        ledger = (
            await db.execute(
                text(
                    "SELECT event_type, table_name, record_id, facility_id FROM core_audit.ledger "
                    "WHERE org_id = :o AND table_name = 'core_org.facilities' "
                    "AND record_id = :r ORDER BY id DESC LIMIT 1"
                ),
                {"o": org_id, "r": new_fac_id},
            )
        ).mappings().first()
        assert ledger is not None
        assert ledger["event_type"] == "phi_write"
        assert str(ledger["facility_id"]) == str(new_fac_id)
    finally:
        # Clean up synthetic rows (ledger is append-only and intentionally kept).
        await db.rollback()
        for sql in (
            "DELETE FROM core_census.beds WHERE facility_id IN (SELECT id FROM core_org.facilities WHERE org_id = :o)",
            "DELETE FROM core_census.wings WHERE facility_id IN (SELECT id FROM core_org.facilities WHERE org_id = :o)",
            "DELETE FROM core_org.facilities WHERE org_id = :o",
            "DELETE FROM core_auth.users WHERE org_id = :o",
            "DELETE FROM core_org.organizations WHERE id = :o",
        ):
            await db.execute(text(sql), {"o": org_id})
        await db.commit()


async def _seed_empty_org(db):
    org_id = uuid4()
    user_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_org.organizations (id, name, org_type, is_corporation, "
            "created_at, updated_at) VALUES (:id, :name, 'senior_living', FALSE, now(), now())"
        ),
        {"id": org_id, "name": f"Walkthrough Org {uuid4().hex[:6]}"},
    )
    await db.execute(
        text(
            "INSERT INTO core_auth.users (id, org_id, email, password_hash, full_name, "
            "is_active, is_platform_staff, created_at, updated_at) VALUES "
            "(:id, :org, :email, '$2a$10$dummy', 'Walkthrough Admin', TRUE, FALSE, now(), now())"
        ),
        {"id": user_id, "org": org_id, "email": f"walk+{uuid4().hex[:8]}@neworg.test"},
    )
    await db.commit()
    return org_id, user_id


async def _cleanup_org(db, org_id):
    await db.rollback()
    for sql in (
        "DELETE FROM core_auth.user_facility_roles WHERE user_id IN (SELECT id FROM core_auth.users WHERE org_id = :o)",
        "DELETE FROM core_auth.sessions WHERE user_id IN (SELECT id FROM core_auth.users WHERE org_id = :o)",
        "DELETE FROM core_census.beds WHERE facility_id IN (SELECT id FROM core_org.facilities WHERE org_id = :o)",
        "DELETE FROM core_census.wings WHERE facility_id IN (SELECT id FROM core_org.facilities WHERE org_id = :o)",
        "DELETE FROM core_org.facilities WHERE org_id = :o",
        "DELETE FROM core_auth.users WHERE org_id = :o",
        "DELETE FROM core_org.organizations WHERE id = :o",
    ):
        await db.execute(text(sql), {"o": org_id})
    await db.commit()


@pytest.mark.asyncio
async def test_provision_staff_on_new_facility_returns_201_not_500(db):
    """Provisioning a staff account ('ADMIN' role) on a newly created facility
    must return 201 (previously 500: UserFacilityRole(granted_by=...) invalid
    kwarg, plus frontend 'admin' short code vs role_key enum)."""
    org_id, admin_id = await _seed_empty_org(db)
    ctx = make_ctx(org_id, admin_id, "org_admin")
    try:
        async with asgi_client(db, ctx) as client:
            fac_res = await client.post(
                "/api/v1/census/properties",
                json={"name": "Provisioning Facility", "property_type": "assisted_living",
                      "clinical_enabled": True},
            )
            assert fac_res.status_code == 201, fac_res.text
            fac_id = fac_res.json()["id"]

            email = f"charles.xavier+{uuid4().hex[:6]}@neworg.test"
            resp = await client.post(
                "/api/v1/admin/users",
                json={
                    "email": email,
                    "full_name": "Charles Xavier",
                    "initial_password": "Str0ng!Passw0rd",
                    "must_change_password": True,
                    "default_role": "admin",
                    "org_id": str(org_id),
                    "facility_ids": [fac_id],
                    "mfa_enabled": False,
                },
            )
            assert resp.status_code == 201, resp.text
            body = resp.json()
            assert body["role"] == "facility_admin"  # ADMIN -> Executive Director
            assert body["facility_ids"] == [fac_id]

            ufr = (
                await db.execute(
                    text(
                        "SELECT role, facility_id, granted_by, is_active FROM core_auth.user_facility_roles "
                        "WHERE user_id = :u AND facility_id = :f"
                    ),
                    {"u": UUID(body["id"]), "f": UUID(fac_id)},
                )
            ).mappings().first()
            assert ufr is not None
            assert ufr["role"] == "facility_admin"
            assert str(ufr["granted_by"]) == str(admin_id)
            assert ufr["is_active"] is True

            # Unsupported role is a clean 400 (never an unhandled 500).
            bad = await client.post(
                "/api/v1/admin/users",
                json={
                    "email": f"badrole+{uuid4().hex[:6]}@neworg.test",
                    "full_name": "Bad Role User",
                    "initial_password": "Str0ng!Passw0rd",
                    "default_role": "banana",
                    "org_id": str(org_id),
                    "facility_ids": [fac_id],
                },
            )
            assert bad.status_code == 400, bad.text
    finally:
        await _cleanup_org(db, org_id)


@pytest.mark.asyncio
async def test_unit_board_endpoints_with_zero_facility_context(db):
    """After creating/selecting the first property in a zero-facility org, the
    Residents / Unit Board calls (wings, residents, summary, receive-meds) accept
    the explicit facility_id query param and never 403 on missing session facility."""
    org_id, admin_id = await _seed_empty_org(db)
    ctx = make_ctx(org_id, admin_id, "org_admin")  # facility_id=None in token
    try:
        async with asgi_client(db, ctx) as client:
            fac_res = await client.post(
                "/api/v1/census/properties",
                json={"name": "Board Facility", "property_type": "assisted_living",
                      "clinical_enabled": True},
            )
            assert fac_res.status_code == 201, fac_res.text
            fac_id = fac_res.json()["id"]

            wings = await client.get(f"/api/v1/census/wings?facility_id={fac_id}")
            assert wings.status_code == 200, wings.text
            assert wings.json() == []

            residents = await client.get(f"/api/v1/census/residents?facility_id={fac_id}")
            assert residents.status_code == 200, residents.text
            assert residents.json() == []

            summary = await client.get(f"/api/v1/census/summary?facility_id={fac_id}")
            assert summary.status_code == 200, summary.text
            sdata = summary.json()
            assert sdata["clinical_enabled"] is True
            assert sdata["total_units"] == 0

            queue = await client.get(f"/api/v1/emar/receive-meds?facility_id={fac_id}")
            assert queue.status_code == 200, queue.text
            assert queue.json() == []
    finally:
        await _cleanup_org(db, org_id)
