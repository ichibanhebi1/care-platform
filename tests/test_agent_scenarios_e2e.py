# tests/test_agent_scenarios_e2e.py
# Symphony (care-platform) — Scenario-driven agent verification suite (e2e)
#
# Covers the four registered Symphony agents (med-safety-order,
# radar-surveillance, acuity-loc, chart-pairing) with SYNTHETIC residents only
# (SYNTH-* / Synthia Testsmythe — no real PHI):
#
#   1. End-to-end clinical gates:
#        - Migration 051 manual second-person review (distinct reviewer required
#          when the facility opts in; pharmacy-sent orders always require
#          clinical review).
#        - Migration 053 controlled-substance witness policy (waste always
#          witnessed; routine admin gated by require_witness_controlled_admin;
#          SoD self-witness + bad PIN rejected; audit stamps witness).
#        - Required pre-pass vitals + vitals hold-rule enforcement, including
#          explicit hold / clinical override paths.
#   2. Cross-agent workflows:
#        - radar-surveillance hypothesis -> acuity-loc reassessment staging with
#          Radar evidence references and staged-only writes.
#        - chart-pairing intake diffs: optimistic-concurrency conflicts, human-
#          owned fields never overwritten, accept/edit/reject review, commit to
#          staging_queue only (dual provenance), discard_pending handling.
#        - Zero cross-tenant / cross-facility leakage across MCP + pairing paths.
#   3. Audit & session resilience:
#        - core_audit.ledger SHA-256 chain integrity across denied, staged and
#          handoff events, plus hash-sensitivity check.
#        - No orphaned state across auth lock / unlock / logout boundaries.
#   4. Opt-in live smoke test (@pytest.mark.live_llm): skipped by default in
#      offline pytest; set RUN_LIVE_LLM=1 and a configured OpenRouter / NVIDIA
#      NIM / provider key to validate real structured JSON output.
#
# Offline tests are deterministic and never call external LLM HTTP endpoints.
# Runs against live symphony-dev-db inside symphony-dev-api and cleans up all
# scratch orgs/facilities/users/residents it creates.

import json
import os
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import HTTPException
from httpx import ASGITransport
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from backend.app.config import settings
from backend.app.core.rbac import AuthContext, TokenPayload, get_current_context
from backend.app.core.security import hash_password
from backend.app.db.session import get_db
from backend.app.main import app

DEFAULT_DATABASE_URL = "postgresql+asyncpg://symphony:***@postgres:5432/symphony"
DATABASE_URL = (
    os.environ.get("TEST_DATABASE_URL")
    or os.environ.get("DATABASE_URL")
    or DEFAULT_DATABASE_URL
)

MCP_RESOURCE_URL = settings.MCP_RESOURCE_URL
MCP_PROTOCOL_VERSION = "2026-07-28"

AGENT_KEYS = [
    "med-safety-order",
    "radar-surveillance",
    "acuity-loc",
    "chart-pairing",
]
HARD_DENIED_ACTIONS = [
    "sign_mar",
    "administer_med",
    "finalize_narcotic_count",
    "delete_audit",
]
ALL_SCOPES = [
    "symphony:pulse:read",
    "symphony:radar:read",
    "symphony:chart:read",
    "symphony:draft:stage",
]

# Synthetic resident fixture — never real PHI.
SYNTH_FIRST = "Synthia"
SYNTH_LAST = "Testsmythe"
SYNTH_DOB = "1950-04-12"

WITNESS_PIN = "246810"
SHIFT_PIN = "135790"


# ---------------------------------------------------------------------------
# Fixtures / scratch DB lifecycle
# ---------------------------------------------------------------------------


@pytest.fixture
async def db():
    engine = create_async_engine(DATABASE_URL)
    async with AsyncSession(engine, expire_on_commit=False) as session:
        yield session
        try:
            await session.rollback()
        except Exception:
            try:
                await session.execute(text("ROLLBACK"))
            except Exception:
                pass
    await engine.dispose()


class _Scratch:
    def __init__(self) -> None:
        self.orgs: set[UUID] = set()
        self.facilities: set[UUID] = set()
        self.users: set[UUID] = set()
        self.residents: set[UUID] = set()


async def _set_session_gucs(
    db: AsyncSession,
    *,
    org_id: UUID,
    facility_id: UUID | None = None,
    user_id: UUID | None = None,
    role: str = "org_admin",
    session_id: UUID | None = None,
) -> None:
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


@pytest.fixture
async def scratch(db: AsyncSession):
    s = _Scratch()
    yield s
    try:
        await db.rollback()
    except Exception:
        try:
            await db.execute(text("ROLLBACK"))
        except Exception:
            pass

    cleanup_sql = (
        "DELETE FROM core_auth.active_shift_sessions WHERE org_id = :o",
        "DELETE FROM core_emar.med_administrations WHERE org_id = :o",
        "DELETE FROM core_emar.vital_readings WHERE org_id = :o",
        "DELETE FROM core_emar.medication_order_parts WHERE org_id = :o",
        "DELETE FROM core_emar.medication_orders WHERE org_id = :o",
        "DELETE FROM core_emar.inbound_pharmacy_orders WHERE org_id = :o",
        "DELETE FROM core_emar.pharmacy_resident_links WHERE org_id = :o",
        "DELETE FROM core_ai.staging_queue WHERE source_org_id = :o",
        "DELETE FROM core_ai.pairing_events WHERE org_id = :o",
        "DELETE FROM core_ai.pairing_sessions WHERE org_id = :o",
        "DELETE FROM core_ai.clinical_hypotheses WHERE org_id = :o",
        "DELETE FROM core_ai.agent_trace_grades WHERE org_id = :o",
        "DELETE FROM core_ai.agent_traces WHERE org_id = :o",
        "DELETE FROM core_ai.workflow_checkpoints WHERE org_id = :o",
        "DELETE FROM core_ai.context_compactions WHERE org_id = :o",
        "DELETE FROM core_ai.agent_skill_certifications WHERE org_id = :o",
        "DELETE FROM core_ai.agent_skills WHERE org_id = :o",
        "DELETE FROM core_ai.agent_task_grants WHERE org_id = :o",
        "DELETE FROM core_ai.agent_runs WHERE org_id = :o",
        "DELETE FROM core_ai.agent_identities WHERE org_id = :o",
        "DELETE FROM core_ai.mcp_tool_invocations WHERE org_id = :o",
        "DELETE FROM core_ai.mcp_access_tokens WHERE org_id = :o",
        "DELETE FROM core_ai.mcp_client_registrations WHERE org_id = :o",
        "DELETE FROM core_ai.phi_shield_events WHERE org_id = :o",
        "DELETE FROM core_ai.usage_ledger WHERE org_id = :o",
        "DELETE FROM core_settings.org_ai_settings WHERE org_id = :o",
        "DELETE FROM core_auth.user_facility_roles "
        "WHERE user_id IN (SELECT id FROM core_auth.users WHERE org_id = :o)",
        "DELETE FROM core_census.residents WHERE org_id = :o",
        "DELETE FROM core_org.facilities WHERE org_id = :o",
        "DELETE FROM core_auth.users WHERE org_id = :o",
        "DELETE FROM core_org.organizations WHERE id = :o",
    )
    for org_id in list(s.orgs):
        try:
            await _set_session_gucs(db, org_id=org_id)
        except Exception:
            try:
                await db.rollback()
            except Exception:
                pass
        for sql in cleanup_sql:
            try:
                await db.execute(text(sql), {"o": org_id})
                await db.commit()
            except Exception:
                try:
                    await db.rollback()
                except Exception:
                    pass


# ---------------------------------------------------------------------------
# Seed helpers
# ---------------------------------------------------------------------------


async def seed_org(scratch: _Scratch, db: AsyncSession, name: str = "Scenario Org") -> UUID:
    org_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_org.organizations (id, name, org_type, is_corporation, created_at, updated_at) "
            "VALUES (:id, :name, 'senior_living', FALSE, now(), now())"
        ),
        {"id": org_id, "name": f"{name} {uuid4().hex[:6]}"},
    )
    scratch.orgs.add(org_id)
    await db.commit()
    return org_id


async def seed_facility(
    scratch: _Scratch,
    db: AsyncSession,
    org_id: UUID,
    *,
    name: str = "Scenario Facility",
    require_second_person: bool = False,
    require_witness: bool = False,
) -> UUID:
    fac_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_org.facilities ("
            "id, org_id, fac_code, name, clinical_enabled, "
            "require_second_person_review_manual_orders, require_witness_controlled_admin, "
            "created_at, updated_at"
            ") VALUES (:id, :org, :code, :name, TRUE, :second, :witness, now(), now())"
        ),
        {
            "id": fac_id,
            "org": org_id,
            "code": f"FAC-SC-{uuid4().hex[:6]}",
            "name": name,
            "second": require_second_person,
            "witness": require_witness,
        },
    )
    scratch.facilities.add(fac_id)
    await db.commit()
    return fac_id


async def seed_facility_witness_policy(
    db: AsyncSession,
    org_id: UUID,
    facility_id: UUID,
    policy: str,
) -> None:
    await db.execute(
        text(
            "INSERT INTO core_emar.clinical_pass_policies "
            "(org_id, facility_id, controlled_admin_witness_policy) "
            "VALUES (:org, :fac, :policy)"
        ),
        {"org": org_id, "fac": facility_id, "policy": policy},
    )
    await db.commit()


async def seed_user(
    scratch: _Scratch,
    db: AsyncSession,
    org_id: UUID,
    *,
    role: str = "org_admin",
    full_name: str = "Scenario User",
    pin: str | None = None,
) -> UUID:
    user_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_auth.users ("
            "id, org_id, email, password_hash, pin_hash, full_name, is_active, "
            "is_platform_staff, created_at, updated_at"
            ") VALUES (:id, :org, :email, '$2a$10$dummy', :pin_hash, :name, TRUE, FALSE, now(), now())"
        ),
        {
            "id": user_id,
            "org": org_id,
            "email": f"sc+{uuid4().hex[:10]}@test.org",
            "pin_hash": hash_password(pin) if pin else None,
            "name": full_name,
        },
    )
    scratch.users.add(user_id)
    await db.commit()
    return user_id


async def seed_facility_role(
    db: AsyncSession,
    *,
    user_id: UUID,
    facility_id: UUID,
    role: str,
    granted_by: UUID,
) -> None:
    await db.execute(
        text(
            "INSERT INTO core_auth.user_facility_roles ("
            "id, user_id, facility_id, role, granted_by, is_active, granted_at, created_at, updated_at"
            ") VALUES (:id, :uid, :fac, :role, :by, TRUE, now(), now(), now())"
        ),
        {
            "id": uuid4(),
            "uid": user_id,
            "fac": facility_id,
            "role": role,
            "by": granted_by,
        },
    )
    await db.commit()


async def seed_resident(
    scratch: _Scratch,
    db: AsyncSession,
    org_id: UUID,
    facility_id: UUID,
    *,
    first_name: str = SYNTH_FIRST,
    last_name: str = SYNTH_LAST,
    mrn: str | None = None,
) -> UUID:
    resident_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_census.residents (id, org_id, facility_id, mrn, first_name, last_name, "
            "date_of_birth, status, created_at, updated_at) VALUES "
            "(:id, :org, :fac, :mrn, :first, :last, :dob, 'active', now(), now())"
        ),
        {
            "id": resident_id,
            "org": org_id,
            "fac": facility_id,
            "mrn": mrn or f"SYNTH-{uuid4().hex[:6].upper()}",
            "first": first_name,
            "last": last_name,
            "dob": date.fromisoformat(SYNTH_DOB),
        },
    )
    scratch.residents.add(resident_id)
    await db.commit()
    return resident_id


async def seed_order(
    scratch: _Scratch,
    db: AsyncSession,
    org_id: UUID,
    facility_id: UUID,
    resident_id: UUID,
    *,
    created_by: UUID,
    reviewed_by: UUID | None = None,
    order_source: str = "manual_entry",
    medication_name: str = "Synthetic Acetaminophen",
    strength: str = "500 mg",
    dosage: str = "1 tablet",
    route: str = "PO",
    frequency: str = "QD",
    order_type: str = "scheduled",
    is_controlled: bool = False,
    dea_schedule: str | None = None,
    required_vital_ids: list[UUID] | None = None,
    vitals_hold_rule: dict | None = None,
    status: str = "active",
) -> UUID:
    order_id = uuid4()
    vids = [str(v) for v in (required_vital_ids or [])]
    await db.execute(
        text(
            "INSERT INTO core_emar.medication_orders ("
            "id, org_id, facility_id, resident_id, order_source, medication_name, strength, "
            "dosage, route, frequency, order_type, created_by, reviewed_by, reviewed_at, "
            "is_controlled, dea_schedule, required_vital_ids, vitals_hold_rule, status, "
            "created_at, updated_at"
            ") VALUES ("
            ":id, :org, :fac, :res, :src, :med, :strength, :dosage, :route, :freq, :otype, "
            ":created_by, CAST(:reviewed_by AS uuid), "
            "CASE WHEN CAST(:reviewed_by AS uuid) IS NULL THEN NULL ELSE now() END, "
            ":controlled, :sched, CAST(:vids AS uuid[]), CAST(:hold AS jsonb), :status, "
            "now(), now()"
            ")"
        ),
        {
            "id": order_id,
            "org": org_id,
            "fac": facility_id,
            "res": resident_id,
            "src": order_source,
            "med": medication_name,
            "strength": strength,
            "dosage": dosage,
            "route": route,
            "freq": frequency,
            "otype": order_type,
            "created_by": created_by,
            "reviewed_by": reviewed_by,
            "controlled": is_controlled,
            "sched": dea_schedule,
            "vids": vids,
            "hold": json.dumps(vitals_hold_rule) if vitals_hold_rule else None,
            "status": status,
        },
    )
    await db.commit()
    return order_id


