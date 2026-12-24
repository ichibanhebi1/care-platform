# tests/test_emar_medpass_prn_and_witness.py
# Focused pytest coverage for:
# 1) PRN administration + 60-min follow-up scheduling + effectiveness follow-up recording
# 2) Deduped `prn.followup_overdue` domain-event emission on overdue PRN follow-ups
# 3) Controlled-substance distinct-witness SoD + Argon2id PIN verification + waste audit stamping
#
# Uses FakeSession (no live DB) and synthetic IDs (SYNTH-0001 / SYNTH-0002).

from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException

from backend.app.api.v1.emar import (
    list_due_prn_followups,
    record_administration,
    record_prn_followup,
)
from backend.app.core.domain_events import (
    EVENT_PRN_FOLLOWUP_OVERDUE,
    clear_subscribers,
    register_subscriber,
)
from backend.app.core.security import hash_password
from backend.app.models.core_audit import LedgerEntry
from backend.app.models.emar import MedAdministration
from backend.app.schemas.emar import CreateMedAdministration, PrnFollowup

ORG_ID = UUID("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")
FAC_ID = UUID("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")
RN_ID = UUID("c3333333-4444-5555-6666-777777777777")
WITNESS_RN_ID = UUID("d4444444-5555-6666-7777-888888888888")
MED_AIDE_ID = UUID("bb222222-3333-4444-5555-666666666666")
RES_ID = UUID("99999999-9999-9999-9999-999999999998")
PRN_ORDER_ID = UUID("8e705ba4-8989-4b17-9f86-f1cd83a38b11")
C2_ORDER_ID = UUID("8e705ba4-8989-4b17-9f86-f1cd83a38b22")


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

    def scalar_one_or_none(self):
        return self.rows[0] if self.rows else None

    def mappings(self):
        return self


class FakeSession:
    """Stand-in for AsyncSession. Skips SET LOCAL / set_config audit GUC calls."""

    def __init__(self, execute_rows=None):
        self.queue = list(execute_rows or [])
        self.added = []
        self.executed = []
        self.committed = False
        self.flushed = False
        self.refreshed = []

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

    async def flush(self):
        self.flushed = True

    async def refresh(self, obj):
        if getattr(obj, "created_at", None) is None:
            obj.created_at = datetime.now(timezone.utc)
        self.refreshed.append(obj)


def _prn_order():
    return SimpleNamespace(
        id=PRN_ORDER_ID,
        org_id=ORG_ID,
        facility_id=FAC_ID,
        resident_id=RES_ID,
        medication_name="Acetaminophen",
        strength="500 mg",
        dosage="1 tablet",
        route="PO",
        frequency="PRN q6h",
        order_type="prn",
        schedules=[],
        vitals_hold_rule=None,
        is_controlled=False,
        dea_schedule=None,
        status="active",
        rx_number="RX-550101",
        start_date=date(2026, 12, 20),
    )


def _controlled_order():
    return SimpleNamespace(
        id=C2_ORDER_ID,
        org_id=ORG_ID,
        facility_id=FAC_ID,
        resident_id=RES_ID,
        medication_name="Oxycodone IR",
        strength="5 mg",
        dosage="1 tablet",
        route="PO",
        frequency="q4h PRN",
        order_type="prn",
        schedules=[],
        vitals_hold_rule=None,
        is_controlled=True,
        dea_schedule="C-II",
        status="active",
        rx_number="RX-440812",
        start_date=date(2026, 12, 20),
    )


