# tests/test_progressive_disclosure.py
# Baton D: Progressive Disclosure ("Essentials vs. Enterprise"), Dormant Enterprise
# Flags, Honest AI Degradation (Migration 049).
#
# Runs against the live symphony-dev-db, seeds its own org/facility/user, and
# cleans them up. Exercises resolve_facility_ai_config defaults, PATCH toggles via
# the settings endpoints, and has_live_llm_key accuracy (never exposes key material).

import os
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from backend.app.api.v1.settings import get_ai_settings, put_ai_org_defaults
from backend.app.core.ai_crypto import encrypt_api_key, has_encrypted_key
from backend.app.core.ai_governance import resolve_facility_ai_config
from backend.app.core.rbac import AuthContext, TokenPayload
from backend.app.config import settings
from backend.app.schemas.ai_settings import OrgAISettingsUpdate

DEFAULT_DATABASE_URL = "postgresql+asyncpg://symphony:symphony_dev@postgres:5432/symphony"
DATABASE_URL = os.environ.get("TEST_DATABASE_URL", DEFAULT_DATABASE_URL)

PLATFORM_ENV_KEYS = (
    settings.NVIDIA_NIM_API_KEY,
    settings.ANTHROPIC_API_KEY,
    settings.GOOGLE_API_KEY,
    settings.OPENAI_API_KEY,
)
ENV_LLM_KEY_CONFIGURED = any(bool(k) for k in PLATFORM_ENV_KEYS)


async def platform_default_has_live_key(db: AsyncSession) -> bool:
    'True if the seeded Symphony Orchestrator (SYM-00000) Platform Default row holds a decrypted non-local encrypted API key.'
    try:
        org_res = await db.execute(
            text(
                'SELECT id FROM core_org.organizations WHERE corp_code = \'SYM-00000\' OR id = \'00000000-0000-0000-0000-000000000001\'::uuid LIMIT 1'
            )
        )
        org_row = org_res.first()
        if not org_row or not org_row[0]:
            return False
        plat_res = await db.execute(
            text(
                'SELECT api_key_encrypted, provider FROM core_settings.org_ai_settings WHERE org_id = :oid AND facility_id IS NULL LIMIT 1'
            ),
            {'oid': str(org_row[0])},
        )
        prow = plat_res.first()
        if not prow:
            return False
        provider = str(prow[1] or 'local')
        if provider == 'local':
            return False
        return has_encrypted_key(prow[0])
    except Exception:
        return False

def make_ctx(org_id, facility_id=None, user_id=None, role="org_admin"):
    user_id = user_id or uuid4()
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
        user=SimpleNamespace(id=user_id, is_active=True),
        ufr=SimpleNamespace(role=role),
        db=None,
    )


async def set_session_gucs(db, *, org_id, facility_id=None, user_id=None, role="org_admin"):
    pairs = [
        ("app.tenant_id", str(org_id)),
        ("app.org_id", str(org_id)),
        ("app.facility_id", str(facility_id) if facility_id else ""),
        ("app.actor_id", str(user_id) if user_id else ""),
        ("app.actor_role", role),
        ("app.session_id", str(uuid4())),
        ("app.source_channel", "api"),
        ("app.acting_agent_id", ""),
        ("app.delegating_user_id", str(user_id) if user_id else ""),
    ]
    sql = "SELECT " + ", ".join(
        f"set_config('{k}', '{v.replace(chr(39), chr(39) + chr(39))}', true)" for k, v in pairs
    )
    await db.execute(text(sql))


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


async def seed_org(db, name="Progressive Disclosure Test Org"):
    org_id = uuid4()
    await db.execute(
        text("INSERT INTO core_org.organizations (id, name, org_type, is_corporation, created_at, updated_at) "
             "VALUES (:id, :name, 'senior_living', FALSE, now(), now())"),
        {"id": org_id, "name": name},
    )
    await db.commit()
    return org_id


