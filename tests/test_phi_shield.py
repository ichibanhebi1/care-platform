# tests/test_phi_shield.py
# Track 2.6 — Two-Layer HIPAA Privacy Shield (Migration 047)
#
# Runs against the live symphony-dev-db, seeds its own org/facility/users,
# and cleans them up. Exercises:
#   * Zero bekindrewind domain references in MCP config/metadata
#   * enforce_hipaa_route: blocks consumer/dev keys with HTTP 403 + blocked_non_baa
#   * enforce_hipaa_route: attested BAA + ZDR routes pass
#   * minimize_phi_payload / rehydrate_phi_tokens: Safe Harbor redaction
#   * Corporate-first inheritance for Privacy Shield settings
#   * /api/v1/agentic/privacy-shield/* routes

import asyncio
import json
import os
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from httpx import ASGITransport
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from backend.app.config import settings
from backend.app.core.rbac import AuthContext, TokenPayload
from backend.app.main import app

DEFAULT_DATABASE_URL = "postgresql+asyncpg://symphony:symphony_dev@postgres:5432/symphony"
DATABASE_URL = os.environ.get("TEST_DATABASE_URL", DEFAULT_DATABASE_URL)

ADMIN_ROLES = ("org_admin", "super_admin", "platform_super_admin", "corp_admin")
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
            "core_ai.phi_shield_events",
            "core_settings.org_ai_settings",
            "core_ai.agent_runs",
            "core_ai.agent_identities",
            "core_ai.agent_task_grants",
        ):
            try:
                await db.execute(text(f"DELETE FROM {table} WHERE org_id = :o"), {"o": org_id})
            except Exception:
                try:
                    await db.execute(text("ROLLBACK"))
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


async def seed_org(scratch, db, name="Privacy Shield Test Org"):
    org_id = uuid4()
    await db.execute(
        text("INSERT INTO core_org.organizations (id, name, org_type, is_corporation, created_at, updated_at) "
             "VALUES (:id, :name, 'senior_living', FALSE, now(), now())"),
        {"id": org_id, "name": name},
    )
    scratch.orgs.add(org_id)
    return org_id


async def seed_facility(scratch, db, org_id, fac_code="FAC-PHI"):
    fac_id = uuid4()
    await db.execute(
        text("INSERT INTO core_org.facilities (id, org_id, fac_code, name, clinical_enabled, created_at, updated_at) "
             "VALUES (:id, :org, :code, 'Privacy Shield Facility', TRUE, now(), now())"),
        {"id": fac_id, "org": org_id, "code": fac_code},
    )
    scratch.facilities.add(fac_id)
    return fac_id


async def seed_user(scratch, db, org_id, role="org_admin"):
    user_id = uuid4()
    email = f"phi+{uuid4().hex[:8]}@test.org"
    await db.execute(
        text("INSERT INTO core_auth.users (id, org_id, email, password_hash, full_name, is_active, is_platform_staff, created_at, updated_at) "
             "VALUES (:id, :org, :email, '$2a$10$dummy', :name, TRUE, FALSE, now(), now())"),
        {"id": user_id, "org": org_id, "email": email, "name": "Privacy Shield Test User"},
    )
    scratch.users.add(user_id)
    return user_id


