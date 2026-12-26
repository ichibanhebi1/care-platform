# tests/test_org_facility_isolation.py
# P0 Tenant Isolation regression: Corporate & State Setup (and every other
# org-scoped facility list) must never surface another organization's facility.
#
# Root cause of the walkthrough bug: the Admin & Security -> Corporate & State
# Setup tab rendered the static demo portfolio (INITIAL_COMMUNITIES, which
# contains "Willowbrook Community") even in a live tenant session, while the
# backend endpoints were already org-scoped. These tests pin the API contract
# the frontend now relies on: an org-scoped session only ever lists its own
# facilities and gets 403 when asking for another org's facilities.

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


def make_ctx(
    org_id: UUID, user_id: UUID, role: str = "org_admin", facility_id: UUID | None = None
) -> AuthContext:
    now = datetime.now(timezone.utc)
    token = TokenPayload(
        sub=str(user_id),
        session_id=str(uuid4()),
        org_id=str(org_id),
        facility_id=str(facility_id) if facility_id else None,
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
            email=f"isolation+{user_id.hex[:6]}@tenant.test",
            full_name="Isolation Admin",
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


async def _seed_tenant(db: AsyncSession, label: str):
    """Create a scratch org + org_admin user + one active facility."""
    org_id = uuid4()
    user_id = uuid4()
    fac_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_org.organizations (id, name, org_type, is_corporation, "
            "created_at, updated_at) VALUES (:id, :name, 'senior_living', TRUE, now(), now())"
        ),
        {"id": org_id, "name": f"{label} Org {uuid4().hex[:6]}"},
    )
    await db.execute(
        text(
            "INSERT INTO core_auth.users (id, org_id, email, password_hash, full_name, "
            "is_active, is_platform_staff, created_at, updated_at) VALUES "
            "(:id, :org, :email, '$2a$10$dummy', :name, TRUE, FALSE, now(), now())"
        ),
        {
            "id": user_id,
            "org": org_id,
            "email": f"iso+{uuid4().hex[:8]}@tenant.test",
            "name": f"{label} Admin",
        },
    )
    await db.execute(
        text(
            "INSERT INTO core_org.facilities (id, org_id, name, city, state, property_type, "
            "clinical_enabled) VALUES (:fid, :org, :name, 'Boise', 'ID', 'assisted_living', TRUE)"
        ),
        {"fid": fac_id, "org": org_id, "name": f"{label} Campus {uuid4().hex[:6]}"},
    )
    await db.commit()
    return org_id, user_id, fac_id


async def _cleanup_tenants(db: AsyncSession, org_ids):
    await db.rollback()
    for org_id in org_ids:
        for sql in (
            "DELETE FROM core_census.beds WHERE facility_id IN "
            "(SELECT id FROM core_org.facilities WHERE org_id = :o)",
            "DELETE FROM core_census.wings WHERE facility_id IN "
            "(SELECT id FROM core_org.facilities WHERE org_id = :o)",
            "DELETE FROM core_org.facilities WHERE org_id = :o",
            "DELETE FROM core_auth.users WHERE org_id = :o",
            "DELETE FROM core_org.organizations WHERE id = :o",
        ):
            await db.execute(text(sql), {"o": org_id})
    await db.commit()


@pytest.mark.asyncio
async def test_org_a_admin_cannot_see_org_b_facilities(db):
    """Org A's org_admin only sees Org A's facilities on every facility endpoint
    used by Corporate & State Setup, and gets 403 for Org B's CORP ID."""
    org_a, user_a, fac_a = await _seed_tenant(db, "Alpha")
    org_b, user_b, fac_b = await _seed_tenant(db, "Bravo")
    try:
        # --- Org A session ---
        async with asgi_client(db, make_ctx(org_a, user_a)) as client:
            props = await client.get("/api/v1/census/properties")
            assert props.status_code == 200, props.text
            prop_ids = {p["id"] for p in props.json()}
            assert str(fac_a) in prop_ids
            assert str(fac_b) not in prop_ids, "Org A leaked Org B facility via /census/properties"

            own = await client.get(f"/api/v1/orgs/{org_a}/facilities")
            assert own.status_code == 200, own.text
            own_ids = {f["id"] for f in own.json()}
            assert own_ids == {str(fac_a)}

            cross = await client.get(f"/api/v1/orgs/{org_b}/facilities")
            assert cross.status_code == 403, f"expected 403 for Org B facilities, got {cross.status_code}"
            assert str(fac_b) not in cross.text

        # --- Org B session (symmetric) ---
        async with asgi_client(db, make_ctx(org_b, user_b)) as client:
            props = await client.get("/api/v1/census/properties")
            assert props.status_code == 200, props.text
            prop_ids = {p["id"] for p in props.json()}
            assert str(fac_b) in prop_ids
            assert str(fac_a) not in prop_ids, "Org B leaked Org A facility via /census/properties"

            own = await client.get(f"/api/v1/orgs/{org_b}/facilities")
            assert own.status_code == 200, own.text
            assert {f["id"] for f in own.json()} == {str(fac_b)}

            cross = await client.get(f"/api/v1/orgs/{org_a}/facilities")
            assert cross.status_code == 403, f"expected 403 for Org A facilities, got {cross.status_code}"
            assert str(fac_a) not in cross.text
    finally:
        await _cleanup_tenants(db, [org_a, org_b])


