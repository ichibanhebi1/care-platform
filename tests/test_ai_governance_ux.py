# tests/test_ai_governance_ux.py
# AI & Lyric governance precedence, single-source Enterprise Mode, effective
# route summary (BAA/ZDR), and org AI-disabled enforcement on Lyric endpoints.
#
# Runs against the live symphony-dev-db, seeds its own org/facility/users and
# cleans them up. External LLM HTTP is never allowed to leave the process.

import json
import os
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import patch
from uuid import UUID, uuid4

import httpx
import pytest
from httpx import ASGITransport
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from backend.app.api.v1.settings import (
    get_ai_settings,
    put_ai_facility_override,
    put_ai_org_defaults,
    put_ai_settings,
)
from backend.app.core.ai_governance import resolve_facility_ai_config
from backend.app.core.rbac import AuthContext, TokenPayload, get_current_context
from backend.app.db.session import get_db
from backend.app.main import app
from backend.app.schemas.ai_settings import OrgAISettingsUpdate

DEFAULT_DATABASE_URL = "postgresql+asyncpg://symphony:***@postgres:5432/symphony"
DATABASE_URL = os.environ.get("TEST_DATABASE_URL") or os.environ.get("DATABASE_URL") or DEFAULT_DATABASE_URL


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
    org_id: UUID,
    facility_id: UUID | None,
    user_id: UUID,
    role: str = "org_admin",
    *,
    is_platform_staff: bool = False,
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
            email="admin@test.symphony",
            full_name="AI Governance Test Admin",
            is_active=True,
            is_platform_staff=is_platform_staff,
            platform_role="platform_super_admin" if is_platform_staff else None,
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


class _Scratch:
    def __init__(self) -> None:
        self.orgs: set[UUID] = set()
        self.facilities: set[UUID] = set()
        self.users: set[UUID] = set()


@pytest.fixture
async def scratch(db: AsyncSession):
    s = _Scratch()
    yield s
    await db.rollback()
    for org_id in list(s.orgs):
        for sql in (
            "DELETE FROM core_ai.usage_ledger WHERE org_id = :o",
            "DELETE FROM core_ai.phi_shield_events WHERE org_id = :o",
            "DELETE FROM core_settings.org_ai_settings WHERE org_id = :o",
            "DELETE FROM core_auth.user_facility_roles "
            "WHERE user_id IN (SELECT id FROM core_auth.users WHERE org_id = :o)",
            "DELETE FROM core_org.facilities WHERE org_id = :o",
            "DELETE FROM core_auth.users WHERE org_id = :o",
            "DELETE FROM core_org.organizations WHERE id = :o",
        ):
            try:
                await db.execute(text(sql), {"o": org_id})
                await db.commit()
            except Exception:
                try:
                    await db.rollback()
                except Exception:
                    pass


async def seed_org(scratch: _Scratch, db: AsyncSession, *, is_corporation: bool = False) -> UUID:
    org_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_org.organizations (id, name, org_type, is_corporation, created_at, updated_at) "
            "VALUES (:id, :name, 'senior_living', :corp, now(), now())"
        ),
        {"id": org_id, "name": f"AI Governance Org {uuid4().hex[:6]}", "corp": is_corporation},
    )
    scratch.orgs.add(org_id)
    await db.commit()
    return org_id


async def seed_facility(scratch: _Scratch, db: AsyncSession, org_id: UUID) -> UUID:
    fac_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_org.facilities (id, org_id, fac_code, name, clinical_enabled, created_at, updated_at) "
            "VALUES (:id, :org, :code, 'AI Governance Facility', TRUE, now(), now())"
        ),
        {"id": fac_id, "org": org_id, "code": f"FAC-AG-{uuid4().hex[:6]}"},
    )
    scratch.facilities.add(fac_id)
    await db.commit()
    return fac_id


async def seed_user(scratch: _Scratch, db: AsyncSession, org_id: UUID) -> UUID:
    user_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_auth.users (id, org_id, email, password_hash, full_name, is_active, is_platform_staff, created_at, updated_at) "
            "VALUES (:id, :org, :email, '$2a$10$dummy', 'AI Governance Test User', TRUE, FALSE, now(), now())"
        ),
        {"id": user_id, "org": org_id, "email": f"ag+{uuid4().hex[:10]}@test.org"},
    )
    scratch.users.add(user_id)
    await db.commit()
    return user_id


