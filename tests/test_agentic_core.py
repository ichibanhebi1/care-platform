# tests/test_agentic_core.py
# Track 2.5 — Symphony Agentic Core (Migration 045) test coverage.
#
# Runs against the live symphony-dev-db, seeds its own org/facility/users,
# and cleans them up so seeded data never grows. All authorization is
# exercised through the service-layer Policy & Provenance Gateway, which is
# what every /api/v1/agentic route calls.

import os
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from backend.app.core.rbac import AuthContext, TokenPayload
from backend.app.services.agentic_core import (
    agent_kill_switch,
    compact_context,
    create_agent,
    create_grant,
    evaluate_and_promote_skill,
    get_run,
    grade_run_trace,
    list_agents,
    list_certifications,
    list_hypotheses,
    list_runs,
    list_traces,
    radar_scan,
    record_hypothesis_verdict,
    require_agent_action,
    resume_from_checkpoint,
    revoke_grant,
    route_system_tier,
    run_swarm,
    save_checkpoint,
    start_agent_run,
    update_agent,
    verify_checkpoint,
)

DEFAULT_DATABASE_URL = "postgresql+asyncpg://symphony:symphony_dev@postgres:5432/symphony"
DATABASE_URL = os.environ.get("TEST_DATABASE_URL", DEFAULT_DATABASE_URL)

engine = create_async_engine(DATABASE_URL)

ADMIN_ROLES = ("org_admin", "super_admin", "platform_super_admin")
CLINICAL_ROLES = ("rn", "director_nursing")


# ---------------------------------------------------------------------------
# Session / context helpers
# ---------------------------------------------------------------------------

async def set_session_gucs(
    db: AsyncSession,
    *,
    org_id: UUID,
    facility_id: UUID | None = None,
    user_id: UUID | None = None,
    role: str = "org_admin",
    session_id: UUID | None = None,
) -> None:
    """Mirror what get_current_context middleware sets, so RLS + audit triggers work."""
    pairs = [
        ("app.tenant_id", str(org_id)),
        ("app.org_id", str(org_id)),
        ("app.facility_id", str(facility_id) if facility_id else ""),
        ("app.actor_id", str(user_id) if user_id else ""),
        ("app.actor_role", role),
        ("app.session_id", str(session_id) if session_id else ""),
        ("app.source_channel", "api"),
        ("app.acting_agent_id", ""),
        ("app.delegating_user_id", ""),
        ("app.agent_trace_id", ""),
    ]
    sql = "SELECT " + ", ".join(
        f"set_config('{k}', '{v.replace(chr(39), chr(39) + chr(39))}', true)"
        for k, v in pairs
    )
    await db.execute(text(sql))


def make_ctx(
    org_id: UUID,
    facility_id: UUID | None = None,
    user_id: UUID | None = None,
    role: str = "org_admin",
) -> AuthContext:
    user_id = user_id or uuid4()
    token = TokenPayload(
        sub=str(user_id),
        session_id=str(uuid4()),
        org_id=str(org_id),
        facility_id=str(facility_id) if facility_id else None,
        role=role,
        permissions=["*"],
        source_channel="api",
        phi_allowed=True,
        iat=int(datetime.now(timezone.utc).timestamp()),
        exp=int((datetime.now(timezone.utc) + timedelta(hours=1)).timestamp()),
        type="access",
    )
    return AuthContext(
        token=token,
        user=SimpleNamespace(id=user_id, is_active=True),
        ufr=SimpleNamespace(role=role),
        db=None,
    )


# ---------------------------------------------------------------------------
# Fixture: scratch org / facility / users, torn down after each test
# ---------------------------------------------------------------------------

@pytest.fixture
async def db():
    test_engine = create_async_engine(DATABASE_URL)
    async with AsyncSession(test_engine) as session:
        yield session
        try:
            await session.rollback()
        except Exception:
            try:
                await session.execute(text("ROLLBACK"))
            except Exception:
                pass
    await test_engine.dispose()


class _Scratch:
    def __init__(self) -> None:
        self.orgs: set[UUID] = set()
        self.facilities: set[UUID] = set()
        self.users: set[UUID] = set()
        self.residents: set[UUID] = set()


@pytest.fixture
async def scratch(db: AsyncSession):
    s = _Scratch()
    yield s
    # Teardown: delete scratch data, org-scoped so RLS permits it.
    # Roll back any aborted transaction first (a failed SQL mid-test leaves
    # the session in a failed state that blocks every subsequent statement).
    try:
        await db.rollback()
    except Exception:
        try:
            await db.execute(text("ROLLBACK"))
        except Exception:
            pass
    for org_id in list(s.orgs):
        try:
            await set_session_gucs(db, org_id=org_id)
        except Exception:
            try:
                await db.execute(text("ROLLBACK"))
            except Exception:
                pass
        for table in (
            "core_ai.clinical_hypotheses",
            "core_ai.agent_trace_grades",
            "core_ai.agent_traces",
            "core_ai.workflow_checkpoints",
            "core_ai.context_compactions",
            "core_ai.agent_skill_certifications",
            "core_ai.agent_skills",
            "core_ai.agent_task_grants",
            "core_ai.agent_runs",
            "core_ai.agent_identities",
        ):
            try:
                await db.execute(
                    text(f"DELETE FROM {table} WHERE org_id = :o"),
                    {"o": org_id},
                )
            except Exception:
                try:
                    await db.execute(text("ROLLBACK"))
                except Exception:
                    pass
        for rid in list(s.residents):
            try:
                await db.execute(
                    text("DELETE FROM core_census.residents WHERE id = :r AND org_id = :o"),
                    {"r": rid, "o": org_id},
                )
            except Exception:
                try:
                    await db.execute(text("ROLLBACK"))
                except Exception:
                    pass
        for fid in list(s.facilities):
            try:
                await db.execute(
                    text("DELETE FROM core_org.facilities WHERE id = :f AND org_id = :o"),
                    {"f": fid, "o": org_id},
                )
            except Exception:
                try:
                    await db.execute(text("ROLLBACK"))
                except Exception:
                    pass
        try:
            await db.execute(
                text(
                    "DELETE FROM core_auth.user_facility_roles "
                    "WHERE user_id IN (SELECT id FROM core_auth.users WHERE org_id = :o)"
                ),
                {"o": org_id},
            )
        except Exception:
            try:
                await db.execute(text("ROLLBACK"))
            except Exception:
                pass
        for uid in list(s.users):
            try:
                await db.execute(
                    text("DELETE FROM core_auth.users WHERE id = :u AND org_id = :o"),
                    {"u": uid, "o": org_id},
                )
            except Exception:
                try:
                    await db.execute(text("ROLLBACK"))
                except Exception:
                    pass
        try:
            await db.execute(
                text("DELETE FROM core_org.organizations WHERE id = :o"), {"o": org_id}
            )
        except Exception:
            try:
                await db.execute(text("ROLLBACK"))
            except Exception:
                pass
    try:
        await db.commit()
    except Exception:
        try:
            await db.execute(text("ROLLBACK"))
        except Exception:
            pass


