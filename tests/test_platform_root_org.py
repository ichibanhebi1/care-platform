# tests/test_platform_root_org.py
# Priority 1 — Symphony Root Org ("One Org to Rule Them All") pytest coverage:
#   1) Platform root org login & JWT role resolution (including peter@symphony.ai alias)
#   2) Effective permission intersection blocking clinical routes for property_only staff
#   3) SOX break-glass enforcement + sox_grant_id stamping in JWT & core_audit.ledger
#   4) Platform Today Hub summary endpoint

from datetime import datetime, timezone
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException

from backend.app.api.v1.auth import SYMPHONY_ROOT_ORG_ID, auth_login, passkey_login
from backend.app.api.v1.platform import (
    end_sox_grant_early,
    enter_org,
    exit_org,
    get_platform_today_summary,
    list_platform_organizations,
    list_users_with_geo,
)
from backend.app.core.rbac import (
    assert_clinical_access_allowed,
    compute_effective_platform_permissions,
)
from backend.app.core.security import decode_token, hash_password
from backend.app.models.core_audit import LedgerEntry
from backend.app.schemas.auth import AuthLoginRequest

ROOT_ORG_ID = UUID("00000000-0000-0000-0000-000000000001")
CUSTOMER_ORG_ID = UUID("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")
CUSTOMER_FAC_ID = UUID("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")
PETER_ID = UUID("10000000-0000-0000-0000-000000000001")
PROP_STAFF_ID = UUID("10000000-0000-0000-0000-000000000002")
SOX_GRANT_ID = UUID("20000000-0000-0000-0000-000000000099")


class FakeResult:
    def __init__(self, rows):
        self.rows = list(rows)

    def scalars(self):
        return self

    def all(self):
        return list(self.rows)

    def first(self):
        return self.rows[0] if self.rows else None

    def scalar(self):
        return self.rows[0] if self.rows else 0

    def scalar_one_or_none(self):
        return self.rows[0] if self.rows else None


class FakeSession:
    """Stand-in for AsyncSession. Skips SET LOCAL / set_config audit GUC calls."""

    def __init__(self, execute_rows=None):
        self.queue = list(execute_rows or [])
        self.added = []
        self.executed = []
        self.committed = False

    async def execute(self, stmt, params=None):
        sql = str(stmt)
        self.executed.append((stmt, params))
        if "SET LOCAL" in sql or "set_config" in sql:
            return FakeResult([])
        if self.queue:
            return FakeResult(self.queue.pop(0))
        return FakeResult([])

    def add(self, obj):
        self.added.append(obj)

    async def commit(self):
        self.committed = True


# ---------------------------------------------------------------------------
# 1. Platform Root Org Login & JWT Role Resolution
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_platform_staff_login_authenticates_into_root_org_with_platform_role():
    pw = "SynthRootOrg2026!"
    peter = SimpleNamespace(
        id=PETER_ID,
        org_id=ROOT_ORG_ID,
        email="peter@symphony.io",
        full_name="Peter Admin",
        password_hash=hash_password(pw),
        pin_hash=None,
        is_active=True,
        is_platform_staff=True,
        platform_role="platform_super_admin",
        platform_scope_profile="full",
    )

    # Alias login with peter@symphony.ai falls back cleanly to peter@symphony.io
    db = FakeSession(execute_rows=[[], [peter]])
    resp = await auth_login(
        AuthLoginRequest(email="peter@symphony.ai", password=pw, source_channel="web"),
        db=db,
    )

    assert resp.org_id == ROOT_ORG_ID
    assert resp.facility_id is None
    assert resp.role == "platform_super_admin"
    assert resp.is_platform_staff is True
    assert resp.platform_role == "platform_super_admin"

    decoded = decode_token(resp.access_token)
    assert decoded.org_id == str(ROOT_ORG_ID)
    assert decoded.facility_id is None
    assert decoded.role == "platform_super_admin"