async def upsert_ai_settings(db, org_id, facility_id, **fields):
    """Insert or update org_ai_settings row (org default or facility override)."""
    from datetime import datetime, timezone
    where_clause = "org_id = :org AND facility_id IS NULL" if facility_id is None else "org_id = :org AND facility_id = :fac"
    params = {"org": org_id, "fac": facility_id}
    res = await db.execute(
        text(f"SELECT id FROM core_settings.org_ai_settings WHERE {where_clause}"),
        params,
    )
    row = res.mappings().first()
    defaults = {
        "provider": "local", "model": "", "is_enabled": False,
        "ai_deployment_mode": "managed_baa", "hipaa_strict_mode": True,
        "phi_minimization_enabled": True, "zdr_attestation_confirmed": False,
        "baa_provider_attestations": "{}", "allow_synthetic_sandbox_keys": False,
    }
    defaults.update(fields)
    now = datetime.now(timezone.utc)
    if row is None:
        defaults["id"] = uuid4()
        cols = ["id", "org_id", "facility_id", "provider", "model", "is_enabled",
                "ai_deployment_mode", "hipaa_strict_mode", "phi_minimization_enabled",
                "zdr_attestation_confirmed", "baa_provider_attestations",
                "allow_synthetic_sandbox_keys", "created_at", "updated_at"]
        vals = {k: defaults.get(k) for k in cols}
        vals["org_id"] = org_id
        vals["facility_id"] = facility_id
        vals["created_at"] = now
        vals["updated_at"] = now
        vals["baa_provider_attestations"] = json.dumps(vals["baa_provider_attestations"]) if isinstance(vals["baa_provider_attestations"], dict) else vals["baa_provider_attestations"]
        await db.execute(
            text(f"INSERT INTO core_settings.org_ai_settings ({', '.join(cols)}) VALUES ({', '.join(':'+c for c in cols)})"),
            vals,
        )
    else:
        set_cols = ["provider", "model", "is_enabled", "ai_deployment_mode", "hipaa_strict_mode",
                    "phi_minimization_enabled", "zdr_attestation_confirmed",
                    "baa_provider_attestations", "allow_synthetic_sandbox_keys", "updated_at"]
        set_sql = ", ".join(f"{c} = :{c}" for c in set_cols)
        vals = {c: defaults.get(c) for c in set_cols if c != "updated_at"}
        vals["updated_at"] = now
        vals["rid"] = row["id"]
        vals["baa_provider_attestations"] = json.dumps(vals["baa_provider_attestations"]) if isinstance(vals["baa_provider_attestations"], dict) else vals["baa_provider_attestations"]
        await db.execute(
            text(f"UPDATE core_settings.org_ai_settings SET {set_sql} WHERE id = :rid"),
            vals,
        )
    await db.commit()


# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_zero_bekindrewind_domain_references():
    """Zero bekindrewind.media references in MCP config/metadata (Symptom check)."""
    import backend.app.services.symphony_mcp as sm
    import backend.app.api.v1.mcp as mcp_api
    # Module-level constants must not contain the old domain.
    assert "bekindrewind" not in sm.MCP_ISSUER
    assert "bekindrewind" not in sm.MCP_RESOURCE_URL
    assert "bekindrewind" not in settings.MCP_ISSUER
    assert "bekindrewind" not in settings.MCP_RESOURCE_URL
    # well-known metadata must not contain the old domain.
    meta = sm.wellknown_metadata()
    meta_str = json.dumps(meta)
    assert "bekindrewind" not in meta_str


@pytest.mark.asyncio
async def test_strict_mode_blocks_consumer_dev_keys(db, scratch):
    """hipaa_strict_mode=TRUE blocks google_ai_studio, openrouter, unattested BYO keys
    with HTTP 403 and logs blocked_non_baa."""
    from backend.app.services.phi_shield import enforce_hipaa_route
    org_id = await seed_org(scratch, db)
    facility_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id)
    await set_session_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id)
    await upsert_ai_settings(
        db, org_id, facility_id,
        hipaa_strict_mode=True, allow_synthetic_sandbox_keys=False,
        ai_deployment_mode="managed_baa",
    )

    # Consumer/dev keys must be blocked.
    for provider in ("google_ai_studio", "openrouter", "anthropic_standard", "generic_dev"):
        with pytest.raises(HTTPException) as exc:
            await enforce_hipaa_route(
                db, org_id=org_id, facility_id=facility_id,
                provider=provider,
                ai_deployment_mode="managed_baa",
                hipaa_strict_mode=True,
                allow_synthetic_sandbox_keys=False,
            )
        assert exc.value.status_code == 403, f"{provider} should be blocked"

    # Unattested BYO key (BAA-eligible provider but no attestation).
    with pytest.raises(HTTPException) as exc:
        await enforce_hipaa_route(
            db, org_id=org_id, facility_id=facility_id,
            provider="aws_bedrock",
            ai_deployment_mode="managed_baa",
            hipaa_strict_mode=True,
            allow_synthetic_sandbox_keys=False,
        )
    assert exc.value.status_code == 403

    # Verify blocked decisions logged in core_ai.phi_shield_events.
    res = await db.execute(
        text("SELECT route_decision, provider FROM core_ai.phi_shield_events WHERE org_id = :org AND route_decision LIKE 'blocked%'"),
        {"org": org_id},
    )
    rows = res.mappings().all()
    assert len(rows) >= 1
    assert any(r["route_decision"] == "blocked_non_baa" for r in rows), "expected blocked_non_baa for consumer/dev keys"
    assert all(r["route_decision"] in ("blocked_non_baa", "blocked_missing_zdr") for r in rows)