@pytest.mark.asyncio
async def test_new_property_is_listed_immediately_and_stays_org_scoped(db):
    """POST /census/properties 201 -> the very next GET lists the new property for
    the creating org (what the frontend refresh relies on) and never for another org."""
    org_a, user_a, fac_a = await _seed_tenant(db, "Creator")
    org_b, user_b, fac_b = await _seed_tenant(db, "Other")
    try:
        async with asgi_client(db, make_ctx(org_a, user_a)) as client:
            created = await client.post(
                "/api/v1/census/properties",
                json={
                    "name": f"New Wing {uuid4().hex[:6]}",
                    "property_type": "assisted_living",
                    "clinical_enabled": True,
                    "city": "Boise",
                    "state": "ID",
                },
            )
            assert created.status_code == 201, created.text
            new_id = created.json()["id"]

            listed = await client.get("/api/v1/census/properties")
            assert listed.status_code == 200, listed.text
            listed_ids = {p["id"] for p in listed.json()}
            assert new_id in listed_ids, "newly created property missing from immediate GET"
            assert {str(fac_a), new_id} == listed_ids

            org_facs = await client.get(f"/api/v1/orgs/{org_a}/facilities")
            assert org_facs.status_code == 200, org_facs.text
            assert new_id in {f["id"] for f in org_facs.json()}

        # Org B must not see the property Org A just created.
        async with asgi_client(db, make_ctx(org_b, user_b)) as client:
            listed_b = await client.get("/api/v1/census/properties")
            assert listed_b.status_code == 200, listed_b.text
            assert new_id not in {p["id"] for p in listed_b.json()}

            cross = await client.get(f"/api/v1/orgs/{org_a}/facilities")
            assert cross.status_code == 403
            assert new_id not in cross.text
    finally:
        await _cleanup_tenants(db, [org_a, org_b])


@pytest.mark.asyncio
async def test_wings_beds_creation_is_facility_scoped(db):
    """Wing/bed creation enforces org + facility access and rejects cross-facility wing links."""
    org_a, user_a, fac_a = await _seed_tenant(db, "WingScope")
    org_b, user_b, fac_b = await _seed_tenant(db, "WingScopeOther")
    fac_a2 = uuid4()
    try:
        await db.execute(
            text(
                "INSERT INTO core_org.facilities (id, org_id, name, city, state, property_type, "
                "clinical_enabled) VALUES (:fid, :org, :name, 'Boise', 'ID', 'assisted_living', TRUE)"
            ),
            {"fid": fac_a2, "org": org_a, "name": f"Unassigned Campus {uuid4().hex[:6]}"},
        )
        await db.execute(
            text(
                "INSERT INTO core_auth.user_facility_roles (user_id, facility_id, role, granted_by) "
                "VALUES (:u, :f, 'facility_admin', :g)"
            ),
            {"u": user_a, "f": fac_a, "g": user_b},
        )
        await db.commit()

        async with asgi_client(db, make_ctx(org_a, user_a, role="org_admin", facility_id=fac_a)) as client:
            wing = await client.post(
                "/api/v1/census/wings",
                json={"facility_id": str(fac_a), "name": "Maple Wing", "floor_label": "Floor 2"},
            )
            assert wing.status_code == 201, wing.text
            wing_id = wing.json()["id"]

            bed = await client.post(
                "/api/v1/census/beds",
                json={
                    "facility_id": str(fac_a),
                    "wing_id": wing_id,
                    "room_number": "201",
                    "bed_label": "A",
                    "unit_type": "private",
                },
            )
            assert bed.status_code == 201, bed.text

            cross = await client.post(
                "/api/v1/census/wings",
                json={"facility_id": str(fac_b), "name": "Cross Org Wing"},
            )
            assert cross.status_code == 404, cross.text

        async with asgi_client(
            db, make_ctx(org_a, user_a, role="facility_admin", facility_id=fac_a)
        ) as client:
            own = await client.post(
                "/api/v1/census/wings",
                json={"facility_id": str(fac_a), "name": "Cedar Wing", "floor_label": "Floor 1"},
            )
            assert own.status_code == 201, own.text

            denied = await client.post(
                "/api/v1/census/wings",
                json={"facility_id": str(fac_a2), "name": "Denied Wing"},
            )
            assert denied.status_code == 403, denied.text

        async with asgi_client(db, make_ctx(org_b, user_b, role="org_admin", facility_id=fac_b)) as client:
            wing_b = await client.post(
                "/api/v1/census/wings",
                json={"facility_id": str(fac_b), "name": "Other Wing"},
            )
            assert wing_b.status_code == 201, wing_b.text
            wing_b_id = wing_b.json()["id"]

        async with asgi_client(db, make_ctx(org_a, user_a, role="org_admin", facility_id=fac_a)) as client:
            bad_bed = await client.post(
                "/api/v1/census/beds",
                json={
                    "facility_id": str(fac_a),
                    "wing_id": wing_b_id,
                    "room_number": "999",
                },
            )
            assert bad_bed.status_code == 400, bad_bed.text
    finally:
        await _cleanup_tenants(db, [org_a, org_b])