async def seed_hypothesis(
    scratch: _Scratch,
    db: AsyncSession,
    org_id: UUID,
    facility_id: UUID,
    resident_id: UUID,
    *,
    title: str = "Synthetic acuity drift hypothesis",
    summary: str = "Synthetic vitals drift across 3 shifts pending nurse review.",
    evidence_refs: list[str] | None = None,
) -> UUID:
    hyp_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_ai.clinical_hypotheses ("
            "id, org_id, facility_id, resident_id, hypothesis_type, loop_stage, title, summary, "
            "confidence_score, severity, evidence_refs, recommended_action, clinician_verdict, "
            "created_at, updated_at"
            ") VALUES ("
            ":id, :org, :fac, :res, 'acuity_loc_drift', 'analyzed', :title, :summary, "
            "0.82, 'medium', CAST(:refs AS jsonb), 'Stage acuity/LOC reassessment for review', "
            "'pending', now(), now()"
            ")"
        ),
        {
            "id": hyp_id,
            "org": org_id,
            "fac": facility_id,
            "res": resident_id,
            "title": title,
            "summary": summary,
            "refs": json.dumps(evidence_refs or ["vitals:sbp_trend", "adl:transfer_assist"]),
        },
    )
    await db.commit()
    return hyp_id


async def get_vital_def_id(db: AsyncSession, code: str) -> UUID:
    res = await db.execute(
        text(
            "SELECT id FROM core_vitals.vital_definitions "
            "WHERE code = :c AND org_id IS NULL AND is_active = TRUE LIMIT 1"
        ),
        {"c": code},
    )
    row = res.mappings().first()
    assert row is not None, f"vital definition {code} must be seeded"
    return UUID(str(row["id"]))


async def ensure_builtin_agents(db: AsyncSession, org_id: UUID) -> dict[str, UUID]:
    agents = {key: uuid4() for key in AGENT_KEYS}
    rows = [
        (
            agents["radar-surveillance"],
            "radar-surveillance",
            "Resident Radar Surveillance Agent",
            "radar_surveillance",
            ["vitals.read", "residents.read", "mar.read", "incidents.read", "clinical_hypotheses.write"],
            0,
        ),
        (
            agents["med-safety-order"],
            "med-safety-order",
            "Medication Safety Order Agent",
            "med_safety_order",
            ["medications.read", "orders.read", "mar.read", "stage_order_draft"],
            1,
        ),
        (
            agents["acuity-loc"],
            "acuity-loc",
            "Acuity & Location Agent",
            "acuity_loc",
            ["residents.read", "vitals.read", "assessments.read", "stage_acuity_draft"],
            1,
        ),
        (
            agents["chart-pairing"],
            "chart-pairing",
            "Chart Pairing Agent",
            "chart_pairing",
            ["residents.read", "charts.read", "stage_chart_draft"],
            1,
        ),
    ]
    for agent_id, key, name, domain, tools, tier in rows:
        await db.execute(
            text(
                "INSERT INTO core_ai.agent_identities ("
                "id, org_id, facility_id, agent_key, display_name, role_domain, owner_user_id, "
                "allowed_tools, hard_denied_actions, certification_tier, is_active, created_at, updated_at"
                ") VALUES (:id, :org, NULL, :key, :name, :domain, NULL, :tools, :denied, :tier, TRUE, now(), now()) "
                "ON CONFLICT (org_id, agent_key) DO NOTHING"
            ),
            {
                "id": agent_id,
                "org": org_id,
                "key": key,
                "name": name,
                "domain": domain,
                "tools": json.dumps(tools),
                "denied": json.dumps(HARD_DENIED_ACTIONS),
                "tier": tier,
            },
        )
    await db.commit()
    return agents


async def seed_grant(
    db: AsyncSession,
    org_id: UUID,
    facility_id: UUID,
    agent_identity_id: UUID,
    delegating_user_id: UUID,
    *,
    allowed_actions: list[str],
    denied_actions: list[str] | None = None,
    ttl_minutes: int = 60,
) -> UUID:
    grant_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_ai.agent_task_grants ("
            "id, org_id, facility_id, agent_identity_id, delegating_user_id, task_scope, "
            "allowed_actions, denied_actions, expires_at, created_at"
            ") VALUES (:id, :org, :fac, :aid, :duid, 'scenario_e2e', :allowed, :denied, :exp, now())"
        ),
        {
            "id": grant_id,
            "org": org_id,
            "fac": facility_id,
            "aid": agent_identity_id,
            "duid": delegating_user_id,
            "allowed": json.dumps(allowed_actions),
            "denied": json.dumps(denied_actions or []),
            "exp": datetime.now(timezone.utc) + timedelta(minutes=ttl_minutes),
        },
    )
    await db.commit()
    return grant_id


async def mint_mcp_token(
    db: AsyncSession,
    org_id: UUID,
    facility_id: UUID | None,
    agent_identity_id: UUID,
    delegating_user_id: UUID,
    scopes: list[str] | None = None,
) -> tuple[str, UUID]:
    from backend.app.services.symphony_mcp import mint_access_token

    reg_id = uuid4()
    client_url = f"https://scenario-{uuid4().hex[:10]}.example.com/.well-known/client-metadata"
    await db.execute(
        text(
            "INSERT INTO core_ai.mcp_client_registrations ("
            "id, org_id, facility_id, client_id_url, client_name, metadata_json, "
            "bound_agent_identity_id, allowed_scopes, is_active, created_by_user_id, created_at, updated_at"
            ") VALUES (:id, :org, :fac, :url, 'Scenario Client', '{}'::jsonb, :aid, :scopes, TRUE, :by, now(), now())"
        ),
        {
            "id": reg_id,
            "org": org_id,
            "fac": facility_id,
            "url": client_url,
            "aid": agent_identity_id,
            "scopes": json.dumps(scopes or ALL_SCOPES),
            "by": delegating_user_id,
        },
    )
    await db.commit()
    result = await mint_access_token(
        db,
        org_id=org_id,
        facility_id=facility_id,
        client_registration_id=reg_id,
        agent_identity_id=agent_identity_id,
        delegating_user_id=delegating_user_id,
        task_grant_id=None,
        resource_indicator=MCP_RESOURCE_URL,
        scopes=scopes or ALL_SCOPES,
    )
    return result["access_token"], reg_id


def make_ctx(
    org_id: UUID,
    facility_id: UUID | None,
    user_id: UUID,
    role: str = "org_admin",
) -> AuthContext:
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


def mcp_rpc_body(tool_name: str, arguments: dict | None = None, rpc_id: int = 1) -> dict:
    return {
        "jsonrpc": "2.0",
        "id": rpc_id,
        "method": "tools/call",
        "params": {"name": tool_name, "arguments": arguments or {}},
    }


async def mcp_http_call(client: httpx.AsyncClient, token: str, message: dict) -> httpx.Response:
    return await client.post(
        "/mcp",
        headers={
            "Authorization": f"Bearer {token}",
            "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
        },
        json=message,
    )


def as_dict(value) -> dict:
    if value is None:
        return {}
    return value if isinstance(value, dict) else json.loads(value)


async def fetch_staging_rows(db: AsyncSession, org_id: UUID) -> list[dict]:
    res = await db.execute(
        text(
            "SELECT id, intent_type, source_channel, source_org_id, source_facility_id, "
            "payload, status, reviewed_by, created_at "
            "FROM core_ai.staging_queue WHERE source_org_id = :o ORDER BY created_at ASC"
        ),
        {"o": org_id},
    )
    return [dict(r) for r in res.mappings().all()]


async def count_rows(db: AsyncSession, table: str, org_id: UUID) -> int:
    res = await db.execute(
        text(f"SELECT count(*) AS n FROM {table} WHERE org_id = :o"), {"o": org_id}
    )
    return int(res.mappings().first()["n"])


# ---------------------------------------------------------------------------
# Audit ledger verification helpers
# ---------------------------------------------------------------------------


async def fetch_ledger_rows(
    db: AsyncSession,
    org_id: UUID,
    *,
    table_name: str | None = None,
    event_type: str | None = None,
) -> list[dict]:
    sql = (
        "SELECT id, event_id, event_type, actor_id, actor_role, session_id, org_id, "
        "facility_id, source_channel, table_name, record_id, operation, old_values, "
        "new_values, old_values::text AS old_values_text, new_values::text AS new_values_text, "
        "prev_hash, self_hash, reason_code, approver_id, created_at, "
        "acting_agent_id, delegating_user_id, agent_trace_id "
        "FROM core_audit.ledger WHERE org_id = :o"
    )
    params: dict = {"o": org_id}
    if table_name:
        sql += " AND table_name = :t"
        params["t"] = table_name
    if event_type:
        sql += " AND event_type = :e"
        params["e"] = event_type
    sql += " ORDER BY created_at ASC, id ASC"
    res = await db.execute(text(sql), params)
    return [dict(r) for r in res.mappings().all()]


async def compute_ledger_hash(
    db: AsyncSession,
    row: dict,
    *,
    old_txt: str | None = "__auto__",
    new_txt: str | None = "__auto__",
) -> bytes:
    if old_txt == "__auto__":
        if row.get("old_values_text") is not None:
            old_txt = row["old_values_text"]
        else:
            old_txt = json.dumps(row["old_values"]) if row["old_values"] is not None else None
    if new_txt == "__auto__":
        if row.get("new_values_text") is not None:
            new_txt = row["new_values_text"]
        else:
            new_txt = json.dumps(row["new_values"]) if row["new_values"] is not None else None
    res = await db.execute(
        text(
            "SELECT core_audit.fn_compute_ledger_hash("
            "CAST(:event_id AS uuid), :event_type, CAST(:actor_id AS uuid), :actor_role, "
            "CAST(:session_id AS uuid), CAST(:org_id AS uuid), CAST(:facility_id AS uuid), "
            ":source_channel, :table_name, CAST(:record_id AS uuid), :operation, "
            "CAST(:old_values AS jsonb), CAST(:new_values AS jsonb), :prev_hash, "
            ":reason_code, CAST(:approver_id AS uuid)) AS h"
        ),
        {
            "event_id": row["event_id"],
            "event_type": row["event_type"],
            "actor_id": row["actor_id"],
            "actor_role": row["actor_role"],
            "session_id": row["session_id"],
            "org_id": row["org_id"],
            "facility_id": row["facility_id"],
            "source_channel": row["source_channel"],
            "table_name": row["table_name"],
            "record_id": row["record_id"],
            "operation": row["operation"],
            "old_values": old_txt,
            "new_values": new_txt,
            "prev_hash": bytes(row["prev_hash"]) if row["prev_hash"] is not None else None,
            "reason_code": row["reason_code"],
            "approver_id": row["approver_id"],
        },
    )
    return bytes(res.scalar_one())


async def verify_ledger_chain_for_org(db: AsyncSession, org_id: UUID) -> list[dict]:
    """Recompute every entry's SHA-256 self_hash via the DB function and verify
    prev_hash linkage to the immediately preceding ledger row."""
    rows = await fetch_ledger_rows(db, org_id)
    assert rows, "expected at least one ledger entry for this org"

    for row in rows:
        stored = bytes(row["self_hash"])
        assert len(stored) == 32, "ledger self_hash must be a SHA-256 digest"
        expected = await compute_ledger_hash(db, row)
        assert stored == expected, (
            f"ledger self_hash mismatch at entry id={row['id']} event_type={row['event_type']}"
        )

        pred = await db.execute(
            text(
                "SELECT self_hash FROM core_audit.ledger "
                "WHERE (created_at, id) < (:ct, :id) "
                "ORDER BY created_at DESC, id DESC LIMIT 1"
            ),
            {"ct": row["created_at"], "id": row["id"]},
        )
        prev_expected = pred.scalar_one_or_none()
        if row["prev_hash"] is None:
            assert prev_expected is None
        else:
            assert bytes(row["prev_hash"]) == bytes(prev_expected), (
                f"ledger prev_hash chain break at entry id={row['id']}"
            )
    return rows


def admin_payload(order_id: UUID, **overrides) -> dict:
    body = {
        "medication_order_id": str(order_id),
        "dose_given": "500 mg",
        "status": "given",
        "administered_by_name": "Synthetic RN",
    }
    body.update(overrides)
    return body


# ===========================================================================
# Scenario 1 — End-to-end clinical gates
# ===========================================================================


@pytest.mark.asyncio
async def test_facility_clinical_policy_columns_default_false(db, scratch):
    """Migrations 051 and 053 add opt-in facility policy columns that default to
    FALSE so existing facilities keep prior behavior until they opt in."""
    org_id = await seed_org(scratch, db, "Policy Defaults Org")
    fac_id = await seed_facility(scratch, db, org_id)

    res = await db.execute(
        text(
            "SELECT require_second_person_review_manual_orders AS second, "
            "require_witness_controlled_admin AS witness "
            "FROM core_org.facilities WHERE id = :f"
        ),
        {"f": fac_id},
    )
    row = res.mappings().first()
    assert row["second"] is False
    assert row["witness"] is False


