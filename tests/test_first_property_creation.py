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
