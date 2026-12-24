# tests/test_corp_affiliation_handshake.py
# Migration 037: Two-Sided Corporate Affiliation Handshake, Today Hub Approvals,
# Shift PIN Verification, Opposite-Party SoD, Lazy Expiry & TIMESTAMPTZ Safety.

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import DateTime

from backend.app.api.v1.hierarchy import (
    _FALLBACK_FACILITY_ORG_TABLES,
    AffiliationApproveRequest,
    AffiliationDeclineRequest,
    CommunityAffiliationRequestCreate,
    CorpAffiliationInviteCreate,
    DetachFacilityRequest,
    approve_affiliation_request,
    cancel_affiliation_request,
    create_community_affiliation_request,
    create_corp_affiliation_invite,
    decline_affiliation_request,
    detach_facility_to_standalone,
    execute_facility_corp_transfer,
)
from backend.app.core.security import hash_password
from backend.app.models.core_audit import LedgerEntry
from backend.app.models.core_org import Building, Facility, Organization, StateRulebook
from backend.app.models.core_settings import OrgAISettings

CORP_ID = UUID("eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee")
STANDALONE_ORG_ID = UUID("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")
FAC_ID = UUID("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")
COMM_ADMIN_ID = UUID("10000000-0000-0000-0000-000000000021")
CORP_ADMIN_ID = UUID("10000000-0000-0000-0000-000000000022")
REQ_ID = UUID("99999999-9999-9999-9999-999999999999")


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
        pass


def _ctx(user_id: UUID, org_id: UUID, role: str, pin_plain: str = "2026", facility_id: UUID | None = FAC_ID):
    user = SimpleNamespace(
        id=user_id,
        org_id=org_id,
        email=f"{role}@test.symphony",
        full_name=f"Test {role}",
        is_active=True,
        is_platform_staff=False,
        platform_role=None,
        pin_hash=hash_password(pin_plain),
    )
    return SimpleNamespace(
        user_id=user_id,
        org_id=org_id,
        facility_id=facility_id,
        role=role,
        session_id=uuid4(),
        source_channel="web",
        user=user,
    )


# ---------------------------------------------------------------------------
# 1. TIMESTAMPTZ Mapping Safety (Fixes assign-corp asyncpg DataError 500)
# ---------------------------------------------------------------------------


def test_core_org_and_ai_settings_timestamps_are_timezone_aware():
    for model_cls in (Organization, Facility, Building, StateRulebook, OrgAISettings):
        for col_name in ("created_at", "updated_at"):
            col_type = model_cls.__table__.c[col_name].type
            assert isinstance(col_type, DateTime), f"{model_cls.__name__}.{col_name} must be DateTime"
            assert col_type.timezone is True, f"{model_cls.__name__}.{col_name} must have timezone=True"


