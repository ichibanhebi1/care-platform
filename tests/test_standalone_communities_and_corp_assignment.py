# tests/test_standalone_communities_and_corp_assignment.py
# Priority 1C: Standalone ("Mom & Pop") Communities, Bare Corporation Creation,
# Dynamic CORP ID Assignment, and Active-Only Platform Staff Default.

from datetime import datetime, timezone
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException

from backend.app.api.v1.hierarchy import (
    AssignFacilityCorpRequest,
    assign_facility_to_corp,
)
from backend.app.api.v1.platform import (
    create_platform_organization,
    create_standalone_community,
    list_platform_communities,
    list_platform_organizations,
    list_platform_staff,
)
from backend.app.models.core_audit import LedgerEntry
from backend.app.models.core_org import Facility, Organization
from backend.app.schemas.platform import (
    PlatformOrganizationCreate,
    StandaloneCommunityCreate,
)

ROOT_ORG_ID = UUID("00000000-0000-0000-0000-000000000001")
PETER_ID = UUID("77777777-7777-7777-7777-777777777777")
CORP_RIVERSTONE_ID = UUID("eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee")
STANDALONE_ORG_ID = UUID("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")
STANDALONE_FAC_ID = UUID("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")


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
            if isinstance(nxt, FakeResult):
                return nxt
            return FakeResult(nxt)
        return FakeResult([])

    def add(self, obj):
        self.added.append(obj)

    async def flush(self):
        pass

    async def commit(self):
        self.committed = True

    async def refresh(self, obj):
        pass


def _peter_ctx():
    peter = SimpleNamespace(
        id=PETER_ID,
        org_id=ROOT_ORG_ID,
        email="peter@symphony.io",
        full_name="Peter Admin",
        is_active=True,
        is_platform_staff=True,
        platform_role="platform_super_admin",
    )
    return SimpleNamespace(
        user_id=PETER_ID,
        org_id=ROOT_ORG_ID,
        facility_id=None,
        role="platform_super_admin",
        session_id=uuid4(),
        source_channel="web",
        user=peter,
    )


# ---------------------------------------------------------------------------
# 1. Create a bare Corporation (CORP ID) with 0 properties
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_create_bare_corporation_with_zero_properties():
    ctx = _peter_ctx()
    db = FakeSession(execute_results=[["CORP-10004"]])

    payload = PlatformOrganizationCreate(
        name="Summit Senior Living Group",
        legal_name="Summit Senior Living Group, LLC",
        org_type="senior_living",
    )
    created = await create_platform_organization(org_data=payload, db=db, ctx=ctx)

    assert created.name == "Summit Senior Living Group"
    assert created.corp_code == "CORP-10004"
    assert created.is_corporation is True
    assert created.facility_count == 0
    assert db.committed is True

    # Confirm an Organization was added with is_corporation=True and NO Facility was created
    added_orgs = [o for o in db.added if isinstance(o, Organization)]
    added_facs = [f for f in db.added if isinstance(f, Facility)]
    assert len(added_orgs) == 1
    assert added_orgs[0].is_corporation is True
    assert len(added_facs) == 0


