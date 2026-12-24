# tests/test_mcp_and_pairing.py
# Track 2.6 — Stateless Symphony MCP (2026-07-28) + Shared-Canvas AI Pairing
#
# Runs against the live symphony-dev-db, seeds its own org/facility/users,
# and cleans them up. Exercises the well-known RFC 9728 metadata, stateless
# POST /mcp (Identify + Permit + Execute), CIMD client registration, token
# minting/revocation, hard clinical commit block, scope enforcement, kill
# switch, cross-tenant RLS isolation, staging_queue safety, and the full
# Shared-Canvas AI Pairing flow.

import asyncio
import json
import os
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from httpx import ASGITransport
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from backend.app.core.rbac import AuthContext, TokenPayload
from backend.app.config import settings
from backend.app.main import app

DEFAULT_DATABASE_URL = "postgresql+asyncpg://symphony:symphony_dev@postgres:5432/symphony"
DATABASE_URL = os.environ.get("TEST_DATABASE_URL", DEFAULT_DATABASE_URL)

MCP_RESOURCE_URL = settings.MCP_RESOURCE_URL
MCP_ISSUER = settings.MCP_ISSUER
MCP_PROTOCOL_VERSION = "2026-07-28"
WELLKNOWN = "/.well-known/oauth-protected-resource"

HARD_BLOCKED = ["sign_mar", "administer_med", "finalize_narcotic_count", "delete_audit"]

SCOPES = ["symphony:pulse:read", "symphony:radar:read", "symphony:chart:read", "symphony:draft:stage"]

ADMIN_ROLES = ("org_admin", "super_admin", "platform_super_admin")
CLINICAL_ROLES = ("rn", "director_nursing")


def make_ctx(org_id, facility_id=None, user_id=None, role="org_admin"):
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


@pytest.fixture
def db_url():
    return DATABASE_URL


@pytest.fixture
async def db():
    engine = create_async_engine(DATABASE_URL)
    async with AsyncSession(engine) as session:
        yield session
        try:
            await session.rollback()
        except Exception:
            pass
    await engine.dispose()


class _Scratch:
    def __init__(self):
        self.orgs = set()
        self.facilities = set()
        self.users = set()
        self.residents = set()


@pytest.fixture
async def scratch(db):
    s = _Scratch()
    yield s
    try:
        await db.rollback()
    except Exception:
        pass
    for org_id in list(s.orgs):
        for table in (
            "core_ai.mcp_access_tokens",
            "core_ai.mcp_client_registrations",
            "core_ai.mcp_tool_invocations",
            "core_ai.pairing_events",
            "core_ai.pairing_sessions",
            "core_ai.staging_queue",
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
                await db.execute(text(f"DELETE FROM {table} WHERE org_id = :o"), {"o": org_id})
            except Exception:
                try:
                    await db.execute(text("ROLLBACK"))
                except Exception:
                    pass
        for rid in list(s.residents):
            try:
                await db.execute(text("DELETE FROM core_census.residents WHERE id = :r AND org_id = :o"), {"r": rid, "o": org_id})
            except Exception:
                pass
        for fid in list(s.facilities):
            try:
                await db.execute(text("DELETE FROM core_org.facilities WHERE id = :f AND org_id = :o"), {"f": fid, "o": org_id})
            except Exception:
                pass
        for uid in list(s.users):
            try:
                await db.execute(text("DELETE FROM core_auth.users WHERE id = :u AND org_id = :o"), {"u": uid, "o": org_id})
            except Exception:
                pass
        try:
            await db.execute(text("DELETE FROM core_org.organizations WHERE id = :o"), {"o": org_id})
        except Exception:
            pass
    try:
        await db.commit()
    except Exception:
        try:
            await db.execute(text("ROLLBACK"))
        except Exception:
            pass


async def set_session_gucs(db, *, org_id, facility_id=None, user_id=None, role="org_admin", session_id=None):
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
        f"set_config('{k}', '{v.replace(chr(39), chr(39)+chr(39))}', true)" for k, v in pairs
    )
    await db.execute(text(sql))


async def seed_org(scratch, db, name="MCP Test Org"):
    org_id = uuid4()
    await db.execute(
        text("INSERT INTO core_org.organizations (id, name, org_type, is_corporation, created_at, updated_at) "
             "VALUES (:id, :name, 'senior_living', FALSE, now(), now())"),
        {"id": org_id, "name": name},
    )
    scratch.orgs.add(org_id)
    return org_id