# ---------------------------------------------------------------------------
# 2. Community requests CORP-10004 -> Self-approval 403 -> Corp Admin approves
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_community_request_blocks_self_approval_and_transfers_on_corp_approval():
    comm_ctx = _ctx(COMM_ADMIN_ID, STANDALONE_ORG_ID, "facility_admin", pin_plain="2468")
    corp_ctx = _ctx(CORP_ADMIN_ID, CORP_ID, "corp_admin", pin_plain="1357", facility_id=None)

    fac = SimpleNamespace(
        id=FAC_ID,
        org_id=STANDALONE_ORG_ID,
        name="Willowbrook Community",
        fac_code="FAC-10001",
        is_active=True,
        updated_at=None,
    )
    standalone_org = SimpleNamespace(
        id=STANDALONE_ORG_ID,
        name="Willowbrook Community",
        org_type="senior_living",
        is_corporation=False,
        corp_code=None,
        is_active=True,
        updated_at=None,
    )
    target_corp = SimpleNamespace(
        id=CORP_ID,
        name="Riverstone Residential Group",
        org_type="senior_living",
        is_corporation=True,
        corp_code="CORP-10004",
        account_number="SYM-10004",
        is_active=True,
    )

    # Step 1: Community Admin initiates blind CORP-10004 request
    db_req = FakeSession(
        execute_results=[
            [fac],  # select Facility
            [standalone_org],  # select source Organization
            [target_corp],  # select target Corporation by corp_code
            [],  # INSERT corp_affiliation_requests
            [18],  # resident_count
            [42],  # active_order_count
            [9],  # facility_staff_count
        ]
    )
    created = await create_community_affiliation_request(
        payload=CommunityAffiliationRequestCreate(
            corp_code="CORP-10004",
            request_note="Ready to join Riverstone",
            shift_pin="2468",
        ),
        db=db_req,
        ctx=comm_ctx,
    )
    assert created.direction == "community_request"
    assert created.status == "pending"
    assert created.target_corp_code == "CORP-10004"
    assert created.resident_count == 18
    assert created.active_order_count == 42
    assert created.facility_staff_count == 9
    assert db_req.committed is True

    # Step 2: Initiating side attempting to self-approve -> HTTP 403
    future_exp = datetime.now(timezone.utc) + timedelta(days=6)
    req_row = (REQ_ID, FAC_ID, STANDALONE_ORG_ID, CORP_ID, "community_request", "pending", COMM_ADMIN_ID, "Ready", future_exp)
    db_self = FakeSession(execute_results=[[req_row]])
    with pytest.raises(HTTPException) as exc_self:
        await approve_affiliation_request(
            request_id=REQ_ID,
            payload=AffiliationApproveRequest(shift_pin="2468"),
            db=db_self,
            ctx=comm_ctx,
        )
    assert exc_self.value.status_code == 403

    # Step 3: Corporate Admin approves with valid Shift PIN -> atomic transfer + AI handoff + dual-party audit
    db_approve = FakeSession(
        execute_results=[
            [req_row],  # _fetch_affiliation_row
            [fac],  # execute_facility_corp_transfer: select Facility
            [target_corp],  # select target Organization
            [standalone_org],  # select old Organization
            [("core_census", "residents")],  # information_schema
            FakeResult([], rowcount=18),  # UPDATE core_census.residents
            FakeResult([], rowcount=9),  # UPDATE core_auth.users
            FakeResult([], rowcount=1),  # DELETE core_settings.org_ai_settings (AI handoff)
            [0],  # remaining active facilities in old standalone org
            FakeResult([], rowcount=0),  # merge platform_staff_scopes
            FakeResult([], rowcount=0),  # auto-cancel stale pending requests
            FakeResult([], rowcount=1),  # UPDATE corp_affiliation_requests SET status='approved'
        ]
    )
    transfer = await approve_affiliation_request(
        request_id=REQ_ID,
        payload=AffiliationApproveRequest(shift_pin="1357", review_note="Approved by Corp"),
        db=db_approve,
        ctx=corp_ctx,
    )
    assert fac.org_id == CORP_ID
    assert transfer.org_id == CORP_ID
    assert transfer.old_org_deactivated is True
    assert standalone_org.is_active is False
    assert db_approve.committed is True

    executed_sqls = [s for s, _ in db_approve.executed]
    assert any("DELETE FROM core_settings.org_ai_settings" in s for s in executed_sqls)
    ledger_events = [e.event_type for e in db_approve.added if isinstance(e, LedgerEntry)]
    assert "facility_assigned_to_corp" in ledger_events
    assert "corp_affiliation_approved" in ledger_events


# ---------------------------------------------------------------------------
# 3. Corporate Admin invites FAC-10001 -> Community Admin declines (zero data moved)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_corp_invite_and_community_decline_leaves_facility_untouched():
    corp_ctx = _ctx(CORP_ADMIN_ID, CORP_ID, "corp_admin", pin_plain="1357", facility_id=None)
    comm_ctx = _ctx(COMM_ADMIN_ID, STANDALONE_ORG_ID, "facility_admin", pin_plain="2468")

    fac = SimpleNamespace(id=FAC_ID, org_id=STANDALONE_ORG_ID, name="Willowbrook Community", fac_code="FAC-10001", is_active=True)
    standalone_org = SimpleNamespace(id=STANDALONE_ORG_ID, name="Willowbrook Community", org_type="senior_living", is_corporation=False, is_active=True)
    target_corp = SimpleNamespace(id=CORP_ID, name="Riverstone Residential Group", org_type="senior_living", is_corporation=True, corp_code="CORP-10004", is_active=True)

    db_inv = FakeSession(
        execute_results=[
            [target_corp],  # caller corp
            [fac],  # blind fac_code lookup
            [standalone_org],  # verify standalone
            [],  # INSERT
            [10],
            [20],
            [5],
        ]
    )
    invite = await create_corp_affiliation_invite(
        payload=CorpAffiliationInviteCreate(fac_code="FAC-10001", request_note="Join us", shift_pin="1357"),
        db=db_inv,
        ctx=corp_ctx,
    )
    assert invite.direction == "corp_invite"
    assert invite.fac_code == "FAC-10001"

    # Community Admin declines -> status='declined', fac.org_id unchanged
    future_exp = datetime.now(timezone.utc) + timedelta(days=5)
    inv_row = (REQ_ID, FAC_ID, STANDALONE_ORG_ID, CORP_ID, "corp_invite", "pending", CORP_ADMIN_ID, "Join us", future_exp)
    db_dec = FakeSession(execute_results=[[inv_row], FakeResult([], rowcount=1)])
    dec = await decline_affiliation_request(
        request_id=REQ_ID,
        payload=AffiliationDeclineRequest(review_note="Remaining independent"),
        db=db_dec,
        ctx=comm_ctx,
    )
    assert dec["status"] == "declined"
    assert fac.org_id == STANDALONE_ORG_ID
    assert db_dec.committed is True