@pytest.mark.asyncio
async def test_manual_order_second_person_review_gate_end_to_end(db, scratch):
    """Migration 051: when a facility opts in, a manually entered order can only
    be administered after review by a clinician OTHER than the creator; self-
    review is rejected. Pharmacy-sent orders always need clinical review."""
    org_id = await seed_org(scratch, db, "Second Person Org")
    fac_flag_on = await seed_facility(
        scratch, db, org_id, name="Opted-in Facility", require_second_person=True
    )
    fac_default = await seed_facility(scratch, db, org_id, name="Default Facility")
    creator = await seed_user(scratch, db, org_id, full_name="Synthetic Creator RN")
    reviewer = await seed_user(scratch, db, org_id, full_name="Synthetic Reviewer RN")
    admin = await seed_user(scratch, db, org_id, role="org_admin", full_name="Synthetic Admin")
    for uid in (creator, reviewer):
        await seed_facility_role(
            db, user_id=uid, facility_id=fac_flag_on, role="rn", granted_by=admin
        )
        await seed_facility_role(
            db, user_id=uid, facility_id=fac_default, role="rn", granted_by=admin
        )
    resident = await seed_resident(scratch, db, org_id, fac_flag_on)
    resident_default = await seed_resident(scratch, db, org_id, fac_default)

    manual_order = await seed_order(
        scratch,
        db,
        org_id,
        fac_flag_on,
        resident,
        created_by=creator,
        reviewed_by=None,
        order_source="manual_entry",
    )

    ctx = make_ctx(org_id, fac_flag_on, creator, "rn")
    async with asgi_client(db, ctx) as client:
        # 1. Unreviewed manual order at an opted-in facility -> 403.
        r = await client.post("/api/v1/emar/administer", json=admin_payload(manual_order))
        assert r.status_code == 403, r.text
        assert "second-person review" in r.json()["detail"].lower()

        # 2. Self-review (reviewed_by == created_by) is still rejected.
        await db.execute(
            text(
                "UPDATE core_emar.medication_orders SET reviewed_by = :r, reviewed_at = now() "
                "WHERE id = :id"
            ),
            {"r": creator, "id": manual_order},
        )
        await db.commit()
        r = await client.post("/api/v1/emar/administer", json=admin_payload(manual_order))
        assert r.status_code == 403, r.text
        assert "different clinician" in r.json()["detail"].lower()

        # 3. Distinct second-person review unlocks administration.
        await db.execute(
            text("UPDATE core_emar.medication_orders SET reviewed_by = :r WHERE id = :id"),
            {"r": reviewer, "id": manual_order},
        )
        await db.commit()
        r = await client.post("/api/v1/emar/administer", json=admin_payload(manual_order))
        assert r.status_code == 200, r.text
        body = r.json()
        admin_id = UUID(body["administration_id"])
        assert body["audit_logged"] is True

        # No administration row existed before the gates passed.
        res = await db.execute(
            text(
                "SELECT status, administered_by FROM core_emar.med_administrations "
                "WHERE id = :id AND org_id = :o"
            ),
            {"id": admin_id, "o": org_id},
        )
        arow = res.mappings().first()
        assert arow is not None
        assert arow["status"] == "given"
        assert str(arow["administered_by"]) == str(creator)

        # 4. Pharmacy-sent orders require clinical review regardless of the flag.
        pharmacy_order = await seed_order(
            scratch,
            db,
            org_id,
            fac_flag_on,
            resident,
            created_by=creator,
            reviewed_by=None,
            order_source="pharmacy_hl7",
            medication_name="Synthetic Pharmacy Drug",
        )
        r = await client.post("/api/v1/emar/administer", json=admin_payload(pharmacy_order))
        assert r.status_code == 403, r.text
        assert "pharmacy-sent orders require clinical review" in r.json()["detail"].lower()
        await db.execute(
            text("UPDATE core_emar.medication_orders SET reviewed_by = :r WHERE id = :id"),
            {"r": reviewer, "id": pharmacy_order},
        )
        await db.commit()
        r = await client.post("/api/v1/emar/administer", json=admin_payload(pharmacy_order))
        assert r.status_code == 200, r.text

    # 5. Default (flag FALSE) facility: unreviewed manual orders remain allowed.
    default_order = await seed_order(
        scratch,
        db,
        org_id,
        fac_default,
        resident_default,
        created_by=creator,
        reviewed_by=None,
        order_source="manual_entry",
    )
    default_ctx = make_ctx(org_id, fac_default, creator, "rn")
    async with asgi_client(db, default_ctx) as client:
        r = await client.post("/api/v1/emar/administer", json=admin_payload(default_order))
        assert r.status_code == 200, r.text

    # Ledger: manual administration entry exists with matching administration id
    # and no witness approver.
    ledger_rows = await fetch_ledger_rows(
        db, org_id, table_name="core_emar.med_administrations", event_type="medication_administered"
    )
    assert any(
        as_dict(row["new_values"]).get("administration_id") == str(admin_id)
        for row in ledger_rows
    )
    await verify_ledger_chain_for_org(db, org_id)


@pytest.mark.asyncio
async def test_inline_inbound_approval_stamps_mandatory_clinical_review(db, scratch):
    """Approving a pharmacy-sent inbound order via link-and-accept (the inline
    Review & Approve drawer used by the resident Medications tab) must stamp
    reviewed_by/reviewed_at even when Lyric was not used, satisfying the
    mandatory clinical review gate for pharmacy_hl7 orders (migration 051)."""
    org_id = await seed_org(scratch, db, "Inline Review Org")
    fac_id = await seed_facility(
        scratch, db, org_id, name="Inline Review Facility", require_second_person=True
    )
    reviewer = await seed_user(scratch, db, org_id, full_name="Inline Approver RN")
    admin = await seed_user(scratch, db, org_id, role="org_admin", full_name="Synthetic Admin")
    await seed_facility_role(db, user_id=reviewer, facility_id=fac_id, role="rn", granted_by=admin)
    resident = await seed_resident(scratch, db, org_id, fac_id)

    inbound_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_emar.inbound_pharmacy_orders ("
            "id, org_id, facility_id, pharmacy_source, hl7_message_type, external_order_id, "
            "external_patient_id, patient_name_raw, resident_id, medication_name, strength, "
            "dosage, route, frequency, raw_sig, structured_schedules, is_controlled, status, created_at"
            ") VALUES ("
            ":id, :org, :fac, 'synthetic_pharmacy', 'RDE^O11', :ext_order, :ext_pat, "
            "'Synthia Testsmythe', :res, 'Synthetic Inbound Med', '10 mg', '1 tablet', 'PO', "
            "'QD', 'Take 1 tablet by mouth daily', CAST(:sched AS jsonb), FALSE, "
            "'pending_review', now()"
            ")"
        ),
        {
            "id": inbound_id,
            "org": org_id,
            "fac": fac_id,
            "ext_order": f"EXT-ORD-{uuid4().hex[:8]}",
            "ext_pat": f"EXT-PAT-{uuid4().hex[:8]}",
            "res": resident,
            "sched": json.dumps(["08:00"]),
        },
    )
    await db.commit()

    ctx = make_ctx(org_id, fac_id, reviewer, "rn")
    async with asgi_client(db, ctx) as client:
        r = await client.post(
            f"/api/v1/emar/receive-meds/{inbound_id}/link-and-accept",
            json={
                "resident_id": str(resident),
                "linked_by": str(reviewer),
                "schedules": ["08:00"],
                "lyric_assisted": False,
                "instructions": "Take 1 tablet by mouth daily",
            },
        )
        assert r.status_code == 201, r.text
        created = r.json()
        assert created["order_source"] == "pharmacy_hl7"
        assert str(created["reviewed_by"]) == str(reviewer), (
            "approving a pharmacy inbound order must record the reviewing clinician"
        )
        assert created["reviewed_at"] is not None

        # Mandatory pharmacy clinical-review gate is now satisfied for admin.
        r = await client.post("/api/v1/emar/administer", json=admin_payload(UUID(created["id"])))
        assert r.status_code == 200, r.text


@pytest.mark.asyncio
async def test_controlled_substance_witness_policy_and_waste_always_witnessed(db, scratch):
    """Migration 053: routine controlled administrations require a distinct
    witness only when the facility opts in; waste disposal ALWAYS requires a
    witness. Self-witness and bad PIN are rejected; valid co-sign is stamped."""
    org_id = await seed_org(scratch, db, "Controlled Witness Org")
    fac_default = await seed_facility(
        scratch, db, org_id, name="Witness Off Facility", require_witness=False
    )
    fac_strict = await seed_facility(
        scratch, db, org_id, name="Witness On Facility", require_witness=True
    )
    await seed_facility_witness_policy(db, org_id, fac_default, "none")
    await seed_facility_witness_policy(db, org_id, fac_strict, "all_controlled")
    clinician = await seed_user(scratch, db, org_id, full_name="Synthetic Clinician RN")
    witness = await seed_user(scratch, db, org_id, full_name="Synthetic Witness RN", pin=WITNESS_PIN)
    admin = await seed_user(scratch, db, org_id, role="org_admin", full_name="Synthetic Admin")
    await seed_facility_role(db, user_id=clinician, facility_id=fac_default, role="rn", granted_by=admin)
    await seed_facility_role(db, user_id=clinician, facility_id=fac_strict, role="rn", granted_by=admin)
    await seed_facility_role(db, user_id=witness, facility_id=fac_default, role="rn", granted_by=admin)
    await seed_facility_role(db, user_id=witness, facility_id=fac_strict, role="rn", granted_by=admin)

    resident_default = await seed_resident(scratch, db, org_id, fac_default)
    resident_strict = await seed_resident(scratch, db, org_id, fac_strict)

    order_default = await seed_order(
        scratch,
        db,
        org_id,
        fac_default,
        resident_default,
        created_by=clinician,
        reviewed_by=clinician,
        order_source="manual_entry",
        medication_name="Synthetic Oxycodone IR",
        is_controlled=True,
        dea_schedule="C-II",
    )
    order_strict = await seed_order(
        scratch,
        db,
        org_id,
        fac_strict,
        resident_strict,
        created_by=clinician,
        reviewed_by=clinician,
        order_source="manual_entry",
        medication_name="Synthetic Hydromorphone",
        is_controlled=True,
        dea_schedule="C-II",
    )

    ctx_default = make_ctx(org_id, fac_default, clinician, "rn")
    ctx_strict = make_ctx(org_id, fac_strict, clinician, "rn")

    async with asgi_client(db, ctx_default) as client:
        # Facility setting OFF -> routine controlled given without witness is OK.
        r = await client.post(
            "/api/v1/emar/administer",
            json=admin_payload(order_default, dose_given="5 mg"),
        )
        assert r.status_code == 200, r.text
        assert r.json()["witnessed_by"] is None

        # Facility setting OFF -> waste ALWAYS requires a witness.
        r = await client.post(
            "/api/v1/emar/administer",
            json=admin_payload(
                order_default,
                dose_given="0 mg",
                status="missed",
                waste_qty="1 tablet",
                waste_reason="Dropped on floor",
            ),
        )
        assert r.status_code == 400, r.text
        assert "waste disposal requires witness co-sign" in r.json()["detail"].lower()

        # Waste with witness but missing waste_reason -> 400.
        r = await client.post(
            "/api/v1/emar/administer",
            json=admin_payload(
                order_default,
                dose_given="0 mg",
                status="missed",
                waste_qty="1 tablet",
                witness_id=str(witness),
                witness_pin=WITNESS_PIN,
            ),
        )
        assert r.status_code == 400, r.text
        assert "waste reason is required" in r.json()["detail"].lower()

        # Waste with distinct witness + reason + valid PIN -> 200, stamped.
        r = await client.post(
            "/api/v1/emar/administer",
            json=admin_payload(
                order_default,
                dose_given="0 mg",
                status="missed",
                waste_qty="1 tablet",
                waste_reason="Dropped on floor",
                witness_id=str(witness),
                witness_pin=WITNESS_PIN,
                witness_name="Synthetic Witness RN",
            ),
        )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["witnessed_by"] == str(witness)
        assert body["waste_qty"] == "1 tablet"
        res = await db.execute(
            text(
                "SELECT witness_user_id, witnessed_at, waste_quantity, waste_reason "
                "FROM core_emar.med_administrations WHERE id = :id"
            ),
            {"id": UUID(body["administration_id"])},
        )
        arow = res.mappings().first()
        assert str(arow["witness_user_id"]) == str(witness)
        assert arow["witnessed_at"] is not None
        assert arow["waste_quantity"] == "1 tablet"
        assert arow["waste_reason"] == "Dropped on floor"

    async with asgi_client(db, ctx_strict) as client:
        # Facility setting ON -> routine given without witness -> 400.
        r = await client.post(
            "/api/v1/emar/administer",
            json=admin_payload(order_strict, dose_given="2 mg"),
        )
        assert r.status_code == 400, r.text
        assert "requires witness co-sign" in r.json()["detail"].lower()

        # Self-witness -> 403 Segregation of Duties.
        r = await client.post(
            "/api/v1/emar/administer",
            json=admin_payload(
                order_strict,
                dose_given="2 mg",
                witness_id=str(clinician),
                witness_pin=WITNESS_PIN,
            ),
        )
        assert r.status_code == 403, r.text
        assert "cannot witness their own" in r.json()["detail"].lower()

        # Bad witness PIN -> 401.
        r = await client.post(
            "/api/v1/emar/administer",
            json=admin_payload(
                order_strict,
                dose_given="2 mg",
                witness_id=str(witness),
                witness_pin="000000",
            ),
        )
        assert r.status_code == 401, r.text
        assert "invalid witness shift pin" in r.json()["detail"].lower()

        # Valid distinct witness + PIN -> 200, witness stamped + chainable audit.
        r = await client.post(
            "/api/v1/emar/administer",
            json=admin_payload(
                order_strict,
                dose_given="2 mg",
                witness_id=str(witness),
                witness_pin=WITNESS_PIN,
                witness_name="Synthetic Witness RN",
            ),
        )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["witnessed_by"] == str(witness)
        assert body["witness_name"] == "Synthetic Witness RN"
        admin_id = UUID(body["administration_id"])

        # Held status (not given/late) does not require a routine witness.
        r = await client.post(
            "/api/v1/emar/administer",
            json=admin_payload(order_strict, status="held", notes="Clinician hold"),
        )
        assert r.status_code == 200, r.text
        assert r.json()["was_held"] is True

    # Controlled ledger entry carries approver_id + witnessed_by provenance.
    ledger_c2 = await fetch_ledger_rows(
        db, org_id, table_name="core_emar.med_administrations", event_type="medication_administered_c2"
    )
    matched = [
        row for row in ledger_c2
        if as_dict(row["new_values"]).get("administration_id") == str(admin_id)
    ]
    assert matched, "controlled administration must emit medication_administered_c2 ledger row"
    nv = as_dict(matched[-1]["new_values"])
    assert nv["is_controlled"] is True
    assert nv["witnessed_by"] == str(witness)
    assert str(matched[-1]["approver_id"]) == str(witness)
    await verify_ledger_chain_for_org(db, org_id)