# ---------------------------------------------------------------------------
# 2. Create standalone Community (FAC ID) without CORP ID & verify excluded
#    from GET /api/v1/platform/organizations
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_create_standalone_community_and_exclude_from_corporations_list():
    ctx = _peter_ctx()
    db = FakeSession(execute_results=[["FAC-10005"]])

    payload = StandaloneCommunityCreate(
        name="Cedar Creek Assisted Living",
        property_type="assisted_living",
        city="Boise",
        state="ID",
    )
    created = await create_standalone_community(payload=payload, db=db, ctx=ctx)

    assert created.name == "Cedar Creek Assisted Living"
    assert created.fac_code == "FAC-10005"
    assert created.corp_code is None
    assert created.is_corporation is False
    assert created.org_id is not None
    assert db.committed is True

    # Backing tenant wrapper org must have is_corporation=False and corp_code=None
    added_orgs = [o for o in db.added if isinstance(o, Organization)]
    added_facs = [f for f in db.added if isinstance(f, Facility)]
    assert len(added_orgs) == 1
    assert added_orgs[0].is_corporation is False
    assert added_orgs[0].corp_code is None
    assert len(added_facs) == 1
    assert added_facs[0].org_id == added_orgs[0].id

    # Now verify GET /api/v1/platform/organizations excludes standalone wrappers
    now = datetime.now(timezone.utc)
    corp_org = SimpleNamespace(
        id=CORP_RIVERSTONE_ID,
        name="Riverstone Residential Group",
        legal_name="Riverstone Residential Group, LLC",
        org_type="property_management",
        is_corporation=True,
        account_number="SYM-10003",
        corp_code="CORP-10003",
        sox_access_gate_enabled=False,
        sox_max_grant_days=180,
        is_active=True,
        created_at=now,
    )
    standalone_wrapper = SimpleNamespace(
        id=added_orgs[0].id,
        name="Cedar Creek Assisted Living",
        legal_name="Cedar Creek Assisted Living",
        org_type="senior_living",
        is_corporation=False,
        account_number="SYM-10005",
        corp_code=None,
        sox_access_gate_enabled=False,
        sox_max_grant_days=180,
        is_active=True,
        created_at=now,
    )
    list_db = FakeSession(
        execute_results=[
            [corp_org, standalone_wrapper],
            [(CORP_RIVERSTONE_ID, 0)],
        ]
    )
    corps = await list_platform_organizations(db=list_db, ctx=ctx)
    assert len(corps) == 1
    assert corps[0].id == CORP_RIVERSTONE_ID
    assert corps[0].corp_code == "CORP-10003"
    assert all(c.is_corporation is True for c in corps)

    # And GET /api/v1/platform/communities returns the standalone community
    comm_db = FakeSession(
        execute_results=[
            [
                (
                    created.facility_id,
                    "FAC-10005",
                    "Cedar Creek Assisted Living",
                    "assisted_living",
                    True,
                    added_orgs[0].id,
                    "Cedar Creek Assisted Living",
                    "senior_living",
                    None,
                    False,
                    None,
                    "Boise",
                    "ID",
                    None,
                    "America/Denver",
                    False,
                    True,
                    now,
                )
            ]
        ]
    )
    comms = await list_platform_communities(scope="standalone", db=comm_db, ctx=ctx)
    assert len(comms) == 1
    assert comms[0].fac_code == "FAC-10005"
    assert comms[0].corp_code is None
    assert comms[0].is_corporation is False


# ---------------------------------------------------------------------------
# 3. Assign standalone Community (FAC ID) to a CORP ID via
#    POST /api/v1/facilities/{id}/assign-corp
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_assign_standalone_community_to_corp_reparents_and_audits():
    ctx = _peter_ctx()
    now = datetime.now(timezone.utc)

    fac = SimpleNamespace(
        id=STANDALONE_FAC_ID,
        org_id=STANDALONE_ORG_ID,
        name="Riverstone Flats LLC",
        fac_code="FAC-10002",
        is_active=True,
        updated_at=now,
    )
    target_corp = SimpleNamespace(
        id=CORP_RIVERSTONE_ID,
        name="Riverstone Residential Group",
        org_type="property_management",
        is_corporation=True,
        corp_code="CORP-10003",
        account_number="SYM-10003",
        is_active=True,
    )
    old_standalone_org = SimpleNamespace(
        id=STANDALONE_ORG_ID,
        name="Riverstone Flats LLC",
        org_type="property_management",
        is_corporation=False,
        corp_code=None,
        is_active=True,
        updated_at=now,
    )

    db = FakeSession(
        execute_results=[
            [fac],  # select Facility
            [target_corp],  # select target Organization
            [old_standalone_org],  # select old Organization
            [("core_census", "residents"), ("core_census", "resident_pharmacy_links")],  # information_schema
            FakeResult([], rowcount=12),  # UPDATE core_census.residents
            FakeResult([], rowcount=3),  # UPDATE core_census.resident_pharmacy_links
            FakeResult([], rowcount=4),  # UPDATE core_auth.users
            FakeResult([], rowcount=0),  # DELETE core_settings.org_ai_settings (AI handoff)
            [0],  # remaining active facilities in old standalone org
            FakeResult([], rowcount=1),  # merge platform_staff_scopes
            FakeResult([], rowcount=0),  # auto-cancel stale pending affiliation requests
        ]
    )

    resp = await assign_facility_to_corp(
        facility_id=STANDALONE_FAC_ID,
        payload=AssignFacilityCorpRequest(corp_id=CORP_RIVERSTONE_ID),
        db=db,
        ctx=ctx,
    )

    # 1. Facility org_id updated
    assert fac.org_id == CORP_RIVERSTONE_ID
    assert resp.org_id == CORP_RIVERSTONE_ID
    assert resp.from_org_id == STANDALONE_ORG_ID
    assert resp.corp_code == "CORP-10003"
    assert resp.fac_code == "FAC-10002"

    # 2. Facility-scoped records re-parented (and core_audit.ledger NEVER updated)
    assert resp.reparented_tables["core_census.residents"] == 12
    assert resp.reparented_tables["core_census.resident_pharmacy_links"] == 3
    assert resp.reparented_tables["core_auth.users"] == 4
    executed_sqls = [sql for sql, _ in db.executed]
    assert not any("UPDATE core_audit" in s for s in executed_sqls)

    # 3. Immutable core_audit.ledger gets facility_assigned_to_corp & facility_ai_adopted_corp_defaults entries
    ledger_entries = [e for e in db.added if isinstance(e, LedgerEntry)]
    event_types = [e.event_type for e in ledger_entries]
    assert "facility_assigned_to_corp" in event_types
    assert "facility_ai_adopted_corp_defaults" in event_types
    assigned_entry = next(e for e in ledger_entries if e.event_type == "facility_assigned_to_corp")
    assert assigned_entry.new_values["from_org_id"] == str(STANDALONE_ORG_ID)
    assert assigned_entry.new_values["to_org_id"] == str(CORP_RIVERSTONE_ID)
    assert assigned_entry.new_values["to_corp_code"] == "CORP-10003"

    # 4. Vacated standalone wrapper org is deactivated
    assert old_standalone_org.is_active is False
    assert resp.old_org_deactivated is True
    assert db.committed is True