async def seed_facility(db, org_id, fac_code=None):
    fac_id = uuid4()
    code = fac_code or f"FAC-PD-{uuid4().hex[:8]}"
    await db.execute(
        text("INSERT INTO core_org.facilities (id, org_id, fac_code, name, clinical_enabled, created_at, updated_at) "
             "VALUES (:id, :org, :code, 'Progressive Disclosure Facility', TRUE, now(), now())"),
        {"id": fac_id, "org": org_id, "code": code},
    )
    await db.commit()
    return fac_id


async def seed_user(db, org_id, role="org_admin"):
    user_id = uuid4()
    email = f"pd+{uuid4().hex[:8]}@test.org"
    await db.execute(
        text("INSERT INTO core_auth.users (id, org_id, email, password_hash, full_name, is_active, is_platform_staff, created_at, updated_at) "
             "VALUES (:id, :org, :email, '$2a$10$dummy', :name, TRUE, FALSE, now(), now())"),
        {"id": user_id, "org": org_id, "email": email, "name": "Progressive Disclosure Test User"},
    )
    await db.commit()
    return user_id


async def cleanup(db, org_id, fac_id, user_id):
    # Reset any aborted transaction (e.g. from a swallowed lookup error) so the
    # deletes below execute in a clean transaction even when a test failed early.
    await db.rollback()
    await db.execute(text("DELETE FROM core_settings.org_ai_settings WHERE org_id = :o"), {"o": org_id})
    if fac_id:
        await db.execute(text("DELETE FROM core_org.facilities WHERE id = :f AND org_id = :o"), {"f": fac_id, "o": org_id})
    if user_id:
        await db.execute(text("DELETE FROM core_auth.users WHERE id = :u AND org_id = :o"), {"u": user_id, "o": org_id})
    await db.execute(text("DELETE FROM core_org.organizations WHERE id = :o"), {"o": org_id})
    await db.commit()


@pytest.mark.asyncio
async def test_default_flags_are_disabled_and_no_live_key(db):
    """Fresh org: all three Baton D flags default FALSE; has_live_llm_key reflects
    only platform-env keys (no org key → False when no env LLM key configured)."""
    org_id = await seed_org(db)
    fac_id = await seed_facility(db, org_id)
    user_id = await seed_user(db, org_id)
    try:
        await set_session_gucs(db, org_id=org_id, facility_id=fac_id, user_id=user_id)

        resolved = await resolve_facility_ai_config(db, org_id, fac_id)
        platform_key = await platform_default_has_live_key(db)
        expected_live_key = bool(ENV_LLM_KEY_CONFIGURED or platform_key)
        assert resolved["advanced_governance_enabled"] is False
        assert resolved["enable_mcp_console"] is False
        assert resolved["enable_skill_certifications"] is False
        assert resolved["has_live_llm_key"] == expected_live_key

        # GET /api/v1/settings/ai surfaces the same defaults through the schema.
        ctx = make_ctx(org_id, fac_id, user_id)
        read = await get_ai_settings(facility_id=fac_id, db=db, ctx=ctx)
        assert read.advanced_governance_enabled is False
        assert read.enable_mcp_console is False
        assert read.enable_skill_certifications is False
        assert read.has_live_llm_key == expected_live_key
        assert read.has_api_key is False
    finally:
        await cleanup(db, org_id, fac_id, user_id)