@pytest.mark.asyncio
async def test_passkey_login_and_symmetric_io_ai_lookup_resolve_root_org_for_platform_staff():
    # User stored in DB as peter@symphony.ai (even with a legacy customer org_id on the row)
    # logging in via passkey-login as peter@symphony.io MUST still land in SYMPHONY_ROOT_ORG_ID
    # with facility_id=None and role="platform_super_admin".
    peter_ai = SimpleNamespace(
        id=PETER_ID,
        org_id=CUSTOMER_ORG_ID,  # legacy customer org_id should never override Root Org
        email="peter@symphony.ai",
        full_name="Peter Admin",
        password_hash=None,
        pin_hash=None,
        is_active=True,
        is_platform_staff=True,
        platform_role="platform_super_admin",
        platform_scope_profile="full",
    )

    # First query for peter@symphony.io misses -> symmetric fallback finds peter@symphony.ai.
    # No facility queries should even be needed because _resolve_login_scope short-circuits
    # platform staff into SYMPHONY_ROOT_ORG_ID (even if legacy facility roles exist in DB).
    db = FakeSession(execute_rows=[[], [peter_ai]])
    resp = await passkey_login(body={"email": "peter@symphony.io"}, db=db)

    assert resp.org_id == SYMPHONY_ROOT_ORG_ID == ROOT_ORG_ID
    assert resp.facility_id is None
    assert resp.role == "platform_super_admin"
    assert resp.is_platform_staff is True
    assert resp.platform_role == "platform_super_admin"

    decoded = decode_token(resp.access_token)
    assert decoded.org_id == str(ROOT_ORG_ID)
    assert decoded.facility_id is None
    assert decoded.role == "platform_super_admin"


# ---------------------------------------------------------------------------
# 2. Effective Permission Intersection (Property-Only Staff Blocked from PHI)
# ---------------------------------------------------------------------------


def test_permission_intersection_blocks_clinical_routes_for_property_only_staff():
    perms = compute_effective_platform_permissions(
        platform_role="platform_support",
        scope_profile="property_only",
        target_org_type="senior_living",
    )
    assert "work_orders.*" in perms
    assert "medications.*" not in perms
    assert "residents.*" not in perms
    assert "*" not in perms

    # Attempting to enter a clinical/eMAR route with property_only profile raises 403
    with pytest.raises(HTTPException) as exc_info:
        assert_clinical_access_allowed(
            {"role": "platform_support", "platform_scope_profile": "property_only"}
        )
    assert exc_info.value.status_code == 403
    assert "property-only" in exc_info.value.detail.lower()


# ---------------------------------------------------------------------------
# 3. SOX Break-Glass Enforcement & sox_grant_id Audit Stamping
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_sox_gate_blocks_without_grant_and_stamps_sox_grant_id_when_approved():
    sox_org = SimpleNamespace(
        id=CUSTOMER_ORG_ID,
        name="Willowbrook Community",
        org_type="senior_living",
        sox_access_gate_enabled=True,
        is_active=True,
    )
    fac = SimpleNamespace(id=CUSTOMER_FAC_ID, org_id=CUSTOMER_ORG_ID, is_active=True)
    ctx = SimpleNamespace(
        user_id=PETER_ID,
        org_id=ROOT_ORG_ID,
        facility_id=None,
        role="platform_super_admin",
        session_id=uuid4(),
        source_channel="web",
        user=SimpleNamespace(
            id=PETER_ID,
            is_platform_staff=True,
            platform_role="platform_super_admin",
            platform_scope_profile="full",
        ),
    )

    # Case A: No approved SOX grant -> 403 sox_access_required
    db_denied = FakeSession(execute_rows=[[sox_org], []])
    with pytest.raises(HTTPException) as exc_info:
        await enter_org(CUSTOMER_ORG_ID, db=db_denied, ctx=ctx)
    assert exc_info.value.status_code == 403
    assert exc_info.value.detail == "sox_access_required"

    # Case B: Approved SOX grant exists -> succeeds and stamps sox_grant_id in JWT + LedgerEntry
    db_ok = FakeSession(execute_rows=[[sox_org], [(SOX_GRANT_ID,)], [fac]])
    resp = await enter_org(CUSTOMER_ORG_ID, db=db_ok, ctx=ctx)
    assert resp.sox_grant_id == SOX_GRANT_ID
    assert resp.org_id == CUSTOMER_ORG_ID
    assert resp.facility_id == CUSTOMER_FAC_ID
    assert db_ok.committed is True

    decoded = decode_token(resp.access_token)
    assert decoded.sox_grant_id == str(SOX_GRANT_ID)

    ledger = next(e for e in db_ok.added if isinstance(e, LedgerEntry))
    assert ledger.sox_grant_id == SOX_GRANT_ID
    assert ledger.new_values["sox_grant_id"] == str(SOX_GRANT_ID)


