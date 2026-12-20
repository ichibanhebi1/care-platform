# tests/test_facility_shifts_and_pass_windows.py
# Priority 2: Custom Facility Shifts, Pass Windows, Midnight Rollover,
# Grace Window Propagation & MMORPG-Style Medication Cooldown Enforcement.

from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException

from backend.app.api.v1.emar import record_administration
from backend.app.api.v1.reports import get_missed_variances_report
from backend.app.api.v1.settings import (
    ShiftConfigUpdateRequest,
    ShiftTemplateInput,
    delete_facility_override_shifts,
    get_facility_shifts,
    put_facility_override_shifts,
    put_org_default_shifts,
)
from backend.app.core.shifts_and_cooldowns import (
    compute_crosses_midnight,
    compute_order_cooldown,
    is_slot_in_shift,
    parse_interval_minutes,
)
from backend.app.schemas.emar import CreateMedAdministration

CORP_ORG_ID = UUID("eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee")
FAC_1_ID = UUID("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")
FAC_2_ID = UUID("cccccccc-cccc-cccc-cccc-cccccccccccc")
USER_ID = UUID("10000000-0000-0000-0000-000000000010")
ORDER_ID = UUID("20000000-0000-0000-0000-000000000001")
RESIDENT_ID = UUID("30000000-0000-0000-0000-000000000001")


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


def _make_ctx(role: str, facility_id: UUID = FAC_1_ID, is_platform: bool = False):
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


# ---------------------------------------------------------------------------
# 1. Midnight Rollover Math
# ---------------------------------------------------------------------------


def test_midnight_rollover_shift_matching():
    assert compute_crosses_midnight("22:00", "06:00") is True
    assert compute_crosses_midnight("06:00", "14:00") is False

    # Overnight shift 22:00-06:00 includes 23:30 & 02:00, excludes 06:00 & 08:00
    assert is_slot_in_shift("23:30", "22:00", "06:00", True) is True
    assert is_slot_in_shift("02:00", "22:00", "06:00", True) is True
    assert is_slot_in_shift("00:00", "22:00", "06:00", True) is True
    assert is_slot_in_shift("06:00", "22:00", "06:00", True) is False
    assert is_slot_in_shift("08:00", "22:00", "06:00", True) is False

    # Daytime shift 06:00-14:00
    assert is_slot_in_shift("06:00", "06:00", "14:00", False) is True
    assert is_slot_in_shift("13:59", "06:00", "14:00", False) is True
    assert is_slot_in_shift("14:00", "06:00", "14:00", False) is False


# ---------------------------------------------------------------------------
# 2. Org Defaults vs. Facility Override, Revert, and RBAC
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_org_default_inheritance_facility_override_and_revert():
    ctx = _make_ctx("corp_admin")

    # Inherit org defaults when no facility override exists
    db_inherit = FakeSession(
        execute_results=[
            [(True,)],  # is_corporation
            [],  # facility shifts (none)
            [
                (uuid4(), "Day", "DAY", "06:00:00", "14:00:00", False, 1),
                (uuid4(), "Night", "NIGHT", "22:00:00", "06:00:00", True, 2),
            ],
            [],  # facility pass_window_settings (none)
            [(45, 30, {"QD": ["08:00"], "BID": ["08:00", "20:00"]})],  # org defaults
        ]
    )
    cfg = await get_facility_shifts(facility_id=FAC_1_ID, db=db_inherit, ctx=ctx)
    assert cfg.source == "org_default"
    assert cfg.is_corporation is True
    assert cfg.early_grace_minutes == 45
    assert cfg.late_grace_minutes == 30
    assert len(cfg.shifts) == 2
    assert cfg.shifts[1].crosses_midnight is True

    # Set facility override (12-hour shifts 07:00-19:00 / 19:00-07:00)
    db_override = FakeSession(
        execute_results=[
            [],  # delete shift_templates
            [],  # delete pass_window_settings
            [],  # insert shift 1
            [],  # insert shift 2
            [],  # insert pass_window_settings
            [(True,)],  # is_corporation
        ]
    )
    ov_res = await put_facility_override_shifts(
        payload=ShiftConfigUpdateRequest(
            shifts=[
                ShiftTemplateInput(name="7a-7p", code="DAY12", start_time="07:00", end_time="19:00"),
                ShiftTemplateInput(name="7p-7a", code="NIGHT12", start_time="19:00", end_time="07:00"),
            ],
            early_grace_minutes=30,
            late_grace_minutes=45,
        ),
        facility_id=FAC_1_ID,
        db=db_override,
        ctx=ctx,
    )
    assert ov_res.source == "facility_override"
    assert ov_res.shifts[1].crosses_midnight is True
    assert ov_res.early_grace_minutes == 30
    assert db_override.committed is True

    # Revert to org defaults via DELETE /shifts/facility-override
    db_revert = FakeSession(
        execute_results=[
            [],  # delete facility shifts
            [],  # delete facility pass_window_settings
            [(True,)],  # resolve: is_corporation
            [],  # resolve: facility shifts (none)
            [(uuid4(), "Day", "DAY", "06:00:00", "14:00:00", False, 1)],  # org default
            [],  # resolve: facility pass_window (none)
            [(60, 60, {"QD": ["08:00"]})],  # org default pass_window
        ]
    )
    rev_res = await delete_facility_override_shifts(facility_id=FAC_1_ID, db=db_revert, ctx=ctx)
    assert rev_res.source == "org_default"
    assert rev_res.early_grace_minutes == 60


