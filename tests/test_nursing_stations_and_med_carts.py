# tests/test_nursing_stations_and_med_carts.py
# Symphony (care-platform) — Priority 3: Nursing Stations, Med Carts, Shift PIN Self-Service & Sanctuary Lock

from __future__ import annotations

from datetime import date, datetime, timezone
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import DateTime

from backend.app.api.v1 import admin as admin_api
from backend.app.api.v1 import auth as auth_api
from backend.app.api.v1 import emar as emar_api
from backend.app.api.v1 import hierarchy as hierarchy_api
from backend.app.api.v1 import platform as platform_api
from backend.app.api.v1 import reports as reports_api
from backend.app.api.v1 import settings as settings_api
from backend.app.core.rbac import AuthContext
from backend.app.core.security import TokenPayload, hash_password, verify_password
from backend.app.models.core_audit import LedgerEntry
from backend.app.models.core_org import Facility, MedCart, NursingStation
from backend.app.schemas.admin import CreateUser
from backend.app.schemas.auth import AuthLockRequest, AuthUnlockPinRequest, ShiftPinUpdateRequest


ROOT_ORG_ID = UUID("00000000-0000-0000-0000-000000000001")
ORG_ID = UUID("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")
FAC_A_ID = UUID("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")
FAC_B_ID = UUID("cccccccc-cccc-cccc-cccc-cccccccccccc")
PETER_ID = UUID("77777777-7777-7777-7777-777777777777")
ADMIN_ID = UUID("11111111-1111-1111-1111-111111111111")
NURSE_ID = UUID("22222222-2222-2222-2222-222222222222")
RES_A_ID = UUID("33333333-3333-3333-3333-333333333333")
CART_A_ID = UUID("44444444-4444-4444-4444-444444444444")
CART_B_ID = UUID("55555555-5555-5555-5555-555555555555")
STATION_A_ID = UUID("66666666-6666-6666-6666-666666666666")


class _FakeResult:
    def __init__(self, rows=None, scalar=None):
        self._rows = rows if rows is not None else ([] if scalar is None else [(scalar,)])
        self._scalar = scalar

    def scalar_one_or_none(self):
        if self._scalar is not None:
            return self._scalar
        if not self._rows:
            return None
        row = self._rows[0]
        return row[0] if isinstance(row, tuple) else row

    def scalar_one(self):
        val = self.scalar_one_or_none()
        return 0 if val is None else val

    def first(self):
        return self._rows[0] if self._rows else None

    def all(self):
        return list(self._rows)

    def scalars(self):
        items = [r[0] if isinstance(r, tuple) else r for r in self._rows]
        return SimpleNamespace(all=lambda: items)


class FakeSession:
    def __init__(self, results=None):
        self._results = list(results or [])
        self.executed_sql: list[str] = []
        self.added: list[object] = []
        self.committed = False

    async def execute(self, stmt, params=None):
        sql_text = str(stmt)
        # Skip set_config audit context statements without consuming queued results
        if "set_config" in sql_text.lower():
            return _FakeResult()
        self.executed_sql.append(sql_text)
        if self._results:
            return self._results.pop(0)
        return _FakeResult()

    def add(self, obj):
        self.added.append(obj)

    async def flush(self):
        return None

    async def commit(self):
        self.committed = True

    async def refresh(self, obj):
        return None


def _ctx(
    role: str,
    user_id: UUID = ADMIN_ID,
    facility_id: UUID | None = FAC_A_ID,
    org_id: UUID = ORG_ID,
    *,
    is_platform_staff: bool = False,
    platform_role: str | None = None,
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
        iat=1,
        exp=9999999999,
        type="access",
    )
    user = SimpleNamespace(
        id=user_id,
        org_id=org_id,
        email=f"{role}@test.symphony",
        full_name=f"Test {role}",
        is_active=True,
        is_platform_staff=is_platform_staff,
        platform_role=platform_role,
        platform_scope_profile="full",
    )
    return AuthContext(token=token, user=user, ufr=None, db=None)


def test_new_station_and_cart_models_use_timezone_aware_datetimes():
    """All new SQLAlchemy timestamp columns on NursingStation and MedCart MUST use DateTime(timezone=True)."""
    for model_cls in (NursingStation, MedCart):
        for col in model_cls.__table__.columns:
            if isinstance(col.type, DateTime):
                assert col.type.timezone is True, f"{model_cls.__name__}.{col.name} must have timezone=True"