# ---------------------------------------------------------------------------
# 4. Platform Today Hub Summary
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_platform_today_summary_surfaces_zero_facility_orgs_and_alerts():
    ctx = SimpleNamespace(
        user_id=PETER_ID,
        org_id=ROOT_ORG_ID,
        facility_id=None,
        role="platform_super_admin",
        user=SimpleNamespace(id=PETER_ID, is_platform_staff=True, platform_role="platform_super_admin"),
    )
    riverstone_id = uuid4()
    db = FakeSession(
        execute_rows=[
            [2],  # pending_sox_requests_count
            [(riverstone_id, "Riverstone Flats LLC", "SYM-10002", "property_management")],
            [4],  # unmatched_pharmacy_feeds_count
            [1],  # recent_audit_alerts_count
        ]
    )
    summary = await get_platform_today_summary(db=db, ctx=ctx)
    assert summary.root_org_id == ROOT_ORG_ID
    assert summary.pending_sox_requests_count == 2
    assert len(summary.zero_facility_orgs) == 1
    assert summary.zero_facility_orgs[0].name == "Riverstone Flats LLC"
    assert summary.unmatched_pharmacy_feeds_count == 4
    assert summary.recent_audit_alerts_count == 1


# ---------------------------------------------------------------------------
# 5. Symphony Sanctuary (SYM-00000) Isolation: Orgs, Exit-Org & Staff Lists
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_list_platform_organizations_excludes_sanctuary_root_org():
    now = datetime.now(timezone.utc)
    sanctuary = SimpleNamespace(
        id=ROOT_ORG_ID,
        name="Symphony Sanctuary",
        legal_name="Symphony Care Platform Inc.",
        org_type="platform",
        account_number="SYM-00000",
        sox_access_gate_enabled=False,
        sox_max_grant_days=180,
        is_active=True,
        created_at=now,
    )
    willow = SimpleNamespace(
        id=CUSTOMER_ORG_ID,
        name="Willowbrook Community",
        legal_name="Willowbrook Care LLC",
        org_type="senior_living",
        account_number="SYM-10001",
        sox_access_gate_enabled=False,
        sox_max_grant_days=180,
        is_active=True,
        created_at=now,
    )
    ctx = SimpleNamespace(
        user_id=PETER_ID,
        org_id=ROOT_ORG_ID,
        facility_id=None,
        role="platform_super_admin",
        session_id=uuid4(),
        source_channel="web",
        user=SimpleNamespace(
            id=PETER_ID,
            is_platform_staff=True,
            platform_role="platform_super_admin",
            platform_scope_profile="full",
        ),
    )

    db = FakeSession(execute_rows=[[sanctuary, willow]])
    orgs = await list_platform_organizations(db=db, ctx=ctx)

    assert len(orgs) == 1
    assert orgs[0].id == CUSTOMER_ORG_ID
    assert orgs[0].account_number == "SYM-10001"
    assert all(o.org_type != "platform" and o.id != ROOT_ORG_ID for o in orgs)