@pytest.mark.asyncio
async def test_shifts_rbac_denials():
    payload = ShiftConfigUpdateRequest(
        shifts=[ShiftTemplateInput(name="Day", start_time="06:00", end_time="14:00")],
        early_grace_minutes=30,
        late_grace_minutes=30,
    )

    # Community Admin (facility_admin) gets 403 on org-defaults
    comm_ctx = _make_ctx("facility_admin", facility_id=FAC_1_ID)
    with pytest.raises(HTTPException) as exc1:
        await put_org_default_shifts(payload=payload, db=FakeSession(), ctx=comm_ctx)
    assert exc1.value.status_code == 403

    # Community Admin gets 403 trying to edit a different FAC ID
    with pytest.raises(HTTPException) as exc2:
        await put_facility_override_shifts(
            payload=payload, facility_id=FAC_2_ID, db=FakeSession(), ctx=comm_ctx
        )
    assert exc2.value.status_code == 403

    # Non-admin (rn) gets 403 on facility-override
    rn_ctx = _make_ctx("rn", facility_id=FAC_1_ID)
    with pytest.raises(HTTPException) as exc3:
        await put_facility_override_shifts(
            payload=payload, facility_id=FAC_1_ID, db=FakeSession(), ctx=rn_ctx
        )
    assert exc3.value.status_code == 403


# ---------------------------------------------------------------------------
# 3. Custom Grace Window Propagation into GET /api/v1/reports/missed-variances
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_missed_variances_uses_custom_facility_grace_windows():
    now = datetime.now(timezone.utc)
    yesterday = (now - timedelta(days=1)).date()
    slot_dt = datetime(yesterday.year, yesterday.month, yesterday.day, 8, 0, tzinfo=timezone.utc)
    # Administered 40 minutes late: within default 60m, but LATE outside custom 30m grace!
    admin_dt = slot_dt + timedelta(minutes=40)

    order = SimpleNamespace(
        id=ORDER_ID,
        resident_id=RESIDENT_ID,
        medication_name="Lisinopril",
        rx_number="RX-1001",
        order_type="scheduled",
        schedules=["08:00"],
        start_date=yesterday - timedelta(days=5),
        end_date=None,
        weekly_weekdays=None,
    )
    resident = SimpleNamespace(id=RESIDENT_ID, first_name="Synth", last_name="Resident", mrn="SYNTH-0001")
    admin = SimpleNamespace(
        id=uuid4(),
        order_id=ORDER_ID,
        order_part_id=None,
        scheduled_time=slot_dt,
        administered_at=admin_dt,
        status="given",
        administered_by_name="Nurse Jane",
        notes="Given",
        is_late_entry=False,
    )

    db = FakeSession(
        execute_results=[
            [(True, CORP_ORG_ID)],  # _resolve_clinical_facility: (clinical_enabled, org_id)
            [(True,)],  # resolve_facility_shift_config: is_corporation
            [],  # facility shifts
            [],  # org shifts
            [(30, 30, {"QD": ["08:00"]})],  # facility pass_window_settings: 30m early/late grace!
            [(order, resident)],  # orders query
            [],  # parts query
            [admin],  # administrations query
        ]
    )
    ctx = {
        "user_id": str(USER_ID),
        "org_id": str(CORP_ORG_ID),
        "facility_id": str(FAC_1_ID),
        "role": "rn",
        "session_id": str(uuid4()),
        "source_channel": "api",
    }

    report = await get_missed_variances_report(
        start_date=yesterday,
        end_date=yesterday,
        resident_id=None,
        variance_type="all",
        grace_minutes=None,
        facility_id=FAC_1_ID,
        db=db,
        ctx=ctx,
    )
    assert report.summary.timing_variances == 1
    assert report.rows[0].variance_type == "late"
    assert report.rows[0].minutes_variance == 40


# ---------------------------------------------------------------------------
# 4. Sig Interval Parser & Cooldown Calculation (Min Interval + Rolling 24h Cap)
# ---------------------------------------------------------------------------