# ---------------------------------------------------------------------------
# Precedence, single-source Enterprise Mode, and effective route summary
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_effective_route_precedence_enterprise_single_source_and_baa_summary(db, scratch):
    """Legacy PUT /ai now applies Enterprise Mode + deployment fields; Enterprise
    BYO-AI implies Enterprise Mode and returning to Essentials resets BYO-AI;
    effective route summary reports scope/source/BAA/ZDR."""
    org_id = await seed_org(scratch, db, is_corporation=False)
    fac_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id)
    ctx = make_ctx(org_id, fac_id, user_id, "org_admin")

    # Fresh standalone org with no row inherits the Platform Default credentials.
    fresh = await resolve_facility_ai_config(db, org_id, fac_id)
    assert fresh["platform_default_inherited"] is True
    assert fresh["effective_scope"] == "platform_default"
    assert fresh["has_api_key"] is False

    # Legacy PUT /api/v1/settings/ai (standalone community path) must apply
    # Enterprise Mode + deployment mode + BAA/ZDR attestations (was a no-op).
    read = await put_ai_settings(
        OrgAISettingsUpdate(
            provider="google",
            model="gemini-flash-lite-latest",
            api_key="test-google-key",
            is_enabled=False,
            ai_deployment_mode="enterprise_byo_ai",
            baa_provider_attestations={"google": {"baa_signed": True, "zdr_enabled": True}},
        ),
        db,
        ctx,
    )
    assert read.advanced_governance_enabled is True, "Enterprise BYO-AI must imply Enterprise Mode"
    assert read.ai_deployment_mode == "enterprise_byo_ai"
    assert read.source == "org_default"
    assert read.effective_scope == "org_default"
    assert read.provider == "google"
    assert read.model == "gemini-flash-lite-latest"
    assert read.is_enabled is False
    assert read.baa_confirmed is True
    assert read.zdr_confirmed is True
    assert read.has_api_key is True

    # Returning the single Enterprise Mode switch to FALSE resets BYO-AI mode.
    read = await put_ai_settings(
        OrgAISettingsUpdate(advanced_governance_enabled=False), db, ctx
    )
    assert read.advanced_governance_enabled is False
    assert read.ai_deployment_mode == "managed_baa"

    # Selecting Enterprise BYO-AI deployment alone implies Enterprise Mode.
    read = await put_ai_settings(
        OrgAISettingsUpdate(ai_deployment_mode="enterprise_byo_ai"), db, ctx
    )
    assert read.advanced_governance_enabled is True
    assert read.ai_deployment_mode == "enterprise_byo_ai"


@pytest.mark.asyncio
async def test_corp_facility_override_precedence_and_locked_default(db, scratch):
    """Corporate default wins unless allow_facility_ai_override is TRUE; when
    unlocked, a configured facility override wins and is reported as
    effective_scope=facility_override (with its own BAA/ZDR summary)."""
    org_id = await seed_org(scratch, db, is_corporation=True)
    fac_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id)
    ctx = make_ctx(org_id, fac_id, user_id, "org_admin")

    read = await put_ai_org_defaults(
        OrgAISettingsUpdate(
            provider="google",
            model="gemini-flash-lite-latest",
            api_key="test-corp-key",
            is_enabled=True,
            baa_verified=True,
            zdr_attestation_confirmed=False,
            allow_facility_ai_override=False,
        ),
        db,
        ctx,
    )
    assert read.source == "org_default"
    assert read.provider == "google"
    assert read.baa_confirmed is True
    assert read.zdr_confirmed is False

    # Locked corp: facility credential override is rejected with 403.
    from fastapi import HTTPException

    with pytest.raises(HTTPException) as exc:
        await put_ai_facility_override(
            OrgAISettingsUpdate(
                provider="nvidia-nim",
                model="nvidia/nemotron-3.5-lightning-30b-a3b",
                api_key="test-fac-key",
            ),
            facility_id=fac_id,
            db=db,
            ctx=ctx,
        )
    assert exc.value.status_code == 403

    # Safe feature toggles are still allowed and inherit corporates creds.
    read = await put_ai_facility_override(
        OrgAISettingsUpdate(feature_toggles={"voice_scribing": False}),
        facility_id=fac_id,
        db=db,
        ctx=ctx,
    )
    assert read.source == "org_default"
    assert read.provider == "google"
    assert read.feature_toggles["voice_scribing"] is False

    # Unlock per-facility overrides, then configure a facility provider/key.
    read = await put_ai_org_defaults(
        OrgAISettingsUpdate(allow_facility_ai_override=True), db, ctx
    )
    assert read.allow_facility_ai_override is True

    read = await put_ai_facility_override(
        OrgAISettingsUpdate(
            provider="nvidia-nim",
            model="nvidia/nemotron-3.5-lightning-30b-a3b",
            api_key="test-fac-key",
            baa_provider_attestations={"nvidia-nim": {"baa_signed": True, "zdr_enabled": True}},
        ),
        facility_id=fac_id,
        db=db,
        ctx=ctx,
    )
    assert read.source == "facility_override"
    assert read.effective_scope == "facility_override"
    assert read.provider == "nvidia-nim"
    assert read.baa_confirmed is True
    assert read.zdr_confirmed is True
    assert read.feature_toggles["voice_scribing"] is False

    # Corporate default row is unchanged by the facility override.
    org_row = await db.execute(
        text(
            "SELECT provider FROM core_settings.org_ai_settings "
            "WHERE org_id = :o AND facility_id IS NULL"
        ),
        {"o": org_id},
    )
    assert org_row.scalar_one() == "google"