# ---------------------------------------------------------------------------
# 4. Expired request -> HTTP 409 & Invalid Shift PIN -> HTTP 403
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_expired_request_returns_409_and_invalid_pin_returns_403():
    corp_ctx = _ctx(CORP_ADMIN_ID, CORP_ID, "corp_admin", pin_plain="1357", facility_id=None)

    # Invalid Shift PIN -> HTTP 403
    future_exp = datetime.now(timezone.utc) + timedelta(days=3)
    valid_row = (REQ_ID, FAC_ID, STANDALONE_ORG_ID, CORP_ID, "community_request", "pending", COMM_ADMIN_ID, None, future_exp)
    with pytest.raises(HTTPException) as exc_pin:
        await approve_affiliation_request(
            request_id=REQ_ID,
            payload=AffiliationApproveRequest(shift_pin="9999"),
            db=FakeSession(execute_results=[[valid_row]]),
            ctx=corp_ctx,
        )
    assert exc_pin.value.status_code == 403

    # Expired request -> HTTP 409
    past_exp = datetime.now(timezone.utc) - timedelta(hours=2)
    expired_row = (REQ_ID, FAC_ID, STANDALONE_ORG_ID, CORP_ID, "community_request", "pending", COMM_ADMIN_ID, None, past_exp)
    with pytest.raises(HTTPException) as exc_exp:
        await approve_affiliation_request(
            request_id=REQ_ID,
            payload=AffiliationApproveRequest(shift_pin="1357"),
            db=FakeSession(execute_results=[[expired_row], FakeResult([], rowcount=1)]),
            ctx=corp_ctx,
        )
    assert exc_exp.value.status_code == 409
    assert "expired" in str(exc_exp.value.detail).lower()


# ---------------------------------------------------------------------------
# 5. Initiator Withdraws Pending Request & Manual Transfer Auto-Supersedes
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_initiator_withdraws_pending_request_and_manual_transfer_supersedes():
    comm_ctx = _ctx(COMM_ADMIN_ID, STANDALONE_ORG_ID, "facility_admin", facility_id=FAC_ID)
    future_exp = datetime.now(timezone.utc) + timedelta(days=5)
    pending_row = (REQ_ID, FAC_ID, STANDALONE_ORG_ID, CORP_ID, "community_request", "pending", COMM_ADMIN_ID, "Join", future_exp)

    db_cancel = FakeSession(execute_results=[[pending_row], FakeResult([], rowcount=1)])
    res = await cancel_affiliation_request(request_id=REQ_ID, db=db_cancel, ctx=comm_ctx)
    assert res["status"] == "cancelled"
    assert db_cancel.committed is True
    assert any(
        isinstance(e, LedgerEntry) and e.event_type == "corp_affiliation_withdrawn"
        for e in db_cancel.added
    )

    # Unrelated org cannot withdraw
    other_ctx = _ctx(CORP_ADMIN_ID, CORP_ID, "corp_admin", facility_id=None)
    with pytest.raises(HTTPException) as exc:
        await cancel_affiliation_request(
            request_id=REQ_ID,
            db=FakeSession(execute_results=[[pending_row]]),
            ctx=other_ctx,
        )
    assert exc.value.status_code == 403

    # Manual assign/transfer auto-supersedes open pending affiliation requests
    fac = SimpleNamespace(id=FAC_ID, org_id=STANDALONE_ORG_ID, name="Willowbrook", fac_code="FAC-10001", is_active=True, updated_at=None)
    target_corp = SimpleNamespace(id=CORP_ID, name="Riverstone", org_type="senior_living", is_corporation=True, is_active=True, corp_code="CORP-10003")
    old_org = SimpleNamespace(id=STANDALONE_ORG_ID, name="Willowbrook", org_type="senior_living", is_corporation=False, is_active=True, updated_at=None)
    plat_ctx = _ctx(uuid4(), UUID("00000000-0000-0000-0000-000000000001"), "platform_super_admin", facility_id=None)
    plat_ctx.user.is_platform_staff = True
    plat_ctx.user.platform_role = "platform_super_admin"

    db_sup = FakeSession(
        execute_results=[
            [fac],
            [target_corp],
            [old_org],
            [],  # information_schema
            *([FakeResult([], rowcount=0)] * len(_FALLBACK_FACILITY_ORG_TABLES)),  # fallback tables
            FakeResult([], rowcount=0),  # users update
            FakeResult([], rowcount=0),  # delete org_ai_settings override
            [0],  # remaining facilities count
            FakeResult([], rowcount=0),  # platform_staff_scopes merge
            FakeResult([], rowcount=1),  # supersede 1 pending affiliation request
        ]
    )
    await execute_facility_corp_transfer(
        db=db_sup,
        facility_id=FAC_ID,
        target_corp_id=CORP_ID,
        ctx=plat_ctx,
        reason_note="Manual platform transfer",
        commit=True,
    )
    assert any(
        isinstance(e, LedgerEntry) and e.event_type == "corp_affiliation_superseded"
        for e in db_sup.added
    )