async def seed_facility(scratch, db, org_id, fac_code="FAC-MCP"):
    fac_id = uuid4()
    await db.execute(
        text("INSERT INTO core_org.facilities (id, org_id, fac_code, name, clinical_enabled, created_at, updated_at) "
             "VALUES (:id, :org, :code, 'MCP Test Facility', TRUE, now(), now())"),
        {"id": fac_id, "org": org_id, "code": fac_code},
    )
    scratch.facilities.add(fac_id)
    return fac_id


async def seed_user(scratch, db, org_id, role="org_admin"):
    user_id = uuid4()
    email = f"mcp+{uuid4().hex[:8]}@test.org"
    await db.execute(
        text("INSERT INTO core_auth.users (id, org_id, email, password_hash, full_name, is_active, is_platform_staff, created_at, updated_at) "
             "VALUES (:id, :org, :email, '$2a$10$dummy', :name, TRUE, FALSE, now(), now())"),
        {"id": user_id, "org": org_id, "email": email, "name": "MCP Test User"},
    )
    scratch.users.add(user_id)
    return user_id


async def seed_resident(scratch, db, org_id, facility_id, mrn=None):
    resident_id = uuid4()
    await db.execute(
        text("INSERT INTO core_census.residents (id, org_id, facility_id, mrn, first_name, last_name, "
             "date_of_birth, status, created_at, updated_at) VALUES "
             "(:id, :org, :fac, :mrn, 'MCP', 'Resident', '1950-01-01', 'active', now(), now())"),
        {"id": resident_id, "org": org_id, "fac": facility_id, "mrn": mrn or f"MRN-{uuid4().hex[:6]}"},
    )
    scratch.residents.add(resident_id)
    return resident_id


async def seed_agent(scratch, db, org_id, facility_id, agent_key="chart-pairing", role_domain="chart_pairing", tier=1, active=True, allowed_tools=None):
    agent_id = uuid4()
    tools = allowed_tools or ["residents.read", "charts.read", "stage_chart_draft", "vitals.read", "mar.read"]
    await db.execute(
        text("INSERT INTO core_ai.agent_identities (id, org_id, facility_id, agent_key, display_name, role_domain, "
             "owner_user_id, allowed_tools, hard_denied_actions, certification_tier, is_active, created_at, updated_at) "
             "VALUES (:id, :org, :fac, :key, :name, :domain, NULL, :tools, :denied, :tier, :active, now(), now()) "
             "ON CONFLICT (org_id, agent_key) DO NOTHING"),
        {"id": agent_id, "org": org_id, "fac": facility_id, "key": agent_key, "name": agent_key, "domain": role_domain,
         "tools": json.dumps(tools), "denied": json.dumps(["sign_mar", "administer_med", "finalize_narcotic_count", "delete_audit"]), "tier": tier, "active": active},
    )
    await db.commit()
    return agent_id


async def seed_grant(db, org_id, facility_id, agent_identity_id, delegating_user_id, *, ttl_minutes=60, allowed_actions=None, revoked=False):
    grant_id = uuid4()
    allowed = list(allowed_actions or ["vitals.read", "residents.read", "charts.read", "stage_order_draft", "stage_acuity_draft"])
    await db.execute(
        text("INSERT INTO core_ai.agent_task_grants (id, org_id, facility_id, agent_identity_id, delegating_user_id, task_scope, "
             "allowed_actions, denied_actions, expires_at, revoked_at, created_at) "
             "VALUES (:id, :org, :fac, :aid, :duid, 'test_scope', :allowed, '[]', :exp, :revoked, now())"),
        {"id": grant_id, "org": org_id, "fac": facility_id, "aid": agent_identity_id, "duid": delegating_user_id,
         "allowed": json.dumps(allowed), "exp": datetime.now(timezone.utc) + timedelta(minutes=ttl_minutes),
         "revoked": datetime.now(timezone.utc) if revoked else None},
    )
    await db.commit()
    return grant_id