@pytest.mark.asyncio
async def test_per_community_override_allowlist_and_child_scope_lock(db, scratch):
    """Corporate admins can select which communities (FAC IDs) may override
    Corporate AI defaults; unselected communities stay read-only even for a
    platform_super_admin inside the child community view."""
    org_id = await seed_org(scratch, db, is_corporation=True)
    fac_allowed = await seed_facility(scratch, db, org_id)
    fac_locked = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id)
    corp_ctx = make_ctx(org_id, None, user_id, "org_admin")

    # Master switch ON with explicit allowlist containing only fac_allowed.
    read = await put_ai_org_defaults(
        OrgAISettingsUpdate(
            provider="google",
            model="gemini-flash-lite-latest",
            api_key="test-corp-key",
            is_enabled=True,
            baa_verified=True,
            allow_facility_ai_override=True,
            override_facility_ids=[fac_allowed],
        ),
        db,
        corp_ctx,
    )
    assert read.allow_facility_ai_override is True
    assert [str(x) for x in read.override_facility_ids] == [str(fac_allowed)]

    # Allowed community: override permitted, can edit credentials.
    allowed_res = await resolve_facility_ai_config(db, org_id, fac_allowed)
    assert allowed_res["facility_override_allowed"] is True
    assert allowed_res["is_child_community"] is True
    allowed_read = await get_ai_settings(facility_id=fac_allowed, db=db, ctx=corp_ctx)
    assert allowed_read.facility_override_allowed is True
    assert allowed_read.can_edit_credentials is True

    # Unselected community: locked read-only even for platform_super_admin.
    locked_res = await resolve_facility_ai_config(db, org_id, fac_locked)
    assert locked_res["facility_override_allowed"] is False
    platform_ctx = make_ctx(
        org_id, fac_locked, user_id, "platform_super_admin", is_platform_staff=True
    )
    locked_read = await get_ai_settings(facility_id=fac_locked, db=db, ctx=platform_ctx)
    assert locked_read.facility_override_allowed is False
    assert locked_read.can_edit_credentials is False
    assert locked_read.can_edit_corp_defaults is False
    assert locked_read.parent_corp_name

    from fastapi import HTTPException

    with pytest.raises(HTTPException) as exc:
        await put_ai_facility_override(
            OrgAISettingsUpdate(provider="anthropic", model="claude-3-5-haiku-latest"),
            facility_id=fac_locked,
            db=db,
            ctx=platform_ctx,
        )
    assert exc.value.status_code == 403

    # Feature toggles remain editable for locked communities.
    toggles_read = await put_ai_facility_override(
        OrgAISettingsUpdate(feature_toggles={"ai_reports": False}),
        facility_id=fac_locked,
        db=db,
        ctx=platform_ctx,
    )
    assert toggles_read.feature_toggles["ai_reports"] is False

    # Master lock OFF overrides any allowlist entries.
    read = await put_ai_org_defaults(
        OrgAISettingsUpdate(allow_facility_ai_override=False), db, corp_ctx
    )
    assert read.allow_facility_ai_override is False
    allowed_res = await resolve_facility_ai_config(db, org_id, fac_allowed)
    assert allowed_res["facility_override_allowed"] is False