async def seed_org(scratch: _Scratch, db: AsyncSession, name: str = "Agent Test Org") -> UUID:
    org_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_org.organizations (id, name, org_type, is_corporation, created_at, updated_at) "
            "VALUES (:id, :name, 'senior_living', FALSE, now(), now())"
        ),
        {"id": org_id, "name": name},
    )
    scratch.orgs.add(org_id)
    return org_id


async def seed_facility(scratch, db, org_id: UUID, fac_code: str | None = None) -> UUID:
    fac_id = uuid4()
    code = fac_code or f"FAC-T{uuid4().hex[:6]}"
    await db.execute(
        text(
            "INSERT INTO core_org.facilities (id, org_id, fac_code, name, clinical_enabled, created_at, updated_at) "
            "VALUES (:id, :org, :code, 'Agent Test Facility', TRUE, now(), now())"
        ),
        {"id": fac_id, "org": org_id, "code": code},
    )
    scratch.facilities.add(fac_id)
    return fac_id


async def seed_user(scratch, db, org_id: UUID, email: str | None = None, role: str = "org_admin") -> UUID:
    user_id = uuid4()
    email = f"agent+{uuid4().hex[:8]}@test.org"
    await db.execute(
        text(
            "INSERT INTO core_auth.users (id, org_id, email, password_hash, full_name, is_active, is_platform_staff, created_at, updated_at) "
            "VALUES (:id, :org, :email, '$2a$10$dummy', :name, TRUE, FALSE, now(), now())"
        ),
        {"id": user_id, "org": org_id, "email": email, "name": "Test User"},
    )
    scratch.users.add(user_id)
    return user_id


async def seed_resident(scratch, db, org_id: UUID, facility_id: UUID, mrn: str | None = None) -> UUID:
    resident_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_census.residents (id, org_id, facility_id, mrn, first_name, last_name, "
            "date_of_birth, status, created_at, updated_at) VALUES "
            "(:id, :org, :fac, :mrn, 'Radar', 'Resident', '1950-01-01', 'active', now(), now())"
        ),
        {"id": resident_id, "org": org_id, "fac": facility_id, "mrn": mrn or f"MRN-{uuid4().hex[:6]}"},
    )
    scratch.residents.add(resident_id)
    return resident_id


async def seed_administration(
    db: AsyncSession, org_id: UUID, facility_id: UUID, resident_id: UUID,
    administered_at: datetime, status: str = "given", prn_reason: str | None = None,
    created_by: UUID | None = None,
) -> UUID:
    admin_id = uuid4()
    order_id = uuid4()
    by_user_id = created_by or uuid4()
    await db.execute(
        text(
            "INSERT INTO core_emar.medication_orders ("
            "id, org_id, facility_id, resident_id, order_source, medication_name, "
            "strength, dosage, route, frequency, order_type, created_by, required_vital_ids, timing_mode, created_at, updated_at"
            ") VALUES "
            "(:oid, :org, :fac, :rid, 'manual_entry', 'Test Med', '10 mg', '1 tab', 'PO', 'QD', 'scheduled', :buid, '{}', 'standard', now(), now())"
        ),
        {"oid": order_id, "org": org_id, "fac": facility_id, "rid": resident_id, "buid": by_user_id},
    )
    await db.execute(
        text(
            "INSERT INTO core_emar.med_administrations ("
            "id, org_id, facility_id, resident_id, order_id, scheduled_time, administered_at, "
            "status, dose_given, prn_reason, administered_by, administered_by_name, created_at"
            ") VALUES "
            "(:id, :org, :fac, :rid, :oid, :st, :at, :status, '1 tab', :prn, :uid, 'Test RN', now())"
        ),
        {
            "id": admin_id, "org": org_id, "fac": facility_id, "rid": resident_id,
            "oid": order_id, "st": administered_at, "at": administered_at,
            "status": status, "prn": prn_reason, "uid": by_user_id,
        },
    )
    return admin_id


async def seed_vital(
    db: AsyncSession, org_id: UUID, facility_id: UUID, resident_id: UUID,
    recorded_at: datetime, value_numeric: float,
) -> UUID:
    vital_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_emar.vital_readings ("
            "id, org_id, facility_id, resident_id, vital_definition_id, value_numeric, unit, "
            "recorded_at, recorded_by, created_at"
            ") VALUES (:id, :org, :fac, :rid, :vdef, :val, 'mmHg', :at, :uid, now())"
        ),
        {
            "id": vital_id, "org": org_id, "fac": facility_id, "rid": resident_id,
            "vdef": uuid4(), "val": value_numeric, "at": recorded_at, "uid": uuid4(),
        },
    )
    return vital_id