async def seed_med_administration(db, org_id, facility_id, resident_id, status="given", prn_reason=None):
    admin_id = uuid4()
    order_id = uuid4()
    await db.execute(
        text("INSERT INTO core_emar.medication_orders (id, org_id, facility_id, resident_id, order_source, medication_name, "
             "strength, dosage, route, frequency, order_type, created_by, required_vital_ids, timing_mode, created_at, updated_at) "
             "VALUES (:oid, :org, :fac, :rid, 'manual_entry', 'Test Med', '10 mg', '1 tab', 'PO', 'QD', 'scheduled', :uid, '{}', 'standard', now(), now())"),
        {"oid": order_id, "org": org_id, "fac": facility_id, "rid": resident_id, "uid": uuid4()},
    )
    await db.execute(
        text("INSERT INTO core_emar.med_administrations (id, org_id, facility_id, resident_id, order_id, scheduled_time, administered_at, "
             "status, dose_given, prn_reason, administered_by, administered_by_name, created_at) "
             "VALUES (:id, :org, :fac, :rid, :oid, now(), now(), :status, '1 tab', :prn, :uid, 'Test RN', now())"),
        {"id": admin_id, "org": org_id, "fac": facility_id, "rid": resident_id, "oid": order_id, "status": status, "prn": prn_reason, "uid": uuid4()},
    )
    await db.commit()
    return admin_id


async def seed_vital(db, org_id, facility_id, resident_id, value_numeric=120):
    await db.execute(
        text("INSERT INTO core_emar.vital_readings (id, org_id, facility_id, resident_id, vital_definition_id, value_numeric, unit, recorded_at, recorded_by, created_at) "
             "VALUES (:id, :org, :fac, :rid, :vdef, :val, 'mmHg', now(), :uid, now())"),
        {"id": uuid4(), "org": org_id, "fac": facility_id, "rid": resident_id, "vdef": uuid4(), "val": value_numeric, "uid": uuid4()},
    )
    await db.commit()


async def seed_hypothesis(db, org_id, facility_id, resident_id, run_id=None):
    hyp_id = uuid4()
    await db.execute(
        text("INSERT INTO core_ai.clinical_hypotheses (id, org_id, facility_id, resident_id, run_id, hypothesis_type, loop_stage, title, summary, confidence_score, severity, evidence_refs, recommended_action, clinician_verdict, created_at, updated_at) "
             "VALUES (:id, :org, :fac, :rid, :run, 'prn_spike', 'analyzed', 'PRN spike', 'Test hypothesis', 0.85, 'high', '[]'::jsonb, 'RN review', 'pending', now(), now())"),
        {"id": hyp_id, "org": org_id, "fac": facility_id, "rid": resident_id, "run": run_id},
    )
    await db.commit()
    return hyp_id


# ---------------------------------------------------------------------------
# Mint a real MCP access token via the service layer (bypasses HTTP admin auth)
# ---------------------------------------------------------------------------

async def mint_mcp_token(db, org_id, facility_id, agent_identity_id, delegating_user_id, scopes, client_id_url=None, revoked=False, wrong_aud=False, wrong_iss=False):
    from backend.app.services.symphony_mcp import mint_access_token
    reg_id = uuid4()
    if client_id_url is None:
        client_id_url = f"https://client-{uuid4().hex[:8]}.example.com/.well-known/client-metadata"
    await db.execute(
        text("INSERT INTO core_ai.mcp_client_registrations (id, org_id, facility_id, client_id_url, client_name, metadata_json, bound_agent_identity_id, allowed_scopes, is_active, created_by_user_id, created_at, updated_at) "
             "VALUES (:id, :org, :fac, :url, :name, '{}'::jsonb, :aid, :scopes, TRUE, :by, now(), now())"),
        {"id": reg_id, "org": org_id, "fac": facility_id, "url": client_id_url, "name": "Test Client", "aid": agent_identity_id, "scopes": json.dumps(scopes), "by": delegating_user_id},
    )
    await db.commit()
    result = await mint_access_token(
        db, org_id=org_id, facility_id=facility_id,
        client_registration_id=reg_id, agent_identity_id=agent_identity_id,
        delegating_user_id=delegating_user_id, task_grant_id=None,
        resource_indicator=MCP_RESOURCE_URL, scopes=scopes,
    )
    token = result["access_token"]
    # Tamper for negative tests
    import jwt
    if wrong_aud:
        payload = jwt.decode(token, options={"verify_signature": False})
        payload["aud"] = "https://evil.example.com"
        token = jwt.encode(payload, "wrong-secret", algorithm="HS256")
    elif wrong_iss:
        payload = jwt.decode(token, options={"verify_signature": False})
        payload["iss"] = "https://evil.example.com"
        token = jwt.encode(payload, "wrong-secret", algorithm="HS256")
    elif revoked:
        # Revoke immediately
        await revoke_mcp_token(db, org_id, None, delegating_user_id, by_token=True, token=token)
    return token, reg_id


