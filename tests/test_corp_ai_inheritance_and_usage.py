# tests/test_corp_ai_inheritance_and_usage.py
# Priority 2B: Corporate-First AI Inheritance, allow_facility_ai_override,
# Safe Per-FAC Feature Toggles, and Per-FAC ID AI Usage Attribution.

from datetime import datetime, timezone
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException

from backend.app.api.v1 import hierarchy as hierarchy_api
from backend.app.api.v1.settings import (
    delete_ai_facility_override,
    get_ai_settings,
    get_ai_usage_attribution,
    put_ai_facility_override,
    put_ai_org_defaults,
)
from backend.app.models.core_audit import LedgerEntry
from backend.app.schemas.ai_settings import OrgAISettingsUpdate

CORP_ORG_ID = UUID("eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee")
FAC_1_ID = UUID("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")
FAC_2_ID = UUID("cccccccc-cccc-cccc-cccc-cccccccccccc")
USER_ID = UUID("10000000-0000-0000-0000-000000000010")


class FakeResult:
    def __init__(self, rows=None, rowcount=0):
        self.rows = list(rows or [])
        self.rowcount = rowcount

    def scalars(self):
        return self

    def all(self):
        return list(self.rows)

    def first(self):
        return self.rows[0] if self.rows else None

    def scalar(self):
        return self.rows[0] if self.rows else None

    def scalar_one_or_none(self):
        return self.rows[0] if self.rows else None


class FakeSession:
    def __init__(self, execute_results=None):
        self.queue = list(execute_results or [])
        self.added = []
        self.executed = []
        self.committed = False

    async def execute(self, stmt, params=None):
        sql = str(stmt)
        self.executed.append((sql, params))
        if "SET LOCAL" in sql or "set_config" in sql:
            return FakeResult([])
        if self.queue:
            nxt = self.queue.pop(0)
            return nxt if isinstance(nxt, FakeResult) else FakeResult(nxt)
        return FakeResult([])

    def add(self, obj):
        self.added.append(obj)

    async def flush(self):
        pass

    async def commit(self):
        self.committed = True

    async def refresh(self, obj):
        if getattr(obj, "created_at", None) is None:
            obj.created_at = datetime.now(timezone.utc)
        if getattr(obj, "updated_at", None) is None:
            obj.updated_at = datetime.now(timezone.utc)


def _ctx(role: str, facility_id: UUID = FAC_1_ID, is_platform: bool = False):
    user = SimpleNamespace(
        id=USER_ID,
        org_id=CORP_ORG_ID,
        email=f"{role}@test.symphony",
        full_name=f"Test {role}",
        is_active=True,
        is_platform_staff=is_platform,
        platform_role="platform_super_admin" if is_platform else None,
    )
    return SimpleNamespace(
        user_id=USER_ID,
        org_id=CORP_ORG_ID,
        facility_id=facility_id,
        role=role,
        session_id=uuid4(),
        source_channel="web",
        user=user,
    )


def _make_ai_row(
    *,
    facility_id=None,
    provider="google",
    model="gemini-2.5-flash-lite",
    is_enabled=True,
    allow_override=False,
    baa_verified=True,
    allowed_region="us-west",
    feature_toggles=None,
):
    now = datetime.now(timezone.utc)
    return SimpleNamespace(
        id=uuid4(),
        org_id=CORP_ORG_ID,
        facility_id=facility_id,
        provider=provider,
        model=model,
        base_url=None,
        api_key_encrypted=b"enc-key",
        api_key_masked="...9999",
        is_enabled=is_enabled,
        allow_facility_ai_override=allow_override,
        baa_verified=baa_verified,
        allowed_region=allowed_region,
        feature_toggles=dict(feature_toggles or {}),
        compliance_trust_tier="tier_b_baa",
        reasoning_effort="medium",
        hitl_confidence_threshold=0.85,
        intent_routing={},
        updated_by=USER_ID,
        updated_at=now,
        created_at=now,
    )


# ---------------------------------------------------------------------------
# 1. FAC ID under Corp inherits Corporate AI defaults by default
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_facility_inherits_corporate_ai_defaults_by_default():
    corp_row = _make_ai_row(provider="google", model="gemini-2.5-flash-lite", allow_override=False, baa_verified=True)
    db = FakeSession(
        execute_results=[
            [(True, "senior_living")],  # is_corporation, org_type
            [(True,)],  # clinical_enabled
            [corp_row],  # org_default
            [],  # fac_override (none)
        ]
    )
    res = await get_ai_settings(facility_id=FAC_1_ID, db=db, ctx=_ctx("facility_admin"))
    assert res.source == "org_default"
    assert res.is_corporation is True
    assert res.provider == "google"
    assert res.model == "gemini-2.5-flash-lite"
    assert res.allow_facility_ai_override is False
    assert res.baa_verified is True
    assert res.can_edit_corp_defaults is False
    assert res.can_edit_credentials is False