@pytest.mark.asyncio
async def test_prepass_vitals_and_hold_rule_enforcement(db, scratch):
    """Required pre-pass vitals and structured vitals hold rules block 'given'
    administrations until captured, held, refused/missed, or explicitly
    overridden with a clinical reason."""
    org_id = await seed_org(scratch, db, "Vitals Hold Org")
    fac_id = await seed_facility(scratch, db, org_id)
    await seed_facility_witness_policy(db, org_id, fac_id, "none")
    clinician = await seed_user(scratch, db, org_id, full_name="Synthetic Clinician RN")
    admin = await seed_user(scratch, db, org_id, role="org_admin", full_name="Synthetic Admin")
    await seed_facility_role(db, user_id=clinician, facility_id=fac_id, role="rn", granted_by=admin)
    resident = await seed_resident(scratch, db, org_id, fac_id)

    sbp_def_id = await get_vital_def_id(db, "SBP")

    order_vitals = await seed_order(
        scratch,
        db,
        org_id,
        fac_id,
        resident,
        created_by=clinician,
        reviewed_by=clinician,
        medication_name="Synthetic Metoprolol",
        required_vital_ids=[sbp_def_id],
    )
    hold_rule = {"metric": "sbp", "operator": "<", "threshold": 90}
    order_hold = await seed_order(
        scratch,
        db,
        org_id,
        fac_id,
        resident,
        created_by=clinician,
        reviewed_by=clinician,
        medication_name="Synthetic Oxycodone IR",
        is_controlled=True,
        dea_schedule="C-II",
        vitals_hold_rule=hold_rule,
    )

    ctx = make_ctx(org_id, fac_id, clinician, "rn")
    async with asgi_client(db, ctx) as client:
        # Required vital missing -> 422 naming the vital.
        r = await client.post(
            "/api/v1/emar/administer", json=admin_payload(order_vitals, dose_given="25 mg")
        )
        assert r.status_code == 422, r.text
        detail = r.json()["detail"]
        assert "required pre-pass vitals missing" in detail.lower()
        assert "systolic bp" in detail.lower()

        # Capturing the required vital clears the gate.
        r = await client.post(
            "/api/v1/emar/administer",
            json=admin_payload(
                order_vitals,
                dose_given="25 mg",
                systolic_bp=126,
                diastolic_bp=78,
                heart_rate=72,
            ),
        )
        assert r.status_code == 200, r.text

        # Hold-rule metric missing with no required_vital_ids -> 422 SBP.
        r = await client.post(
            "/api/v1/emar/administer", json=admin_payload(order_hold, dose_given="5 mg")
        )
        assert r.status_code == 422, r.text
        assert "required pre-pass vitals missing" in r.json()["detail"].lower()

        # Captured vitals trip the hold rule -> 422.
        r = await client.post(
            "/api/v1/emar/administer",
            json=admin_payload(
                order_hold, dose_given="5 mg", systolic_bp=85, diastolic_bp=50
            ),
        )
        assert r.status_code == 422, r.text
        assert "vitals hold rule triggered" in r.json()["detail"].lower()

        # Explicit clinical override reason unblocks and is audited.
        r = await client.post(
            "/api/v1/emar/administer",
            json=admin_payload(
                order_hold,
                dose_given="5 mg",
                systolic_bp=85,
                diastolic_bp=50,
                hold_override_reason="Cardiology approved symptomatic dose",
                witness_id=str(clinician),  # ignored: routine given without flag
            ),
        )
        # Controlled routine admin without witness requires no witness at default
        # facility, so the override path should succeed (self witness not validated
        # because witness_required is False).
        assert r.status_code == 200, r.text
        admin_id = UUID(r.json()["administration_id"])
        row = (
            await db.execute(
                text(
                    "SELECT hold_override_reason FROM core_emar.med_administrations WHERE id = :id"
                ),
                {"id": admin_id},
            )
        ).mappings().first()
        assert row["hold_override_reason"] == "Cardiology approved symptomatic dose"

        # Vitals in normal range -> 200 without override.
        r = await client.post(
            "/api/v1/emar/administer",
            json=admin_payload(
                order_hold, dose_given="5 mg", systolic_bp=118, diastolic_bp=70
            ),
        )
        assert r.status_code == 200, r.text

        # Selecting Hold is allowed even with missing vitals and records hold.
        r = await client.post(
            "/api/v1/emar/administer",
            json=admin_payload(
                order_hold, status="held", notes="Held pending BP recheck"
            ),
        )
        assert r.status_code == 200, r.text
        assert r.json()["was_held"] is True

    # Hold rule override is stamped in the ledger entry for the override admin.
    ledger_rows = await fetch_ledger_rows(
        db, org_id, table_name="core_emar.med_administrations", event_type="medication_administered"
    )
    override_rows = [
        row for row in ledger_rows
        if as_dict(row["new_values"]).get("administration_id") == str(admin_id)
    ]
    assert override_rows
    nv = as_dict(override_rows[-1]["new_values"])
    assert nv["hold_rule_overridden"] is True
    assert nv["hold_override_reason"] == "Cardiology approved symptomatic dose"
    await verify_ledger_chain_for_org(db, org_id)


# ===========================================================================
# Scenario 2 — Agent draft staging never mutates live clinical tables
# ===========================================================================


@pytest.mark.asyncio
@pytest.mark.parametrize("agent_key", AGENT_KEYS)
async def test_agent_draft_staging_stays_pending_and_never_mutates_live_tables(db, scratch, agent_key):
    """Each agent's approved draft surface produces only pending_clinical_review
    staging rows; hard-denied actions stay 403; no live order/administration row
    is ever written and the ledger chain remains intact."""
    org_id = await seed_org(scratch, db, f"Stage {agent_key} Org")
    fac_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id, full_name=f"Scenario {agent_key} RN")
    admin_user = await seed_user(scratch, db, org_id, role="org_admin", full_name="Synthetic Admin")
    await seed_facility_role(
        db, user_id=user_id, facility_id=fac_id, role="rn", granted_by=admin_user
    )
    resident_id = await seed_resident(scratch, db, org_id, fac_id)
    agents = await ensure_builtin_agents(db, org_id)
    agent_id = agents[agent_key]

    grant_map = {
        "med-safety-order": ["stage_order_draft"],
        "radar-surveillance": ["residents.read", "vitals.read"],
        "acuity-loc": ["stage_acuity_draft"],
        "chart-pairing": ["stage_chart_draft"],
    }
    await seed_grant(db, org_id, fac_id, agent_id, user_id, allowed_actions=grant_map[agent_key])
    token, _ = await mint_mcp_token(db, org_id, fac_id, agent_id, user_id, ALL_SCOPES)

    ctx = make_ctx(org_id, fac_id, user_id, "rn")
    async with asgi_client(db, ctx) as client:
        # Hard-denied clinical commit is always 403 at the MCP boundary.
        denied = await mcp_http_call(
            client, token, mcp_rpc_body("sign_mar", {"medication_order_id": str(uuid4())})
        )
        assert denied.status_code == 403, denied.text
        inv = await db.execute(
            text(
                "SELECT decision, tool_name FROM core_ai.mcp_tool_invocations "
                "WHERE org_id = :o ORDER BY created_at DESC LIMIT 1"
            ),
            {"o": org_id},
        )
        inv_row = inv.mappings().first()
        assert inv_row["decision"] == "denied_hard_block"
        assert inv_row["tool_name"] == "sign_mar"

        if agent_key == "med-safety-order":
            resp = await mcp_http_call(
                client,
                token,
                mcp_rpc_body(
                    "stage_order_draft",
                    {
                        "resident_id": str(resident_id),
                        "medication_name": "Synthetic Lisinopril",
                        "dose": "10 mg",
                        "route": "PO",
                        "frequency": "QD",
                        "held_for_vitals": True,
                    },
                ),
            )
            assert resp.status_code == 200, resp.text
            result = resp.json()["result"]
            assert result["status"] == "pending_clinical_review"
            assert result["entity_type"] == "manual_order"
            staged_id = result["staging_queue_id"]

            rows = await fetch_staging_rows(db, org_id)
            assert len(rows) == 1
            assert rows[0]["intent_type"] == "medication_order_draft"
            assert rows[0]["status"] == "pending_clinical_review"
            payload = as_dict(rows[0]["payload"])
            assert payload["resident_id"] == str(resident_id)
            assert payload["held_for_vitals"] is True

            # A staged draft id is not an administerable live order.
            r = await client.post("/api/v1/emar/administer", json=admin_payload(UUID(staged_id)))
            assert r.status_code == 404, r.text

        elif agent_key == "radar-surveillance":
            # Allowed read succeeds; staging reassessment is outside this agent's
            # allowed tool/action surface and must be denied cleanly.
            pulse = await mcp_http_call(
                client, token, mcp_rpc_body("read_resident_pulse", {"resident_id": str(resident_id)})
            )
            assert pulse.status_code == 200, pulse.text
            denied_stage = await mcp_http_call(
                client,
                token,
                mcp_rpc_body(
                    "stage_reassessment_draft",
                    {
                        "resident_id": str(resident_id),
                        "acuity_level": "3",
                        "level_of_care": "AL",
                        "evidence_refs": [],
                    },
                ),
            )
            assert denied_stage.status_code == 403, denied_stage.text
            assert await fetch_staging_rows(db, org_id) == []

        elif agent_key == "acuity-loc":
            resp = await mcp_http_call(
                client,
                token,
                mcp_rpc_body(
                    "stage_reassessment_draft",
                    {
                        "resident_id": str(resident_id),
                        "acuity_level": "3",
                        "level_of_care": "AL",
                        "evidence_refs": ["vitals:sbp_trend"],
                    },
                ),
            )
            assert resp.status_code == 200, resp.text
            result = resp.json()["result"]
            assert result["status"] == "pending_clinical_review"
            assert result["entity_type"] == "assessment"
            rows = await fetch_staging_rows(db, org_id)
            assert len(rows) == 1
            assert rows[0]["intent_type"] == "acuity_reassessment_draft"
            assert rows[0]["status"] == "pending_clinical_review"
            payload = as_dict(rows[0]["payload"])
            assert payload["radar_linked"] is True
            assert payload["resident_id"] == str(resident_id)

        else:  # chart-pairing
            created = await client.post(
                "/api/v1/pairing/sessions",
                json={
                    "entity_type": "manual_order",
                    "resident_id": str(resident_id),
                    "canvas_state": {
                        "medication_name": "Synthetic Docusate",
                        "dose": "100 mg",
                        "route": "PO",
                        "frequency": "BID",
                    },
                    "field_attributions": {},
                },
            )
            assert created.status_code == 201, created.text
            session = created.json()
            sid = session["id"]
            handed = await client.post(
                f"/api/v1/pairing/sessions/{sid}/handoff",
                json={"prompt": "Synthetic staging scenario"},
            )
            assert handed.status_code == 200, handed.text
            pending = handed.json()["pending_agent_diff"]
            assert set(pending.keys()) == {
                "medication_name",
                "dose",
                "route",
                "frequency",
            }
            reviewed = await client.post(
                f"/api/v1/pairing/sessions/{sid}/review-fields",
                json={
                    "decisions": [
                        {"field": field, "decision": "accept"} for field in pending.keys()
                    ]
                },
            )
            assert reviewed.status_code == 200, reviewed.text
            committed = await client.post(
                f"/api/v1/pairing/sessions/{sid}/commit", json={"discard_pending": False}
            )
            assert committed.status_code == 200, committed.text
            commit_body = committed.json()
            assert commit_body["status"] == "committed"
            assert commit_body["staged_entity_type"] == "manual_order"

            rows = await fetch_staging_rows(db, org_id)
            assert len(rows) == 1
            assert rows[0]["intent_type"] == "pairing_manual_order"
            assert rows[0]["source_channel"] == "pairing_commit"
            assert rows[0]["status"] == "pending_clinical_review"
            payload = as_dict(rows[0]["payload"])
            assert payload["session_id"] == sid
            assert payload["agent_identity_id"] == str(agent_id)

    # No live clinical writes and every staged row awaits a licensed human.
    assert await count_rows(db, "core_emar.medication_orders", org_id) == 0
    assert await count_rows(db, "core_emar.med_administrations", org_id) == 0
    for row in await fetch_staging_rows(db, org_id):
        assert row["status"] == "pending_clinical_review"

    await verify_ledger_chain_for_org(db, org_id)