@pytest.mark.asyncio
async def test_assign_facility_rejects_non_corporation_target():
    ctx = _peter_ctx()
    fac = SimpleNamespace(
        id=STANDALONE_FAC_ID,
        org_id=STANDALONE_ORG_ID,
        name="Willowbrook Community",
        fac_code="FAC-10001",
        is_active=True,
    )
    non_corp_target = SimpleNamespace(
        id=uuid4(),
        name="Another Standalone",
        org_type="senior_living",
        is_corporation=False,
        corp_code=None,
        is_active=True,
    )
    db = FakeSession(execute_results=[[fac], [non_corp_target]])

    with pytest.raises(HTTPException) as exc:
        await assign_facility_to_corp(
            facility_id=STANDALONE_FAC_ID,
            payload=AssignFacilityCorpRequest(corp_id=non_corp_target.id),
            db=db,
            ctx=ctx,
        )
    assert exc.value.status_code == 400


# ---------------------------------------------------------------------------
# 4. GET /api/v1/platform/staff returns only active platform staff by default
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_list_platform_staff_filters_inactive_by_default():
    ctx = _peter_ctx()
    peter = SimpleNamespace(
        id=PETER_ID,
        org_id=ROOT_ORG_ID,
        email="peter@symphony.io",
        full_name="Peter Admin",
        is_active=True,
        is_platform_staff=True,
        platform_role="platform_super_admin",
    )
    inactive_support = SimpleNamespace(
        id=uuid4(),
        org_id=ROOT_ORG_ID,
        email="support009968@symphony.io",
        full_name="Support Staff",
        is_active=False,
        is_platform_staff=True,
        platform_role="platform_support",
    )

    # Default (include_inactive=False) -> only Peter Admin
    db_default = FakeSession(execute_results=[[peter, inactive_support], []])
    active_only = await list_platform_staff(db=db_default, ctx=ctx)
    assert [u.email for u in active_only] == ["peter@symphony.io"]

    # Explicit include_inactive=True -> returns both
    db_all = FakeSession(execute_results=[[peter, inactive_support], [], []])
    all_staff = await list_platform_staff(include_inactive=True, db=db_all, ctx=ctx)
    assert len(all_staff) == 2
    assert {u.email for u in all_staff} == {"peter@symphony.io", "support009968@symphony.io"}


# ---------------------------------------------------------------------------
# 5. Standalone Community Guardrail: Block child property creation (HTTP 403)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_standalone_community_cannot_create_child_facility():
    from backend.app.api.v1.hierarchy import OrgFacilityCreate, create_org_facility

    ctx = _peter_ctx()
    standalone_org = SimpleNamespace(
        id=STANDALONE_ORG_ID,
        name="Willowbrook Community",
        org_type="senior_living",
        is_corporation=False,
        corp_code=None,
        is_active=True,
    )
    db = FakeSession(execute_results=[[standalone_org]])

    with pytest.raises(HTTPException) as exc:
        await create_org_facility(
            org_id=STANDALONE_ORG_ID,
            payload=OrgFacilityCreate(name="Illegal Child Wing"),
            db=db,
            ctx=ctx,
        )
    assert exc.value.status_code == 403
    assert "Standalone communities cannot spawn child properties" in str(exc.value.detail)
