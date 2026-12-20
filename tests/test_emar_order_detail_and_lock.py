# tests/test_emar_order_detail_and_lock.py
# Pytest coverage for:
#   1) Two-identifier pharmacy ingest matcher conflict rejection ("Vance, Eleanor" vs "Arthur Mercer")
#   2) Rx number search resolution with and without RX- prefix ("RX-440812" and "440812")
#   3) Order Detail endpoint (change_log + admin_history + PHI_READ + is_clinically_locked)
#   4) 3-Stage Edit Lock on PATCH /api/v1/emar/orders/{order_id}
#      (200 when 0 admins, 409 Conflict for clinical fields when >= 1 admin, 200 for is_related_med)

from datetime import date, datetime, timezone
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException

from backend.app.api.v1.emar import (
    corroborate_resident_identity,
    get_medication_order_detail,
    ingest_pharmacy_order,
    update_medication_order,
)
from backend.app.api.v1.search import (
    _search_medications,
    _search_pending_orders,
)
from backend.app.models.core_audit import LedgerEntry
from backend.app.schemas.emar import EmarOrderUpdate, IngestPharmacyOrder

ORG_ID = UUID("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")
FAC_ID = UUID("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")
RN_ID = UUID("c3333333-4444-5555-6666-777777777777")
RES_ID = UUID("99999999-9999-9999-9999-999999999998")
ORDER_ID = UUID("8e705ba4-8989-4b17-9f86-f1cd83a38b48")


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

    def scalar(self):
        return self.rows[0] if self.rows else 0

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
        if getattr(obj, "updated_at", None) is None:
            obj.updated_at = datetime.now(timezone.utc)
        self.refreshed.append(obj)


def _sample_order():
    now = datetime.now(timezone.utc)
    return SimpleNamespace(
        id=ORDER_ID,
        org_id=ORG_ID,
        facility_id=FAC_ID,
        resident_id=RES_ID,
        inbound_order_id=None,
        order_source="hl7_rde",
        medication_name="Tramadol HCl",
        ndc="000093-0058-01",
        strength="50 mg",
        dosage="1 tablet",
        route="PO",
        frequency="twice daily",
        order_type="scheduled",
        schedules=["08:00", "20:00"],
        sliding_scale=None,
        vitals_hold_rule=None,
        is_controlled=True,
        dea_schedule="C-IV",
        instructions="Take 1 tablet by mouth twice daily",
        prescriber_name="Dr. Alan Reed",
        start_date=date(2026, 12, 15),
        end_date=None,
        weekly_weekdays=None,
        status="active",
        is_related_med=False,
        rx_number="RX-440812",
        signed_off_by=None,
        signed_off_at=None,
        lyric_assisted=False,
        reviewed_by=None,
        reviewed_at=None,
        required_vital_ids=[],
        created_by=RN_ID,
        created_at=now,
        updated_at=now,
    )


# ---------------------------------------------------------------------------
# 1. Two-Identifier Matcher Conflict Rejection
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_two_identifier_matcher_rejects_vance_vs_arthur_mercer_collision():
    arthur = SimpleNamespace(
        id=RES_ID,
        first_name="Arthur",
        last_name="Mercer",
        preferred_name="Art",
        mrn="SYNTH-0001",
        date_of_birth=date(1942, 6, 10),
    )
    ok, conflict = corroborate_resident_identity(arthur, "Vance, Eleanor", "1948-03-12")
    assert ok is False
    assert conflict is not None
    assert "Arthur Mercer" in conflict

    # Full ingest flow: crosswalk hits Arthur Mercer, but inbound name is "Vance, Eleanor"
    # -> MUST stay unmatched with match_conflict warning (no silent auto-match!)
    link = SimpleNamespace(resident_id=RES_ID)
    db = FakeSession(execute_rows=[[True], [link], [arthur]])
    ingest = IngestPharmacyOrder(
        pharmacy_source="FrameworkLTC",
        hl7_message_type="RDE^O11",
        external_order_id="FW-9001",
        external_patient_id="SYNTH-0001",
        patient_name_raw="Vance, Eleanor",
        patient_dob_raw="1948-03-12",
        medication_name="Lisinopril",
        strength="10 mg",
        dosage="1 tablet",
        route="PO",
        frequency="daily",
        raw_sig="Take 1 tablet daily",
    )
    res = await ingest_pharmacy_order(ingest, db=db, ctx=_ctx("rn"))
    assert res.resident_id is None
    assert res.status == "unmatched"
    assert res.match_conflict is not None
    assert "Vance, Eleanor" in res.match_conflict


# ---------------------------------------------------------------------------
# 2. Rx Number Search Resolution ("RX-440812" and "440812")
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_search_matches_rx_number_with_or_without_rx_prefix():
    med_row = {
        "order_id": ORDER_ID,
        "medication_name": "Tramadol HCl",
        "generic_name": None,
        "rx_number": "RX-440812",
        "dea_schedule": "C-IV",
        "is_controlled": True,
        "status": "active",
        "order_type": "scheduled",
        "frequency": "twice daily",
        "schedules": ["08:00", "20:00"],
        "weekly_weekdays": None,
        "vitals_hold_rule": None,
        "instructions": "Take 1 tablet by mouth twice daily",
        "prescriber_name": "Dr. Alan Reed",
        "strength": "50 mg",
        "dosage": "1 tablet",
        "route": "PO",
        "resident_id": RES_ID,
        "resident_name": "Eleanor Vance",
        "resident_mrn": "SYNTH-0001",
        "facility_name": "Willowbrook Main Campus",
    }
    for query in ("RX-440812", "440812"):
        db = FakeSession(execute_rows=[[med_row]])
        meds = await _search_medications(db, _ctx("rn"), query, 8)
        assert len(meds) == 1
        assert meds[0].rx_number == "RX-440812"
        stmt, params = db.executed[0]
        assert "REGEXP_REPLACE" in str(stmt)
        assert params["rx_like"] == "%440812%"

        db_p = FakeSession(execute_rows=[[]])
        await _search_pending_orders(db_p, _ctx("rn"), query, 8)
        p_stmt, p_params = db_p.executed[0]
        assert "REGEXP_REPLACE" in str(p_stmt)
        assert p_params["rx_like"] == "%440812%"