@pytest.mark.asyncio
async def test_attested_baa_zdr_routes_pass(db, scratch):
    """Attested BAA + ZDR routes (aws_bedrock, gcp_vertex_ai, azure_openai, nvidia_nim_private)
    pass validation."""
    from backend.app.services.phi_shield import enforce_hipaa_route
    org_id = await seed_org(scratch, db)
    facility_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id)
    await set_session_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id)

    attestations = {
        "aws_bedrock": {"baa_signed": True, "zdr_enabled": True, "region": "us-east-1"},
        "gcp_vertex_ai": {"baa_signed": True, "zdr_enabled": True, "region": "us-central1"},
        "azure_openai": {"baa_signed": True, "zdr_enabled": True, "region": "eastus"},
        "nvidia_nim_private": {"baa_signed": True, "zdr_enabled": True, "region": "us-west-2"},
    }
    await upsert_ai_settings(
        db, org_id, facility_id,
        hipaa_strict_mode=True, allow_synthetic_sandbox_keys=False,
        ai_deployment_mode="enterprise_byo_ai",
        baa_provider_attestations=json.dumps(attestations),
        zdr_attestation_confirmed=True,
    )

    for provider in ("aws_bedrock", "gcp_vertex_ai", "azure_openai", "nvidia_nim_private"):
        result = await enforce_hipaa_route(
            db, org_id=org_id, facility_id=facility_id,
            provider=provider,
            ai_deployment_mode="enterprise_byo_ai",
            hipaa_strict_mode=True,
            allow_synthetic_sandbox_keys=False,
            baa_provider_attestations=attestations,
            vertex_implicit_caching_disabled=True,
            vertex_search_grounding_disabled=True,
        )
        assert result["decision"] == "allowed_baa_zdr", f"{provider} should be allowed"


@pytest.mark.asyncio
async def test_missing_zdr_blocked(db, scratch):
    """BAA-eligible provider without ZDR enabled is blocked with blocked_missing_zdr."""
    from backend.app.services.phi_shield import enforce_hipaa_route
    org_id = await seed_org(scratch, db)
    facility_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id)
    await set_session_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id)

    attestations = {
        "azure_openai": {"baa_signed": True, "zdr_enabled": False, "region": "eastus"},
    }
    with pytest.raises(HTTPException) as exc:
        await enforce_hipaa_route(
            db, org_id=org_id, facility_id=facility_id,
            provider="azure_openai",
            ai_deployment_mode="enterprise_byo_ai",
            hipaa_strict_mode=True,
            allow_synthetic_sandbox_keys=False,
            baa_provider_attestations=attestations,
        )
    assert exc.value.status_code == 403

    res = await db.execute(
        text("SELECT route_decision FROM core_ai.phi_shield_events WHERE org_id = :org AND route_decision = 'blocked_missing_zdr'"),
        {"org": org_id},
    )
    assert res.mappings().first() is not None


@pytest.mark.asyncio
async def test_minimize_phi_payload_redacts_safe_harbor():
    """minimize_phi_payload strips names, phones, SSNs, rooms, PID-3, DOBs, dates, ages > 89."""
    from backend.app.services.phi_shield import minimize_phi_payload, rehydrate_phi_tokens
    payload = {
        "resident_name": "John Doe",
        "phone": "555-123-4567",
        "ssn": "123-45-6789",
        "email": "john.doe@example.com",
        "room": "Room 101",
        "mrn": "MRN-98765",
        "dob": "01/15/1950",
        "date": "2026-12-22",
        "age": "92 years old",
        "note": "Patient John Doe in Room 101, SSN 123-45-6789, age 92 years old.",
    }
    sanitized, token_map, counts = minimize_phi_payload(payload)

    # Raw values must not appear in sanitized output.
    sanitized_str = json.dumps(sanitized)
    assert "John Doe" not in sanitized_str
    assert "555-123-4567" not in sanitized_str
    assert "123-45-6789" not in sanitized_str
    assert "john.doe@example.com" not in sanitized_str
    assert "Room 101" not in sanitized_str
    assert "MRN-98765" not in sanitized_str
    assert "01/15/1950" not in sanitized_str
    assert "2026-12-22" not in sanitized_str
    assert "92 years old" not in sanitized_str

    # Redaction counts must be recorded.
    assert counts.get("resident_names", 0) >= 1
    assert counts.get("phone_fax_numbers", 0) >= 1
    assert counts.get("ssns", 0) >= 1
    assert counts.get("email_addresses", 0) >= 1
    assert counts.get("room_unit_numbers", 0) >= 1
    assert counts.get("medical_record_numbers", 0) >= 1
    assert counts.get("dates_of_birth", 0) >= 1
    assert counts.get("exact_calendar_dates", 0) >= 1
    assert counts.get("ages_over_89", 0) >= 1

    # Ages > 89 bucketed to 90+.
    assert "[AGE_90_PLUS]" in sanitized_str

    # SSNs are hard-stripped: replaced with a fixed marker, never tokenized
    # for local rehydration, and absent from the token map.
    assert "[SSN_REDACTED]" in sanitized_str
    assert "123-45-6789" not in json.dumps(token_map)

    # Rehydration restores non-SSN identifiers; SSN remains unrecoverable.
    rehydrated = rehydrate_phi_tokens(sanitized, token_map)
    rehydrated_str = json.dumps(rehydrated)
    assert "John Doe" in rehydrated_str
    assert "555-123-4567" in rehydrated_str
    assert "123-45-6789" not in rehydrated_str