async def ensure_builtin_agents(db: AsyncSession, org_id: UUID) -> dict[str, UUID]:
    """Insert the Migration 045 seed agents for a scratch org (idempotent)."""
    now = datetime.now(timezone.utc)
    agents = {
        "radar-surveillance": uuid4(),
        "med-safety-order": uuid4(),
        "acuity-loc": uuid4(),
        "chart-pairing": uuid4(),
    }
    rows = [
        (agents["radar-surveillance"], org_id, None, "radar-surveillance", "Resident Radar Surveillance Agent",
         "radar_surveillance", None,
         '["vitals.read", "residents.read", "mar.read", "incidents.read", "clinical_hypotheses.write"]',
         '["sign_mar", "administer_med", "finalize_narcotic_count", "delete_audit"]', 0),
        (agents["med-safety-order"], org_id, None, "med-safety-order", "Medication Safety Order Agent",
         "med_safety_order", None,
         '["medications.read", "orders.read", "mar.read", "stage_order_draft"]',
         '["sign_mar", "administer_med", "finalize_narcotic_count", "delete_audit"]', 1),
        (agents["acuity-loc"], org_id, None, "acuity-loc", "Acuity & Location Agent",
         "acuity_loc", None,
         '["residents.read", "vitals.read", "assessments.read", "stage_acuity_draft"]',
         '["sign_mar", "administer_med", "finalize_narcotic_count", "delete_audit"]', 1),
        (agents["chart-pairing"], org_id, None, "chart-pairing", "Chart Pairing Agent",
         "chart_pairing", None,
         '["residents.read", "charts.read", "stage_chart_draft"]',
         '["sign_mar", "administer_med", "finalize_narcotic_count", "delete_audit"]', 1),
    ]
    for row in rows:
        await db.execute(
            text(
                "INSERT INTO core_ai.agent_identities ("
                "id, org_id, facility_id, agent_key, display_name, role_domain, owner_user_id, "
                "allowed_tools, hard_denied_actions, certification_tier, is_active, created_at, updated_at"
                ") VALUES (:id, :org, :fac, :key, :name, :domain, NULL, :tools, :denied, :tier, TRUE, now(), now()) "
                "ON CONFLICT (org_id, agent_key) DO NOTHING"
            ),
            {
                "id": row[0], "org": org_id, "fac": row[2], "key": row[3], "name": row[4],
                "domain": row[5], "tools": row[7], "denied": row[8], "tier": row[9],
            },
        )
    await db.commit()
    return agents


async def seed_grant(
    db: AsyncSession, org_id: UUID, facility_id: UUID, agent_identity_id: UUID,
    delegating_user_id: UUID, *, ttl_minutes: int = 60, allowed_actions=None,
) -> UUID:
    grant_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_ai.agent_task_grants ("
            "id, org_id, facility_id, agent_identity_id, delegating_user_id, task_scope, "
            "allowed_actions, denied_actions, expires_at, created_at"
            ") VALUES (:id, :org, :fac, :aid, :duid, 'test_scope', :allowed, '[]', :exp, now())"
        ),
        {
            "id": grant_id, "org": org_id, "fac": facility_id, "aid": agent_identity_id,
            "duid": delegating_user_id,
            "allowed": f"[{', '.join(f'\"{a}\"' for a in (allowed_actions or []))}]" or "[]",
            "exp": datetime.now(timezone.utc) + timedelta(minutes=ttl_minutes),
        },
    )
    await db.commit()
    return grant_id


async def seed_facility_role(
    db: AsyncSession, *, user_id: UUID, facility_id: UUID, role: str, granted_by: UUID
) -> None:
    await db.execute(
        text(
            "INSERT INTO core_auth.user_facility_roles ("
            "id, user_id, facility_id, role, granted_by, is_active, granted_at, created_at, updated_at"
            ") VALUES (:id, :uid, :fac, :role, :by, TRUE, now(), now(), now())"
        ),
        {"id": uuid4(), "uid": user_id, "fac": facility_id, "role": role, "by": granted_by},
    )
    await db.commit()


# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_agentic_routes_registered():
    from backend.app.main import app

    paths = set()

    def _collect(routes):
        for r in routes:
            if getattr(r, "path", None):
                paths.add(r.path)
            nested = getattr(r, "routes", None) or getattr(
                getattr(r, "original_router", None), "routes", None
            )
            if nested:
                _collect(nested)

    _collect(app.routes)
    expected = {
        "/api/v1/agentic/runs",
        "/api/v1/agentic/runs/{run_id}",
        "/api/v1/agentic/runs/{run_id}/traces",
        "/api/v1/agentic/runs/{run_id}/compact",
        "/api/v1/agentic/runs/{run_id}/resume",
        "/api/v1/agentic/runs/{run_id}/grade",
        "/api/v1/agentic/agents",
        "/api/v1/agentic/agents/{agent_id}",
        "/api/v1/agentic/agents/{agent_id}/kill-switch",
        "/api/v1/agentic/grants",
        "/api/v1/agentic/grants/{grant_id}/revoke",
        "/api/v1/agentic/skills/{skill_id}/evaluate-and-promote",
        "/api/v1/agentic/residents/{resident_id}/radar-scan",
        "/api/v1/agentic/residents/{resident_id}/hypotheses",
        "/api/v1/agentic/hypotheses/{hypothesis_id}/verdict",
        "/api/v1/agentic/certifications",
    }
    missing = expected - paths
    assert not missing, f"Missing routes: {sorted(missing)}"