@pytest.mark.asyncio
async def test_self_service_shift_pin_and_sanctuary_root_org_unlock():
    """PUT /api/v1/auth/me/shift-pin + POST /api/v1/auth/unlock-pin work for Symphony Sanctuary (facility_id=None)."""
    peter = SimpleNamespace(
        id=PETER_ID,
        org_id=ROOT_ORG_ID,
        email="peter@symphony.io",
        full_name="Peter Admin",
        pin_hash=None,
        updated_at=None,
    )
    sanctuary_ctx = {
        "user_id": str(PETER_ID),
        "org_id": str(ROOT_ORG_ID),
        "facility_id": None,
        "session_id": str(uuid4()),
        "role": "platform_super_admin",
        "source_channel": "api",
    }

    # 1. Self-service Shift PIN setup in Symphony Sanctuary
    db_pin = FakeSession(results=[_FakeResult(scalar=peter)])
    sanctuary_auth_ctx = _ctx(
        "platform_super_admin",
        user_id=PETER_ID,
        facility_id=None,
        org_id=ROOT_ORG_ID,
        is_platform_staff=True,
        platform_role="platform_super_admin",
    )
    res = await auth_api.update_my_shift_pin(
        payload=ShiftPinUpdateRequest(new_pin="2468", confirm_pin="2468"),
        db=db_pin,
        ctx=sanctuary_auth_ctx,
    )
    assert res.has_shift_pin is True
    assert peter.pin_hash is not None
    assert verify_password("2468", peter.pin_hash) is True
    assert any(isinstance(x, LedgerEntry) and x.event_type == "shift_pin_updated" for x in db_pin.added)

    # 2. Screen Lock in Symphony Sanctuary (facility_id=None) succeeds cleanly
    db_lock = FakeSession()
    lock_res = await auth_api.auth_lock(
        lock=AuthLockRequest(reason="manual"),
        db=db_lock,
        ctx=sanctuary_ctx,
    )
    assert lock_res.session_id is not None
    assert lock_res.locked_at is not None
    assert any(isinstance(x, LedgerEntry) and x.event_type == "session_locked" for x in db_lock.added)

    # 3. PIN Unlock in Symphony Sanctuary verifies pin_hash directly with facility_id=None
    db_unlock = FakeSession(results=[_FakeResult(scalar=peter)])
    unlock_res = await auth_api.auth_unlock_pin(
        unlock=AuthUnlockPinRequest(pin="2468"),
        db=db_unlock,
        ctx=sanctuary_ctx,
    )
    assert unlock_res.session_id is not None
    assert unlock_res.unlocked_at is not None
    assert any(isinstance(x, LedgerEntry) and x.event_type == "session_unlocked_pin" for x in db_unlock.added)


@pytest.mark.asyncio
async def test_station_and_cart_crud_rbac_blocks_med_aide_and_rn():
    """Community Admin / DON / Corp Admin can create stations & carts; med_aide and rn get HTTP 403."""
    fac = Facility(id=FAC_A_ID, org_id=ORG_ID, name="Willowbrook Main", clinical_enabled=True, is_active=True)

    # med_aide blocked (403)
    with pytest.raises(HTTPException) as exc_ma:
        await hierarchy_api.create_nursing_station(
            payload=hierarchy_api.NursingStationCreate(name="Station X", care_level="AL"),
            db=FakeSession(),
            ctx=_ctx("med_aide", user_id=NURSE_ID),
        )
    assert exc_ma.value.status_code == 403

    # rn blocked (403) on cart creation
    with pytest.raises(HTTPException) as exc_rn:
        await hierarchy_api.create_med_cart(
            payload=hierarchy_api.MedCartCreate(name="Cart Z", cart_type="standard"),
            db=FakeSession(),
            ctx=_ctx("rn", user_id=NURSE_ID),
        )
    assert exc_rn.value.status_code == 403

    # director_nursing allowed (201)
    db_ok = FakeSession(results=[_FakeResult(scalar=fac)])
    created = await hierarchy_api.create_nursing_station(
        payload=hierarchy_api.NursingStationCreate(name="Station 2 — Maple AL", code="ST-AL2", care_level="AL"),
        db=db_ok,
        ctx=_ctx("director_nursing"),
    )
    assert created.name == "Station 2 — Maple AL"
    assert created.care_level == "AL"
    assert any(isinstance(x, LedgerEntry) and x.event_type == "nursing_station_created" for x in db_ok.added)