def test_parse_interval_minutes_and_cooldown_math():
    assert parse_interval_minutes("q4h PRN") == 240
    assert parse_interval_minutes("q6-8h") == 360
    assert parse_interval_minutes("every 30 min") == 30
    assert parse_interval_minutes("q5min") == 5
    assert parse_interval_minutes("BID") is None

    now = datetime(2026, 12, 20, 14, 0, 0, tzinfo=timezone.utc)

    # Case A: Min interval active (q4h = 240m, given 1 hour ago -> 3h remaining)
    cd_a = compute_order_cooldown(
        min_interval_minutes=240,
        max_doses_per_24h=4,
        recent_given_admins=[
            {"status": "given", "administered_at": now - timedelta(hours=1), "administered_by_name": "RN Alice"}
        ],
        now=now,
    )
    assert cd_a["cooldown_active"] is True
    assert cd_a["cooldown_reason"] == "min_interval"
    assert cd_a["cooldown_remaining_seconds"] == 3 * 3600
    assert cd_a["doses_given_24h"] == 1
    assert cd_a["last_given_by"] == "RN Alice"

    # Case B: Rolling 24h cap reached (4 doses in 24h, oldest 20h ago -> unlocks in 4h)
    cd_b = compute_order_cooldown(
        min_interval_minutes=60,
        max_doses_per_24h=4,
        recent_given_admins=[
            {"status": "given", "administered_at": now - timedelta(hours=2)},
            {"status": "given", "administered_at": now - timedelta(hours=8)},
            {"status": "given", "administered_at": now - timedelta(hours=14)},
            {"status": "given", "administered_at": now - timedelta(hours=20)},
        ],
        now=now,
    )
    assert cd_b["cooldown_active"] is True
    assert cd_b["cooldown_reason"] == "max_24h_reached"
    assert cd_b["doses_given_24h"] == 4
    assert cd_b["next_eligible_at"] == now + timedelta(hours=4)


# ---------------------------------------------------------------------------
# 5. Cooldown Hard Enforcement in POST /api/v1/emar/administrations
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_administration_cooldown_409_med_aide_403_and_rn_override_success():
    now = datetime.now(timezone.utc)
    prn_order = SimpleNamespace(
        id=ORDER_ID,
        org_id=CORP_ORG_ID,
        facility_id=FAC_1_ID,
        resident_id=RESIDENT_ID,
        medication_name="Acetaminophen 500mg",
        frequency="q4h PRN",
        order_type="prn",
        min_interval_minutes=240,
        max_doses_per_24h=4,
        vitals_hold_rule=None,
        is_controlled=False,
        dea_schedule=None,
    )
    recent_given = SimpleNamespace(
        id=uuid4(),
        order_id=ORDER_ID,
        order_part_id=None,
        status="given",
        administered_at=now - timedelta(minutes=30),
        administered_by_name="RN Alice",
    )

    def _ctx(role: str):
        return {
            "user_id": str(USER_ID),
            "org_id": str(CORP_ORG_ID),
            "facility_id": str(FAC_1_ID),
            "role": role,
            "session_id": str(uuid4()),
            "source_channel": "web",
        }

    # 1. Active cooldown without override -> HTTP 409 Conflict
    db_409 = FakeSession(execute_results=[[True], [prn_order], [recent_given]])
    with pytest.raises(HTTPException) as exc_409:
        await record_administration(
            admin_data=CreateMedAdministration(
                order_id=ORDER_ID,
                status="given",
                dose_given="500mg",
                administered_by=USER_ID,
                administered_by_name="RN Bob",
            ),
            db=db_409,
            ctx=_ctx("rn"),
        )
    assert exc_409.value.status_code == 409
    assert exc_409.value.detail["code"] == "MEDICATION_COOLDOWN_ACTIVE"
    assert exc_409.value.detail["cooldown_remaining_seconds"] > 0

    # 2. Med Aide override attempt -> HTTP 403 Forbidden (hard block)
    db_403 = FakeSession(execute_results=[[True], [prn_order], [recent_given]])
    with pytest.raises(HTTPException) as exc_403:
        await record_administration(
            admin_data=CreateMedAdministration(
                order_id=ORDER_ID,
                status="given",
                dose_given="500mg",
                cooldown_override=True,
                cooldown_override_reason="Resident asked early",
                administered_by=USER_ID,
                administered_by_name="QMA Sam",
            ),
            db=db_403,
            ctx=_ctx("med_aide"),
        )
    assert exc_403.value.status_code == 403

    # 3. RN override WITHOUT reason -> HTTP 422
    db_422 = FakeSession(execute_results=[[True], [prn_order], [recent_given]])
    with pytest.raises(HTTPException) as exc_422:
        await record_administration(
            admin_data=CreateMedAdministration(
                order_id=ORDER_ID,
                status="given",
                dose_given="500mg",
                cooldown_override=True,
                cooldown_override_reason="   ",
                administered_by=USER_ID,
                administered_by_name="RN Bob",
            ),
            db=db_422,
            ctx=_ctx("rn"),
        )
    assert exc_422.value.status_code == 422

    # 4. RN override WITH clinical reason -> 201 Created + audited
    db_ok = FakeSession(execute_results=[[True], [prn_order], [recent_given]])
    res = await record_administration(
        admin_data=CreateMedAdministration(
            order_id=ORDER_ID,
            status="given",
            dose_given="500mg",
            cooldown_override=True,
            cooldown_override_reason="Breakthrough pain; Dr. Patel approved early dose",
            administered_by=USER_ID,
            administered_by_name="RN Bob",
        ),
        db=db_ok,
        ctx=_ctx("rn"),
    )
    assert res.cooldown_override is True
    assert res.cooldown_override_reason == "Breakthrough pain; Dr. Patel approved early dose"
    assert db_ok.committed is True