@pytest.mark.asyncio
async def test_require_agent_action_happy_path(db, scratch):
    org_id = await seed_org(scratch, db)
    facility_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id, "rn@agent.test")
    await set_session_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id, role="rn")
    agents = await ensure_builtin_agents(db, org_id)
    await seed_grant(db, org_id, facility_id, agents["radar-surveillance"], user_id,
                     allowed_actions=["clinical_hypotheses.write", "vitals.read", "residents.read", "mar.read"])

    ctx = make_ctx(org_id, facility_id, user_id, "rn")
    agent = await require_agent_action(ctx, db, agent_key="radar-surveillance", action="clinical_hypotheses.write")
    assert agent["agent_key"] == "radar-surveillance"
    assert agent["is_active"] is True
    res = await db.execute(text("SELECT current_setting('app.acting_agent_id', TRUE) AS a, "
                                "current_setting('app.delegating_user_id', TRUE) AS d, "
                                "current_setting('app.agent_trace_id', TRUE) AS t"))
    row = res.mappings().first()
    assert row["a"] == str(agent["id"])
    assert row["d"] == str(user_id)


@pytest.mark.asyncio
async def test_kill_switch_blocks_execution_immediately(db, scratch):
    org_id = await seed_org(scratch, db)
    facility_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id, "admin@agent.test")
    await set_session_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id, role="org_admin")
    agents = await ensure_builtin_agents(db, org_id)
    await seed_grant(db, org_id, facility_id, agents["radar-surveillance"], user_id,
                     allowed_actions=["clinical_hypotheses.write"])

    ctx = make_ctx(org_id, facility_id, user_id, "org_admin")
    await require_agent_action(ctx, db, agent_key="radar-surveillance", action="clinical_hypotheses.write")

    await agent_kill_switch(ctx, db, agent_id=agents["radar-surveillance"], reason="Test kill-switch")

    ctx2 = make_ctx(org_id, facility_id, user_id, "org_admin")
    with pytest.raises(HTTPException) as exc:
        await require_agent_action(ctx2, db, agent_key="radar-surveillance", action="clinical_hypotheses.write")
    assert exc.value.status_code == 403

    # Dead agent stays dead for a different action too.
    with pytest.raises(HTTPException) as exc:
        await require_agent_action(ctx2, db, agent_key="radar-surveillance", action="vitals.read")
    assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_expired_or_revoked_grant_rejected(db, scratch):
    org_id = await seed_org(scratch, db)
    facility_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id, "rn2@agent.test")
    await set_session_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id, role="rn")
    agents = await ensure_builtin_agents(db, org_id)

    ctx = make_ctx(org_id, facility_id, user_id, "rn")

    # Expired grant.
    grant_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_ai.agent_task_grants (id, org_id, facility_id, agent_identity_id, delegating_user_id, "
            "task_scope, allowed_actions, denied_actions, expires_at, created_at) "
            "VALUES (:id, :org, :fac, :aid, :duid, 's', '[]', '[]', :exp, now())"
        ),
        {"id": grant_id, "org": org_id, "fac": facility_id, "aid": agents["radar-surveillance"],
         "duid": user_id, "exp": datetime.now(timezone.utc) - timedelta(minutes=5)},
    )
    await db.commit()
    with pytest.raises(HTTPException) as exc:
        await require_agent_action(ctx, db, agent_key="radar-surveillance", action="vitals.read")
    assert exc.value.status_code == 403

    # Revoked grant.
    grant_id2 = await seed_grant(db, org_id, facility_id, agents["med-safety-order"], user_id,
                                 allowed_actions=["stage_order_draft"], ttl_minutes=60)
    await db.execute(
        text("UPDATE core_ai.agent_task_grants SET revoked_at = now() WHERE id = :g"),
        {"g": grant_id2},
    )
    await db.commit()
    with pytest.raises(HTTPException) as exc:
        await require_agent_action(ctx, db, agent_key="med-safety-order", action="stage_order_draft")
    assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_hard_denied_actions_always_rejected(db, scratch):
    org_id = await seed_org(scratch, db)
    facility_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id, "rn3@agent.test")
    await set_session_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id, role="rn")
    agents = await ensure_builtin_agents(db, org_id)

    ctx = make_ctx(org_id, facility_id, user_id, "rn")
    # A grant that *requests* sign_mar / administer_med must still be denied.
    await seed_grant(db, org_id, facility_id, agents["med-safety-order"], user_id,
                     allowed_actions=["sign_mar", "administer_med", "medications.read"])
    await seed_grant(db, org_id, facility_id, agents["radar-surveillance"], user_id,
                     allowed_actions=["vitals.read", "residents.read", "mar.read"])

    for action in ("sign_mar", "administer_med"):
        with pytest.raises(HTTPException) as exc:
            await require_agent_action(ctx, db, agent_key="med-safety-order", action=action)
        assert exc.value.status_code == 403, f"{action} should be hard-denied"
        assert "hard-denied" in exc.value.detail.lower()

    # Other hard-denied actions are rejected (via allowed_actions/tier checks), too.
    for action in ("finalize_narcotic_count", "delete_audit"):
        with pytest.raises(HTTPException) as exc:
            await require_agent_action(ctx, db, agent_key="med-safety-order", action=action)
        assert exc.value.status_code == 403

    # Tier check: med-safety-order is Tier 1; auto_route requires Tier 2.
    with pytest.raises(HTTPException) as exc:
        await require_agent_action(ctx, db, agent_key="med-safety-order", action="auto_route")
    assert exc.value.status_code == 403

    # Read action OK for Tier 0 radar.
    await require_agent_action(ctx, db, agent_key="radar-surveillance", action="vitals.read")