# ---------------------------------------------------------------------------
# 2. Facility credential override returns 403 while locked, but safe
#    feature_toggles succeed
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_locked_corp_blocks_facility_credential_override_but_allows_feature_toggles():
    corp_row = _make_ai_row(allow_override=False)

    # Attempting to override provider/model/api_key -> HTTP 403
    db_blocked = FakeSession(
        execute_results=[
            [(True, "senior_living")],
            [(True,)],
            [corp_row],
            [],
        ]
    )
    with pytest.raises(HTTPException) as exc:
        await put_ai_facility_override(
            update=OrgAISettingsUpdate(provider="openai", model="gpt-4o", api_key="sk-test-1234"),
            facility_id=FAC_1_ID,
            db=db_blocked,
            ctx=_ctx("facility_admin"),
        )
    assert exc.value.status_code == 403
    assert "allow_facility_ai_override is FALSE" in str(exc.value.detail)

    # Toggling safe per-FAC feature_toggles -> 200 OK
    fac_row = _make_ai_row(
        facility_id=FAC_1_ID,
        provider="local",
        model="",
        feature_toggles={"voice_scribing": False},
    )
    fac_row.api_key_encrypted = None
    db_toggles = FakeSession(
        execute_results=[
            [(True, "senior_living")],  # resolve current
            [(True,)],
            [corp_row],
            [],
            [fac_row],  # _get_or_create_settings(facility_id=FAC_1_ID)
            [(True, "senior_living")],  # resolve after commit
            [(True,)],
            [corp_row],
            [fac_row],
        ]
    )
    updated = await put_ai_facility_override(
        update=OrgAISettingsUpdate(feature_toggles={"voice_scribing": False}),
        facility_id=FAC_1_ID,
        db=db_toggles,
        ctx=_ctx("facility_admin"),
    )
    assert updated.source == "org_default"
    assert updated.feature_toggles["voice_scribing"] is False
    assert updated.feature_toggles["lyric_staging"] is True
    assert db_toggles.committed is True


# ---------------------------------------------------------------------------
# 3. Corp Admin unlocks allow_facility_ai_override -> facility override & revert
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_corp_admin_unlocks_override_and_reverts_cleanly():
    corp_row = _make_ai_row(allow_override=False)

    # Community Admin gets 403 on PUT /org-defaults
    with pytest.raises(HTTPException) as exc_comm:
        await put_ai_org_defaults(
            update=OrgAISettingsUpdate(allow_facility_ai_override=True),
            db=FakeSession(),
            ctx=_ctx("facility_admin"),
        )
    assert exc_comm.value.status_code == 403

    # Corp Admin flips allow_facility_ai_override = True
    db_unlock = FakeSession(
        execute_results=[
            [corp_row],  # _get_or_create_settings(facility_id=None)
            [(True, "senior_living")],  # resolve after commit
            [(True,)],
            [corp_row],
            [],
        ]
    )
    unlocked = await put_ai_org_defaults(
        update=OrgAISettingsUpdate(allow_facility_ai_override=True, baa_verified=True, allowed_region="us-west"),
        db=db_unlock,
        ctx=_ctx("corp_admin"),
    )
    assert unlocked.allow_facility_ai_override is True
    assert corp_row.allow_facility_ai_override is True

    # Now facility override succeeds
    fac_row = _make_ai_row(facility_id=FAC_1_ID, provider="anthropic", model="claude-3-5-haiku-latest")
    db_ov = FakeSession(
        execute_results=[
            [(True, "senior_living")],
            [(True,)],
            [corp_row],
            [],
            [fac_row],  # _get_or_create_settings(facility_id=FAC_1_ID)
            [(True, "senior_living")],
            [(True,)],
            [corp_row],
            [fac_row],
        ]
    )
    ov_res = await put_ai_facility_override(
        update=OrgAISettingsUpdate(provider="anthropic", model="claude-3-5-haiku-latest"),
        facility_id=FAC_1_ID,
        db=db_ov,
        ctx=_ctx("facility_admin"),
    )
    assert ov_res.source == "facility_override"
    assert ov_res.provider == "anthropic"

    # Revert via DELETE /ai/facility-override -> back to Corporate defaults
    db_del = FakeSession(
        execute_results=[
            [(True,)],  # SELECT is_corporation FROM core_org.organizations
            [],         # DELETE query
            [(True, "senior_living")],
            [(True,)],
            [corp_row],
            [],  # fac_override gone
        ]
    )
    reverted = await delete_ai_facility_override(
        facility_id=FAC_1_ID,
        db=db_del,
        ctx=_ctx("facility_admin"),
    )
    assert reverted.source == "org_default"
    assert reverted.provider == "google"
    assert db_del.committed is True
    assert any(
        isinstance(x, LedgerEntry) and x.event_type == "facility_ai_override_cleared"
        for x in db_del.added
    )