@pytest.mark.asyncio
async def test_med_cart_checkout_and_release_stamp_audit_ledger():
    """Clinical staff can claim and release a med cart for their shift with core_audit.ledger provenance."""
    cart = MedCart(
        id=CART_A_ID,
        org_id=ORG_ID,
        facility_id=FAC_A_ID,
        station_id=STATION_A_ID,
        name="Cart A — Maple AL",
        code="CART-AL2",
        cart_type="standard",
        is_controlled_equipped=True,
        is_active=True,
    )
    db_checkout = FakeSession(
        results=[
            _FakeResult(scalar=cart),
            _FakeResult(rows=[("Sarah RN", "rn@willowbrook.test")]),
        ]
    )
    checked = await hierarchy_api.checkout_med_cart(
        cart_id=CART_A_ID,
        db=db_checkout,
        ctx=_ctx("rn", user_id=NURSE_ID),
    )
    assert checked.assigned_nurse_user_id == NURSE_ID
    assert checked.assigned_nurse_name == "Sarah RN"
    assert checked.assigned_shift_at is not None
    assert any(isinstance(x, LedgerEntry) and x.event_type == "med_cart_checked_out" for x in db_checkout.added)

    db_release = FakeSession(results=[_FakeResult(scalar=cart)])
    released = await hierarchy_api.release_med_cart(
        cart_id=CART_A_ID,
        db=db_release,
        ctx=_ctx("rn", user_id=NURSE_ID),
    )
    assert released.assigned_nurse_user_id is None
    assert released.assigned_shift_at is None
    assert any(isinstance(x, LedgerEntry) and x.event_type == "med_cart_released" for x in db_release.added)


@pytest.mark.asyncio
async def test_cross_facility_resident_med_cart_assignment_blocked():
    """Assigning a resident in FAC A to a med cart owned by FAC B must fail with HTTP 400."""
    other_fac_cart = MedCart(
        id=CART_B_ID,
        org_id=ORG_ID,
        facility_id=FAC_B_ID,
        name="Other Facility Cart",
        code="CART-OTHER",
        cart_type="standard",
        is_active=True,
    )
    db = FakeSession(
        results=[
            _FakeResult(rows=[(RES_A_ID, ORG_ID, FAC_A_ID, None)]),
            _FakeResult(scalar=other_fac_cart),
        ]
    )
    with pytest.raises(HTTPException) as exc:
        await hierarchy_api.assign_resident_med_cart(
            resident_id=RES_A_ID,
            payload=hierarchy_api.ResidentMedCartAssignRequest(med_cart_id=CART_B_ID),
            db=db,
            ctx=_ctx("director_nursing", facility_id=FAC_A_ID),
        )
    assert exc.value.status_code == 400
    assert "different facility" in str(exc.value.detail).lower()


@pytest.mark.asyncio
async def test_emar_board_and_missed_variances_apply_med_cart_id_filter():
    """GET /api/v1/emar/board?med_cart_id=... and GET /api/v1/reports/missed-variances?med_cart_id=... filter by resident.med_cart_id."""
    board_ctx = {
        "user_id": str(NURSE_ID),
        "org_id": str(ORG_ID),
        "facility_id": str(FAC_A_ID),
        "session_id": str(uuid4()),
        "role": "rn",
        "source_channel": "api",
    }
    db_board = FakeSession(
        results=[
            _FakeResult(scalar=True),   # Facility.clinical_enabled
            _FakeResult(rows=[]),       # shift_templates (org/fac)
            _FakeResult(rows=[]),       # pass_window_settings
            _FakeResult(rows=[]),       # orders query
            _FakeResult(scalar=0),      # pending receive meds count
        ]
    )
    board = await emar_api.emar_board(
        facility_id=FAC_A_ID,
        med_cart_id=CART_A_ID,
        shift_window="all",
        local_hour=9,
        db=db_board,
        ctx=board_ctx,
    )
    assert board.orders == []
    assert any("med_cart_id" in sql for sql in db_board.executed_sql)

    db_rep = FakeSession(
        results=[
            _FakeResult(rows=[(True, ORG_ID)]),  # _resolve_clinical_facility -> (clinical_enabled, org_id)
            _FakeResult(rows=[]),                # ord_q (orders joined with residents)
            _FakeResult(rows=[]),                # admins query
        ]
    )
    rep = await reports_api.get_missed_variances_report(
        start_date=date(2026, 12, 1),
        end_date=date(2026, 12, 2),
        resident_id=None,
        med_cart_id=CART_A_ID,
        station_id=None,
        variance_type="all",
        grace_minutes=60,
        facility_id=FAC_A_ID,
        db=db_rep,
        ctx=board_ctx,
    )
    assert rep.rows == []
    assert any("med_cart_id" in sql for sql in db_rep.executed_sql)