@pytest.mark.asyncio
async def test_cross_org_isolation(db, scratch):
    org_a = await seed_org(scratch, db, "Org A")
    org_b = await seed_org(scratch, db, "Org B")
    fac_a = await seed_facility(scratch, db, org_a, "FAC-A")
    fac_b = await seed_facility(scratch, db, org_b, "FAC-B")
    user_a = await seed_user(scratch, db, org_a, "a@agent.test")
    user_b = await seed_user(scratch, db, org_b, "b@agent.test")

    await set_session_gucs(db, org_id=org_a, facility_id=fac_a, user_id=user_a, role="org_admin")
    agents_a = await ensure_builtin_agents(db, org_a)
    agents_b = await ensure_builtin_agents(db, org_b)

    ctx_a = make_ctx(org_a, fac_a, user_a, "org_admin")
    agents = await list_agents(db, org_a)
    assert {a["agent_key"] for a in agents} == {"radar-surveillance", "med-safety-order", "acuity-loc", "chart-pairing"}

    # Org A can act on its own radar agent.
    await seed_grant(db, org_a, fac_a, agents_a["radar-surveillance"], user_a, allowed_actions=["vitals.read"])
    await require_agent_action(ctx_a, db, agent_key="radar-surveillance", action="vitals.read")

    # Org A cannot act on an agent key that only exists in Org B.
    agents_b_custom = await create_agent(
        make_ctx(org_b, fac_b, user_b, "org_admin"), db,
        agent_key="crm-move-in-agent", display_name="CRM Move-In Agent",
        role_domain="crm_move_in", facility_id=fac_b,
        allowed_tools=["residents.read"], certification_tier=0,
    )
    await db.commit()
    with pytest.raises(HTTPException) as exc:
        await require_agent_action(ctx_a, db, agent_key="crm-move-in-agent", action="residents.read")
    assert exc.value.status_code == 403

    # Org B can act on its own agent; Org A cannot see Org B's runs.
    await set_session_gucs(db, org_id=org_b, facility_id=fac_b, user_id=user_b, role="org_admin")
    ctx_b = make_ctx(org_b, fac_b, user_b, "org_admin")
    await seed_grant(db, org_b, fac_b, agents_b_custom["id"], user_b,
                     allowed_actions=["residents.read"])
    await require_agent_action(ctx_b, db, agent_key="crm-move-in-agent", action="residents.read")

    await set_session_gucs(db, org_id=org_a, facility_id=fac_a, user_id=user_a, role="org_admin")
    runs_a = await list_runs(db, org_a)
    assert all(r["org_id"] == org_a for r in runs_a)


@pytest.mark.asyncio
async def test_complexity_router_routes_and_falls_back(db, scratch):
    org_id = await seed_org(scratch, db)
    await set_session_gucs(db, org_id=org_id)
    ctx = make_ctx(org_id)

    # No org_ai_settings row: resolve to local defaults, threshold 0.65.
    tier = await route_system_tier(ctx, db, complexity_score=0.2, clinical_severity="low")
    assert tier["tier"] == "deterministic"
    assert tier["fallback"] is False

    # Low-moderate -> System 1.
    tier = await route_system_tier(ctx, db, complexity_score=0.4, clinical_severity="low")
    assert tier["tier"] == "system1"

    # High complexity -> System 2, but unconfigured -> graceful fallback to System 1/primary.
    tier = await route_system_tier(ctx, db, complexity_score=0.9, clinical_severity="critical")
    assert tier["tier"] == "system1"
    assert tier["fallback"] is True

    # Configure dual-tier slots; threshold respected.
    await db.execute(
        text(
            "INSERT INTO core_settings.org_ai_settings (org_id, provider, model, system1_provider, system1_model, "
            "system2_provider, system2_model, routing_escalation_threshold, created_at, updated_at) "
            "VALUES (:org, 'local', '', 'local', 'nemotron-mini', 'nvidia-nim', 'nemotron-mega', 0.30, now(), now())"
        ),
        {"org": org_id},
    )
    await db.commit()
    tier = await route_system_tier(ctx, db, complexity_score=0.5, clinical_severity="low")
    assert tier["tier"] == "system2"
    assert tier["provider"] == "nvidia-nim"
    assert tier["model"] == "nemotron-mega"
    assert tier["fallback"] is False
    assert tier["threshold"] == 0.30

    # Below threshold -> System 1 configured slot.
    tier = await route_system_tier(ctx, db, complexity_score=0.2, clinical_severity="low")
    assert tier["tier"] == "system1"
    assert tier["provider"] == "local"
    assert tier["model"] == "nemotron-mini"

    # Computed score path: ambiguity + severity.
    tier = await route_system_tier(ctx, db, signal_ambiguity=1.0, clinical_severity="critical")
    assert tier["tier"] == "system2"
    assert abs(tier["complexity_score"] - 1.0) < 1e-9


@pytest.mark.asyncio
async def test_run_swarm_checkpoint_resume_and_compact(db, scratch):
    org_id = await seed_org(scratch, db)
    facility_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id, "rn@agent.test")
    await set_session_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id, role="rn")
    agents = await ensure_builtin_agents(db, org_id)
    # auto_route requires Tier 2: create a custom Tier 2 orchestration agent.
    orchestrator = await create_agent(
        make_ctx(org_id, facility_id, user_id, "rn"), db,
        agent_key="e2e-orchestrator", display_name="E2E Orchestrator",
        role_domain="custom", facility_id=facility_id,
        allowed_tools=["auto_route"], certification_tier=2,
    )
    await db.commit()
    await seed_grant(db, org_id, facility_id, orchestrator["id"], user_id,
                     allowed_actions=["auto_route"])

    ctx = make_ctx(org_id, facility_id, user_id, "rn")
    result = await run_swarm(
        ctx, db,
        workflow_type="order_review",
        agent_keys=["e2e-orchestrator"],
        facility_id=facility_id,
        input_summary={"resident_id": str(uuid4())},
    )
    await db.commit()

    assert result["run"]["status"] == "completed"
    assert len(result["traces"]) == 1
    assert len(result["checkpoints"]) == 1
    run_id = result["run"]["id"]

    # Checkpoint integrity + resume.
    ck = result["checkpoints"][-1]
    verified = await verify_checkpoint(db, ck["id"])
    assert verified["checksum_verified"] is True

    resumed = await resume_from_checkpoint(db, run_id)
    assert str(resumed["run_id"]) == str(run_id)
    assert resumed["checksum_verified"] is True
    assert "agents_executed" in resumed["state_snapshot"]

    # Context compaction.
    comp = await compact_context(
        ctx, db,
        run_id=run_id,
        from_step_index=1,
        to_step_index=2,
        compacted_summary="Two agents reviewed the order; no conflicts.",
        original_token_estimate=1200,
        compacted_token_estimate=180,
    )
    assert comp["original_token_estimate"] == 1200
    assert comp["compacted_token_estimate"] == 180

    # Get run reflects completion.
    run = await get_run(db, org_id, run_id)
    assert run["status"] == "completed"