# ---------------------------------------------------------------------------
# 4. GET /api/v1/settings/ai/usage scopes Community vs. Corporate Admins
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_ai_usage_attribution_scoping_community_vs_corp():
    # Community Admin -> strictly scoped to FAC_1_ID
    db_comm = FakeSession(
        execute_results=[
            [(FAC_1_ID, "FAC-10001", "Willowbrook Community", "gemini-2.5-flash-lite", "lyric_staging", 14, 4200, 1800, 0.00171)]
        ]
    )
    comm_usage = await get_ai_usage_attribution(days=30, facility_id=FAC_2_ID, db=db_comm, ctx=_ctx("facility_admin", facility_id=FAC_1_ID))
    assert comm_usage.scoped_facility_id == FAC_1_ID
    assert comm_usage.total_calls == 14
    assert comm_usage.total_tokens == 6000
    assert len(comm_usage.rows) == 1
    assert comm_usage.rows[0].fac_code == "FAC-10001"

    # Corporate Admin -> multi-FAC breakdown across CORP ID
    db_corp = FakeSession(
        execute_results=[
            [
                (FAC_1_ID, "FAC-10001", "Willowbrook Community", "gemini-2.5-flash-lite", "lyric_staging", 14, 4200, 1800, 0.00171),
                (FAC_2_ID, "FAC-10002", "Riverstone Flats", "gpt-4o-mini", "ai_reports", 9, 3000, 1000, 0.00105),
            ]
        ]
    )
    corp_usage = await get_ai_usage_attribution(days=30, facility_id=None, db=db_corp, ctx=_ctx("corp_admin"))
    assert corp_usage.scoped_facility_id is None
    assert corp_usage.total_calls == 23
    assert corp_usage.total_tokens == 10000
    assert len(corp_usage.rows) == 2


@pytest.mark.asyncio
async def test_delete_ai_facility_override_rbac_and_standalone_400():
    """corp_billing / rn receive HTTP 403; standalone communities (is_corporation=False) receive HTTP 400."""
    for blocked_role in ("corp_billing", "rn", "med_aide"):
        with pytest.raises(HTTPException) as exc_rbac:
            await delete_ai_facility_override(
                facility_id=FAC_1_ID,
                db=FakeSession(),
                ctx=_ctx(blocked_role),
            )
        assert exc_rbac.value.status_code == 403

    db_standalone = FakeSession(execute_results=[[(False,)]])
    with pytest.raises(HTTPException) as exc_standalone:
        await delete_ai_facility_override(
            facility_id=FAC_1_ID,
            db=db_standalone,
            ctx=_ctx("facility_admin"),
        )
    assert exc_standalone.value.status_code == 400
    assert "not part of a corporation" in str(exc_standalone.value.detail).lower()


@pytest.mark.asyncio
async def test_merge_standalone_into_corp_clears_facility_ai_without_collision():
    """Merging a standalone community into a Corp deletes only facility_id AI overrides and logs facility_ai_adopted_corp_defaults."""
    standalone_org_id = UUID("dddddddd-dddd-dddd-dddd-dddddddddddd")
    fac_obj = SimpleNamespace(
        id=FAC_1_ID,
        org_id=standalone_org_id,
        name="Willowbrook Community",
        fac_code="FAC-10001",
    )
    old_org_obj = SimpleNamespace(id=standalone_org_id, is_corporation=False, org_type="senior_living")
    target_corp_obj = SimpleNamespace(
        id=CORP_ORG_ID,
        name="Riverstone Residential Group",
        is_corporation=True,
        org_type="senior_living",
        is_active=True,
        corp_code="CORP-10004",
    )
    db_merge = FakeSession(
        execute_results=[
            [fac_obj],          # SELECT Facility
            [target_corp_obj],  # SELECT target_corp Organization
            [old_org_obj],      # SELECT old_org Organization
            [],                 # information_schema discovery (fallback)
        ]
    )
    platform_ctx = _ctx("platform_super_admin", is_platform=True)
    result = await hierarchy_api.execute_facility_corp_transfer(
        db=db_merge,
        facility_id=FAC_1_ID,
        target_corp_id=CORP_ORG_ID,
        ctx=platform_ctx,
    )
    assert result.org_id == CORP_ORG_ID
    ai_deletes = [sql for sql, _p in db_merge.executed if "core_settings.org_ai_settings" in sql]
    assert len(ai_deletes) == 1
    assert "WHERE facility_id = :fid" in ai_deletes[0]
    assert "org_id = :from_org_id" not in ai_deletes[0]
    assert any(
        isinstance(x, LedgerEntry) and x.event_type == "facility_ai_adopted_corp_defaults"
        for x in db_merge.added
    )
