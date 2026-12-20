# tests/test_emar_reports.py
# Pytest coverage for Wave B — Medication & Clinical Reports
# (backend/app/api/v1/reports.py):
#   1) Monthly MAR grid aggregation (Resident x Day-of-Month x Scheduled Time)
#   2) Exception & Hold-Rule Override filtering
#   3) PRN Effectiveness metrics & compliance rate
#   4) Controlled Substance witness/waste & discrepancy reporting
#   5) Expanded Vitals Report (persisted vital_definition_id + composite BP pairing)
#   6) Strict facility/RBAC scoping & PHI_READ + REPORT_EXPORT audit logging

from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException

from backend.app.api.v1.reports import (
    CONTROLLED_REPORT_ROLES,
    get_controlled_substance_report,
    get_exception_report,
    get_missed_variances_report,
    get_monthly_mar_report,
    get_prn_effectiveness_report,
    get_vitals_report,
)
from backend.app.models.core_audit import LedgerEntry

ORG_ID = UUID("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")
FAC_ID = UUID("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")
OTHER_FAC_ID = UUID("cccccccc-cccc-cccc-cccc-cccccccccccc")
RN_ID = UUID("c3333333-4444-5555-6666-777777777777")
WITNESS_ID = UUID("d4444444-5555-6666-7777-888888888888")
RES_ID = UUID("99999999-9999-9999-9999-999999999998")
ORDER_ID = UUID("8e705ba4-8989-4b17-9f86-f1cd83a38b48")
SBP_DEF_ID = UUID("11111111-1111-1111-1111-111111111101")
DBP_DEF_ID = UUID("11111111-1111-1111-1111-111111111102")


def _ctx(role="rn", user_id=RN_ID, facility_id=FAC_ID):
    return {
        "user_id": str(user_id),
        "org_id": str(ORG_ID),
        "facility_id": str(facility_id),
        "role": role,
        "session_id": str(uuid4()),
        "source_channel": "api",
    }


class FakeResult:
    def __init__(self, rows):
        self.rows = list(rows)

    def scalars(self):
        return self

    def all(self):
        return list(self.rows)

    def first(self):
        return self.rows[0] if self.rows else None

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


def _resident():
    return SimpleNamespace(
        id=RES_ID,
        first_name="Eleanor",
        last_name="Vance",
        mrn="SYNTH-0001",
    )


def _order(order_type="scheduled", is_controlled=False, dea_schedule=None, hold_rule=None):
    return SimpleNamespace(
        id=ORDER_ID,
        medication_name="Metoprolol Succinate" if not is_controlled else "Oxycodone IR",
        strength="50 mg" if not is_controlled else "5 mg",
        dosage="1 tablet",
        route="PO",
        frequency="daily" if order_type == "scheduled" else "PRN q4h",
        order_type=order_type,
        schedules=["08:00"] if order_type == "scheduled" else [],
        is_controlled=is_controlled,
        dea_schedule=dea_schedule,
        rx_number="RX-440812",
        vitals_hold_rule=hold_rule,
    )


