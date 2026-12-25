# tests/test_multitenant_hierarchy_and_pharmacy_scope.py
# Enterprise Multi-Tenant Hierarchy (CORP ID -> FAC ID), Strict Per-Property Staff Isolation,
# & FAC ID + Resident-Scoped Many-to-Many Pharmacy Access pytest coverage.

from datetime import date, datetime, timezone
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException

from backend.app.api.v1.hierarchy import (
    OrgFacilityCreate,
    assert_pharmacy_resident_access,
    auto_link_resident_pharmacy,
    create_org_facility,
    list_pharmacy_linked_facilities,
)
from backend.app.api.v1.platform import (
    list_platform_staff,
    list_users_with_geo,
)
from backend.app.api.v1.residents import get_resident, list_residents

ROOT_ORG_ID = UUID("00000000-0000-0000-0000-000000000001")
CORP_ID = UUID("11111111-1111-1111-1111-111111111111")
FAC_1_ID = UUID("22222222-2222-2222-2222-222222222201")
FAC_2_ID = UUID("22222222-2222-2222-2222-222222222202")
PHARM_A_ID = UUID("33333333-3333-3333-3333-333333333301")
PHARM_B_ID = UUID("33333333-3333-3333-3333-333333333302")
PHARM_C_ID = UUID("33333333-3333-3333-3333-333333333303")
RES_X_ID = UUID("44444444-4444-4444-4444-444444444401")
RES_Y_ID = UUID("44444444-4444-4444-4444-444444444402")
RES_Z_ID = UUID("44444444-4444-4444-4444-444444444403")
PETER_ID = UUID("10000000-0000-0000-0000-000000000001")
CORP_ADMIN_ID = UUID("10000000-0000-0000-0000-000000000010")
COMM_ADMIN_ID = UUID("10000000-0000-0000-0000-000000000020")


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
        return self.rows[0] if self.rows else None

    def scalar_one_or_none(self):
        return self.rows[0] if self.rows else None


class FakeSession:
    def __init__(self, execute_rows=None):
        self.queue = list(execute_rows or [])
        self.added = []
        self.executed = []
        self.committed = False

    async def execute(self, stmt, params=None):
        sql = str(stmt)
        self.executed.append((sql, params))
        if "SET LOCAL" in sql or "set_config" in sql:
            return FakeResult([])
        if self.queue:
            return FakeResult(self.queue.pop(0))
        return FakeResult([])

    def add(self, obj):
        self.added.append(obj)

    async def flush(self):
        pass

    async def commit(self):
        self.committed = True

    async def refresh(self, obj):
        pass


def _make_user(uid, org_id, email, full_name, is_platform=False, platform_role=None):
    return SimpleNamespace(
        id=uid,
        org_id=org_id,
        email=email,
        full_name=full_name,
        is_active=True,
        is_platform_staff=is_platform,
        platform_role=platform_role,
        geo_restriction_enabled=False,
        geo_enforcement_mode="enforce",
        geo_allowed_countries=["US"],
        geo_allowed_states=[],
        geo_allowed_cidrs=[],
        geo_allow_private_lan=True,
        password_expires_at=None,
        force_password_change=False,
    )


def _make_resident(rid, fac_id, mrn, first_name, last_name):
    return SimpleNamespace(
        id=rid,
        org_id=CORP_ID,
        facility_id=fac_id,
        mrn=mrn,
        first_name=first_name,
        last_name=last_name,
        preferred_name=None,
        date_of_birth=date(1945, 5, 1),
        sex="F",
        primary_language="en",
        unit_id=None,
        room_bed_id=None,
        is_active=True,
        admission_date=date(2026, 1, 10),
    )


# ---------------------------------------------------------------------------
# 1. GET /api/v1/platform/staff (HTTP 500 fix) & Strict Per-Property Staff Isolation
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_list_platform_staff_succeeds_without_sqlalchemy_bind_param_500():
    peter = _make_user(PETER_ID, ROOT_ORG_ID, "peter@symphony.io", "Peter Admin", True, "platform_super_admin")
    ctx = SimpleNamespace(
        user_id=PETER_ID,
        org_id=ROOT_ORG_ID,
        facility_id=None,
        role="platform_super_admin",
        session_id=uuid4(),
        source_channel="web",
        user=peter,
    )
    db = FakeSession(execute_rows=[[peter], [(CORP_ID,)]])
    staff = await list_platform_staff(db=db, ctx=ctx)

    assert len(staff) == 1
    assert staff[0].email == "peter@symphony.io"
    assert staff[0].is_platform_staff is True
    assert staff[0].scopes == [CORP_ID]