@pytest.mark.asyncio
async def test_list_users_with_geo_strict_org_isolation_for_platform_super_admin():
    """platform_super_admin entered into Org A strictly scopes GET /platform/users/{org_id} to Org A."""
    org_a_user = SimpleNamespace(
        id=NURSE_ID,
        org_id=ORG_ID,
        email="rn@org-a.synth",
        full_name="Org A Nurse",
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
    db = FakeSession(
        results=[
            _FakeResult(scalar="senior_living"),           # target Organization.org_type
            _FakeResult(rows=[(org_a_user,)]),             # users query scoped to ORG_ID
            _FakeResult(rows=[(FAC_A_ID, "rn")]),          # user_facility_roles for org_a_user
        ]
    )
    super_ctx = _ctx(
        "platform_super_admin",
        user_id=PETER_ID,
        facility_id=None,
        org_id=ORG_ID,
        is_platform_staff=True,
        platform_role="platform_super_admin",
    )
    users = await platform_api.list_users_with_geo(
        org_id=ORG_ID,
        facility_id=FAC_A_ID,
        include_org_wide=False,
        db=db,
        ctx=super_ctx,
    )
    assert len(users) == 1
    assert users[0].org_id == ORG_ID
    assert users[0].facility_id == FAC_A_ID
    assert users[0].role == "rn"
    assert any("core_auth.users.org_id" in sql or "users.org_id" in sql for sql in db.executed_sql)


@pytest.mark.asyncio
async def test_provision_staff_hashes_initial_password_and_returns_honest_mfa_posture():
    """POST /api/v1/admin/users hashes initial_password cleanly and GET /platform/users/{org_id} returns webauthn_enrolled=False."""
    db_create = FakeSession(
        results=[
            _FakeResult(scalar=None),  # User email uniqueness check
        ]
    )
    admin_ctx = {
        "user_id": str(ADMIN_ID),
        "org_id": str(ORG_ID),
        "facility_id": None,
        "session_id": str(uuid4()),
        "role": "org_admin",
        "source_channel": "api",
    }
    created = await admin_api.create_user(
        user_data=CreateUser(
            email="ceo.test@willowbrook.synth",
            full_name="CEO TEST",
            initial_password="TempPassword!99",
            must_change_password=True,
            default_role="org_admin",
            facility_ids=[],
        ),
        db=db_create,
        ctx=admin_ctx,
    )
    assert created["email"] == "ceo.test@willowbrook.synth"
    assert created["facility_id"] is None
    assert created["temporary_password_issued"] is False
    created_user_obj = next(x for x in db_create.added if hasattr(x, "password_hash"))
    assert verify_password("TempPassword!99", created_user_obj.password_hash) is True
    assert created_user_obj.pin_hash is None

    db_list = FakeSession(
        results=[
            _FakeResult(scalar="senior_living"),
            _FakeResult(rows=[(created_user_obj,)]),
            _FakeResult(rows=[]),  # 0 facility roles (org-wide Corporate staff)
        ]
    )
    super_ctx = _ctx(
        "platform_super_admin",
        user_id=PETER_ID,
        facility_id=None,
        org_id=ORG_ID,
        is_platform_staff=True,
        platform_role="platform_super_admin",
    )
    listed = await platform_api.list_users_with_geo(
        org_id=ORG_ID,
        facility_id=None,
        include_org_wide=True,
        db=db_list,
        ctx=super_ctx,
    )
    assert len(listed) == 1
    assert listed[0].has_password is True
    assert listed[0].has_shift_pin is False
    assert listed[0].webauthn_enrolled is False
    assert listed[0].must_change_password is True


@pytest.mark.asyncio
async def test_corp_billing_blocked_from_copy_shift_defaults_and_module_toggles():
    """corp_billing receives HTTP 403 on copy-defaults and facility module toggles, while corp_admin succeeds."""
    billing_ctx = _ctx("corp_billing", facility_id=None, org_id=ORG_ID)

    with pytest.raises(HTTPException) as exc_copy:
        await settings_api.copy_org_shift_defaults_to_communities(
            payload=settings_api.CopyShiftDefaultsRequest(target_facility_ids=[FAC_A_ID]),
            db=FakeSession(),
            ctx=billing_ctx,
        )
    assert exc_copy.value.status_code == 403

    with pytest.raises(HTTPException) as exc_mod:
        await hierarchy_api.update_facility_modules(
            facility_id=FAC_A_ID,
            payload=hierarchy_api.FacilityModuleUpdateRequest(clinical_enabled=False),
            db=FakeSession(),
            ctx=billing_ctx,
        )
    assert exc_mod.value.status_code == 403

    corp_admin_ctx = _ctx("corp_admin", facility_id=None, org_id=ORG_ID)
    db_copy_ok = FakeSession(
        results=[
            _FakeResult(scalar=True),                 # Organization.is_corporation
            _FakeResult(rows=[(FAC_A_ID, True)]),     # Facility(id, clinical_enabled)
        ]
    )
    copy_res = await settings_api.copy_org_shift_defaults_to_communities(
        payload=settings_api.CopyShiftDefaultsRequest(target_facility_ids=[FAC_A_ID]),
        db=db_copy_ok,
        ctx=corp_admin_ctx,
    )
    assert copy_res["copied_count"] == 1
    assert any(isinstance(x, LedgerEntry) and x.event_type == "corp_shift_defaults_copied" for x in db_copy_ok.added)