# ---------------------------------------------------------------------------
# 1. PRN Administration + Follow-Up Recording + Deduped Overdue Event
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_prn_administration_schedules_60min_followup_and_records_outcome():
    order = _prn_order()
    db = FakeSession(execute_rows=[[True], [order]])
    payload = CreateMedAdministration(
        order_id=PRN_ORDER_ID,
        status="given",
        dose_given="500 mg",
        prn_reason="Lower back pain",
        prn_baseline_score=7,
        prn_followup_minutes=60,
        administered_by=RN_ID,
        administered_by_name="Nurse Synth",
    )

    admin_res = await record_administration(payload, db=db, ctx=_ctx(role="rn"))
    assert admin_res.status == "given"
    assert admin_res.prn_reason == "Lower back pain"
    assert admin_res.prn_baseline_score == 7
    assert admin_res.prn_followup_due_at is not None
    delta_mins = (admin_res.prn_followup_due_at - admin_res.administered_at).total_seconds() / 60
    assert 59.0 <= delta_mins <= 61.0
    assert db.committed is True

    # Now record the PRN effectiveness follow-up on that administration
    admin_row = next(obj for obj in db.added if isinstance(obj, MedAdministration))
    db_fu = FakeSession(execute_rows=[[True], [admin_row]])
    fu_payload = PrnFollowup(
        prn_followup_outcome="effective",
        prn_followup_score=2,
        prn_followup_note="Pain reduced from 7/10 to 2/10; resting comfortably.",
    )
    fu_res = await record_prn_followup(
        admin_row.id, fu_payload, db=db_fu, ctx=_ctx(role="rn", user_id=WITNESS_RN_ID)
    )
    assert fu_res.prn_followup_outcome == "effective"
    assert fu_res.prn_followup_score == 2
    assert fu_res.prn_followup_by == WITNESS_RN_ID
    assert fu_res.prn_followup_at is not None

    fu_audit = next(
        e
        for e in db_fu.added
        if isinstance(e, LedgerEntry) and e.event_type == "emar_prn_followup_recorded"
    )
    assert fu_audit.new_values["prn_followup_outcome"] == "effective"
    assert fu_audit.new_values["prn_followup_score"] == 2
    assert fu_audit.new_values["prn_followup_by"] == str(WITNESS_RN_ID)


@pytest.mark.asyncio
async def test_list_due_prn_followups_emits_overdue_domain_event_once_deduped():
    clear_subscribers()
    events = []
    register_subscriber(
        EVENT_PRN_FOLLOWUP_OVERDUE,
        lambda name, payload: events.append((name, payload)),
    )
    try:
        overdue_admin = SimpleNamespace(
            id=uuid4(),
            order_id=PRN_ORDER_ID,
            resident_id=RES_ID,
            dose_given="500 mg",
            prn_reason="Headache",
            prn_baseline_score=6,
            administered_at=datetime.now(timezone.utc) - timedelta(minutes=90),
            prn_followup_due_at=datetime.now(timezone.utc) - timedelta(minutes=30),
            prn_followup_at=None,
            prn_followup_overdue_notified_at=None,
        )
        order = _prn_order()
        resident = SimpleNamespace(id=RES_ID, first_name="Synth", last_name="One", mrn="SYNTH-0001")

        # First poll: emits prn.followup_overdue and stamps prn_followup_overdue_notified_at
        db1 = FakeSession(execute_rows=[[True], [(overdue_admin, order, resident)]])
        due1 = await list_due_prn_followups(facility_id=FAC_ID, db=db1, ctx=_ctx(role="rn"))
        assert len(due1) == 1
        assert due1[0].is_overdue is True
        assert due1[0].overdue_minutes >= 29
        assert len(events) == 1
        assert events[0][0] == EVENT_PRN_FOLLOWUP_OVERDUE
        assert overdue_admin.prn_followup_overdue_notified_at is not None
        assert db1.committed is True

        # Second poll: already stamped -> does NOT re-emit or spam core_audit
        db2 = FakeSession(execute_rows=[[True], [(overdue_admin, order, resident)]])
        due2 = await list_due_prn_followups(facility_id=FAC_ID, db=db2, ctx=_ctx(role="rn"))
        assert len(due2) == 1
        assert len(events) == 1  # still 1, deduped!
        assert db2.committed is False
    finally:
        clear_subscribers()


# ---------------------------------------------------------------------------
# 2. Controlled-Substance Distinct Witness SoD & PIN Verification
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_controlled_blocks_self_witness_sod():
    order = _controlled_order()
    db = FakeSession(execute_rows=[[(True, True)], [order]])
    payload = CreateMedAdministration(
        order_id=C2_ORDER_ID,
        status="given",
        dose_given="5 mg",
        prn_reason="Acute pain",
        witness_user_id=RN_ID,  # same as administering RN!
        witness_pin="123456",
        administered_by=RN_ID,
        administered_by_name="Nurse Synth",
    )

    with pytest.raises(HTTPException) as exc_info:
        await record_administration(payload, db=db, ctx=_ctx(role="rn", user_id=RN_ID))

    assert exc_info.value.status_code == 403
    assert "segregation of duties" in exc_info.value.detail.lower()