# ---------------------------------------------------------------------------
# Lyric endpoint enforcement of the org AI disabled switch
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_lyric_endpoints_enforce_org_ai_disabled_state_with_zero_llm_calls(db, scratch):
    """With org AI disabled, parse-order/ask/theme-compose never call an LLM
    provider and clearly label deterministic offline mode; chat/context expose
    ai_enabled=false + offline_mode=true. Once enabled, live calls resume."""
    org_id = await seed_org(scratch, db, is_corporation=False)
    fac_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id)
    # Theme composer (and admin settings) calls use an admin role; non-admins
    # are rejected; admin uses org_admin below for all Lyric endpoints.
    ctx = make_ctx(org_id, fac_id, user_id, "org_admin")

    await put_ai_settings(
        OrgAISettingsUpdate(
            provider="nvidia-nim",
            model="nvidia/nemotron-3.5-lightning-30b-a3b",
            api_key="test-nim-key",
            is_enabled=False,
        ),
        db,
        make_ctx(org_id, fac_id, user_id, "org_admin"),
    )

    complete_calls: list[dict] = []
    external_http: list[str] = []
    original_send = httpx.AsyncClient.send

    async def fake_send(self, request, *args, **kwargs):
        if request.url.host in ("testserver", "localhost", "127.0.0.1"):
            return await original_send(self, request, *args, **kwargs)
        external_http.append(str(request.url))
        raise AssertionError(f"unexpected outbound LLM HTTP: {request.url}")

    from backend.app.api.v1.lyric import LyricLLMClient

    async def fake_complete(self, messages, temperature=0.1, max_tokens=1000, disable_thinking=False):
        complete_calls.append({"provider": self.provider, "model": self.model, "messages": messages})
        system = messages[0]["content"] if messages else ""
        if "medication order parsing" in system:
            return json.dumps(
                {
                    "medication": "Lisinopril",
                    "strength": "10 mg",
                    "dosage": "10 mg",
                    "route": "PO",
                    "frequency": "daily",
                    "schedules": ["08:00"],
                    "requires_clinician_signoff": True,
                }
            )
        if "theme designer" in system:
            return json.dumps(
                {
                    "mood_name": "Test Live Theme",
                    "mode": "dark",
                    "description": "theme",
                    "tokens": {
                        "bgCanvas": "#0B1120",
                        "bgElevated": "#0F172A",
                        "bgCard": "#131C31",
                        "bgSubtle": "#1A2642",
                        "bgInput": "#0F172A",
                        "borderSubtle": "#27354F",
                        "borderStrong": "#384B6E",
                        "textPrimary": "#F8FAFC",
                        "textSecondary": "#94A3B8",
                        "textMuted": "#64748B",
                        "accentPrimary": "#6366F1",
                        "accentPrimaryHover": "#818CF8",
                        "accentWarm": "#F59E0B",
                        "accentSuccess": "#10B981",
                        "accentDanger": "#F43F5E",
                    },
                }
            )
        return "Live AI answer"

    with patch.object(httpx.AsyncClient, "send", new=fake_send), patch.object(
        LyricLLMClient, "complete", new=fake_complete
    ):
        async with asgi_client(db, ctx) as client:
            # --- AI DISABLED -------------------------------------------------
            parse = await client.post(
                "/api/v1/lyric/parse-order",
                json={"instruction": "Lisinopril 10 mg PO daily", "use_llm": True},
            )
            assert parse.status_code == 200, parse.text
            pdata = parse.json()
            assert pdata["provider_used"] == "local"
            assert "ai disabled" in (pdata.get("fallback_reason") or "").lower()
            assert pdata["medication"] == "Lisinopril"

            ask = await client.post("/api/v1/lyric/ask", json={"question": "How do I chart?"})
            assert ask.status_code == 200, ask.text
            adata = ask.json()
            assert adata["provider_used"] == "local"
            assert adata["fallback"] is True
            assert adata["ai_enabled"] is False
            assert "ai disabled" in (adata.get("fallback_reason") or "").lower()

            theme = await client.post(
                "/api/v1/lyric/theme-compose", json={"prompt": "Warm parchment studio"}
            )
            assert theme.status_code == 200, theme.text
            tdata = theme.json()
            assert tdata["provider_used"] == "local"
            assert tdata["fallback"] is True
            assert "ai disabled" in (tdata.get("fallback_reason") or "").lower()
            assert isinstance(tdata.get("theme"), dict) and tdata["theme"]

            chat = await client.post(
                "/api/v1/lyric/chat",
                json={"messages": [{"role": "user", "content": "Summarize census"}]},
            )
            assert chat.status_code == 200, chat.text
            cdata = chat.json()
            assert cdata["ai_enabled"] is False
            assert cdata["deterministic"] is True
            assert cdata["offline_mode"] is True
            assert "deterministic" in cdata["model_route"]
            assert "offline" in cdata["model_route"]

            ctx_resp = await client.get(f"/api/v1/lyric/context?facility_id={fac_id}")
            assert ctx_resp.status_code == 200, ctx_resp.text
            ctx_data = ctx_resp.json()
            assert ctx_data["ai_enabled"] is False
            assert ctx_data["offline_mode"] is True

            assert complete_calls == [], "disabled org AI must never call an LLM provider"
            assert external_http == []

            # --- AI ENABLED --------------------------------------------------
            await put_ai_settings(
                OrgAISettingsUpdate(
                    is_enabled=True,
                    ai_deployment_mode="enterprise_byo_ai",
                    baa_provider_attestations={
                        "nvidia-nim": {"baa_signed": True, "zdr_enabled": True}
                    },
                    zdr_attestation_confirmed=True,
                ),
                db,
                make_ctx(org_id, fac_id, user_id, "org_admin"),
            )

            parse = await client.post(
                "/api/v1/lyric/parse-order",
                json={"instruction": "Lisinopril 10 mg PO daily", "use_llm": True},
            )
            assert parse.status_code == 200, parse.text
            assert parse.json()["provider_used"] == "nvidia-nim"
            assert len(complete_calls) == 1

            ask = await client.post("/api/v1/lyric/ask", json={"question": "How do I chart?"})
            assert ask.status_code == 200, ask.text
            assert ask.json()["provider_used"] == "nvidia-nim"
            assert ask.json()["ai_enabled"] is True
            assert len(complete_calls) == 2

            theme = await client.post(
                "/api/v1/lyric/theme-compose", json={"prompt": "Warm parchment studio"}
            )
            assert theme.status_code == 200, theme.text
            assert theme.json()["fallback"] is False
            assert theme.json()["provider_used"] == "nvidia-nim"
            assert len(complete_calls) == 3

            ctx_resp = await client.get(f"/api/v1/lyric/context?facility_id={fac_id}")
            assert ctx_resp.json()["ai_enabled"] is True
            # live key present → not offline
            assert ctx_resp.json()["offline_mode"] is False