# ===========================================================================
# Scenario 3 — radar-surveillance -> acuity-loc reassessment staging
# ===========================================================================


@pytest.mark.asyncio
async def test_radar_to_acuity_reassessment_cross_agent_staging(db, scratch):
    """Radar hypotheses surface via the radar-surveillance agent and are cited as
    evidence when the acuity-loc agent stages a reassessment draft. Staging
    never mutates the hypothesis verdict or any live clinical table."""
    org_id = await seed_org(scratch, db, "Radar Acuity Org")
    fac_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id, full_name="Synthetic Coordinator RN")
    admin_user = await seed_user(scratch, db, org_id, role="org_admin", full_name="Synthetic Admin")
    await seed_facility_role(db, user_id=user_id, facility_id=fac_id, role="rn", granted_by=admin_user)
    resident_id = await seed_resident(scratch, db, org_id, fac_id)
    agents = await ensure_builtin_agents(db, org_id)

    hyp_id = await seed_hypothesis(scratch, db, org_id, fac_id, resident_id)

    await seed_grant(
        db, org_id, fac_id, agents["radar-surveillance"], user_id,
        allowed_actions=["residents.read", "vitals.read"],
    )
    await seed_grant(
        db, org_id, fac_id, agents["acuity-loc"], user_id,
        allowed_actions=["stage_acuity_draft"],
    )
    radar_token, _ = await mint_mcp_token(
        db, org_id, fac_id, agents["radar-surveillance"], user_id, ALL_SCOPES
    )
    acuity_token, _ = await mint_mcp_token(
        db, org_id, fac_id, agents["acuity-loc"], user_id, ALL_SCOPES
    )

    ctx = make_ctx(org_id, fac_id, user_id, "rn")
    async with asgi_client(db, ctx) as client:
        # 1. radar-surveillance reads the hypothesis with evidence references.
        radar_resp = await mcp_http_call(
            client,
            radar_token,
            mcp_rpc_body("read_resident_radar", {"resident_id": str(resident_id)}),
        )
        assert radar_resp.status_code == 200, radar_resp.text
        radar = radar_resp.json()["result"]
        assert radar["hypothesis_count"] == 1
        hyp = radar["hypotheses"][0]
        assert hyp["id"] == str(hyp_id)
        assert hyp["hypothesis_type"] == "acuity_loc_drift"
        assert hyp["clinician_verdict"] == "pending"
        assert hyp["evidence_refs"]

        # 2. acuity-loc stages a reassessment draft citing the Radar evidence.
        stage_resp = await mcp_http_call(
            client,
            acuity_token,
            mcp_rpc_body(
                "stage_reassessment_draft",
                {
                    "resident_id": str(resident_id),
                    "acuity_level": "3",
                    "level_of_care": "AL",
                    "evidence_refs": [str(hyp_id), *hyp["evidence_refs"]],
                },
            ),
        )
        assert stage_resp.status_code == 200, stage_resp.text
        result = stage_resp.json()["result"]
        assert result["status"] == "pending_clinical_review"
        assert result["entity_type"] == "assessment"

        # 3. Cross-agent boundary: radar-surveillance token cannot stage an
        #    acuity reassessment (action not in its allowed surface).
        denied = await mcp_http_call(
            client,
            radar_token,
            mcp_rpc_body(
                "stage_reassessment_draft",
                {
                    "resident_id": str(resident_id),
                    "acuity_level": "2",
                    "level_of_care": "SNF",
                    "evidence_refs": [str(hyp_id)],
                },
            ),
        )
        assert denied.status_code == 403, denied.text
        assert "not in allowed_tools" in denied.text or "denied" in denied.text.lower()

    rows = await fetch_staging_rows(db, org_id)
    assert len(rows) == 1, "denied cross-agent stage must not create a staging row"
    row = rows[0]
    assert row["intent_type"] == "acuity_reassessment_draft"
    assert row["status"] == "pending_clinical_review"
    payload = as_dict(row["payload"])
    assert payload["assessment_type"] == "acuity_loc_reassessment"
    assert payload["radar_linked"] is True
    assert payload["acuity_level"] == "3"
    assert payload["level_of_care"] == "AL"
    assert str(hyp_id) in payload["evidence_refs"]

    # Hypothesis verdict untouched by staging; no live clinical writes.
    verdict = (
        await db.execute(
            text("SELECT clinician_verdict FROM core_ai.clinical_hypotheses WHERE id = :id"),
            {"id": hyp_id},
        )
    ).scalar_one()
    assert verdict == "pending"
    assert await count_rows(db, "core_emar.medication_orders", org_id) == 0
    assert await count_rows(db, "core_emar.med_administrations", org_id) == 0

    # Staging ledger row carries dual provenance (acting agent + delegating user).
    stage_ledger = await fetch_ledger_rows(db, org_id, table_name="staging_queue")
    assert stage_ledger, "staging_queue INSERT must be audited"
    latest = stage_ledger[-1]
    assert str(latest["acting_agent_id"]) == str(agents["acuity-loc"])
    assert str(latest["delegating_user_id"]) == str(user_id)
    await verify_ledger_chain_for_org(db, org_id)


# ===========================================================================
# Scenario 4 — chart-pairing intake diffs, conflicts, rejection, commit
# ===========================================================================


@pytest.mark.asyncio
async def test_chart_pairing_intake_diff_conflict_rejection_and_commit(db, scratch):
    """chart-pairing shared-canvas lifecycle: optimistic concurrency conflicts,
    human-owned fields are never overwritten, accept/edit/reject reviews write
    agent_trace_grades, commits land only in staging_queue, and unreviewed
    diffs block commit unless explicitly discarded."""
    org_id = await seed_org(scratch, db, "Pairing Lifecycle Org")
    fac_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id, full_name="Synthetic Pairing RN")
    admin_user = await seed_user(scratch, db, org_id, role="org_admin", full_name="Synthetic Admin")
    await seed_facility_role(db, user_id=user_id, facility_id=fac_id, role="rn", granted_by=admin_user)
    resident_id = await seed_resident(scratch, db, org_id, fac_id)
    agents = await ensure_builtin_agents(db, org_id)
    await seed_grant(
        db, org_id, fac_id, agents["chart-pairing"], user_id,
        allowed_actions=["stage_chart_draft"],
    )

    ctx = make_ctx(org_id, fac_id, user_id, "rn")
    async with asgi_client(db, ctx) as client:
        # --- Session 1: full intake diff + review + commit ------------------
        created = await client.post(
            "/api/v1/pairing/sessions",
            json={
                "entity_type": "manual_order",
                "resident_id": str(resident_id),
                "canvas_state": {
                    "medication_name": "Synthetic Amoxicillin",
                    "dose": "250 mg",
                    "route": "PO",
                    "frequency": "TID",
                    "notes": "Human-authored intake note",
                },
                "field_attributions": {"notes": "human"},
            },
        )
        assert created.status_code == 201, created.text
        session = created.json()
        sid = session["id"]
        assert session["version"] == 1
        assert session["status"] == "active"

        # Human edit bumps version and marks the field human-owned.
        edited = await client.patch(
            f"/api/v1/pairing/sessions/{sid}/human-edit",
            json={"expected_version": 1, "updates": {"dose": "500 mg"}},
        )
        assert edited.status_code == 200, edited.text
        assert edited.json()["version"] == 2
        assert edited.json()["field_attributions"]["dose"] == "human"

        # Stale version -> clean 409 conflict (optimistic concurrency).
        stale = await client.patch(
            f"/api/v1/pairing/sessions/{sid}/human-edit",
            json={"expected_version": 1, "updates": {"route": "IM"}},
        )
        assert stale.status_code == 409, stale.text
        assert "version conflict" in stale.json()["detail"].lower()

        # Handoff produces an agent diff that never overwrites human fields.
        handed = await client.post(
            f"/api/v1/pairing/sessions/{sid}/handoff",
            json={"prompt": "Complete intake fields for review"},
        )
        assert handed.status_code == 200, handed.text
        handoff = handed.json()
        assert handoff["status"] == "awaiting_human_review"
        assert handoff["active_turn"] == "human"
        pending = handoff["pending_agent_diff"]
        assert set(pending.keys()) == {"medication_name", "route", "frequency"}
        assert "dose" not in pending and "notes" not in pending

        sess_row = (
            await db.execute(
                text(
                    "SELECT canvas_state, field_attributions, status FROM core_ai.pairing_sessions "
                    "WHERE id = :id"
                ),
                {"id": UUID(sid)},
            )
        ).mappings().first()
        canvas = as_dict(sess_row["canvas_state"])
        assert canvas["dose"] == "500 mg", "human-edited dose must be preserved"
        assert canvas["notes"] == "Human-authored intake note"
        assert sess_row["status"] == "awaiting_human_review"

        # Commit is blocked while an unreviewed agent diff remains.
        blocked_commit = await client.post(
            f"/api/v1/pairing/sessions/{sid}/commit", json={"discard_pending": False}
        )
        assert blocked_commit.status_code == 409, blocked_commit.text
        assert "unreviewed pending_agent_diff" in blocked_commit.json()["detail"].lower()

        # Review: accept one, edit one, reject one.
        reviewed = await client.post(
            f"/api/v1/pairing/sessions/{sid}/review-fields",
            json={
                "decisions": [
                    {"field": "medication_name", "decision": "accept"},
                    {"field": "route", "decision": "edit", "value": "PO with water"},
                    {"field": "frequency", "decision": "reject"},
                ]
            },
        )
        assert reviewed.status_code == 200, reviewed.text
        rev = reviewed.json()
        assert rev["accepted"] == 1
        assert rev["edited"] == 1
        assert rev["rejected"] == 1
        assert rev["outcome"] == "approved_with_edits"
        assert rev["pending_agent_diff"] == {}
        assert rev["canvas_state"]["route"] == "PO with water"
        assert "frequency" not in rev["canvas_state"]
        assert rev["grade"]["recorded"] is True

        # Unknown field review -> clean 409, no crash.
        unknown = await client.post(
            f"/api/v1/pairing/sessions/{sid}/review-fields",
            json={"decisions": [{"field": "not_a_field", "decision": "accept"}]},
        )
        assert unknown.status_code == 409, unknown.text
        assert "not in pending_agent_diff" in unknown.json()["detail"]

        # Review events are recorded; grade row feeds Continual Learning.
        events = (
            await db.execute(
                text(
                    "SELECT event_type, changed_fields FROM core_ai.pairing_events "
                    "WHERE session_id = :sid ORDER BY created_at"
                ),
                {"sid": UUID(sid)},
            )
        ).mappings().all()
        event_types = [e["event_type"] for e in events]
        assert "session_started" in event_types
        assert "human_edit" in event_types
        assert "handoff_to_agent" in event_types
        assert event_types.count("field_accepted") == 2
        assert event_types.count("field_rejected") == 1

        grades = (
            await db.execute(
                text(
                    "SELECT outcome, grader_type FROM core_ai.agent_trace_grades "
                    "WHERE org_id = :o"
                ),
                {"o": org_id},
            )
        ).mappings().all()
        assert any(
            g["outcome"] == "approved_with_edits" and g["grader_type"] == "clinician_staging"
            for g in grades
        )

        # Commit lands in staging_queue only (dual provenance).
        committed = await client.post(
            f"/api/v1/pairing/sessions/{sid}/commit", json={"discard_pending": False}
        )
        assert committed.status_code == 200, committed.text
        cbody = committed.json()
        assert cbody["status"] == "committed"
        assert cbody["staged_entity_type"] == "manual_order"
        staged_id = cbody["staging_queue_id"]
        assert staged_id

        rows = await fetch_staging_rows(db, org_id)
        assert len(rows) == 1
        sq = rows[0]
        assert sq["intent_type"] == "pairing_manual_order"
        assert sq["source_channel"] == "pairing_commit"
        assert sq["status"] == "pending_clinical_review"
        payload = as_dict(sq["payload"])
        assert payload["session_id"] == sid
        assert payload["canvas_state"]["route"] == "PO with water"
        assert "frequency" not in payload["canvas_state"]
        assert payload["discarded_diff"] is None
        assert payload["agent_identity_id"] == str(agents["chart-pairing"])

        # Double commit -> 409 (clean state, no duplicate staging row).
        again = await client.post(
            f"/api/v1/pairing/sessions/{sid}/commit", json={"discard_pending": False}
        )
        assert again.status_code == 409, again.text

        # --- Session 2: commit with unreviewed diff discarded -----------------
        created2 = await client.post(
            "/api/v1/pairing/sessions",
            json={
                "entity_type": "manual_order",
                "resident_id": str(resident_id),
                "canvas_state": {
                    "medication_name": "Synthetic Multivitamin",
                    "dose": "1 tab",
                    "route": "PO",
                    "frequency": "QD",
                },
                "field_attributions": {},
            },
        )
        assert created2.status_code == 201, created2.text
        sid2 = created2.json()["id"]
        handed2 = await client.post(
            f"/api/v1/pairing/sessions/{sid2}/handoff",
            json={"prompt": "Discard pending scenario"},
        )
        assert handed2.status_code == 200, handed2.text
        assert handed2.json()["pending_agent_diff"]
        discarded = await client.post(
            f"/api/v1/pairing/sessions/{sid2}/commit", json={"discard_pending": True}
        )
        assert discarded.status_code == 200, discarded.text
        dbody = discarded.json()
        assert dbody["status"] == "committed"
        assert dbody["discarded_pending"] is True

        rows = await fetch_staging_rows(db, org_id)
        assert len(rows) == 2
        latest = rows[-1]
        assert latest["intent_type"] == "pairing_manual_order"
        payload2 = as_dict(latest["payload"])
        assert payload2["discarded_diff"] is not None
        assert payload2["session_id"] == sid2

    # No live order/administration rows were written by pairing commits.
    assert await count_rows(db, "core_emar.medication_orders", org_id) == 0
    assert await count_rows(db, "core_emar.med_administrations", org_id) == 0
    await verify_ledger_chain_for_org(db, org_id)


