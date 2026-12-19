# tests/test_emar_schedule_and_search.py
# Tests for Step 10F: order schedule update (PATCH /emar/orders/{id}/schedule)
# and the RBAC-scoped global search (GET /api/v1/search).
#
# Direct endpoint calls with a FakeSession, mirroring the style of
# tests/test_emar_med_pass_and_interfaces.py (no TestClient, no live DB).

from datetime import date, datetime, timezone
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from types import SimpleNamespace

from backend.app.api.v1.emar import (
    update_medication_order_schedule,
    EMAR_ORDER_ROLES,
    normalize_schedule_times,
    EmarScheduleUpdate,
)
from backend.app.api.v1.search import (
    global_search,
    EMAR_READ_ROLES,
)
from backend.app.core.rbac import require_any_role
from backend.app.models.core_audit import LedgerEntry

ORG_ID = UUID("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")
FAC_ID = UUID("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")
OTHER_FAC = UUID("cccccccc-cccc-cccc-cccc-cccccccccccc")
CLINICIAN_ID = UUID("c3333333-4444-5555-6666-777777777777")  # rn at Willowbrook
MED_AIDE_ID = UUID("bb222222-3333-4444-5555-666666666666")
ORDER_ID = UUID("8e705ba4-8989-4b17-9f86-f1cd83a38b48")  # Methotrexate (Willowbrook)
RES_ID = UUID("99999999-9999-9999-9999-999999999998")  # Test Custom


def _ctx(role="rn", user_id=CLINICIAN_ID, facility_id=FAC_ID):
    return {
        "user_id": str(user_id),
        "org_id": str(ORG_ID),
        "facility_id": str(facility_id),
        "role": role,
        "session_id": str(uuid4()),
        "source_channel": "api",
    }


def _order(
    id_val=ORDER_ID,
    facility_id=FAC_ID,
    schedules=None,
    weekly_weekdays=None,
    is_controlled=False,
    dea_schedule=None,
):
    return SimpleNamespace(
        id=id_val,
        org_id=ORG_ID,
        facility_id=facility_id,
        resident_id=RES_ID,
        inbound_order_id=None,
        order_source="manual_entry",
        medication_name="Methotrexate",
        ndc=None,
        strength="2.5 mg",
        dosage="2.5 mg tablets",
        route="PO",
        frequency="once weekly",
        order_type="scheduled",
        schedules=schedules if schedules is not None else ["08:00", "08:00", "08:00", "08:00"],
        sliding_scale=None,
        vitals_hold_rule=None,
        is_controlled=is_controlled,
        dea_schedule=dea_schedule or ("C-II" if is_controlled else None),
        instructions=None,
        prescriber_name=None,
        start_date=date(2026, 12, 19),
        end_date=None,
        status="active",
        rx_number="RX-440606",
        weekly_weekdays=weekly_weekdays,
        signed_off_by=None,
        signed_off_at=None,
        lyric_assisted=False,
        reviewed_by=None,
        reviewed_at=None,
        required_vital_ids=[],
        created_by=CLINICIAN_ID,
        created_at=datetime.now(timezone.utc),
        updated_at=datetime.now(timezone.utc),
    )


def _part(order_id=ORDER_ID):
    return SimpleNamespace(
        id=uuid4(),
        org_id=ORG_ID,
        facility_id=FAC_ID,
        order_id=order_id,
        part_number=1,
        tq1_sequence=1,
        part_label="TQ1-1 Routine",
        part_type="scheduled",
        dose="2.5 mg",
        frequency="once weekly",
        scheduled_times=["08:00", "08:00", "08:00", "08:00"],
        part_instructions="Take once weekly.",
        prn_indication=None,
        hold_rules=None,
        max_24h_dose_amount=None,
        max_24h_dose_unit=None,
        start_date=date(2026, 12, 19),
        end_date=None,
        weekly_weekdays=["Mon"],
        status="active",
        created_at=datetime.now(timezone.utc),
        updated_at=datetime.now(timezone.utc),
    )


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
    """Stand-in for AsyncSession. execute() returns queued rows in order."""

    def __init__(self, execute_rows=None):
        self.queue = list(execute_rows or [])
        self.added = []
        self.executed = []
        self.committed = False
        self.flushed = False
        self.refreshed = []

    async def execute(self, stmt, params=None):
        self.executed.append((stmt, params))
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
        self.refreshed.append(obj)


# ---------------------------------------------------------------------------
# normalize_schedule_times (stored-slot normalization used by board builder)
# ---------------------------------------------------------------------------


def test_normalize_schedule_times_dedupe_and_sort():
    assert normalize_schedule_times(["08:00", "08:00", "08:00"]) == ["08:00"]
    assert normalize_schedule_times(["17:00", "08:00"]) == ["08:00", "17:00"]
    assert normalize_schedule_times(["bad", "25:00", "", "08:00", 99]) == ["08:00"]
    assert normalize_schedule_times(None) == []
    assert normalize_schedule_times([]) == []