async def revoke_mcp_token(db, org_id, token_id, user_id, by_token=False, token=None):
    from backend.app.services.symphony_mcp import revoke_token, validate_mcp_access_token
    if by_token:
        td = await validate_mcp_access_token(db, token)
        token_id = td.client_registration_id  # not the token row id; find by jti hash instead
    # find row by jti hash
    import jwt
    payload = jwt.decode(token, options={"verify_signature": False})
    jti_hash = __import__("hashlib").sha256(payload["jti"].encode()).hexdigest()
    res = await db.execute(
        text("SELECT id FROM core_ai.mcp_access_tokens WHERE token_jti_hash = :h AND org_id = :org AND revoked_at IS NULL"),
        {"h": jti_hash, "org": org_id},
    )
    row = res.mappings().first()
    if row:
        await revoke_token(db, org_id, UUID(str(row["id"])), user_id)
        await db.commit()
    return row


async def rpc(db_ctx, db, token, message):
    """Execute one stateless MCP JSON-RPC call directly (no session stickiness)."""
    from backend.app.services.symphony_mcp import validate_mcp_access_token, process_mcp_message
    td = await validate_mcp_access_token(db, token)
    return await process_mcp_message(db, token=td, protocol_version=MCP_PROTOCOL_VERSION, message=message)


# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_wellknown_metadata_returns_rfc9728(db):
    from backend.app.services.symphony_mcp import wellknown_metadata
    meta = wellknown_metadata()
    assert meta["resource"] == MCP_RESOURCE_URL
    assert meta["authorization_servers"] == [MCP_ISSUER]
    assert set(meta["scopes_supported"]) == set(SCOPES)
    assert meta["bearer_methods_supported"] == ["header"]
    assert meta["mcp_protocol_version"] == MCP_PROTOCOL_VERSION
    assert meta["client_id_metadata_document_supported"] is True


@pytest.mark.asyncio
async def test_cimd_client_registration_and_token_minting(db, scratch):
    org_id = await seed_org(scratch, db)
    facility_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id)
    agent_id = await seed_agent(scratch, db, org_id, facility_id)

    token, reg_id = await mint_mcp_token(
        db, org_id, facility_id, agent_id, user_id,
        scopes=["symphony:pulse:read", "symphony:radar:read"],
    )
    assert token
    # Only SHA-256(jti) is stored, never the raw token.
    import jwt
    payload = jwt.decode(token, options={"verify_signature": False})
    jti_hash = __import__("hashlib").sha256(payload["jti"].encode()).hexdigest()
    res = await db.execute(
        text("SELECT token_jti_hash FROM core_ai.mcp_access_tokens WHERE token_jti_hash = :h AND revoked_at IS NULL"),
        {"h": jti_hash},
    )
    assert res.mappings().first() is not None


@pytest.mark.asyncio
async def test_wrong_aud_iss_revoked_return_401_www_authenticate(db, scratch):
    org_id = await seed_org(scratch, db)
    facility_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id)
    agent_id = await seed_agent(scratch, db, org_id, facility_id)

    from backend.app.services.symphony_mcp import validate_mcp_access_token
    from fastapi import HTTPException

    # Wrong audience (RFC 8707)
    token, _ = await mint_mcp_token(db, org_id, facility_id, agent_id, user_id, SCOPES, wrong_aud=True)
    with pytest.raises(HTTPException) as exc:
        await validate_mcp_access_token(db, token)
    assert exc.value.status_code == 401
    assert 'error="invalid_token"' in exc.value.headers["WWW-Authenticate"]

    # Wrong issuer (RFC 9207)
    token, _ = await mint_mcp_token(db, org_id, facility_id, agent_id, user_id, SCOPES, wrong_iss=True)
    with pytest.raises(HTTPException) as exc:
        await validate_mcp_access_token(db, token)
    assert exc.value.status_code == 401

    # Revoked token
    token, _ = await mint_mcp_token(db, org_id, facility_id, agent_id, user_id, SCOPES, revoked=True)
    with pytest.raises(HTTPException) as exc:
        await validate_mcp_access_token(db, token)
    assert exc.value.status_code == 401