@pytest.mark.asyncio
async def test_exit_org_returns_platform_staff_to_symphony_sanctuary():
    ctx = SimpleNamespace(
        user_id=PETER_ID,
        org_id=CUSTOMER_ORG_ID,
        facility_id=CUSTOMER_FAC_ID,
        role="platform_super_admin",
        session_id=uuid4(),
        source_channel="web",
        user=SimpleNamespace(
            id=PETER_ID,
            is_platform_staff=True,
            platform_role="platform_super_admin",
            platform_scope_profile="full",
        ),
    )
    db = FakeSession()
    resp = await exit_org(db=db, ctx=ctx)

    assert resp.org_id == ROOT_ORG_ID
    assert resp.facility_id is None
    assert resp.role == "platform_super_admin"
    assert resp.sox_grant_id is None
    assert db.committed is True

    decoded = decode_token(resp.access_token)
    assert decoded.org_id == str(ROOT_ORG_ID)
    assert decoded.facility_id is None
    assert decoded.role == "platform_super_admin"


@pytest.mark.asyncio
async def test_staff_isolation_customer_excludes_platform_and_root_returns_only_platform():
    peter = SimpleNamespace(
        id=PETER_ID,
        org_id=ROOT_ORG_ID,
        email="peter@symphony.io",
        full_name="Peter Admin",
        is_active=True,
        is_platform_staff=True,
        platform_role="platform_super_admin",
        geo_restriction_enabled=False,
        geo_enforcement_mode="enforce",
        geo_allowed_countries=["US"],
        geo_allowed_states=[],
        geo_allowed_cidrs=[],
        geo_allow_private_lan=True,
        password_expires_at=None,
        force_password_change=False,
    )
    customer_rn = SimpleNamespace(
        id=uuid4(),
        org_id=CUSTOMER_ORG_ID,
        email="rn@willowbrook.test",
        full_name="Marcus Chen, RN",
        is_active=True,
        is_platform_staff=False,
        platform_role=None,
        geo_restriction_enabled=False,
        geo_enforcement_mode="enforce",
        geo_allowed_countries=["US"],
        geo_allowed_states=[],
        geo_allowed_cidrs=[],
        geo_allow_private_lan=True,
        password_expires_at=None,
        force_password_change=False,
    )
    ctx = SimpleNamespace(
        user_id=PETER_ID,
        org_id=ROOT_ORG_ID,
        facility_id=None,
        role="platform_super_admin",
        session_id=uuid4(),
        source_channel="web",
        user=SimpleNamespace(
            id=PETER_ID,
            is_platform_staff=True,
            platform_role="platform_super_admin",
            platform_scope_profile="full",
        ),
    )

    # Customer org listing excludes is_platform_staff=True users
    db_customer = FakeSession(
        execute_rows=[
            ["senior_living"],  # target_org_type
            [peter, customer_rn],  # raw query result
            [(CUSTOMER_FAC_ID,)],  # facility_ids for customer_rn
        ]
    )
    customer_users = await list_users_with_geo(CUSTOMER_ORG_ID, db=db_customer, ctx=ctx)
    assert len(customer_users) == 1
    assert customer_users[0].email == "rn@willowbrook.test"
    assert customer_users[0].is_platform_staff is False

    # Root org listing returns ONLY is_platform_staff=True users with platform roles
    db_root = FakeSession(
        execute_rows=[
            ["platform"],  # target_org_type
            [peter, customer_rn],  # raw query result
            [],  # facility_ids for peter
        ]
    )
    root_users = await list_users_with_geo(ROOT_ORG_ID, db=db_root, ctx=ctx)
    assert len(root_users) == 1
    assert root_users[0].email == "peter@symphony.io"
    assert root_users[0].is_platform_staff is True
    assert root_users[0].platform_role == "platform_super_admin"