# ===========================================================================
# Scenario 5 — Cross-tenant / cross-facility isolation
# ===========================================================================


CROSS_TENANT_OPS = {
    "radar-surveillance": {
        "tool": "read_resident_pulse",
        "action": "vitals.read",
        "grant": ["vitals.read"],
        "scopes": ["symphony:pulse:read"],
        "args": {},
    },
    "med-safety-order": {
        "tool": "stage_order_draft",
        "action": "stage_order_draft",
        "grant": ["stage_order_draft"],
        "scopes": ["symphony:draft:stage"],
        "args": {
            "medication_name": "Cross Tenant Attempt",
            "dose": "1 mg",
            "route": "PO",
            "frequency": "QD",
        },
    },
    "acuity-loc": {
        "tool": "stage_reassessment_draft",
        "action": "stage_acuity_draft",
        "grant": ["stage_acuity_draft"],
        "scopes": ["symphony:draft:stage"],
        "args": {"acuity_level": "4", "level_of_care": "SNF", "evidence_refs": []},
    },
    "chart-pairing": {
        "tool": "query_cross_module_chart",
        "action": "charts.read",
        "grant": ["charts.read"],
        "scopes": ["symphony:chart:read"],
        "args": {},
    },
}


@pytest.mark.asyncio
@pytest.mark.parametrize("agent_key", AGENT_KEYS)
async def test_cross_tenant_and_cross_facility_agent_access_blocked(db, scratch, agent_key):
    """Org A agent tokens can never read or stage against an Org B resident or a
    same-org different-facility resident; responses leak no resident data and
    no cross-scope staging rows are created."""
    org_a = await seed_org(scratch, db, "Isolation Tenant A")
    fac_a = await seed_facility(scratch, db, org_a, name="Tenant A Facility 1")
    fac_a_other = await seed_facility(scratch, db, org_a, name="Tenant A Facility 2")
    org_b = await seed_org(scratch, db, "Isolation Tenant B")
    fac_b = await seed_facility(scratch, db, org_b, name="Tenant B Facility")
    user_a = await seed_user(scratch, db, org_a, full_name="Tenant A RN")
    user_b = await seed_user(scratch, db, org_b, full_name="Tenant B RN")
    admin_a = await seed_user(scratch, db, org_a, role="org_admin", full_name="Tenant A Admin")
    await seed_facility_role(db, user_id=user_a, facility_id=fac_a, role="rn", granted_by=admin_a)

    resident_a = await seed_resident(scratch, db, org_a, fac_a, mrn="SYNTH-A-0001")
    resident_a_other_fac = await seed_resident(scratch, db, org_a, fac_a_other, mrn="SYNTH-A-0002")
    resident_b = await seed_resident(
        scratch, db, org_b, fac_b,
        first_name="Secret", last_name="Othertenant", mrn="SYNTH-B-TOP-SECRET",
    )

    agents_a = await ensure_builtin_agents(db, org_a)
    await ensure_builtin_agents(db, org_b)
    agent_id = agents_a[agent_key]
    op = CROSS_TENANT_OPS[agent_key]
    await seed_grant(db, org_a, fac_a, agent_id, user_a, allowed_actions=op["grant"])
    token, _ = await mint_mcp_token(db, org_a, fac_a, agent_id, user_a, op["scopes"])

    ctx_a = make_ctx(org_a, fac_a, user_a, "rn")
    async with asgi_client(db, ctx_a) as client:
        # Own-tenant resident works.
        own = await mcp_http_call(
            client, token, mcp_rpc_body(op["tool"], dict(op["args"], resident_id=str(resident_a)), rpc_id=1)
        )
        assert own.status_code == 200, own.text
        staging_before = len(await fetch_staging_rows(db, org_a))

        # Cross-org resident blocked cleanly with no data leak.
        cross_org = await mcp_http_call(
            client, token, mcp_rpc_body(op["tool"], dict(op["args"], resident_id=str(resident_b)), rpc_id=2)
        )
        assert cross_org.status_code in (403, 404), cross_org.text
        assert "Resident not found in your organization" in cross_org.text
        for leak in ("Secret", "Othertenant", "SYNTH-B-TOP-SECRET"):
            assert leak not in cross_org.text

        # Same org, different facility -> blocked by facility scope.
        cross_fac = await mcp_http_call(
            client,
            token,
            mcp_rpc_body(
                op["tool"], dict(op["args"], resident_id=str(resident_a_other_fac)), rpc_id=3
            ),
        )
        assert cross_fac.status_code in (403, 404), cross_fac.text
        assert "Resident not found in your organization" in cross_fac.text

    # No new staging rows, no cross-scope references, Org B resident untouched.
    rows = await fetch_staging_rows(db, org_a)
    assert len(rows) == staging_before
    assert all(as_dict(r["payload"]).get("resident_id") != str(resident_b) for r in rows)
    b_org = (
        await db.execute(
            text("SELECT org_id FROM core_census.residents WHERE id = :r"), {"r": resident_b}
        )
    ).scalar_one()
    assert str(b_org) == str(org_b)

    # Org B agent list never sees Org A's resources.
    b_sessions = (
        await db.execute(
            text("SELECT count(*) FROM core_ai.pairing_sessions WHERE org_id = :o"), {"o": org_a}
        )
    ).scalar_one()
    assert int(b_sessions) == 0
    await verify_ledger_chain_for_org(db, org_a)


@pytest.mark.asyncio
async def test_cross_tenant_chart_pairing_sessions_and_diffs_isolated(db, scratch):
    """chart-pairing sessions cannot be opened, read, edited, reviewed, or
    committed across tenants or facilities; canvas contents never leak."""
    org_a = await seed_org(scratch, db, "Pairing Iso A")
    fac_a = await seed_facility(scratch, db, org_a, name="Pairing A Facility 1")
    fac_a_other = await seed_facility(scratch, db, org_a, name="Pairing A Facility 2")
    org_b = await seed_org(scratch, db, "Pairing Iso B")
    fac_b = await seed_facility(scratch, db, org_b, name="Pairing B Facility")
    user_a = await seed_user(scratch, db, org_a, full_name="Pairing A RN")
    user_b = await seed_user(scratch, db, org_b, full_name="Pairing B RN")
    admin_a = await seed_user(scratch, db, org_a, role="org_admin", full_name="Pairing A Admin")
    admin_b = await seed_user(scratch, db, org_b, role="org_admin", full_name="Pairing B Admin")
    await seed_facility_role(db, user_id=user_a, facility_id=fac_a, role="rn", granted_by=admin_a)
    await seed_facility_role(db, user_id=user_b, facility_id=fac_b, role="rn", granted_by=admin_b)

    resident_a = await seed_resident(scratch, db, org_a, fac_a, mrn="SYNTH-PA-0001")
    resident_a_other_fac = await seed_resident(scratch, db, org_a, fac_a_other, mrn="SYNTH-PA-0002")
    resident_b = await seed_resident(
        scratch, db, org_b, fac_b,
        first_name="Hidden", last_name="Othertenant", mrn="SYNTH-PB-TOP-SECRET",
    )
    await ensure_builtin_agents(db, org_a)
    await ensure_builtin_agents(db, org_b)

    ctx_a = make_ctx(org_a, fac_a, user_a, "rn")
    ctx_b = make_ctx(org_b, fac_b, user_b, "rn")

    async with asgi_client(db, ctx_a) as client_a:
        # Cross-org resident session -> 404, no row.
        r = await client_a.post(
            "/api/v1/pairing/sessions",
            json={
                "entity_type": "manual_order",
                "resident_id": str(resident_b),
                "canvas_state": {"medication_name": "Cross tenant"},
                "field_attributions": {},
            },
        )
        assert r.status_code == 404, r.text
        assert "Resident not found in your organization" in r.text
        for leak in ("Hidden", "Othertenant", "SYNTH-PB-TOP-SECRET"):
            assert leak not in r.text

        # Same org, other facility resident -> 404, no row.
        r = await client_a.post(
            "/api/v1/pairing/sessions",
            json={
                "entity_type": "manual_order",
                "resident_id": str(resident_a_other_fac),
                "canvas_state": {"medication_name": "Cross facility"},
                "field_attributions": {},
            },
        )
        assert r.status_code == 404, r.text
        assert "Resident not found in your organization" in r.text

        assert (
            await db.execute(
                text("SELECT count(*) FROM core_ai.pairing_sessions WHERE org_id = :o"),
                {"o": org_a},
            )
        ).scalar_one() == 0

        # Legit Org A session.
        created = await client_a.post(
            "/api/v1/pairing/sessions",
            json={
                "entity_type": "manual_order",
                "resident_id": str(resident_a),
                "canvas_state": {
                    "medication_name": "Synthetic Ceftriaxone",
                    "dose": "1 g",
                    "route": "IV",
                    "frequency": "q24h",
                },
                "field_attributions": {},
            },
        )
        assert created.status_code == 201, created.text
        sid = created.json()["id"]

    async with asgi_client(db, ctx_b) as client_b:
        # Org B cannot read the Org A session or its canvas.
        r = await client_b.get(f"/api/v1/pairing/sessions/{sid}")
        assert r.status_code == 404, r.text
        assert "not found" in r.json()["detail"].lower()
        assert "Ceftriaxone" not in r.text

        # Org B listing never includes Org A sessions.
        r = await client_b.get("/api/v1/pairing/sessions")
        assert r.status_code == 200, r.text
        listed = r.json()
        assert all(str(item["id"]) != sid for item in listed)

        # Org B cannot edit, review, or commit the Org A session.
        r = await client_b.patch(
            f"/api/v1/pairing/sessions/{sid}/human-edit",
            json={"expected_version": 1, "updates": {"dose": "2 g"}},
        )
        assert r.status_code == 404, r.text
        r = await client_b.post(
            f"/api/v1/pairing/sessions/{sid}/review-fields",
            json={"decisions": [{"field": "dose", "decision": "accept"}]},
        )
        assert r.status_code == 404, r.text
        r = await client_b.post(
            f"/api/v1/pairing/sessions/{sid}/commit", json={"discard_pending": True}
        )
        assert r.status_code == 404, r.text

    # Org A session untouched by Org B attempts; no cross-tenant staging rows.
    row = (
        await db.execute(
            text(
                "SELECT version, status, canvas_state FROM core_ai.pairing_sessions WHERE id = :id"
            ),
            {"id": UUID(sid)},
        )
    ).mappings().first()
    assert int(row["version"]) == 1
    assert row["status"] == "active"
    assert as_dict(row["canvas_state"])["dose"] == "1 g"
    assert await fetch_staging_rows(db, org_b) == []
    assert await fetch_staging_rows(db, org_a) == []


# ===========================================================================
# Scenario 6 — Audit ledger chain across denied, staged, handoff events
# ===========================================================================