# ---------------------------------------------------------------------------
# PATCH /emar/orders/{order_id}/schedule
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_update_schedule_dedupes_and_writes_audit():
    """RN updates the Methotrexate once-weekly schedule: dupes collapse,
    a core_audit ledger entry with the reason is written, parts mirror the change."""
    order = _order(schedules=["08:00", "08:00", "08:00", "08:00"], weekly_weekdays=["Mon"])
    part = _part()
    db = FakeSession(
        execute_rows=[
            [SimpleNamespace(clinical_enabled=True)],  # facility select
            [order],  # order select
            [],  # apply_audit_context SET
            [part],  # parts select
            [],  # apply_audit_context RESET
            [part],  # re-fetch parts
        ]
    )
    data = await update_medication_order_schedule(
        ORDER_ID,
        EmarScheduleUpdate(
            scheduled_times=["09:00", "17:00", "09:00"],
            weekly_weekdays=["Mon", "Wed"],
            start_date=date(2026, 12, 19),
            end_date=None,
            reason="Resident requested time change",
        ),
        db,
        _ctx(),
    )

    assert data.schedules == ["09:00", "17:00"], data.schedules
    assert data.weekly_weekdays == ["Mon", "Wed"]
    assert data.parts[0].scheduled_times == ["09:00", "17:00"]
    assert data.parts[0].weekly_weekdays == ["Mon", "Wed"]
    assert db.committed and db.flushed

    entries = [e for e in db.added if isinstance(e, LedgerEntry)]
    assert len(entries) == 1
    e = entries[0]
    assert e.event_type == "emar_order_schedule_updated"
    assert e.reason_code == "Resident requested time change"
    assert e.table_name == "core_emar.medication_orders"
    assert e.record_id == ORDER_ID
    assert e.operation == "UPDATE"
    assert e.new_values["reason"] == "Resident requested time change"
    assert e.new_values["changed_fields"] == ["scheduled_times", "weekly_weekdays"]
    assert e.new_values["schedules"] == ["09:00", "17:00"]
    assert e.new_values["weekly_weekdays"] == ["Mon", "Wed"]


@pytest.mark.asyncio
async def test_update_schedule_invalid_time_400():
    order = _order()
    db = FakeSession(execute_rows=[[SimpleNamespace(clinical_enabled=True)], [order]])
    with pytest.raises(HTTPException) as exc:
        await update_medication_order_schedule(
            ORDER_ID,
            EmarScheduleUpdate(scheduled_times=["25:00"], reason="x"),
            db,
            _ctx(),
        )
    assert exc.value.status_code == 400
    assert not db.committed


@pytest.mark.asyncio
async def test_update_schedule_reason_required():
    with pytest.raises(ValidationError):
        EmarScheduleUpdate(scheduled_times=["09:00"])


@pytest.mark.asyncio
async def test_update_schedule_order_not_found_404():
    db = FakeSession(
        execute_rows=[
            [SimpleNamespace(clinical_enabled=True)],
            [],  # no order at this facility
        ]
    )
    with pytest.raises(HTTPException) as exc:
        await update_medication_order_schedule(
            ORDER_ID,
            EmarScheduleUpdate(scheduled_times=["09:00"], reason="x"),
            db,
            _ctx(),
        )
    assert exc.value.status_code == 404


# ---------------------------------------------------------------------------
# RBAC gating (derive from session/JWT, never client-supplied filters)
# ---------------------------------------------------------------------------


def _dep(roles):
    return require_any_role(roles).dependency


class _StrictCtx:
    """Context that denies every role check (e.g. billing / family persona)."""

    def require_any_role(self, roles):
        raise HTTPException(status_code=403, detail="role not permitted")


class _PermissiveCtx:
    def require_any_role(self, roles):
        return None


def test_schedule_endpoint_denies_restricted_role():
    with pytest.raises(HTTPException) as exc:
        _dep(EMAR_ORDER_ROLES)(_StrictCtx())
    assert exc.value.status_code == 403


def test_schedule_endpoint_allows_emar_role():
    result = _dep(EMAR_ORDER_ROLES)(_PermissiveCtx())
    assert result is not None  # dependency returns the ctx when the role check passes


def test_search_endpoint_denies_restricted_role():
    with pytest.raises(HTTPException) as exc:
        _dep(EMAR_READ_ROLES)(_StrictCtx())
    assert exc.value.status_code == 403


# ---------------------------------------------------------------------------
# GET /api/v1/search
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_search_resident_by_name_and_mrn():
    row = {
        "id": RES_ID,
        "mrn": "CUSTOM-MRN",
        "name": "Test Custom",
        "preferred_name": None,
        "room_number": "AL-102",
        "bed_label": "A",
        "wing_name": "Maple Wing",
        "facility_name": "Willowbrook Main Campus",
        "facility_id": FAC_ID,
    }
    db = FakeSession(execute_rows=[[row], []])  # residents query, then medications query
    data = await global_search("custom", 8, db, _ctx(role="rn"))

    assert data.query == "custom"
    assert any(r.id == str(RES_ID) and r.mrn == "CUSTOM-MRN" for r in data.residents)
    assert data.residents[0].room == "AL-102 · A"
    assert data.residents[0].wing == "Maple Wing"