@pytest.mark.asyncio
async def test_customer_facility_staff_excludes_other_facilities_and_platform_staff():
    peter = _make_user(PETER_ID, CORP_ID, "peter@symphony.io", "Peter Admin", True, "platform_super_admin")
    rn_fac1 = _make_user(uuid4(), CORP_ID, "rn1@willowbrook.test", "Nurse Fac One", False, None)
    rn_fac2 = _make_user(uuid4(), CORP_ID, "rn2@willowbrook.test", "Nurse Fac Two", False, None)

    ctx = SimpleNamespace(
        user_id=COMM_ADMIN_ID,
        org_id=CORP_ID,
        facility_id=FAC_1_ID,
        role="facility_admin",
        session_id=uuid4(),
        source_channel="web",
        user=SimpleNamespace(id=COMM_ADMIN_ID, is_platform_staff=False, platform_role=None),
    )

    # Even if raw query returned all 3 users, facility_admin in FAC_1 must see ONLY rn_fac1
    db = FakeSession(
        execute_rows=[
            ["senior_living"],  # target_org_type
            [peter, rn_fac1, rn_fac2],  # raw users
            [(FAC_1_ID,)],  # rn_fac1 facility assignments
            [(FAC_2_ID,)],  # rn_fac2 facility assignments
        ]
    )
    users = await list_users_with_geo(
        CORP_ID, facility_id=FAC_2_ID, include_org_wide=True, db=db, ctx=ctx
    )
    assert len(users) == 1
    assert users[0].email == "rn1@willowbrook.test"
    assert all(not u.is_platform_staff for u in users)


@pytest.mark.asyncio
async def test_org_wide_staff_search_excludes_unassigned_until_checkbox_on():
    """Facility-scoped staff view strictly shows active roles at that facility;
    unassigned/corporate users appear only when include_org_wide is ON."""
    orphan = _make_user(uuid4(), CORP_ID, "tony@starkindustries.com", "Tony Stark", False, None)
    rn_fac1 = _make_user(uuid4(), CORP_ID, "rn1@willowbrook.test", "Nurse Fac One", False, None)
    rn_fac2 = _make_user(uuid4(), CORP_ID, "rn2@willowbrook.test", "Nurse Fac Two", False, None)

    ctx = SimpleNamespace(
        user_id=CORP_ADMIN_ID,
        org_id=CORP_ID,
        facility_id=FAC_1_ID,
        role="org_admin",
        session_id=uuid4(),
        source_channel="web",
        user=SimpleNamespace(id=CORP_ADMIN_ID, is_platform_staff=False, platform_role=None),
    )
    db_strict = FakeSession(
        execute_rows=[
            ["senior_living"],
            [orphan, rn_fac1, rn_fac2],
            [],                # orphan has no UserFacilityRole rows
            [(FAC_1_ID,)],     # rn_fac1
            [(FAC_2_ID,)],     # rn_fac2
        ]
    )
    strict_users = await list_users_with_geo(
        CORP_ID, facility_id=FAC_1_ID, include_org_wide=False, db=db_strict, ctx=ctx
    )
    assert {u.email for u in strict_users} == {"rn1@willowbrook.test"}

    db_wide = FakeSession(
        execute_rows=[
            ["senior_living"],
            [orphan, rn_fac1, rn_fac2],
            [],
            [(FAC_1_ID,)],
            [(FAC_2_ID,)],
        ]
    )
    wide_users = await list_users_with_geo(
        CORP_ID, facility_id=FAC_1_ID, include_org_wide=True, db=db_wide, ctx=ctx
    )
    assert {u.email for u in wide_users} == {
        "tony@starkindustries.com",
        "rn1@willowbrook.test",
        "rn2@willowbrook.test",
    }