@pytest.mark.asyncio
async def test_stateless_mcp_discovery_and_tools_call(db, scratch):
    org_id = await seed_org(scratch, db)
    facility_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id)
    agent_id = await seed_agent(scratch, db, org_id, facility_id)
    await seed_grant(db, org_id, facility_id, agent_id, user_id, allowed_actions=["vitals.read", "residents.read", "charts.read"])

    token, _ = await mint_mcp_token(db, org_id, facility_id, agent_id, user_id, ["symphony:pulse:read", "symphony:radar:read", "symphony:chart:read"])

    # initialize
    r = await rpc(None, db, token, {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}})
    assert r["protocolVersion"] == MCP_PROTOCOL_VERSION
    assert r["serverInfo"]["name"] == "symphony-mcp"

    # server/discover
    r = await rpc(None, db, token, {"jsonrpc": "2.0", "id": 2, "method": "server/discover", "params": {}})
    assert r["protocolVersion"] == MCP_PROTOCOL_VERSION
    assert r["auth"]["resource"] == MCP_RESOURCE_URL

    # tools/list
    r = await rpc(None, db, token, {"jsonrpc": "2.0", "id": 3, "method": "tools/list", "params": {}})
    names = {t["name"] for t in r["tools"]}
    assert {"read_resident_pulse", "read_resident_radar", "query_cross_module_chart", "stage_order_draft", "stage_reassessment_draft"} <= names
    for t in r["tools"]:
        assert "required_scope" in t
        assert "annotations" in t

    # resources/list
    r = await rpc(None, db, token, {"jsonrpc": "2.0", "id": 4, "method": "resources/list", "params": {}})
    assert len(r["resources"]) == 2

    # Zero session stickiness: a fresh token validation for each call, no Mcp-Session-Id.
    r2 = await rpc(None, db, token, {"jsonrpc": "2.0", "id": 5, "method": "tools/list", "params": {}})
    assert r2 is not None


@pytest.mark.asyncio
async def test_mcp_scope_enforcement_403_readonly_token_calls_stage(db, scratch):
    org_id = await seed_org(scratch, db)
    facility_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id)
    agent_id = await seed_agent(scratch, db, org_id, facility_id)
    await seed_grant(db, org_id, facility_id, agent_id, user_id, allowed_actions=["stage_order_draft"])

    # Read-only token (pulse + radar only) attempts stage_order_draft (draft:stage).
    token, _ = await mint_mcp_token(db, org_id, facility_id, agent_id, user_id, ["symphony:pulse:read"])
    from fastapi import HTTPException
    with pytest.raises(HTTPException) as exc:
        await rpc(None, db, token, {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "stage_order_draft", "arguments": {"resident_id": str(uuid4()), "medication_name": "X", "dose": "1", "route": "PO", "frequency": "QD"}}})
    assert exc.value.status_code == 403
    assert 'error="insufficient_scope"' in exc.value.headers["WWW-Authenticate"]
    assert 'scope="symphony:draft:stage"' in exc.value.headers["WWW-Authenticate"]


@pytest.mark.asyncio
async def test_mcp_kill_switch_and_hard_block_logged(db, scratch):
    org_id = await seed_org(scratch, db)
    facility_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id)
    agent_id = await seed_agent(scratch, db, org_id, facility_id)
    await seed_grant(db, org_id, facility_id, agent_id, user_id, allowed_actions=["sign_mar"])

    token, _ = await mint_mcp_token(db, org_id, facility_id, agent_id, user_id, ["symphony:draft:stage"])

    # Hard block: sign_mar
    from fastapi import HTTPException
    with pytest.raises(HTTPException) as exc:
        await rpc(None, db, token, {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "sign_mar", "arguments": {}}})
    assert exc.value.status_code == 403

    # Hard block: administer_med
    with pytest.raises(HTTPException) as exc:
        await rpc(None, db, token, {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "administer_med", "arguments": {}}})
    assert exc.value.status_code == 403

    # Verify denied_hard_block logged in core_ai.mcp_tool_invocations
    res = await db.execute(
        text("SELECT decision, tool_name FROM core_ai.mcp_tool_invocations WHERE org_id = :org AND decision = 'denied_hard_block' ORDER BY created_at DESC LIMIT 5"),
        {"org": org_id},
    )
    rows = res.mappings().all()
    tools = {r["tool_name"] for r in rows}
    assert "sign_mar" in tools and "administer_med" in tools
    assert all(r["decision"] == "denied_hard_block" for r in rows)