@pytest.mark.asyncio
async def test_grade_and_promote_skill_thresholds(db, scratch):
    org_id = await seed_org(scratch, db)
    facility_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id, "rn@agent.test")
    await set_session_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id, role="rn")
    agents = await ensure_builtin_agents(db, org_id)
    ctx = make_ctx(org_id, facility_id, user_id, "rn")

    # Skill awaiting promotion.
    skill_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_ai.agent_skills (id, org_id, agent_key, skill_key, version, status, "
            "instructions_payload, eval_baseline_score, eval_candidate_score, created_by_user_id, created_at) "
            "VALUES (:id, :org, 'radar-surveillance', 'prn_spike_detection', 1, 'eval_passed', '{}', 0.70, 0.85, :uid, now())"
        ),
        {"id": skill_id, "org": org_id, "uid": user_id},
    )
    await db.commit()

    # 5 graded runs for radar-surveillance in this org, all passing.
    run_ids = []
    for i in range(5):
        run = await start_agent_run_stub(db, org_id, facility_id, agents["radar-surveillance"], user_id)
        run_ids.append(run["id"])
        await grade_run_trace(
            ctx, db,
            run_id=run["id"],
            trace_id=None,
            grader_type="clinician_staging",
            grader_user_id=user_id,
            outcome="approved_as_is",
            score=1.0,
            feedback_note="Good radar signal",
        )
    await db.commit()

    promotion = await evaluate_and_promote_skill(ctx, db, skill_id=skill_id)
    assert promotion["promoted"] is True
    assert promotion["certified_tier"] == 1
    assert promotion["graded_runs_count"] == 5
    assert promotion["pass_rate"] == 1.0
    assert promotion["regression_blocked"] is False

    # Re-running is idempotent-ish: tier already 1 -> next promotion attempts tier 2 only after more runs.
    promotion2 = await evaluate_and_promote_skill(ctx, db, skill_id=skill_id)
    assert promotion2["certified_tier"] == 2  # second clean pass

    # Regression guard: candidate below baseline blocks promotion and rolls back.
    await db.execute(
        text("UPDATE core_ai.agent_skills SET eval_candidate_score = 0.50, status = 'eval_passed' WHERE id = :id"),
        {"id": skill_id},
    )
    await db.commit()
    with pytest.raises(HTTPException) as exc:
        await evaluate_and_promote_skill(ctx, db, skill_id=skill_id)
    assert exc.value.status_code == 409
    assert "baseline" in exc.value.detail.lower()

    res = await db.execute(
        text("SELECT status FROM core_ai.agent_skills WHERE id = :id"), {"id": skill_id}
    )
    assert res.mappings().first()["status"] == "rolled_back"


@pytest.mark.asyncio
async def test_radar_scan_filters_noise_and_persists_cited_hypotheses(db, scratch):
    org_id = await seed_org(scratch, db)
    facility_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id, "rn@agent.test")
    await set_session_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id, role="rn")
    agents = await ensure_builtin_agents(db, org_id)
    resident_id = await seed_resident(scratch, db, org_id, facility_id)
    ctx = make_ctx(org_id, facility_id, user_id, "rn")
    await seed_grant(db, org_id, facility_id, agents["radar-surveillance"], user_id,
                     allowed_actions=["clinical_hypotheses.write", "vitals.read", "residents.read", "mar.read", "incidents.read"])

    # Seed telemetry: 4 PRN administrations on one day -> prn_spike signal (threshold > 2/day).
    base = datetime(2026, 12, 1, 9, 0, tzinfo=timezone.utc)
    admin_ids = []
    for i in range(4):
        admin_ids.append(await seed_administration(
            db, org_id, facility_id, resident_id,
            base + timedelta(hours=i), status="given", prn_reason="breakthrough pain",
            created_by=user_id,
        ))
    await db.commit()
    # Re-stamp tenant GUCs (reset by the commit above) before the scan, which
    # reads forced-RLS telemetry tables.
    await set_session_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id, role="rn")
    result = await radar_scan(ctx, db, resident_id=resident_id)
    await db.commit()

    assert result["signals_observed"] >= 1
    assert result["hypotheses_created"] >= 1
    for h in result["hypotheses"]:
        assert h["loop_stage"] == "analyzed"
        assert h["clinician_verdict"] == "pending"
        assert h["evidence_refs"] and all(isinstance(e, str) for e in h["evidence_refs"])
        assert h["confidence_score"] is not None

    hypotheses = await list_hypotheses(db, org_id, resident_id=resident_id)
    assert len(hypotheses) >= 1
    hyp_id = hypotheses[0]["id"]

    # Nurse verdict closes the Trace -> Grade loop.
    verdict = await record_hypothesis_verdict(ctx, db, hypothesis_id=hyp_id, verdict="confirmed",
                                              verdict_note="Real PRN pattern")
    await db.commit()
    assert verdict["clinician_verdict"] == "confirmed"

    updated = await list_hypotheses(db, org_id, resident_id=resident_id)
    assert any(h["id"] == hyp_id and h["clinician_verdict"] == "confirmed" for h in updated)

    # A grade row was written for the radar run.
    res = await db.execute(
        text(
            "SELECT count(*) FROM core_ai.agent_trace_grades g "
            "JOIN core_ai.clinical_hypotheses h ON h.run_id = g.run_id "
            "WHERE h.id = :hid AND g.org_id = :org"
        ),
        {"hid": hyp_id, "org": org_id},
    )
    assert res.mappings().first()["count"] >= 1