@pytest.mark.asyncio
async def test_controlled_blocks_unauthorized_witness_role_and_invalid_pin():
    order = _controlled_order()

    # Case A: unauthorized role (e.g., med_aide not returned by licensed witness query) -> 403
    # Queue: [clinical_enabled, order, recent_given_admins (cooldown check), witness_user]
    db_role = FakeSession(execute_rows=[[(True, True)], [order], [], [None]])
    payload_role = CreateMedAdministration(
        order_id=C2_ORDER_ID,
        status="given",
        dose_given="5 mg",
        prn_reason="Acute pain",
        witness_user_id=MED_AIDE_ID,
        witness_pin="123456",
        administered_by=RN_ID,
        administered_by_name="Nurse Synth",
    )
    with pytest.raises(HTTPException) as exc_role:
        await record_administration(payload_role, db=db_role, ctx=_ctx(role="rn", user_id=RN_ID))
    assert exc_role.value.status_code == 403

    # Case B: licensed witness with wrong PIN -> 403
    witness_user = SimpleNamespace(
        id=WITNESS_RN_ID,
        full_name="Witness RN",
        email="witness@willowbrook.synth",
        pin_hash=hash_password("998877"),
        password_hash=None,
    )
    db_pin = FakeSession(execute_rows=[[(True, True)], [order], [], [witness_user]])
    payload_pin = CreateMedAdministration(
        order_id=C2_ORDER_ID,
        status="given",
        dose_given="5 mg",
        prn_reason="Acute pain",
        witness_user_id=WITNESS_RN_ID,
        witness_pin="000000",  # wrong PIN
        administered_by=RN_ID,
        administered_by_name="Nurse Synth",
    )
    with pytest.raises(HTTPException) as exc_pin:
        await record_administration(payload_pin, db=db_pin, ctx=_ctx(role="rn", user_id=RN_ID))
    assert exc_pin.value.status_code == 403
    assert "invalid witness" in exc_pin.value.detail.lower()


@pytest.mark.asyncio
async def test_controlled_allows_valid_distinct_licensed_witness_and_stamps_audit():
    order = _controlled_order()
    witness_user = SimpleNamespace(
        id=WITNESS_RN_ID,
        full_name="Hannah Witness, RN",
        email="hannah@willowbrook.synth",
        pin_hash=hash_password("291844"),
        password_hash=None,
    )
    db = FakeSession(execute_rows=[[(True, True)], [order], [], [witness_user]])
    payload = CreateMedAdministration(
        order_id=C2_ORDER_ID,
        status="given",
        dose_given="2.5 mg (0.5 tab)",
        prn_reason="Breakthrough pain",
        prn_baseline_score=8,
        witness_user_id=WITNESS_RN_ID,
        witness_pin="291844",
        waste_quantity="2.5 mg (0.5 tab)",
        waste_reason="Half-tablet dose ordered",
        administered_by=RN_ID,
        administered_by_name="Nurse Synth",
    )

    res = await record_administration(payload, db=db, ctx=_ctx(role="rn", user_id=RN_ID))
    assert res.status == "given"
    assert res.witness_user_id == WITNESS_RN_ID
    assert res.witness_name == "Hannah Witness, RN"
    assert res.witnessed_at is not None
    assert res.waste_quantity == "2.5 mg (0.5 tab)"
    assert res.waste_reason == "Half-tablet dose ordered"
    assert db.committed is True

    audit_entry = next(
        e
        for e in db.added
        if isinstance(e, LedgerEntry) and e.event_type == "emar_administration_recorded"
    )
    assert audit_entry.approver_id == WITNESS_RN_ID
    assert audit_entry.new_values["witness_user_id"] == str(WITNESS_RN_ID)
    assert audit_entry.new_values["waste_quantity"] == "2.5 mg (0.5 tab)"
    assert audit_entry.new_values["witnessed_at"] is not None