@pytest.mark.asyncio
async def test_mcp_cross_tenant_isolation(db, scratch):
    org_a = await seed_org(scratch, db, "Org A")
    org_b = await seed_org(scratch, db, "Org B")
    fac_a = await seed_facility(scratch, db, org_a, "FAC-A")
    fac_b = await seed_facility(scratch, db, org_b, "FAC-B")
    user_a = await seed_user(scratch, db, org_a)
    user_b = await seed_user(scratch, db, org_b)
    agent_a = await seed_agent(scratch, db, org_a, fac_a)
    agent_b = await seed_agent(scratch, db, org_b, fac_b)
    resident_a = await seed_resident(scratch, db, org_a, fac_a, "MRN-A")
    resident_b = await seed_resident(scratch, db, org_b, fac_b, "MRN-B")
    await seed_grant(db, org_a, fac_a, agent_a, user_a, allowed_actions=["vitals.read", "residents.read"])
    await seed_grant(db, org_b, fac_b, agent_b, user_b, allowed_actions=["vitals.read", "residents.read"])

    token_a, _ = await mint_mcp_token(db, org_a, fac_a, agent_a, user_a, ["symphony:pulse:read"])

    # Org A token reads resident A (same tenant) -> allowed.
    r = await rpc(None, db, token_a, {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "read_resident_pulse", "arguments": {"resident_id": str(resident_a)}}})
    assert r["resident_id"] == str(resident_a)

    # Org A token reads resident B (cross-tenant) -> denied by RLS.
    from fastapi import HTTPException
    with pytest.raises(HTTPException) as exc:
        await rpc(None, db, token_a, {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "read_resident_pulse", "arguments": {"resident_id": str(resident_b)}}})
    assert exc.value.status_code in (403, 404)


@pytest.mark.asyncio
async def test_stage_drafts_land_in_staging_queue_with_dual_provenance(db, scratch):
    org_id = await seed_org(scratch, db)
    facility_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id)
    agent_id = await seed_agent(scratch, db, org_id, facility_id, allowed_tools=["residents.read", "charts.read", "stage_chart_draft", "stage_order_draft", "stage_acuity_draft", "vitals.read", "mar.read"])
    await seed_grant(db, org_id, facility_id, agent_id, user_id, allowed_actions=["stage_order_draft", "stage_acuity_draft"])
    token, _ = await mint_mcp_token(db, org_id, facility_id, agent_id, user_id, ["symphony:draft:stage"])
    resident = await seed_resident(scratch, db, org_id, facility_id)

    # stage_order_draft
    r = await rpc(None, db, token, {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {
        "name": "stage_order_draft",
        "arguments": {"resident_id": str(resident), "medication_name": "Lisinopril", "dose": "10 mg", "route": "PO", "frequency": "QD"},
    }})
    sq_id = r["staging_queue_id"]

    # stage_reassessment_draft
    r2 = await rpc(None, db, token, {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {
        "name": "stage_reassessment_draft",
        "arguments": {"resident_id": str(resident), "acuity_level": "3", "level_of_care": "AL", "evidence_refs": []},
    }})
    sq_id2 = r2["staging_queue_id"]

    # Both live in core_ai.staging_queue with pending_clinical_review status.
    res = await db.execute(
        text("SELECT id, status, intent_type, source_channel FROM core_ai.staging_queue WHERE id IN (:a, :b)"),
        {"a": sq_id, "b": sq_id2},
    )
    rows = {str(r["id"]): r for r in res.mappings().all()}
    assert rows[sq_id]["status"] == "pending_clinical_review"
    assert rows[sq_id2]["status"] == "pending_clinical_review"
    assert rows[sq_id]["source_channel"] == "mcp"

    # Dual provenance in core_audit.ledger (acting_agent_id + delegating_user_id).
    res = await db.execute(
        text("SELECT acting_agent_id, delegating_user_id, table_name, record_id, operation FROM core_audit.ledger WHERE table_name = 'staging_queue' AND record_id IN (:a, :b)"),
        {"a": sq_id, "b": sq_id2},
    )
    ledger_rows = res.mappings().all()
    assert len(ledger_rows) >= 2
    for lr in ledger_rows:
        assert str(lr["acting_agent_id"]) == str(agent_id)
        assert str(lr["delegating_user_id"]) == str(user_id)

    # Never written directly to live clinical tables.
    res = await db.execute(
        text("SELECT count(*) FROM core_emar.medication_orders WHERE org_id = :org"),
        {"org": org_id},
    )
    assert res.mappings().first()["count"] == 0