@pytest.mark.asyncio
async def test_monthly_mar_report_aggregates_cells_and_logs_audit():
    order = _order("scheduled")
    res = _resident()
    admin_given = SimpleNamespace(
        id=uuid4(),
        order_id=ORDER_ID,
        status="given",
        scheduled_time=datetime(2026, 12, 5, 8, 0, tzinfo=timezone.utc),
        administered_at=datetime(2026, 12, 5, 8, 10, tzinfo=timezone.utc),
        administered_by_name="Hannah Lindqvist",
        dose_given="50 mg",
        hold_override_reason=None,
        notes=None,
    )
    admin_held = SimpleNamespace(
        id=uuid4(),
        order_id=ORDER_ID,
        status="held",
        scheduled_time=datetime(2026, 12, 6, 8, 0, tzinfo=timezone.utc),
        administered_at=datetime(2026, 12, 6, 8, 5, tzinfo=timezone.utc),
        administered_by_name="Devon Nurse",
        dose_given="50 mg",
        hold_override_reason=None,
        notes="SBP 88 < 100",
    )
    # Queue: Facility(clinical_enabled, org_id) -> Orders -> Admins
    db = FakeSession(execute_rows=[[(True, ORG_ID)], [(order, res)], [admin_given, admin_held]])

    report = await get_monthly_mar_report(
        year=2026, month=12, resident_id=None, facility_id=FAC_ID, db=db, ctx=_ctx("rn")
    )
    assert report.days_in_month == 31
    assert len(report.rows) == 1
    row = report.rows[0]
    assert row.resident_name == "Eleanor Vance"
    assert row.scheduled_time == "08:00"
    assert row.cells[5].code == "G"
    assert row.cells[5].initials == "HL"
    assert row.cells[6].code == "H"
    assert row.cells[6].hold_reason == "SBP 88 < 100"

    # Verify PHI_READ and REPORT_EXPORT logged in core_audit.ledger
    ev_types = {e.event_type for e in db.added if isinstance(e, LedgerEntry)}
    assert {"PHI_READ", "REPORT_EXPORT"}.issubset(ev_types)
    assert db.committed is True


@pytest.mark.asyncio
async def test_exception_report_flags_tripped_hold_rule_and_override():
    hold_rule = {"metric": "sbp", "operator": "<", "threshold": 100}
    order = _order("scheduled", hold_rule=hold_rule)
    res = _resident()
    admin_override = SimpleNamespace(
        id=uuid4(),
        order_id=ORDER_ID,
        status="given",
        administered_at=datetime(2026, 12, 19, 8, 15, tzinfo=timezone.utc),
        administered_by_name="Hannah Lindqvist",
        vitals_snapshot={"sbp": 92},
        hold_override_reason="MD Dr. Patel approved administration",
        notes=None,
    )
    admin_refused = SimpleNamespace(
        id=uuid4(),
        order_id=ORDER_ID,
        status="refused",
        administered_at=datetime(2026, 12, 19, 20, 0, tzinfo=timezone.utc),
        administered_by_name="Hannah Lindqvist",
        vitals_snapshot=None,
        hold_override_reason=None,
        notes="Resident declined evening dose",
    )
    db = FakeSession(
        execute_rows=[[(True, ORG_ID)], [(admin_override, order, res), (admin_refused, order, res)]]
    )

    report = await get_exception_report(
        start_date=date(2026, 12, 1),
        end_date=date(2026, 12, 20),
        resident_id=None,
        facility_id=FAC_ID,
        db=db,
        ctx=_ctx("rn"),
    )
    assert report.total == 2
    assert report.refused == 1
    assert report.hold_rule_tripped_count == 1
    assert report.hold_rule_overridden_count == 1
    assert report.items[0].hold_rule_overridden is True
    assert "Dr. Patel" in (report.items[0].hold_override_reason or "")


@pytest.mark.asyncio
async def test_prn_effectiveness_report_computes_compliance_and_outcomes():
    order = _order("prn")
    res = _resident()
    now = datetime.now(timezone.utc)
    prn_done = SimpleNamespace(
        id=uuid4(),
        order_id=ORDER_ID,
        dose_given="500 mg",
        administered_at=now - timedelta(hours=3),
        administered_by_name="Hannah Lindqvist",
        prn_reason="Headache",
        prn_baseline_score=7,
        prn_followup_due_at=now - timedelta(hours=2),
        prn_followup_at=now - timedelta(hours=2, minutes=5),
        prn_followup_outcome="effective",
        prn_followup_score=2,
        prn_followup_note="Resolved",
    )
    prn_overdue = SimpleNamespace(
        id=uuid4(),
        order_id=ORDER_ID,
        dose_given="500 mg",
        administered_at=now - timedelta(hours=2),
        administered_by_name="Hannah Lindqvist",
        prn_reason="Back pain",
        prn_baseline_score=6,
        prn_followup_due_at=now - timedelta(minutes=45),
        prn_followup_at=None,
        prn_followup_outcome=None,
        prn_followup_score=None,
        prn_followup_note=None,
    )
    db = FakeSession(execute_rows=[[(True, ORG_ID)], [(prn_done, order, res), (prn_overdue, order, res)]])

    report = await get_prn_effectiveness_report(
        start_date=date(2026, 12, 1),
        end_date=date(2026, 12, 20),
        resident_id=None,
        facility_id=FAC_ID,
        db=db,
        ctx=_ctx("rn"),
    )
    assert report.total_prn == 2
    assert report.completed_count == 1
    assert report.overdue_count == 1
    assert report.compliance_rate_pct == 50.0
    assert report.outcome_counts["effective"] == 1