@pytest.mark.asyncio
async def test_toggle_flags_via_patch_endpoint(db):
    """PATCH /api/v1/settings/ai/org-defaults flips the Baton D flags live."""
    org_id = await seed_org(db)
    fac_id = await seed_facility(db, org_id)
    user_id = await seed_user(db, org_id)
    try:
        await set_session_gucs(db, org_id=org_id, facility_id=fac_id, user_id=user_id)
        ctx = make_ctx(org_id, fac_id, user_id)

        # Unlock Enterprise Cockpit.
        read = await put_ai_org_defaults(
            OrgAISettingsUpdate(advanced_governance_enabled=True), db, ctx
        )
        assert read.advanced_governance_enabled is True
        assert read.enable_mcp_console is False
        assert read.enable_skill_certifications is False

        # Flip the dormant enterprise module flags on (sleep mode -> live).
        read = await put_ai_org_defaults(
            OrgAISettingsUpdate(enable_mcp_console=True, enable_skill_certifications=True),
            db,
            ctx,
        )
        assert read.advanced_governance_enabled is True
        assert read.enable_mcp_console is True
        assert read.enable_skill_certifications is True

        # Return to Essentials Mode; module flags retain their stored values but
        # are dormant in the UI until Enterprise Cockpit is re-enabled.
        read = await put_ai_org_defaults(
            OrgAISettingsUpdate(
                advanced_governance_enabled=False,
                enable_mcp_console=False,
                enable_skill_certifications=False,
            ),
            db,
            ctx,
        )
        assert read.advanced_governance_enabled is False
        assert read.enable_mcp_console is False
        assert read.enable_skill_certifications is False

        # Idempotent re-assert of defaults.
        resolved = await resolve_facility_ai_config(db, org_id, fac_id)
        assert resolved["advanced_governance_enabled"] is False
    finally:
        await cleanup(db, org_id, fac_id, user_id)


@pytest.mark.asyncio
async def test_has_live_llm_key_accuracy(db):
    """has_live_llm_key is True only for a decrypted non-local org key (or a
    platform env LLM key); local provider with a key is still offline."""
    org_id = await seed_org(db)
    fac_id = await seed_facility(db, org_id)
    user_id = await seed_user(db, org_id)
    try:
        await set_session_gucs(db, org_id=org_id, facility_id=fac_id, user_id=user_id)
        ctx = make_ctx(org_id, fac_id, user_id)

        platform_key = await platform_default_has_live_key(db)
        expected_live_key = bool(ENV_LLM_KEY_CONFIGURED or platform_key)

        # Local provider, no key -> offline.
        read = await put_ai_org_defaults(
            OrgAISettingsUpdate(provider="local", is_enabled=True), db, ctx
        )
        assert read.has_live_llm_key == expected_live_key

        # Local provider WITH an encrypted key -> still offline (key is non-local only).
        encrypted = encrypt_api_key("sk-live-nvidia-test-key-0123456789abcdef")
        await db.execute(
            text("UPDATE core_settings.org_ai_settings "
                 "SET provider='local', api_key_encrypted=:key, updated_at=now() "
                 "WHERE org_id=:org AND facility_id IS NULL"),
            {"key": encrypted, "org": org_id},
        )
        await db.commit()
        read = await get_ai_settings(facility_id=fac_id, db=db, ctx=ctx)
        assert read.has_api_key is True
        assert read.has_live_llm_key == expected_live_key  # local never counts

        # Non-local provider with encrypted key -> live.
        await db.execute(
            text("UPDATE core_settings.org_ai_settings "
                 "SET provider='nvidia-nim', api_key_encrypted=:key, updated_at=now() "
                 "WHERE org_id=:org AND facility_id IS NULL"),
            {"key": encrypted, "org": org_id},
        )
        await db.commit()
        read = await get_ai_settings(facility_id=fac_id, db=db, ctx=ctx)
        assert read.provider == "nvidia-nim"
        assert read.has_live_llm_key is True

        # Clear the key -> back to offline.
        await db.execute(
            text("UPDATE core_settings.org_ai_settings "
                 "SET provider='nvidia-nim', api_key_encrypted=NULL, updated_at=now() "
                 "WHERE org_id=:org AND facility_id IS NULL"),
            {"org": org_id},
        )
        await db.commit()
        read = await get_ai_settings(facility_id=fac_id, db=db, ctx=ctx)
        assert read.has_live_llm_key == expected_live_key
        # Key material never surfaces.
        assert not hasattr(read, "api_key") or getattr(read, "api_key", None) is None
    finally:
        await cleanup(db, org_id, fac_id, user_id)