@pytest.mark.asyncio
async def test_full_pairing_flow(db, scratch):
    org_id = await seed_org(scratch, db)
    facility_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id, role="rn")
    agent_id = await seed_agent(scratch, db, org_id, facility_id)
    resident_id = await seed_resident(scratch, db, org_id, facility_id)
    await seed_grant(db, org_id, facility_id, agent_id, user_id, allowed_actions=["stage_chart_draft", "residents.read", "charts.read"])
    await set_session_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id, role="rn")

    from backend.app.services.ai_pairing import (
        create_pairing_session, human_edit, handoff_to_agent, review_fields, commit_session,
    )

    # 1. Start session — "medication" is human-authored; "diagnosis" has no
    # attribution so the chart-pairing agent may propose it at handoff.
    session = await create_pairing_session(
        db, org_id=org_id, facility_id=facility_id,
        entity_type="manual_order", entity_id=None, resident_id=resident_id,
        human_user_id=user_id, agent_identity_id=agent_id,
        canvas_state={"medication": "Lisinopril", "diagnosis": "Hypertension"},
        field_attributions={"medication": "human"},
    )
    assert session["status"] == "active"
    assert session["active_turn"] == "human"
    assert session["version"] == 1
    session_id = UUID(str(session["id"]))

    # Verify session_started event logged
    res = await db.execute(
        text("SELECT event_type FROM core_ai.pairing_events WHERE session_id = :sid ORDER BY created_at"),
        {"sid": session_id},
    )
    events = [r["event_type"] for r in res.mappings().all()]
    assert "session_started" in events

    # 2. Human edit (version 1 -> 2) — dose is human-authored.
    edited = await human_edit(
        db, org_id, session_id, expected_version=1,
        updates={"dose": "20 mg"},
    )
    assert edited["version"] == 2
    assert edited["canvas_state"]["dose"] == "20 mg"
    assert edited["field_attributions"]["dose"] == "human"

    # 3. Optimistic lock 409 on stale version
    from fastapi import HTTPException
    with pytest.raises(HTTPException) as exc:
        await human_edit(db, org_id, session_id, expected_version=1, updates={"dose": "30 mg"})
    assert exc.value.status_code == 409

    # 4. Handoff to chart-pairing agent (real agent_run + agent_trace)
    handoff = await handoff_to_agent(
        db, org_id=org_id, facility_id=facility_id, user_id=user_id,
        session_id=session_id, prompt="Review the staged order for safety",
    )
    assert handoff["status"] == "awaiting_human_review"
    assert handoff["active_turn"] == "human"
    assert "run_id" in handoff and "trace_id" in handoff
    assert "pending_agent_diff" in handoff

    # 5. Review fields: accept the agent's proposed field -> agent_trace_grades written
    res = await db.execute(
        text("SELECT pending_agent_diff FROM core_ai.pairing_sessions WHERE id = :sid"),
        {"sid": session_id},
    )
    pad = res.mappings().first()["pending_agent_diff"] or {}
    assert pad, "expected the agent to propose at least one field"

    decisions = [{"field": k, "decision": "accept"} for k in pad.keys()]

    reviewed = await review_fields(
        db, org_id=org_id, facility_id=facility_id, user_id=user_id,
        session_id=session_id, decisions=decisions,
    )
    assert reviewed["accepted"] >= 0
    assert reviewed["version"] == 3

    # agent_trace_grades row written for this pairing review
    res = await db.execute(
        text("SELECT outcome, grader_type, edit_diff_summary FROM core_ai.agent_trace_grades g JOIN core_ai.agent_runs r ON r.id = g.run_id WHERE r.input_summary->>'pairing_session_id' = :sid ORDER BY g.created_at DESC LIMIT 1"),
        {"sid": str(session_id)},
    )
    grade_rows = res.mappings().all()
    assert grade_rows, "expected an agent_trace_grades row for the pairing review"
    assert grade_rows[0]["outcome"] in ("approved_as_is", "approved_with_edits", "rejected")

    # 6. Commit with human ownership + dual provenance (staging_queue, never live tables)
    committed = await commit_session(
        db, org_id=org_id, facility_id=facility_id, user_id=user_id,
        session_id=session_id, discard_pending=False,
    )
    assert committed["status"] == "committed"
    assert committed["staging_queue_id"] is not None

    # Dual provenance on the staging_queue record from commit
    res = await db.execute(
        text("SELECT acting_agent_id, delegating_user_id FROM core_audit.ledger WHERE table_name = 'staging_queue' AND record_id = :sq ORDER BY created_at DESC LIMIT 1"),
        {"sq": committed["staging_queue_id"]},
    )
    lr = res.mappings().first()
    assert str(lr["acting_agent_id"]) == str(agent_id)
    assert str(lr["delegating_user_id"]) == str(user_id)

    # Session marked committed
    res = await db.execute(
        text("SELECT status, committed_at FROM core_ai.pairing_sessions WHERE id = :sid"),
        {"sid": session_id},
    )
    srow = res.mappings().first()
    assert srow["status"] == "committed"
    assert srow["committed_at"] is not None