@pytest.mark.asyncio
async def test_controlled_substance_report_tracks_witness_waste_and_rbac():
    # RBAC: med_aide must never be allowed in CONTROLLED_REPORT_ROLES
    assert "med_aide" not in CONTROLLED_REPORT_ROLES

    order = _order("prn", is_controlled=True, dea_schedule="C-II")
    res = _resident()
    now = datetime.now(timezone.utc)
    c2_admin = SimpleNamespace(
        id=uuid4(),
        order_id=ORDER_ID,
        status="given",
        dose_given="2.5 mg",
        administered_at=now,
        administered_by_name="Hannah Lindqvist",
        witness_user_id=WITNESS_ID,
        witness_name="Dr. Nora Nursing, RN",
        witnessed_at=now,
        waste_quantity="2.5 mg (0.5 tab)",
        waste_reason="Half-tablet ordered",
    )
    disc_entry = SimpleNamespace(
        event_id=uuid4(),
        event_type="narcotic_count_discrepancy",
        created_at=now,
        actor_role="rn",
        new_values={"delta": -1, "medication": "Oxycodone IR"},
    )
    db = FakeSession(execute_rows=[[(True, ORG_ID)], [(c2_admin, order, res)], [disc_entry]])

    report = await get_controlled_substance_report(
        start_date=date(2026, 12, 1),
        end_date=date(2026, 12, 20),
        resident_id=None,
        facility_id=FAC_ID,
        db=db,
        ctx=_ctx("rph"),
    )
    assert report.total_controlled_doses == 1
    assert report.witnessed_count == 1
    assert report.waste_events_count == 1
    assert report.discrepancy_count == 1
    assert report.administrations[0].witness_name == "Dr. Nora Nursing, RN"
    assert report.administrations[0].waste_quantity == "2.5 mg (0.5 tab)"


@pytest.mark.asyncio
async def test_vitals_report_pairs_composite_bp_and_blocks_cross_facility_rn():
    now = datetime.now(timezone.utc)
    res = _resident()
    order = _order("scheduled")
    sbp_def = SimpleNamespace(id=SBP_DEF_ID, code="sbp", name="Systolic BP", unit="mmHg")
    dbp_def = SimpleNamespace(id=DBP_DEF_ID, code="dbp", name="Diastolic BP", unit="mmHg")
    sbp_vr = SimpleNamespace(
        id=uuid4(),
        resident_id=RES_ID,
        vital_definition_id=SBP_DEF_ID,
        value_numeric=118.0,
        value_text=None,
        unit="mmHg",
        order_id=ORDER_ID,
        recorded_at=now,
        notes="Captured during med pass",
    )
    dbp_vr = SimpleNamespace(
        id=uuid4(),
        resident_id=RES_ID,
        vital_definition_id=DBP_DEF_ID,
        value_numeric=74.0,
        value_text=None,
        unit="mmHg",
        order_id=ORDER_ID,
        recorded_at=now,
        notes="Captured during med pass",
    )
    db = FakeSession(
        execute_rows=[
            [(True, ORG_ID)],
            [(sbp_vr, sbp_def, res, order), (dbp_vr, dbp_def, res, order)],
        ]
    )

    report = await get_vitals_report(
        start_date=date(2026, 12, 1),
        end_date=date(2026, 12, 20),
        resident_id=RES_ID,
        vital_definition_id=None,
        facility_id=FAC_ID,
        db=db,
        ctx=_ctx("rn"),
    )
    assert report.total_readings == 2
    sbp_item = next(i for i in report.items if i.vital_code == "sbp")
    assert sbp_item.bp_display == "118/74 mmHg"

    # Cross-facility request by non-admin RN must be denied with 403
    db_denied = FakeSession()
    with pytest.raises(HTTPException) as exc_info:
        await get_vitals_report(
            start_date=date(2026, 12, 1),
            end_date=date(2026, 12, 20),
            resident_id=None,
            vital_definition_id=None,
            facility_id=OTHER_FAC_ID,
            db=db_denied,
            ctx=_ctx("rn", facility_id=FAC_ID),
        )
    assert exc_info.value.status_code == 403