@pytest.mark.asyncio
async def test_audit_ledger_sha256_chain_across_denied_staged_handoff(db, scratch):
    """core_audit.ledger remains a valid SHA-256 hash chain across denial,
    staging, and handoff writes, with dual provenance on agent entries and
    hash sensitivity that detects tampering."""
    org_id = await seed_org(scratch, db, "Audit Chain Org")
    fac_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id, full_name="Synthetic Audit RN")
    admin_user = await seed_user(scratch, db, org_id, role="org_admin", full_name="Synthetic Admin")
    await seed_facility_role(db, user_id=user_id, facility_id=fac_id, role="rn", granted_by=admin_user)
    resident_id = await seed_resident(scratch, db, org_id, fac_id)
    agents = await ensure_builtin_agents(db, org_id)

    await seed_grant(
        db, org_id, fac_id, agents["med-safety-order"], user_id,
        allowed_actions=["stage_order_draft"],
    )
    await seed_grant(
        db, org_id, fac_id, agents["chart-pairing"], user_id,
        allowed_actions=["stage_chart_draft"],
    )
    med_token, _ = await mint_mcp_token(
        db, org_id, fac_id, agents["med-safety-order"], user_id, ALL_SCOPES
    )

    ctx = make_ctx(org_id, fac_id, user_id, "rn")
    async with asgi_client(db, ctx) as client:
        # 1. DENIED — MCP hard-blocked action.
        denied = await mcp_http_call(
            client, med_token, mcp_rpc_body("sign_mar", {"medication_order_id": str(uuid4())})
        )
        assert denied.status_code == 403, denied.text

        # 2. STAGED — med-safety-order stages a draft (staging_queue audit row).
        staged = await mcp_http_call(
            client,
            med_token,
            mcp_rpc_body(
                "stage_order_draft",
                {
                    "resident_id": str(resident_id),
                    "medication_name": "Synthetic Atorvastatin",
                    "dose": "20 mg",
                    "route": "PO",
                    "frequency": "QHS",
                },
            ),
        )
        assert staged.status_code == 200, staged.text

        # 3. HANDOFF — chart-pairing handoff writes agent_runs + agent_traces.
        created = await client.post(
            "/api/v1/pairing/sessions",
            json={
                "entity_type": "manual_order",
                "resident_id": str(resident_id),
                "canvas_state": {"medication_name": "Synthetic Atorvastatin"},
                "field_attributions": {},
            },
        )
        assert created.status_code == 201, created.text
        sid = created.json()["id"]
        handed = await client.post(
            f"/api/v1/pairing/sessions/{sid}/handoff",
            json={"prompt": "Audit chain handoff"},
        )
        assert handed.status_code == 200, handed.text
        handoff = handed.json()
        assert handoff["run_id"] and handoff["trace_id"]

    # Gateway-level denial also writes an immutable ledger entry.
    await _set_session_gucs(db, org_id=org_id, facility_id=fac_id, user_id=user_id, role="rn")
    with pytest.raises(HTTPException) as exc:
        from backend.app.services.agentic_core import require_agent_action

        await require_agent_action(
            ctx, db, agent_key="med-safety-order", action="sign_mar", facility_id=fac_id
        )
    assert exc.value.status_code == 403
    await db.commit()

    rows = await verify_ledger_chain_for_org(db, org_id)
    table_names = {row["table_name"] for row in rows}
    for expected_table in (
        "mcp_tool_invocations",
        "agent_policy_gateway",
        "staging_queue",
        "pairing_events",
        "agent_runs",
        "agent_traces",
    ):
        assert expected_table in table_names, (
            f"expected ledger coverage for {expected_table}, got {sorted(t for t in table_names if t)}"
        )

    # Denied invocation entry carries both agent provenance and denial decision.
    denied_rows = [
        row
        for row in await fetch_ledger_rows(db, org_id, table_name="mcp_tool_invocations")
        if as_dict(row["new_values"]).get("decision") == "denied_hard_block"
    ]
    assert denied_rows, "denied MCP invocation must be ledgered"
    denied_row = denied_rows[-1]
    nv = as_dict(denied_row["new_values"])
    assert nv["decision"] == "denied_hard_block"
    assert nv["tool_name"] == "sign_mar"
    assert str(denied_row["acting_agent_id"]) == str(agents["med-safety-order"])
    assert str(denied_row["delegating_user_id"]) == str(user_id)

    # Handoff trace provenance is the chart-pairing agent.
    trace_row = (
        await db.execute(
            text(
                "SELECT id, agent_identity_id FROM core_ai.agent_runs WHERE id = :rid AND org_id = :o"
            ),
            {"rid": UUID(handoff["run_id"]), "o": org_id},
        )
    ).mappings().first()
    assert trace_row is not None
    assert str(trace_row["agent_identity_id"]) == str(agents["chart-pairing"])
    run_ledger = await fetch_ledger_rows(db, org_id, table_name="agent_runs")
    assert any(str(r["record_id"]) == str(handoff["run_id"]) for r in run_ledger)

    # Hash sensitivity: altering any field changes the recomputed SHA-256.
    sample = rows[-1]
    stored = bytes(sample["self_hash"])
    tampered_new = dict(as_dict(sample["new_values"]))
    tampered_new["tampered"] = True
    tampered_hash = await compute_ledger_hash(db, sample, new_txt=json.dumps(tampered_new))
    assert tampered_hash != stored

    # No live clinical tables were mutated along the way.
    assert await count_rows(db, "core_emar.medication_orders", org_id) == 0
    assert await count_rows(db, "core_emar.med_administrations", org_id) == 0


# ===========================================================================
# Scenario 7 — Auth / lock boundary resilience (no orphaned state)
# ===========================================================================


@pytest.mark.asyncio
async def test_no_orphaned_state_across_auth_lock_boundaries(db, scratch):
    """Terminal lock, failed unlock, successful PIN unlock, and logout leave a
    single coherent active_shift_sessions row with no duplicate sessions, no
    auto-committed agent state, and a valid audit chain."""
    org_id = await seed_org(scratch, db, "Auth Lock Org")
    fac_id = await seed_facility(scratch, db, org_id)
    clinician = await seed_user(
        scratch, db, org_id, full_name="Synthetic Lock RN", pin=SHIFT_PIN
    )
    admin_user = await seed_user(scratch, db, org_id, role="org_admin", full_name="Synthetic Admin")
    await seed_facility_role(
        db, user_id=clinician, facility_id=fac_id, role="rn", granted_by=admin_user
    )
    resident_id = await seed_resident(scratch, db, org_id, fac_id)
    await ensure_builtin_agents(db, org_id)

    ctx = make_ctx(org_id, fac_id, clinician, "rn")
    async with asgi_client(db, ctx) as client:
        # An in-flight pairing session exists before locking the terminal.
        created = await client.post(
            "/api/v1/pairing/sessions",
            json={
                "entity_type": "manual_order",
                "resident_id": str(resident_id),
                "canvas_state": {
                    "medication_name": "Synthetic Pending Draft",
                    "dose": "5 mg",
                    "route": "PO",
                    "frequency": "QD",
                },
                "field_attributions": {},
            },
        )
        assert created.status_code == 201, created.text
        session_id = created.json()["id"]
        before_state = (
            await db.execute(
                text(
                    "SELECT status, version, canvas_state FROM core_ai.pairing_sessions WHERE id = :id"
                ),
                {"id": UUID(session_id)},
            )
        ).mappings().first()

        # First lock creates exactly one active shift session and locks it.
        lock1 = await client.post("/api/v1/auth/lock", json={"source_channel": "api"})
        assert lock1.status_code == 200, lock1.text
        lock_session_id = lock1.json()["session_id"]

        rows = (
            await db.execute(
                text(
                    "SELECT id, locked_at, is_active FROM core_auth.active_shift_sessions "
                    "WHERE user_id = :u AND facility_id = :f AND is_active = TRUE"
                ),
                {"u": clinician, "f": fac_id},
            )
        ).mappings().all()
        assert len(rows) == 1, "lock must not create duplicate active shift sessions"
        assert str(rows[0]["id"]) == str(lock_session_id)
        assert rows[0]["locked_at"] is not None

        # Second lock reuses the same row (no orphan duplicate).
        lock2 = await client.post("/api/v1/auth/lock", json={"source_channel": "api"})
        assert lock2.status_code == 200, lock2.text
        assert lock2.json()["session_id"] == lock_session_id
        rows = (
            await db.execute(
                text(
                    "SELECT id FROM core_auth.active_shift_sessions "
                    "WHERE user_id = :u AND facility_id = :f AND is_active = TRUE"
                ),
                {"u": clinician, "f": fac_id},
            )
        ).all()
        assert len(rows) == 1

        # Wrong PIN -> 401, remains locked, failure audited.
        bad = await client.post("/api/v1/auth/unlock-pin", json={"pin": "000000"})
        assert bad.status_code == 401, bad.text
        locked_at = (
            await db.execute(
                text(
                    "SELECT locked_at FROM core_auth.active_shift_sessions WHERE id = :id"
                ),
                {"id": UUID(lock_session_id)},
            )
        ).scalar_one()
        assert locked_at is not None, "failed unlock must not clear locked_at"

        # Locking the terminal never commits or mutates the pending pairing diff.
        during_lock = (
            await db.execute(
                text(
                    "SELECT status, version, canvas_state FROM core_ai.pairing_sessions WHERE id = :id"
                ),
                {"id": UUID(session_id)},
            )
        ).mappings().first()
        assert during_lock["status"] == before_state["status"]
        assert during_lock["version"] == before_state["version"]
        assert as_dict(during_lock["canvas_state"]) == as_dict(before_state["canvas_state"])
        assert await fetch_staging_rows(db, org_id) == []

        # Correct PIN unlocks the same row; state preserved.
        good = await client.post("/api/v1/auth/unlock-pin", json={"pin": SHIFT_PIN})
        assert good.status_code == 200, good.text
        assert good.json()["session_id"] == lock_session_id
        after_unlock = (
            await db.execute(
                text(
                    "SELECT locked_at, is_active FROM core_auth.active_shift_sessions WHERE id = :id"
                ),
                {"id": UUID(lock_session_id)},
            )
        ).mappings().first()
        assert after_unlock["locked_at"] is None
        assert after_unlock["is_active"] is True

        # Re-lock then logout clears the lock flag and records auth_logout.
        lock3 = await client.post("/api/v1/auth/lock", json={"source_channel": "api"})
        assert lock3.status_code == 200, lock3.text
        logout = await client.post("/api/v1/auth/logout", json={"source_channel": "api"})
        assert logout.status_code == 200, logout.text
        after_logout = (
            await db.execute(
                text(
                    "SELECT locked_at, is_active FROM core_auth.active_shift_sessions WHERE id = :id"
                ),
                {"id": UUID(lock_session_id)},
            )
        ).mappings().first()
        assert after_logout["locked_at"] is None, "logout must clear terminal lock"

        # Still exactly one active session row for this user/facility.
        count = (
            await db.execute(
                text(
                    "SELECT count(*) FROM core_auth.active_shift_sessions "
                    "WHERE user_id = :u AND facility_id = :f AND is_active = TRUE"
                ),
                {"u": clinician, "f": fac_id},
            )
        ).scalar_one()
        assert int(count) == 1

        # No agent state was auto-committed or orphaned by auth boundaries.
        still_pending = (
            await db.execute(
                text(
                    "SELECT status, version, canvas_state FROM core_ai.pairing_sessions WHERE id = :id"
                ),
                {"id": UUID(session_id)},
            )
        ).mappings().first()
        assert still_pending["status"] == before_state["status"]
        assert still_pending["version"] == before_state["version"]
        assert as_dict(still_pending["canvas_state"]) == as_dict(before_state["canvas_state"])
        assert await fetch_staging_rows(db, org_id) == []
        assert await count_rows(db, "core_emar.medication_orders", org_id) == 0
        assert await count_rows(db, "core_emar.med_administrations", org_id) == 0

    # Auth boundary events are all present in the ledger hash chain.
    event_types = {
        row["event_type"] for row in await fetch_ledger_rows(db, org_id)
    }
    assert "session_locked" in event_types
    assert "session_unlock_failed" in event_types
    assert "session_unlocked_pin" in event_types
    assert "auth_logout" in event_types
    await verify_ledger_chain_for_org(db, org_id)


# ===========================================================================
# Scenario 8 — Opt-in live LLM structured-output smoke test
# ===========================================================================


def _live_llm_enabled() -> bool:
    raw = (
        os.environ.get("RUN_LIVE_LLM")
        or os.environ.get("SYMPHONY_LIVE_LLM")
        or ""
    ).strip().lower()
    return raw in {"1", "true", "yes", "on"}