# ---------------------------------------------------------------------------
# 2. Multi-Property Creation: Symphony Staff & Corp Admin Allowed; Community Admin 403
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_corp_admin_and_platform_staff_can_add_multiple_facilities_while_community_admin_gets_403():
    corp_org = SimpleNamespace(id=CORP_ID, name="Welltower Senior Living", org_type="senior_living")

    # A. Symphony Platform Staff can create FAC-10001
    platform_ctx = SimpleNamespace(
        user_id=PETER_ID,
        org_id=ROOT_ORG_ID,
        facility_id=None,
        role="platform_super_admin",
        session_id=uuid4(),
        source_channel="web",
        user=SimpleNamespace(id=PETER_ID, is_platform_staff=True, platform_role="platform_super_admin"),
    )
    db_p = FakeSession(execute_rows=[[corp_org], ["FAC-10001"]])
    fac1 = await create_org_facility(
        CORP_ID,
        OrgFacilityCreate(name="Welltower Boise West", property_type="assisted_living", clinical_enabled=True),
        db=db_p,
        ctx=platform_ctx,
    )
    assert fac1.org_id == CORP_ID
    assert fac1.fac_code == "FAC-10001"
    assert db_p.committed is True

    # B. Corporate Admin can create a 2nd FAC-10002 under their own CORP ID
    corp_ctx = SimpleNamespace(
        user_id=CORP_ADMIN_ID,
        org_id=CORP_ID,
        facility_id=FAC_1_ID,
        role="org_admin",
        session_id=uuid4(),
        source_channel="web",
        user=SimpleNamespace(id=CORP_ADMIN_ID, is_platform_staff=False, platform_role=None),
    )
    db_c = FakeSession(execute_rows=[[corp_org], ["FAC-10002"]])
    fac2 = await create_org_facility(
        CORP_ID,
        OrgFacilityCreate(name="Welltower Meridian East", property_type="memory_care", clinical_enabled=True),
        db=db_c,
        ctx=corp_ctx,
    )
    assert fac2.org_id == CORP_ID
    assert fac2.fac_code == "FAC-10002"

    # C. Community Admin (facility_admin) is strictly blocked with HTTP 403
    comm_ctx = SimpleNamespace(
        user_id=COMM_ADMIN_ID,
        org_id=CORP_ID,
        facility_id=FAC_1_ID,
        role="facility_admin",
        session_id=uuid4(),
        source_channel="web",
        user=SimpleNamespace(id=COMM_ADMIN_ID, is_platform_staff=False, platform_role=None),
    )
    with pytest.raises(HTTPException) as exc_info:
        await create_org_facility(
            CORP_ID,
            OrgFacilityCreate(name="Unauthorized Facility", property_type="assisted_living", clinical_enabled=True),
            db=FakeSession(),
            ctx=comm_ctx,
        )
    assert exc_info.value.status_code == 403