@pytest.mark.asyncio
async def test_rehydrate_phi_tokens_no_raw_phi_stored(db, scratch):
    """rehydrate_phi_tokens restores locally; only redacted_counts (never raw PHI) persisted."""
    from backend.app.services.phi_shield import minimize_phi_payload, rehydrate_phi_tokens, _log_shield_event
    org_id = await seed_org(scratch, db)
    facility_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id)
    await set_session_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id)

    payload = {"resident_name": "Jane Smith", "ssn": "999-99-9999"}
    sanitized, token_map, counts = minimize_phi_payload(payload)
    assert "Jane Smith" not in json.dumps(sanitized)
    assert "999-99-9999" not in json.dumps(sanitized)
    assert "999-99-9999" not in json.dumps(token_map)
    assert "[SSN_REDACTED]" in json.dumps(sanitized)

    # Log the event — only counts, never raw PHI.
    await _log_shield_event(
        db, org_id, facility_id, None, "anthropic_enterprise_zdr",
        "claude-3", "allowed_baa_zdr", counts,
    )
    await db.commit()

    res = await db.execute(
        text("SELECT redacted_entity_counts FROM core_ai.phi_shield_events WHERE org_id = :org"),
        {"org": org_id},
    )
    row = res.mappings().first()
    raw_counts = row["redacted_entity_counts"]
    counts_stored = raw_counts if isinstance(raw_counts, dict) else json.loads(raw_counts)
    # Counts stored, but no raw PHI values.
    stored_str = json.dumps(counts_stored)
    assert "Jane Smith" not in stored_str
    assert "999-99-9999" not in stored_str

    # Local rehydration still works for tokenized identifiers; SSN is hard-stripped.
    rehydrated = rehydrate_phi_tokens(sanitized, token_map)
    assert "Jane Smith" in json.dumps(rehydrated)
    assert "999-99-9999" not in json.dumps(rehydrated)


@pytest.mark.asyncio
async def test_corporate_first_inheritance_privacy_shield(db, scratch):
    """Corporate-first inheritance works for Privacy Shield settings."""
    from backend.app.services.phi_shield import read_privacy_shield_settings
    org_id = await seed_org(scratch, db)
    facility_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id)
    await set_session_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id)

    # No org_ai_settings row: defaults apply.
    defaults = await read_privacy_shield_settings(db, org_id, facility_id)
    assert defaults["ai_deployment_mode"] == "managed_baa"
    assert defaults["hipaa_strict_mode"] is True
    assert defaults["phi_minimization_enabled"] is True
    assert defaults["source"] == "org_default"

    # Set org default with custom values.
    await upsert_ai_settings(
        db, org_id, None,
        ai_deployment_mode="enterprise_byo_ai",
        hipaa_strict_mode=False,
        phi_minimization_enabled=False,
    )
    inherited = await read_privacy_shield_settings(db, org_id, facility_id)
    assert inherited["ai_deployment_mode"] == "enterprise_byo_ai"
    assert inherited["hipaa_strict_mode"] is False
    assert inherited["phi_minimization_enabled"] is False
    assert inherited["source"] == "org_default"

    # Facility override takes precedence (corporate-first: facility override when allowed).
    await upsert_ai_settings(
        db, org_id, facility_id,
        ai_deployment_mode="managed_baa",
        hipaa_strict_mode=True,
    )
    fac_specific = await read_privacy_shield_settings(db, org_id, facility_id)
    assert fac_specific["ai_deployment_mode"] == "managed_baa"
    assert fac_specific["hipaa_strict_mode"] is True
    assert fac_specific["source"] == "facility_override"


@pytest.mark.asyncio
async def test_privacy_shield_routes_registered():
    """GET /api/v1/agentic/privacy-shield/events and POST /privacy-shield/preview registered."""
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
        "/api/v1/agentic/privacy-shield/events",
        "/api/v1/agentic/privacy-shield/preview",
    }
    missing = expected - paths
    assert not missing, f"Missing routes: {sorted(missing)}"