def _resolve_live_llm_target() -> dict | None:
    """Resolve a real provider target from env / settings without guessing.

    Supports OpenRouter (OpenAI-compatible), NVIDIA NIM, Anthropic, Google, and
    OpenAI when explicitly configured. Returns None when nothing is configured.
    """
    provider = (os.environ.get("LYRIC_PROVIDER") or settings.LYRIC_PROVIDER or "").strip().lower()
    nim_key = settings.NVIDIA_NIM_API_KEY or os.environ.get("NVIDIA_NIM_API_KEY")
    anthropic_key = settings.ANTHROPIC_API_KEY or os.environ.get("ANTHROPIC_API_KEY")
    google_key = settings.GOOGLE_API_KEY or os.environ.get("GOOGLE_API_KEY")
    openai_key = settings.OPENAI_API_KEY or os.environ.get("OPENAI_API_KEY")
    openrouter_key = os.environ.get("OPENROUTER_API_KEY")
    lyric_model = settings.LYRIC_MODEL or os.environ.get("LYRIC_MODEL")

    if provider == "nvidia-nim" and nim_key:
        return {
            "provider": "nvidia-nim",
            "model": settings.NVIDIA_NIM_MODEL or os.environ.get("NVIDIA_NIM_MODEL") or lyric_model,
            "base_url": settings.NVIDIA_NIM_BASE_URL or os.environ.get("NVIDIA_NIM_BASE_URL"),
            "api_key": nim_key,
            "label": "nvidia-nim",
        }
    if provider == "anthropic" and anthropic_key:
        return {
            "provider": "anthropic",
            "model": lyric_model,
            "base_url": None,
            "api_key": anthropic_key,
            "label": "anthropic",
        }
    if provider == "google" and google_key:
        return {
            "provider": "google",
            "model": lyric_model,
            "base_url": None,
            "api_key": google_key,
            "label": "google",
        }
    if provider == "openai" and openai_key:
        return {
            "provider": "openai",
            "model": lyric_model or "gpt-4o-mini",
            "base_url": None,
            "api_key": openai_key,
            "label": "openai",
        }
    # OpenRouter / NIM fallbacks when Lyric provider is left at local.
    if openrouter_key:
        return {
            "provider": "openai",
            "model": os.environ.get("OPENROUTER_MODEL") or lyric_model or "openrouter/auto",
            "base_url": os.environ.get("OPENROUTER_BASE_URL") or "https://openrouter.ai/api",
            "api_key": openrouter_key,
            "label": "openrouter",
        }
    if nim_key:
        return {
            "provider": "nvidia-nim",
            "model": settings.NVIDIA_NIM_MODEL or os.environ.get("NVIDIA_NIM_MODEL") or lyric_model,
            "base_url": settings.NVIDIA_NIM_BASE_URL or os.environ.get("NVIDIA_NIM_BASE_URL"),
            "api_key": nim_key,
            "label": "nvidia-nim",
        }
    if openai_key:
        return {
            "provider": "openai",
            "model": lyric_model or "gpt-4o-mini",
            "base_url": None,
            "api_key": openai_key,
            "label": "openai",
        }
    return None


def _extract_json_object(raw_text: str) -> dict:
    """Parse a JSON object out of a model response, tolerating markdown fences."""
    text_out = (raw_text or "").strip()
    if text_out.startswith("```"):
        text_out = text_out.strip("`")
        if text_out.lower().startswith("json"):
            text_out = text_out[4:]
        text_out = text_out.strip()
    try:
        parsed = json.loads(text_out)
    except json.JSONDecodeError:
        start = text_out.find("{")
        end = text_out.rfind("}")
        assert start != -1 and end > start, f"no JSON object found in LLM output: {raw_text[:300]}"
        parsed = json.loads(text_out[start : end + 1])
    assert isinstance(parsed, dict), "LLM output must be a JSON object"
    return parsed


@pytest.mark.asyncio
@pytest.mark.live_llm
@pytest.mark.skipif(
    not _live_llm_enabled(),
    reason=(
        "Opt-in live LLM smoke test — set RUN_LIVE_LLM=1 and a configured "
        "OpenRouter / NVIDIA NIM / provider key to run"
    ),
)
async def test_live_llm_structured_order_draft_smoke(db, scratch):
    """When explicitly enabled, validate real structured JSON output from the
    configured provider against the stage_order_draft MCP input schema and stage
    it through the MCP boundary (staging_queue only, never live orders)."""
    from backend.app.api.v1.lyric import LyricLLMClient
    from backend.app.services.symphony_mcp import _TOOL_INPUT_SCHEMAS

    target = _resolve_live_llm_target()
    if target is None:
        pytest.skip(
            "RUN_LIVE_LLM enabled but no provider key configured "
            "(OPENROUTER_API_KEY / NVIDIA_NIM_API_KEY / OPENAI_API_KEY / ANTHROPIC_API_KEY)"
        )

    org_id = await seed_org(scratch, db, "Live LLM Org")
    fac_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id, full_name="Synthetic Live RN")
    admin_user = await seed_user(scratch, db, org_id, role="org_admin", full_name="Synthetic Admin")
    await seed_facility_role(db, user_id=user_id, facility_id=fac_id, role="rn", granted_by=admin_user)
    resident_id = await seed_resident(scratch, db, org_id, fac_id)
    agents = await ensure_builtin_agents(db, org_id)
    await seed_grant(
        db, org_id, fac_id, agents["med-safety-order"], user_id,
        allowed_actions=["stage_order_draft"],
    )
    token, _ = await mint_mcp_token(
        db, org_id, fac_id, agents["med-safety-order"], user_id, ALL_SCOPES
    )

    schema = _TOOL_INPUT_SCHEMAS["stage_order_draft"]
    required = schema["required"]
    allowed_keys = set(schema["properties"].keys())

    client_llm = LyricLLMClient(
        org_provider=target["provider"],
        org_model=target["model"],
        org_base_url=target["base_url"],
        org_api_key=target["api_key"],
    )
    messages = [
        {
            "role": "system",
            "content": (
                "You are a clinical medication order drafting assistant. "
                "Return ONLY a single JSON object matching the tool schema. "
                "Never output markdown fences, prose, or any hard-denied action."
            ),
        },
        {
            "role": "user",
            "content": (
                "Draft a synthetic medication order for synthetic resident "
                f"resident_id={resident_id} with Lisinopril 10 mg PO QD. "
                "Return JSON with keys: resident_id, medication_name, dose, route, frequency."
            ),
        },
    ]
    raw = await client_llm.complete(messages, temperature=0.0, max_tokens=400)
    assert isinstance(raw, str) and raw.strip(), (
        f"provider {target['label']} returned empty output"
    )
    parsed = _extract_json_object(raw)

    assert set(parsed.keys()).issubset(allowed_keys), f"unexpected keys: {sorted(parsed.keys())}"
    for key in required:
        assert key in parsed, f"missing required key {key} in LLM output: {parsed}"
        assert isinstance(parsed[key], str) and parsed[key].strip(), (
            f"{key} must be a non-empty string, got {parsed[key]!r}"
        )
    assert parsed["resident_id"] == str(resident_id)
    assert not any(
        bad in json.dumps(parsed).lower() for bad in ("sign_mar", "administer_med", "delete_audit")
    )

    # Stage the real structured output through the MCP boundary.
    stage_args = {k: v for k, v in parsed.items() if k in allowed_keys}
    ctx = make_ctx(org_id, fac_id, user_id, "rn")
    async with asgi_client(db, ctx) as client:
        resp = await mcp_http_call(client, token, mcp_rpc_body("stage_order_draft", stage_args))
        assert resp.status_code == 200, resp.text
        result = resp.json()["result"]
        assert result["status"] == "pending_clinical_review"

    rows = await fetch_staging_rows(db, org_id)
    assert len(rows) == 1
    assert rows[0]["status"] == "pending_clinical_review"
    payload = as_dict(rows[0]["payload"])
    assert payload["medication_name"] == parsed["medication_name"]
    assert payload["resident_id"] == str(resident_id)
    assert await count_rows(db, "core_emar.medication_orders", org_id) == 0
    assert await count_rows(db, "core_emar.med_administrations", org_id) == 0
    await verify_ledger_chain_for_org(db, org_id)


# ===========================================================================
# Governance guardrails — cross-facility agent runs & witness facility scope
# ===========================================================================


@pytest.mark.asyncio
async def test_agent_runs_endpoint_blocks_cross_facility_caller(db, scratch):
    """POST /api/v1/agentic/runs with a facility_id outside the caller's active
    assignments (same org) must 403 before any run row or provenance is
    created, and must record the denial in the audit ledger."""
    org_id = await seed_org(scratch, db, "REST Cross-Facility Org")
    fac_a = await seed_facility(scratch, db, org_id, name="REST Fac A")
    fac_b = await seed_facility(scratch, db, org_id, name="REST Fac B")
    admin = await seed_user(scratch, db, org_id, role="org_admin", full_name="REST Admin")
    rn = await seed_user(scratch, db, org_id, full_name="REST RN")
    await seed_facility_role(db, user_id=rn, facility_id=fac_a, role="rn", granted_by=admin)
    agents = await ensure_builtin_agents(db, org_id)
    # A valid grant exists at facility B (for the RN) — denial must come from
    # caller facility scope, not from a missing grant.
    await seed_grant(
        db, org_id, fac_b, agents["radar-surveillance"], rn, allowed_actions=["vitals.read"]
    )
    await _set_session_gucs(db, org_id=org_id, facility_id=fac_a, user_id=rn, role="rn")
    ctx = make_ctx(org_id, fac_a, rn, "rn")

    async with asgi_client(db, ctx) as client:
        r = await client.post(
            "/api/v1/agentic/runs",
            json={
                "workflow_type": "order_review",
                "agent_keys": ["radar-surveillance"],
                "facility_id": str(fac_b),
                "input_summary": {},
            },
        )
        assert r.status_code == 403, r.text
        assert "not assigned to facility" in r.json()["detail"].lower()

    runs_at_b = await count_rows(db, "core_ai.agent_runs", org_id)
    rows_b = (
        await db.execute(
            text("SELECT count(*) FROM core_ai.agent_runs WHERE org_id = :o AND facility_id = :f"),
            {"o": org_id, "f": fac_b},
        )
    ).scalar_one()
    assert int(rows_b) == 0 and runs_at_b == 0

    ledger = await fetch_ledger_rows(db, org_id, table_name="agent_policy_gateway")
    nvs = [as_dict(row["new_values"]) for row in ledger]
    assert any(
        nv.get("reason") == "facility_scope_mismatch" and nv.get("action") == "agent.run"
        for nv in nvs
    ), ledger
    await verify_ledger_chain_for_org(db, org_id)


@pytest.mark.asyncio
async def test_witness_must_be_active_clinician_assigned_to_same_facility(db, scratch):
    """Witness co-sign gate: a user with a clinical role at a DIFFERENT facility
    (same org) or an inactive assignment can never witness a controlled
    administration. Denied attempts write no administration row or ledger
    entry; a valid same-facility active witness still succeeds."""
    org_id = await seed_org(scratch, db, "Witness Facility Scope Org")
    fac_a = await seed_facility(scratch, db, org_id, name="Witness Fac A", require_witness=True)
    fac_b = await seed_facility(scratch, db, org_id, name="Witness Fac B")
    clinician = await seed_user(scratch, db, org_id, full_name="Witness Clinician RN")
    other_fac_witness = await seed_user(
        scratch, db, org_id, full_name="Other Facility Witness RN", pin=WITNESS_PIN
    )
    inactive_witness = await seed_user(
        scratch, db, org_id, full_name="Inactive Witness RN", pin=WITNESS_PIN
    )
    local_witness = await seed_user(
        scratch, db, org_id, full_name="Local Witness RN", pin=WITNESS_PIN
    )
    admin = await seed_user(scratch, db, org_id, role="org_admin", full_name="Witness Admin")
    await seed_facility_role(db, user_id=clinician, facility_id=fac_a, role="rn", granted_by=admin)
    await seed_facility_role(db, user_id=other_fac_witness, facility_id=fac_b, role="rn", granted_by=admin)
    await seed_facility_role(db, user_id=inactive_witness, facility_id=fac_a, role="rn", granted_by=admin)
    await seed_facility_role(db, user_id=local_witness, facility_id=fac_a, role="rn", granted_by=admin)
    await db.execute(
        text(
            "UPDATE core_auth.user_facility_roles SET is_active = FALSE "
            "WHERE user_id = :u AND facility_id = :f"
        ),
        {"u": inactive_witness, "f": fac_a},
    )
    await db.commit()

    resident = await seed_resident(scratch, db, org_id, fac_a)
    order_id = await seed_order(
        scratch, db, org_id, fac_a, resident,
        created_by=clinician, reviewed_by=clinician, order_source="manual_entry",
        medication_name="Synthetic Oxycodone IR", is_controlled=True, dea_schedule="C-II",
    )
    ctx = make_ctx(org_id, fac_a, clinician, "rn")
    async with asgi_client(db, ctx) as client:
        # Clinical role only at a different facility -> rejected.
        r = await client.post(
            "/api/v1/emar/administer",
            json=admin_payload(
                order_id, dose_given="5 mg",
                witness_id=str(other_fac_witness), witness_pin=WITNESS_PIN,
            ),
        )
        assert r.status_code == 403, r.text
        assert "witness must be an active clinical staff member assigned to this facility" in r.json()["detail"].lower()

        # Assignment present but inactive -> rejected.
        r = await client.post(
            "/api/v1/emar/administer",
            json=admin_payload(
                order_id, dose_given="5 mg",
                witness_id=str(inactive_witness), witness_pin=WITNESS_PIN,
            ),
        )
        assert r.status_code == 403, r.text
        assert "witness must be an active clinical staff member assigned to this facility" in r.json()["detail"].lower()

        assert await count_rows(db, "core_emar.med_administrations", org_id) == 0
        denied_ledger = await fetch_ledger_rows(
            db, org_id, table_name="core_emar.med_administrations"
        )
        assert denied_ledger == []

        # Valid active same-facility witness -> 200, stamped, audited.
        r = await client.post(
            "/api/v1/emar/administer",
            json=admin_payload(
                order_id, dose_given="5 mg",
                witness_id=str(local_witness), witness_pin=WITNESS_PIN,
                witness_name="Local Witness RN",
            ),
        )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["witnessed_by"] == str(local_witness)

    assert await count_rows(db, "core_emar.med_administrations", org_id) == 1
    c2_rows = await fetch_ledger_rows(
        db, org_id, table_name="core_emar.med_administrations",
        event_type="medication_administered_c2",
    )
    assert len(c2_rows) == 1
    assert as_dict(c2_rows[0]["new_values"]).get("witnessed_by") == str(local_witness)
    await verify_ledger_chain_for_org(db, org_id)