# ---------------------------------------------------------------------------
# 5. POST /api/v1/platform/sox-grants/{grant_id}/end-early
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_end_sox_grant_early_owner_allowed_and_unrelated_user_403():
    now = datetime.now(timezone.utc)
    owner_user = SimpleNamespace(
        id=PROP_STAFF_ID,
        org_id=ROOT_ORG_ID,
        email="support@symphony.io",
        is_platform_staff=True,
        platform_role="platform_support",
    )
    owner_ctx = SimpleNamespace(
        user_id=PROP_STAFF_ID,
        org_id=ROOT_ORG_ID,
        facility_id=None,
        role="platform_support",
        session_id=uuid4(),
        source_channel="web",
        user=owner_user,
    )
    db_ok = FakeSession(
        execute_rows=[
            [(SOX_GRANT_ID, PROP_STAFF_ID, CUSTOMER_ORG_ID, "approved")],
            [],  # UPDATE status = 'revoked'
            [(
                SOX_GRANT_ID,
                PROP_STAFF_ID,
                "support@symphony.io",
                CUSTOMER_ORG_ID,
                "Willowbrook Community",
                "Ticket #42",
                8,
                "revoked",
                PROP_STAFF_ID,
                now,
                now,
                now,
            )],
        ]
    )
    ended = await end_sox_grant_early(grant_id=SOX_GRANT_ID, db=db_ok, ctx=owner_ctx)
    assert ended.status == "revoked"
    assert db_ok.committed is True
    assert any(
        isinstance(e, LedgerEntry) and e.event_type == "sox_grant_ended_early"
        for e in db_ok.added
    )

    unrelated_id = UUID("30000000-0000-0000-0000-000000000003")
    unrelated_user = SimpleNamespace(
        id=unrelated_id,
        org_id=CUSTOMER_ORG_ID,
        email="rn@unrelated.test",
        is_platform_staff=False,
        platform_role=None,
    )
    unrelated_ctx = SimpleNamespace(
        user_id=unrelated_id,
        org_id=CUSTOMER_ORG_ID,
        facility_id=CUSTOMER_FAC_ID,
        role="rn",
        session_id=uuid4(),
        source_channel="web",
        user=unrelated_user,
    )
    db_forbidden = FakeSession(
        execute_rows=[
            [(SOX_GRANT_ID, PROP_STAFF_ID, CUSTOMER_ORG_ID, "approved")],
        ]
    )
    with pytest.raises(HTTPException) as exc:
        await end_sox_grant_early(grant_id=SOX_GRANT_ID, db=db_forbidden, ctx=unrelated_ctx)
    assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_enter_org_zero_facility_and_inactive_org_stability():
    zero_org_id = UUID("cccccccc-cccc-cccc-cccc-cccccccccccc")
    zero_org = SimpleNamespace(
        id=zero_org_id,
        name="Empty Corp",
        org_type="senior_living",
        is_active=True,
        sox_access_gate_enabled=False,
    )
    inactive_org = SimpleNamespace(
        id=CUSTOMER_ORG_ID,
        name="Deactivated Corp",
        org_type="senior_living",
        is_active=False,
        sox_access_gate_enabled=False,
    )
    ctx = SimpleNamespace(
        user_id=PETER_ID,
        org_id=ROOT_ORG_ID,
        facility_id=None,
        role="platform_super_admin",
        session_id=uuid4(),
        source_channel="web",
        user=SimpleNamespace(
            id=PETER_ID,
            is_platform_staff=True,
            platform_role="platform_super_admin",
            platform_scope_profile="full",
        ),
    )

    # 0-facility active corp succeeds cleanly with has_active_facility=False
    db_zero = FakeSession(execute_rows=[[zero_org], []])
    resp = await enter_org(org_id=zero_org_id, facility_id=None, db=db_zero, ctx=ctx)
    assert resp.org_id == zero_org_id
    assert resp.facility_id is None
    assert resp.has_active_facility is False
    assert db_zero.committed is True

    # Inactive org returns clean HTTP 400
    db_inactive = FakeSession(execute_rows=[[inactive_org]])
    with pytest.raises(HTTPException) as exc:
        await enter_org(org_id=CUSTOMER_ORG_ID, facility_id=None, db=db_inactive, ctx=ctx)
    assert exc.value.status_code == 400