# ---------------------------------------------------------------------------
# 6. Transfer CORP A -> CORP B & Detach CORP -> Standalone Independent
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_transfer_between_corps_and_detach_to_standalone():
    corp_b_id = UUID("dddddddd-dddd-dddd-dddd-dddddddddddd")
    fac = SimpleNamespace(id=FAC_ID, org_id=CORP_ID, name="Cedar Pines", fac_code="FAC-10009", is_active=True, updated_at=None)
    corp_a = SimpleNamespace(id=CORP_ID, name="Corp Alpha", org_type="senior_living", is_corporation=True, is_active=True, corp_code="CORP-10001", updated_at=None)
    corp_b = SimpleNamespace(id=corp_b_id, name="Corp Beta", org_type="senior_living", is_corporation=True, is_active=True, corp_code="CORP-10002", updated_at=None)

    plat_ctx = _ctx(uuid4(), UUID("00000000-0000-0000-0000-000000000001"), "platform_super_admin", facility_id=None)
    plat_ctx.user.is_platform_staff = True
    plat_ctx.user.platform_role = "platform_super_admin"

    # Transfer CORP A -> CORP B
    db_xfer = FakeSession(
        execute_results=[
            [fac],
            [corp_b],
            [corp_a],
            [],  # information_schema
            *([FakeResult([], rowcount=0)] * len(_FALLBACK_FACILITY_ORG_TABLES)),  # fallback tables
            FakeResult([], rowcount=2),  # users update
            FakeResult([], rowcount=1),  # clear AI override
            FakeResult([], rowcount=0),  # pending affiliations supersede
        ]
    )
    xfer_res = await execute_facility_corp_transfer(
        db=db_xfer,
        facility_id=FAC_ID,
        target_corp_id=corp_b_id,
        ctx=plat_ctx,
        reason_note="Acquisition",
        commit=True,
    )
    assert xfer_res.from_org_id == CORP_ID
    assert xfer_res.org_id == corp_b_id
    assert xfer_res.corp_code == "CORP-10002"
    assert fac.org_id == corp_b_id

    # Detach CORP B -> Standalone Independent Community (is_corporation = False)
    db_detach = FakeSession(
        execute_results=[
            [fac],
            [corp_b],
            [],  # information_schema
            *([FakeResult([], rowcount=0)] * len(_FALLBACK_FACILITY_ORG_TABLES)),  # fallback tables
            FakeResult([], rowcount=2),  # users update
            FakeResult([], rowcount=0),  # delete AI override
            FakeResult([], rowcount=0),  # copy platform_staff_scopes
            FakeResult([], rowcount=0),  # supersede pending affiliations
        ]
    )
    detach_res = await detach_facility_to_standalone(
        facility_id=FAC_ID,
        payload=DetachFacilityRequest(reason_note="Spun off independent"),
        db=db_detach,
        ctx=plat_ctx,
    )
    assert detach_res.is_corporation is False
    assert detach_res.from_org_id == corp_b_id
    assert detach_res.new_org_id != corp_b_id
    assert fac.org_id == detach_res.new_org_id
    assert db_detach.committed is True
    assert any(
        isinstance(e, Organization) and e.is_corporation is False and e.corp_code is None
        for e in db_detach.added
    )
    assert any(
        isinstance(e, LedgerEntry) and e.event_type == "facility_detached_to_standalone"
        for e in db_detach.added
    )