# ---------------------------------------------------------------------------
# 3. Order Detail (Change Log + Admin History) & 3-Stage Edit Lock
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_order_detail_returns_change_log_admin_history_and_lock_state():
    order = _sample_order()
    now = datetime.now(timezone.utc)
    admin_row = SimpleNamespace(
        id=uuid4(),
        org_id=ORG_ID,
        facility_id=FAC_ID,
        resident_id=RES_ID,
        order_id=ORDER_ID,
        order_part_id=None,
        scheduled_time=now,
        administered_at=now,
        client_recorded_at=now,
        offline_recorded=False,
        idempotency_key=uuid4(),
        status="given",
        dose_given="50 mg",
        vitals_snapshot=None,
        hold_override_reason=None,
        witness_user_id=None,
        witness_name="Hannah Witness, RN",
        witnessed_at=now,
        waste_quantity=None,
        waste_reason=None,
        prn_reason=None,
        prn_baseline_score=None,
        prn_followup_due_at=None,
        prn_followup_outcome=None,
        prn_followup_score=None,
        prn_followup_note=None,
        prn_followup_by=None,
        prn_followup_at=None,
        notes=None,
        is_late_entry=False,
        late_entry_reason=None,
        administered_by=RN_ID,
        administered_by_name="Jane Doe, RN",
        created_at=now,
    )
    hl7_ledger = SimpleNamespace(
        event_id=uuid4(),
        event_type="inbound_order_accepted",
        source_channel="hl7",
        actor_role="rn",
        reason_code=None,
        old_values={},
        new_values={"action": "link_and_accept", "pharmacy_source": "FrameworkLTC", "strength": "50 mg"},
        created_at=now,
    )
    manual_ledger = SimpleNamespace(
        event_id=uuid4(),
        event_type="emar_order_updated",
        source_channel="web",
        actor_role="rn",
        reason_code="Linked companion med",
        old_values={"is_related_med": False},
        new_values={
            "action": "update_medication_order",
            "actor_name": "Jane Doe, RN",
            "changes": [{"field": "is_related_med", "from_value": False, "to_value": True}],
        },
        created_at=now,
    )
    # Queue: order -> parts -> admins -> ledger entries
    db = FakeSession(execute_rows=[[order], [], [admin_row], [manual_ledger, hl7_ledger]])
    detail = await get_medication_order_detail(ORDER_ID, db=db, ctx=_ctx("rn"))

    assert detail.administration_count == 1
    assert detail.is_clinically_locked is True
    assert len(detail.admin_history) == 1
    assert len(detail.change_log) == 2
    assert detail.change_log[0].actor_type == "manual_user"
    assert detail.change_log[0].changes[0].field == "is_related_med"
    assert detail.change_log[1].actor_type == "pharmacy_interface"
    assert "FrameworkLTC" in detail.change_log[1].actor_label
    # PHI_READ logged
    assert any(isinstance(e, LedgerEntry) and e.event_type == "PHI_READ" for e in db.added)


@pytest.mark.asyncio
async def test_three_stage_edit_lock_allows_zero_admins_blocks_clinical_when_locked_allows_related():
    # Stage 1: 0 administrations -> clinical edits succeed (200)
    order_unlocked = _sample_order()
    db_0 = FakeSession(execute_rows=[[order_unlocked], [0]])
    updated = await update_medication_order(
        ORDER_ID,
        EmarOrderUpdate(strength="100 mg", reason="Corrected initial strength before first pass"),
        db=db_0,
        ctx=_ctx("rn"),
    )
    assert updated.strength == "100 mg"
    assert db_0.committed is True

    # Stage 2: >= 1 administration -> clinical field edit returns 409 Conflict
    order_locked = _sample_order()
    db_locked = FakeSession(execute_rows=[[order_locked], [2]])
    with pytest.raises(HTTPException) as exc_info:
        await update_medication_order(
            ORDER_ID,
            EmarOrderUpdate(strength="100 mg", reason="Attempted edit after MAR admin"),
            db=db_locked,
            ctx=_ctx("rn"),
        )
    assert exc_info.value.status_code == 409
    assert "locked" in exc_info.value.detail.lower()

    # Stage 3: >= 1 administration -> is_related_med update STILL allowed (200)
    db_rel = FakeSession(execute_rows=[[order_locked], [2]])
    res_rel = await update_medication_order(
        ORDER_ID,
        EmarOrderUpdate(is_related_med=True, reason="Marked as companion order"),
        db=db_rel,
        ctx=_ctx("rn"),
    )
    assert res_rel.id == ORDER_ID
    assert order_locked.is_related_med is True
    assert db_rel.committed is True