# ---------------------------------------------------------------------------
# 3. Pharmacy FAC ID Binding & Many-to-Many Resident-Level Visibility
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_pharmacy_fac_scoping_and_many_to_many_resident_isolation():
    fac1_obj = SimpleNamespace(
        id=FAC_1_ID, org_id=CORP_ID, name="Boise West", fac_code="FAC-10001",
        enable_controlled_inventory_count=True, enable_ekits=False,
        property_type="assisted_living", clinical_enabled=True, is_active=True,
        address_line1=None, city="Boise", state="ID", zip_code=None, phone=None, email=None,
        timezone="America/Denver", created_at=datetime.now(timezone.utc),
    )
    fac2_obj = SimpleNamespace(
        id=FAC_2_ID, org_id=CORP_ID, name="Meridian East", fac_code="FAC-10002",
        property_type="memory_care", clinical_enabled=True, is_active=True,
        address_line1=None, city="Meridian", state="ID", zip_code=None, phone=None, email=None,
        timezone="America/Denver", created_at=datetime.now(timezone.utc),
    )

    pharm_a_ctx_obj = SimpleNamespace(
        user_id=uuid4(), org_id=PHARM_A_ID, facility_id=None, role="rph",
        org_type="pharmacy", is_pharmacy_org=True,
        user=SimpleNamespace(is_platform_staff=False, platform_role=None),
    )
    # Pharmacy A linked to FAC-1 and FAC-2 sees both facilities (never CORP-wide)
    db_facs = FakeSession(execute_rows=[[(FAC_1_ID,), (FAC_2_ID,)], [fac1_obj, fac2_obj]])
    linked_facs = await list_pharmacy_linked_facilities(db=db_facs, ctx=pharm_a_ctx_obj)
    assert {f.id for f in linked_facs} == {FAC_1_ID, FAC_2_ID}

    # Resident X & Z assigned to Pharmacy A; Resident Y in same FAC-1 NOT assigned to Pharmacy A
    res_x = _make_resident(RES_X_ID, FAC_1_ID, "SYNTH-0001", "Eleanor", "Vance")
    res_y = _make_resident(RES_Y_ID, FAC_1_ID, "SYNTH-0002", "Arthur", "Mercer")
    res_z = _make_resident(RES_Z_ID, FAC_1_ID, "SYNTH-0003", "Clara", "Osei")

    pharm_a_ctx = {"org_id": str(PHARM_A_ID), "role": "rph", "org_type": "pharmacy"}
    pharm_b_ctx = {"org_id": str(PHARM_B_ID), "role": "rph", "org_type": "pharmacy"}
    pharm_c_ctx = {"org_id": str(PHARM_C_ID), "role": "rph", "org_type": "pharmacy"}

    # Pharmacy A listing FAC-1 sees Resident X & Z, excludes Resident Y
    db_list_a = FakeSession(
        execute_rows=[
            [(FAC_1_ID,), (FAC_2_ID,)],  # linked facilities
            [(RES_X_ID,), (RES_Z_ID,)],  # assigned residents for Pharmacy A
            [res_x, res_y, res_z],       # raw query rows
        ]
    )
    visible_a = await list_residents(facility_id=FAC_1_ID, db=db_list_a, ctx=pharm_a_ctx)
    assert {r.id for r in visible_a} == {RES_X_ID, RES_Z_ID}
    assert RES_Y_ID not in {r.id for r in visible_a}

    # Direct access by Pharmacy A to unassigned Resident Y in linked FAC-1 raises HTTP 403
    db_deny_y = FakeSession(execute_rows=[[(RES_X_ID,), (RES_Z_ID,)]])
    with pytest.raises(HTTPException) as exc_info:
        await get_resident(RES_Y_ID, db=db_deny_y, ctx=pharm_a_ctx)
    assert exc_info.value.status_code == 403

    # Many-to-Many: Resident Z assigned to BOTH Pharmacy A and Pharmacy B -> both can view Z; Pharmacy C gets 403
    db_z_a = FakeSession(execute_rows=[[(RES_X_ID,), (RES_Z_ID,)], [res_z]])
    got_z_a = await get_resident(RES_Z_ID, db=db_z_a, ctx=pharm_a_ctx)
    assert got_z_a.id == RES_Z_ID

    db_z_b = FakeSession(execute_rows=[[(RES_Z_ID,)], [res_z]])
    got_z_b = await get_resident(RES_Z_ID, db=db_z_b, ctx=pharm_b_ctx)
    assert got_z_b.id == RES_Z_ID

    db_z_c = FakeSession(execute_rows=[[]])
    with pytest.raises(HTTPException) as exc_c:
        await get_resident(RES_Z_ID, db=db_z_c, ctx=pharm_c_ctx)
    assert exc_c.value.status_code == 403


# ---------------------------------------------------------------------------
# 4. Automatic Resident <-> Pharmacy Link on Inbound Order Match/Approval
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_auto_link_resident_pharmacy_on_order_match_grants_access():
    # Simulate matching/approving an inbound order from FrameworkLTC (Pharmacy A) for Resident Y
    db_link = FakeSession(execute_rows=[[(PHARM_A_ID,)], []])
    linked_pharm = await auto_link_resident_pharmacy(
        db_link,
        org_id=CORP_ID,
        facility_id=FAC_1_ID,
        resident_id=RES_Y_ID,
        pharmacy_source_code="FrameworkLTC",
        assigned_by=PETER_ID,
    )
    assert linked_pharm == PHARM_A_ID
    insert_sql, insert_params = db_link.executed[-1]
    assert "INSERT INTO core_census.resident_pharmacy_links" in insert_sql
    assert "'auto_order_match'" in insert_sql
    assert "ON CONFLICT (resident_id, pharmacy_org_id) DO NOTHING" in insert_sql
    assert insert_params["resident_id"] == RES_Y_ID
    assert insert_params["pharmacy_org_id"] == PHARM_A_ID

    # Once linked, Pharmacy A passes resident access check for Resident Y
    db_check = FakeSession(execute_rows=[[(RES_Y_ID,)]])
    await assert_pharmacy_resident_access(db_check, PHARM_A_ID, RES_Y_ID, facility_id=FAC_1_ID)