@pytest.mark.asyncio
async def test_legacy_theme_compose_requires_admin_role(db, scratch):
    """Legacy /api/v1/lyric/theme-compose is admin-gated like the agentic path."""
    org_id = await seed_org(scratch, db, is_corporation=False)
    fac_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id)
    rn_ctx = make_ctx(org_id, fac_id, user_id, "rn")
    async with asgi_client(db, rn_ctx) as client:
        r = await client.post(
            "/api/v1/lyric/theme-compose", json={"prompt": "Warm parchment studio"}
        )
        assert r.status_code == 403, r.text


@pytest.mark.asyncio
async def test_lyric_endpoints_fall_back_gracefully_when_provider_errors(db, scratch):
    """With AI enabled, a provider 502 must not bubble up as a 5xx: parse-order
    returns a labeled local regex fallback and ask returns fallback=True with a
    sanitized answer (no raw exception trace / no credential leakage)."""
    from fastapi import HTTPException

    from backend.app.api.v1.lyric import LyricLLMClient

    org_id = await seed_org(scratch, db, is_corporation=False)
    fac_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id)
    admin_ctx = make_ctx(org_id, fac_id, user_id, "org_admin")
    await put_ai_settings(
        OrgAISettingsUpdate(
            provider="nvidia-nim",
            model="nvidia/nemotron-3.5-lightning-30b-a3b",
            api_key="test-nim-key",
            is_enabled=True,
            ai_deployment_mode="enterprise_byo_ai",
            baa_provider_attestations={
                "nvidia-nim": {"baa_signed": True, "zdr_enabled": True}
            },
            zdr_attestation_confirmed=True,
        ),
        db,
        admin_ctx,
    )

    attempted: list[str] = []

    async def failing_complete(self, messages, temperature=0.1, max_tokens=1000, disable_thinking=False):
        attempted.append(self.provider)
        raise HTTPException(status_code=502, detail="NVIDIA NIM error: HTTP 502")

    with patch.object(LyricLLMClient, "complete", new=failing_complete):
        async with asgi_client(db, admin_ctx) as client:
            parse = await client.post(
                "/api/v1/lyric/parse-order",
                json={"instruction": "Lisinopril 10 mg PO daily", "use_llm": True},
            )
            assert parse.status_code == 200, parse.text
            pdata = parse.json()
            assert pdata["provider_used"] == "local_fallback"
            assert "HTTP 502" in (pdata.get("fallback_reason") or "")
            assert pdata["medication"] == "Lisinopril"

            ask = await client.post("/api/v1/lyric/ask", json={"question": "How do I chart vitals?"})
            assert ask.status_code == 200, ask.text
            adata = ask.json()
            assert adata["fallback"] is True
            assert adata["ai_enabled"] is True
            assert "HTTP 502" in (adata.get("fallback_reason") or "")
            assert "unable to reach the ai provider" in adata["answer"].lower()
            assert "test-nim-key" not in json.dumps(adata)

    assert attempted, "provider should have been called before falling back"