@pytest.mark.asyncio
async def test_missed_variances_detects_mar_hole_excludes_prn_and_future_and_clears_on_late_entry():
    now = datetime.now(timezone.utc)
    yesterday = (now - timedelta(days=1)).date()
    tomorrow = (now + timedelta(days=1)).date()
    res = _resident()

    sched_order = _order("scheduled")
    sched_order.start_date = yesterday
    sched_order.end_date = None
    sched_order.weekly_weekdays = None
    sched_order.schedules = ["08:00"]

    prn_order = _order("prn")
    prn_order.id = uuid4()
    prn_order.start_date = yesterday
    prn_order.end_date = None
    prn_order.weekly_weekdays = None
    prn_order.schedules = []

    # Case 1: No administration for yesterday's 08:00 slot -> 1 open MAR hole, 0% completion;
    # PRN order and tomorrow's future slot are excluded.
    db_hole = FakeSession(
        execute_rows=[
            [(True, ORG_ID)],
            [(sched_order, res), (prn_order, res)],
            [],  # parts
            [],  # admins
        ]
    )
    rep1 = await get_missed_variances_report(
        start_date=yesterday,
        end_date=tomorrow,
        resident_id=None,
        variance_type="all",
        grace_minutes=60,
        facility_id=FAC_ID,
        db=db_hole,
        ctx=_ctx("rn"),
    )
    assert rep1.summary.open_mar_holes >= 1
    assert any(r.variance_type == "mar_hole" and r.scheduled_date == yesterday for r in rep1.rows)
    assert all(r.scheduled_date != tomorrow for r in rep1.rows)
    assert all(r.order_id != str(prn_order.id) for r in rep1.rows)

    # Case 2: Hole resolved via Late Entry (status='given', is_late_entry=True) -> hole cleared!
    late_entry_admin = SimpleNamespace(
        id=uuid4(),
        order_id=sched_order.id,
        order_part_id=None,
        status="given",
        scheduled_time=datetime(yesterday.year, yesterday.month, yesterday.day, 8, 0, tzinfo=timezone.utc),
        administered_at=now,
        administered_by_name="Jane Doe, RN",
        is_late_entry=True,
        late_entry_reason="Charted late after shift handoff verification",
        notes="Late Entry",
    )
    db_resolved = FakeSession(
        execute_rows=[
            [(True, ORG_ID)],
            [(sched_order, res)],
            [],  # parts
            [late_entry_admin],
        ]
    )
    rep2 = await get_missed_variances_report(
        start_date=yesterday,
        end_date=yesterday,
        resident_id=None,
        variance_type="hole",
        grace_minutes=60,
        facility_id=FAC_ID,
        db=db_resolved,
        ctx=_ctx("rn"),
    )
    assert rep2.summary.expected_slots == 1
    assert rep2.summary.charted_slots == 1
    assert rep2.summary.open_mar_holes == 0
    assert rep2.summary.completion_rate_pct == 100.0
    assert rep2.rows == []