@pytest.mark.asyncio
async def test_dual_provenance_lands_in_ledger_without_breaking_normal_writes(db, scratch):
    org_id = await seed_org(scratch, db)
    facility_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id, "rn@agent.test")
    agent_id = (await ensure_builtin_agents(db, org_id))["radar-surveillance"]
    trace_id = uuid4()

    # Agentic write with dual-provenance GUCs stamped.
    await set_session_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id, role="rn")
    await db.execute(
        text(
            "SELECT set_config('app.acting_agent_id', :a, true), "
            "set_config('app.delegating_user_id', :d, true), "
            "set_config('app.agent_trace_id', :t, true)"
        ),
        {"a": str(agent_id), "d": str(user_id), "t": str(trace_id)},
    )
    run_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_ai.agent_runs (id, org_id, facility_id, agent_identity_id, delegating_user_id, "
            "workflow_type, routing_tier, status, input_summary, created_at) "
            "VALUES (:id, :org, :fac, :aid, :duid, 'provenance_test', 'system1', 'running', '{}', now())"
        ),
        {"id": run_id, "org": org_id, "fac": facility_id, "aid": agent_id, "duid": user_id},
    )
    await db.commit()

    res = await db.execute(
        text(
            "SELECT acting_agent_id, delegating_user_id, agent_trace_id, table_name, record_id, operation "
            "FROM core_audit.ledger WHERE table_name = 'agent_runs' AND record_id = :rid"
        ),
        {"rid": run_id},
    )
    row = res.mappings().first()
    assert row is not None
    assert row["acting_agent_id"] == agent_id
    assert row["delegating_user_id"] == user_id
    assert row["agent_trace_id"] == trace_id

    # Standard non-agent write (no provenance GUCs) still works and lands NULL provenance.
    await set_session_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id, role="rn")
    note_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_ai.agent_runs (id, org_id, facility_id, agent_identity_id, delegating_user_id, "
            "workflow_type, routing_tier, status, input_summary, created_at) "
            "VALUES (:id, :org, :fac, :aid, :duid, 'plain_write', 'deterministic', 'completed', '{}', now())"
        ),
        {"id": note_id, "org": org_id, "fac": facility_id, "aid": agent_id, "duid": user_id},
    )
    await db.commit()
    res = await db.execute(
        text(
            "SELECT acting_agent_id, delegating_user_id, agent_trace_id FROM core_audit.ledger "
            "WHERE table_name = 'agent_runs' AND record_id = :rid"
        ),
        {"rid": note_id},
    )
    row = res.mappings().first()
    assert row is not None
    assert row["acting_agent_id"] is None
    assert row["delegating_user_id"] is None
    assert row["agent_trace_id"] is None


@pytest.mark.asyncio
async def test_agent_crud_grant_revoke(db, scratch):
    org_id = await seed_org(scratch, db)
    facility_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id, "admin@agent.test")
    await set_session_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id, role="org_admin")
    ctx = make_ctx(org_id, facility_id, user_id, "org_admin")

    agent = await create_agent(
        ctx, db,
        agent_key="test-sentinel",
        display_name="Sentinel Agent",
        role_domain="custom",
        facility_id=facility_id,
        allowed_tools=["vitals.read"],
        certification_tier=0,
    )
    assert agent["agent_key"] == "test-sentinel"
    assert set(agent["hard_denied_actions"]) >= {"sign_mar", "administer_med", "finalize_narcotic_count", "delete_audit"}

    updated = await update_agent(ctx, db, agent_id=agent["id"], patch={"certification_tier": 1, "is_active": True})
    assert updated["certification_tier"] == 1

    all_agents = await list_agents(db, org_id)
    assert any(a["agent_key"] == "test-sentinel" for a in all_agents)

    # Grant lifecycle.
    grant = await create_grant(
        ctx, db,
        agent_identity_id=agent["id"], facility_id=facility_id, delegating_user_id=user_id,
        task_scope="sentinel_watch", allowed_actions=["vitals.read"], denied_actions=[],
        expires_at=datetime.now(timezone.utc) + timedelta(hours=1), max_tier_allowed=1,
    )
    assert grant["id"] is not None
    assert "sign_mar" not in grant["allowed_actions"]

    revoked = await revoke_grant(ctx, db, grant_id=grant["id"])
    assert revoked["revoked_at"] is not None

    certs = await list_certifications(db, org_id)
    assert isinstance(certs, list)


async def start_agent_run_stub(db, org_id, facility_id, agent_identity_id, user_id):
    # Minimal run row used to hang grades off.
    run_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_ai.agent_runs (id, org_id, facility_id, agent_identity_id, delegating_user_id, "
            "workflow_type, routing_tier, status, input_summary, created_at) "
            "VALUES (:id, :org, :fac, :aid, :duid, 'grade_test', 'system1', 'running', '{}', now())"
        ),
        {"id": run_id, "org": org_id, "fac": facility_id, "aid": agent_identity_id, "duid": user_id},
    )
    await db.commit()
    res = await db.execute(text("SELECT * FROM core_ai.agent_runs WHERE id = :id"), {"id": run_id})
    return dict(res.mappings().first())