@pytest.mark.asyncio
async def test_search_medication_visible_to_clinical_role():
    order = _order(is_controlled=False)
    row = {
        "order_id": ORDER_ID,
        "medication_name": "Methotrexate",
        "generic_name": None,
        "rx_number": "RX-440606",
        "dea_schedule": None,
        "is_controlled": False,
        "status": "active",
        "order_type": "scheduled",
        "frequency": "once weekly",
        "schedules": ["08:00", "08:00"],
        "weekly_weekdays": ["Mon"],
        "vitals_hold_rule": None,
        "instructions": "Take once weekly.",
        "prescriber_name": "Dr. Chen",
        "strength": "2.5 mg",
        "dosage": "2.5 mg tablets",
        "route": "PO",
        "resident_id": RES_ID,
        "resident_name": "Test Custom",
        "resident_mrn": "CUSTOM-MRN",
        "facility_name": "Willowbrook Main Campus",
    }
    db = FakeSession(execute_rows=[[], [row]])
    data = await global_search("methotrexate", 8, db, _ctx(role="rn"))

    assert len(data.medications) == 1
    m = data.medications[0]
    assert m.medication_name == "Methotrexate"
    assert m.rx_number == "RX-440606"
    assert m.is_controlled is False
    assert m.status == "active"
    assert m.schedules == ["08:00"]
    assert m.weekly_weekdays == ["Mon"]


@pytest.mark.asyncio
async def test_search_medication_controlled_visible_to_rn_hidden_from_med_aide():
    row = {
        "order_id": ORDER_ID,
        "medication_name": "Oxycodone IR",
        "generic_name": None,
        "rx_number": "RX-440404",
        "dea_schedule": "C-II",
        "is_controlled": True,
        "status": "active",
        "order_type": "scheduled",
        "frequency": "every 4 hours",
        "schedules": ["08:00", "12:00", "16:00", "20:00"],
        "weekly_weekdays": None,
        "vitals_hold_rule": None,
        "instructions": "Take with food.",
        "prescriber_name": "Dr. Chen",
        "strength": "5 mg",
        "dosage": "1 tablet",
        "route": "PO",
        "resident_id": RES_ID,
        "resident_name": "Test Custom",
        "resident_mrn": "CUSTOM-MRN",
        "facility_name": "Willowbrook Main Campus",
    }
    # RN (controlled OK) sees it
    db_rn = FakeSession(execute_rows=[[], [row]])
    data_rn = await global_search("oxycodone", 8, db_rn, _ctx(role="rn", user_id=CLINICIAN_ID))
    assert len(data_rn.medications) == 1
    assert data_rn.medications[0].dea_schedule == "C-II"

    # med_aide (no controlled-substance rights) must not see it:
    # the medications query must carry the controlled-substance filter with
    # controlled_ok=False for this role.
    db_ma = FakeSession(execute_rows=[[], [row]])
    data_ma = await global_search("oxycodone", 8, db_ma, _ctx(role="med_aide", user_id=MED_AIDE_ID))
    # FakeSession bypasses WHERE, so the row is returned; assert the enforced
    # SQL filter + bound flag instead (evaluated by Postgres in production).
    med_stmt = next(
        (s for s, _ in db_ma.executed if "core_emar.medication_orders" in str(s)),
        None,
    )
    assert med_stmt is not None
    assert "NOT mo.is_controlled" in str(med_stmt)
    med_params = next(p for s, p in db_ma.executed if "core_emar.medication_orders" in str(s))
    assert med_params is not None and med_params.get("controlled_ok") is False


@pytest.mark.asyncio
async def test_search_medication_controlled_visible_to_rn_with_rows():
    row = {
        "order_id": ORDER_ID,
        "medication_name": "Oxycodone IR",
        "generic_name": None,
        "rx_number": "RX-440404",
        "dea_schedule": "C-II",
        "is_controlled": True,
        "status": "active",
        "order_type": "scheduled",
        "frequency": "every 4 hours",
        "schedules": ["08:00", "12:00", "16:00", "20:00"],
        "weekly_weekdays": None,
        "vitals_hold_rule": None,
        "instructions": "Take with food.",
        "prescriber_name": "Dr. Chen",
        "strength": "5 mg",
        "dosage": "1 tablet",
        "route": "PO",
        "resident_id": RES_ID,
        "resident_name": "Test Custom",
        "resident_mrn": "CUSTOM-MRN",
        "facility_name": "Willowbrook Main Campus",
    }
    db = FakeSession(execute_rows=[[], [row]])
    data = await global_search("oxycodone", 8, db, _ctx(role="rn"))
    assert len(data.medications) == 1
    assert data.medications[0].dea_schedule == "C-II"