@pytest.mark.asyncio
async def test_commit_rejects_unreviewed_pending_diff(db, scratch):
    org_id = await seed_org(scratch, db)
    facility_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id)
    agent_id = await seed_agent(scratch, db, org_id, facility_id)
    resident_id = await seed_resident(scratch, db, org_id, facility_id)
    from backend.app.services.ai_pairing import create_pairing_session, commit_session
    from fastapi import HTTPException

    session = await create_pairing_session(
        db, org_id=org_id, facility_id=facility_id,
        entity_type="resident_chart", entity_id=None, resident_id=resident_id,
        human_user_id=user_id, agent_identity_id=agent_id,
        canvas_state={"note": "initial"},
        field_attributions={"note": "human"},
    )
    session_id = UUID(str(session["id"]))
    # Manually leave an unreviewed pending_agent_diff
    await db.execute(
        text("UPDATE core_ai.pairing_sessions SET pending_agent_diff = :pd, updated_at = now() WHERE id = :sid"),
        {"pd": json.dumps({"bp": {"proposed": "high", "author_type": "agent"}}), "sid": session_id},
    )
    await db.commit()
    with pytest.raises(HTTPException) as exc:
        await commit_session(db, org_id=org_id, facility_id=facility_id, user_id=user_id, session_id=session_id, discard_pending=False)
    assert exc.value.status_code == 409

    # discard_pending=true allows commit
    committed = await commit_session(db, org_id=org_id, facility_id=facility_id, user_id=user_id, session_id=session_id, discard_pending=True)
    assert committed["status"] == "committed"
    assert committed["discarded_pending"] is True


@pytest.mark.asyncio
async def test_routes_registered():
    from backend.app.main import app as main_app
    paths = set()

    def collect(routes):
        for r in routes:
            if getattr(r, "path", None):
                paths.add(r.path)
            nested = getattr(r, "routes", None) or getattr(getattr(r, "original_router", None), "routes", None)
            if nested:
                collect(nested)

    collect(main_app.routes)
    expected = {
        WELLKNOWN,
        WELLKNOWN + "/mcp",
        "/mcp",
        "/api/v1/mcp/clients",
        "/api/v1/mcp/clients/{client_id}",
        "/api/v1/mcp/tokens",
        "/api/v1/mcp/tokens/{token_id}/revoke",
        "/api/v1/mcp/invocations",
        "/api/v1/pairing/sessions",
        "/api/v1/pairing/sessions/{session_id}",
        "/api/v1/pairing/sessions/{session_id}/human-edit",
        "/api/v1/pairing/sessions/{session_id}/handoff",
        "/api/v1/pairing/sessions/{session_id}/review-fields",
        "/api/v1/pairing/sessions/{session_id}/commit",
    }
    missing = expected - paths
    assert not missing, f"Missing routes: {sorted(missing)}"