# ---------------------------------------------------------------------------
# Cross-facility caller scoping at the Policy & Provenance Gateway
# ---------------------------------------------------------------------------


async def _latest_gateway_denial(db: AsyncSession, org_id: UUID) -> dict:
    res = await db.execute(
        text(
            "SELECT event_type, table_name, new_values FROM core_audit.ledger "
            "WHERE org_id = :o AND table_name = 'agent_policy_gateway' "
            "ORDER BY id DESC LIMIT 1"
        ),
        {"o": org_id},
    )
    row = res.mappings().first()
    assert row is not None, "expected an agent_policy_gateway denial ledger row"
    nv = row["new_values"]
    if not isinstance(nv, dict):
        import json

        nv = json.loads(nv)
    return {"event_type": row["event_type"], "table_name": row["table_name"], **nv}


@pytest.mark.asyncio
async def test_gateway_blocks_cross_facility_caller_without_assignment(db, scratch):
    """A facility-scoped RN cannot use a grant in another facility of the same
    org by passing an arbitrary facility_id: the gateway must 403, record the
    denial in the audit ledger, and never stamp agent provenance."""
    org_id = await seed_org(scratch, db, "Cross-Facility Deny Org")
    fac_a = await seed_facility(scratch, db, org_id)
    fac_b = await seed_facility(scratch, db, org_id)
    admin_id = await seed_user(scratch, db, org_id, role="org_admin")
    rn_id = await seed_user(scratch, db, org_id)
    # RN is assigned to facility A only.
    await seed_facility_role(db, user_id=rn_id, facility_id=fac_a, role="rn", granted_by=admin_id)
    agents = await ensure_builtin_agents(db, org_id)
    await seed_grant(
        db, org_id, fac_b, agents["radar-surveillance"], rn_id,
        allowed_actions=["vitals.read", "residents.read"],
    )
    await set_session_gucs(db, org_id=org_id, facility_id=fac_a, user_id=rn_id, role="rn")
    ctx = make_ctx(org_id, fac_a, rn_id, "rn")

    with pytest.raises(HTTPException) as exc:
        await require_agent_action(
            ctx, db, agent_key="radar-surveillance", action="vitals.read", facility_id=fac_b
        )
    assert exc.value.status_code == 403
    assert "not assigned to facility" in (exc.value.detail or "").lower()
    await db.commit()

    denial = await _latest_gateway_denial(db, org_id)
    assert denial["event_type"] == "agent_policy_denied"
    assert denial["reason"] == "facility_scope_mismatch"
    assert denial["action"] == "vitals.read"
    assert denial["agent_key"] == "radar-surveillance"
    assert str(denial["facility_id"]) == str(fac_b)

    # Provenance GUCs must not be stamped for a denied call.
    prow = (
        await db.execute(
            text("SELECT current_setting('app.acting_agent_id', TRUE) AS a")
        )
    ).mappings().first()
    assert (prow["a"] or "") == ""


@pytest.mark.asyncio
async def test_gateway_allows_org_admin_and_assigned_role_across_facilities(db, scratch):
    """Org-wide admins may act in any facility of their org, and a clinician
    with an active assignment at the target facility may too (no over-blocking)."""
    org_id = await seed_org(scratch, db, "Cross-Facility Allow Org")
    fac_a = await seed_facility(scratch, db, org_id)
    fac_b = await seed_facility(scratch, db, org_id)
    admin_id = await seed_user(scratch, db, org_id, role="org_admin")
    rn_id = await seed_user(scratch, db, org_id)
    await seed_facility_role(db, user_id=rn_id, facility_id=fac_a, role="rn", granted_by=admin_id)
    await seed_facility_role(db, user_id=rn_id, facility_id=fac_b, role="rn", granted_by=admin_id)
    agents = await ensure_builtin_agents(db, org_id)
    await seed_grant(
        db, org_id, fac_b, agents["radar-surveillance"], rn_id,
        allowed_actions=["vitals.read"],
    )

    # Org admin whose session facility is A can act at B.
    await set_session_gucs(db, org_id=org_id, facility_id=fac_a, user_id=admin_id, role="org_admin")
    agent = await require_agent_action(
        make_ctx(org_id, fac_a, admin_id, "org_admin"), db,
        agent_key="radar-surveillance", action="vitals.read", facility_id=fac_b,
    )
    assert agent["agent_key"] == "radar-surveillance"

    # RN with an active assignment at B (even though session facility is A) can act at B.
    await set_session_gucs(db, org_id=org_id, facility_id=fac_a, user_id=rn_id, role="rn")
    agent = await require_agent_action(
        make_ctx(org_id, fac_a, rn_id, "rn"), db,
        agent_key="radar-surveillance", action="vitals.read", facility_id=fac_b,
    )
    assert agent["agent_key"] == "radar-surveillance"


@pytest.mark.asyncio
async def test_gateway_no_valid_grant_denial_is_audited(db, scratch):
    """Missing/expired grants are denied AND leave a reason-tagged audit row."""
    org_id = await seed_org(scratch, db, "No Grant Ledger Org")
    fac_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id, role="org_admin")
    await ensure_builtin_agents(db, org_id)
    await set_session_gucs(db, org_id=org_id, facility_id=fac_id, user_id=user_id, role="org_admin")
    ctx = make_ctx(org_id, fac_id, user_id, "org_admin")

    with pytest.raises(HTTPException) as exc:
        await require_agent_action(
            ctx, db, agent_key="radar-surveillance", action="vitals.read", facility_id=fac_id
        )
    assert exc.value.status_code == 403
    assert "no valid" in (exc.value.detail or "").lower()
    await db.commit()

    denial = await _latest_gateway_denial(db, org_id)
    assert denial["reason"] == "no_valid_grant"
    assert denial["action"] == "vitals.read"
