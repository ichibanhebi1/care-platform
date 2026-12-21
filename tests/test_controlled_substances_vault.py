# tests/test_controlled_substances_vault.py
# Track 1 (Migration 039): Controlled Substances & C-II Narcotics Vault + Station/Cart Inline Rename
# Covers:
#   1. Receiving a controlled card with valid witness Shift PIN vs. self-witness (400) & invalid PIN (403)
#   2. Logging waste/destruction, balance deduction, negative-balance prevention (400), auto-depletion at 0
#   3. Shift-to-shift cart count: balanced pass vs. mismatch auto-opening discrepancy & audit ledger entry
#   4. Discrepancy resolution RBAC (rn/med_aide -> 403; director_nursing/facility_admin -> 200)
#   5. Station & Cart inline rename PATCH endpoints (audit logging old_name/new_name + RBAC)

from datetime import datetime, timezone
from decimal import Decimal
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException

from backend.app.api.v1.controlled_vault import (
    ReceiveControlledCardRequest,
    ResolveDiscrepancyRequest,
    ShiftCountLineInput,
    ShiftCountSubmitRequest,
    WasteControlledCardRequest,
    receive_controlled_card,
    record_controlled_waste,
    resolve_controlled_discrepancy,
    submit_shift_count,
)
from backend.app.api.v1.hierarchy import (
    MedCartUpdate,
    NursingStationUpdate,
    update_med_cart,
    update_nursing_station,
)
from backend.app.core.security import hash_password
from backend.app.models.core_audit import LedgerEntry

ORG_ID = UUID("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")
FAC_ID = UUID("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")
CART_ID = UUID("cccccccc-cccc-cccc-cccc-cccccccccccc")
STATION_ID = UUID("dddddddd-dddd-dddd-dddd-dddddddddddd")
RESIDENT_ID = UUID("11111111-1111-1111-1111-111111111111")
CARD_ID = UUID("c2000000-0000-0000-0000-000000000001")
DISC_ID = UUID("c2000000-0000-0000-0000-000000000099")
RN_USER_ID = UUID("20000000-0000-0000-0000-000000000001")
WITNESS_USER_ID = UUID("20000000-0000-0000-0000-000000000002")
DON_USER_ID = UUID("20000000-0000-0000-0000-000000000003")


class FakeResult:
    def __init__(self, rows=None, rowcount=1):
        self.rows = list(rows or [])
        self.rowcount = rowcount

    def scalars(self):
        return self

    def all(self):
        return list(self.rows)

    def first(self):
        return self.rows[0] if self.rows else None

    def scalar_one_or_none(self):
        return self.rows[0] if self.rows else None

    def scalar(self):
        return self.rows[0] if self.rows else None


class FakeSession:
    def __init__(self, execute_results=None):
        self.queue = list(execute_results or [])
        self.added = []
        self.executed_sql = []
        self.committed = False

    async def execute(self, stmt, params=None):
        self.executed_sql.append((str(stmt), params))
        sql = str(stmt).lower()
        if "set_config" in sql or "set local" in sql:
            return FakeResult([])
        if not self.queue:
            return FakeResult([])
        nxt = self.queue.pop(0)
        if isinstance(nxt, FakeResult):
            return nxt
        return FakeResult(nxt)

    def add(self, obj):
        self.added.append(obj)

    async def flush(self):
        return None

    async def commit(self):
        self.committed = True

    async def rollback(self):
        return None


def _make_ctx(user_id: UUID, role: str, *, pin_plain: str = "2468", facility_id=FAC_ID):
    user = SimpleNamespace(
        id=user_id,
        org_id=ORG_ID,
        email=f"{role}@synth.test",
        full_name=f"SYNTH {role.upper()}",
        is_active=True,
        is_platform_staff=(role == "platform_super_admin"),
        platform_role=(role if role == "platform_super_admin" else None),
        pin_hash=hash_password(pin_plain),
    )
    return SimpleNamespace(
        user_id=user_id,
        org_id=ORG_ID,
        facility_id=facility_id,
        role=role,
        session_id=uuid4(),
        source_channel="web",
        user=user,
    )


def _make_witness(user_id: UUID = WITNESS_USER_ID, pin_plain: str = "1357"):
    return SimpleNamespace(
        id=user_id,
        org_id=ORG_ID,
        email="witness@synth.test",
        full_name="SYNTH Witness RN",
        is_active=True,
        pin_hash=hash_password(pin_plain),
    )


# ---------------------------------------------------------------------------
# 1. Receive Controlled Card: Valid Witness vs. Self-Witness (400) & Bad PIN (403)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_receive_controlled_card_sod_and_witness_pin():
    rn_ctx = _make_ctx(RN_USER_ID, "rn", pin_plain="2468")
    witness = _make_witness(WITNESS_USER_ID, pin_plain="1357")

    # Happy path: distinct witness + valid Shift PIN
    db_ok = FakeSession(execute_results=[[witness], [], []])
    card = await receive_controlled_card(
        payload=ReceiveControlledCardRequest(
            cart_id=CART_ID,
            resident_id=RESIDENT_ID,
            medication_name="Oxycodone HCl",
            strength="5 mg",
            dea_schedule="II",
            initial_quantity=30,
            witness_email="witness@synth.test",
            witness_pin="1357",
        ),
        db=db_ok,
        ctx=rn_ctx,
    )
    assert card.dea_schedule == "II"
    assert card.current_balance == 30.0
    assert card.witnessed_by == WITNESS_USER_ID
    assert db_ok.committed is True
    assert any(
        isinstance(e, LedgerEntry) and e.event_type == "controlled_card_received"
        for e in db_ok.added
    )

    # Self-witness rejection -> HTTP 400
    self_witness = _make_witness(RN_USER_ID, pin_plain="2468")
    with pytest.raises(HTTPException) as exc_self:
        await receive_controlled_card(
            payload=ReceiveControlledCardRequest(
                cart_id=CART_ID,
                resident_id=RESIDENT_ID,
                medication_name="Oxycodone HCl",
                dea_schedule="II",
                initial_quantity=30,
                witness_user_id=RN_USER_ID,
                witness_pin="2468",
            ),
            db=FakeSession(execute_results=[[self_witness]]),
            ctx=rn_ctx,
        )
    assert exc_self.value.status_code == 400

    # Invalid witness PIN -> HTTP 403
    with pytest.raises(HTTPException) as exc_pin:
        await receive_controlled_card(
            payload=ReceiveControlledCardRequest(
                cart_id=CART_ID,
                resident_id=RESIDENT_ID,
                medication_name="Oxycodone HCl",
                dea_schedule="II",
                initial_quantity=30,
                witness_user_id=WITNESS_USER_ID,
                witness_pin="9999",
            ),
            db=FakeSession(execute_results=[[witness]]),
            ctx=rn_ctx,
        )
    assert exc_pin.value.status_code == 403


# ---------------------------------------------------------------------------
# 2. Waste / Destruction: Negative Balance Guard (400) & Auto-Depletion at 0
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_controlled_waste_deduction_negative_guard_and_auto_deplete():
    rn_ctx = _make_ctx(RN_USER_ID, "rn")
    witness = _make_witness(WITNESS_USER_ID, pin_plain="1357")
    now = datetime.now(timezone.utc)

    card_row = (
        CARD_ID, ORG_ID, FAC_ID, CART_ID, RESIDENT_ID, None,
        "Oxycodone HCl", "5 mg", "Tablet", "II",
        "RX-1001", "LOT-A", None,
        Decimal("30.00"), Decimal("2.00"), "tablet", False,
        "active", now, RN_USER_ID, WITNESS_USER_ID,
    )

    # Attempting to waste 5 when balance is 2 -> HTTP 400
    with pytest.raises(HTTPException) as exc_neg:
        await record_controlled_waste(
            card_id=CARD_ID,
            payload=WasteControlledCardRequest(
                quantity_wasted=5,
                reason="Over-waste attempt",
                witness_user_id=WITNESS_USER_ID,
                witness_pin="1357",
            ),
            db=FakeSession(execute_results=[[witness], [card_row]]),
            ctx=rn_ctx,
        )
    assert exc_neg.value.status_code == 400

    # Wasting remaining 2 -> balance hits 0 and status auto-marks 'depleted'
    db_dep = FakeSession(execute_results=[[witness], [card_row], [], []])
    updated = await record_controlled_waste(
        card_id=CARD_ID,
        payload=WasteControlledCardRequest(
            quantity_wasted=2,
            reason="Discontinued resident partial blister destroyed",
            witness_user_id=WITNESS_USER_ID,
            witness_pin="1357",
        ),
        db=db_dep,
        ctx=rn_ctx,
    )
    assert updated.current_balance == 0.0
    assert updated.status == "depleted"
    assert db_dep.committed is True
    assert any(
        isinstance(e, LedgerEntry) and e.event_type == "waste_destroyed"
        for e in db_dep.added
    )


# ---------------------------------------------------------------------------
# 3. Shift-to-Shift Cart Count: Balanced vs. Mismatch Opening Discrepancy
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_shift_count_balanced_vs_discrepancy_flagged():
    rn_ctx = _make_ctx(RN_USER_ID, "rn")
    witness = _make_witness(WITNESS_USER_ID, pin_plain="1357")

    # Balanced pass (expected 24 == counted 24)
    db_bal = FakeSession(execute_results=[[witness], [(CARD_ID, Decimal("24.00"))], [], []])
    res_bal = await submit_shift_count(
        payload=ShiftCountSubmitRequest(
            cart_id=CART_ID,
            shift_label="Day -> Evening",
            counts=[ShiftCountLineInput(card_id=CARD_ID, counted_qty=24)],
            witness_user_id=WITNESS_USER_ID,
            witness_pin="1357",
        ),
        db=db_bal,
        ctx=rn_ctx,
    )
    assert res_bal.status == "balanced"
    assert res_bal.discrepancy_count == 0
    assert res_bal.opened_discrepancy_ids == []

    # Mismatch (expected 24 != counted 22) -> discrepancy_flagged + open discrepancy + audit entry
    db_mis = FakeSession(execute_results=[[witness], [(CARD_ID, Decimal("24.00"))], [], [], []])
    res_mis = await submit_shift_count(
        payload=ShiftCountSubmitRequest(
            cart_id=CART_ID,
            shift_label="Evening -> Night",
            counts=[ShiftCountLineInput(card_id=CARD_ID, counted_qty=22, note="2 tabs unaccounted")],
            witness_user_id=WITNESS_USER_ID,
            witness_pin="1357",
        ),
        db=db_mis,
        ctx=rn_ctx,
    )
    assert res_mis.status == "discrepancy_flagged"
    assert res_mis.discrepancy_count == 1
    assert len(res_mis.opened_discrepancy_ids) == 1
    assert any(
        isinstance(e, LedgerEntry) and e.event_type == "controlled_discrepancy_flagged"
        for e in db_mis.added
    )


# ---------------------------------------------------------------------------
# 4. Discrepancy Resolution RBAC (rn/med_aide -> 403; DON/Facility Admin -> 200)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_discrepancy_resolution_rbac_enforced():
    rn_ctx = _make_ctx(RN_USER_ID, "rn")
    med_aide_ctx = _make_ctx(RN_USER_ID, "med_aide")
    don_ctx = _make_ctx(DON_USER_ID, "director_nursing")
    now = datetime.now(timezone.utc)

    for blocked_ctx in (rn_ctx, med_aide_ctx):
        with pytest.raises(HTTPException) as exc:
            await resolve_controlled_discrepancy(
                discrepancy_id=DISC_ID,
                payload=ResolveDiscrepancyRequest(resolution_note="RN trying to resolve"),
                db=FakeSession(),
                ctx=blocked_ctx,
            )
        assert exc.value.status_code == 403

    disc_row = (
        DISC_ID, ORG_ID, FAC_ID, CART_ID, CARD_ID, None,
        Decimal("24.00"), Decimal("22.00"), Decimal("-2.00"), "open",
        RN_USER_ID, WITNESS_USER_ID, now,
    )
    db_don = FakeSession(execute_results=[[disc_row], [], []])
    resolved = await resolve_controlled_discrepancy(
        discrepancy_id=DISC_ID,
        payload=ResolveDiscrepancyRequest(
            resolution_note="Chart audit confirmed late entry PRN administration documented by RN.",
            adjust_balance=False,
        ),
        db=db_don,
        ctx=don_ctx,
    )
    assert resolved.status == "resolved"
    assert resolved.resolved_by == DON_USER_ID
    assert db_don.committed is True
    assert any(
        isinstance(e, LedgerEntry) and e.event_type == "controlled_discrepancy_resolved"
        for e in db_don.added
    )


# ---------------------------------------------------------------------------
# 5. Station & Cart Inline Rename PATCH Endpoints (Audit Old/New Name + RBAC)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_station_and_cart_inline_rename_rbac_and_audit():
    now = datetime.now(timezone.utc)
    admin_ctx = _make_ctx(DON_USER_ID, "facility_admin")
    rn_ctx = _make_ctx(RN_USER_ID, "rn")

    station = SimpleNamespace(
        id=STATION_ID,
        org_id=ORG_ID,
        facility_id=FAC_ID,
        name="Station 2 — Maple AL",
        code="ST-AL2",
        floor_label="Floor 2",
        wing_label="Maple Wing",
        care_level="AL",
        location_notes=None,
        is_active=True,
        created_at=now,
        updated_at=now,
    )
    cart = SimpleNamespace(
        id=CART_ID,
        org_id=ORG_ID,
        facility_id=FAC_ID,
        station_id=STATION_ID,
        name="Cart A — Maple AL",
        code="CART-AL2",
        cart_type="standard",
        lock_serial="LK-WB-201",
        is_controlled_equipped=True,
        assigned_nurse_user_id=None,
        assigned_shift_at=None,
        is_active=True,
        created_at=now,
        updated_at=now,
    )

    # RN blocked from renaming -> HTTP 403
    with pytest.raises(HTTPException) as exc_rn:
        await update_med_cart(
            cart_id=CART_ID,
            facility_id=FAC_ID,
            payload=MedCartUpdate(name="Cart 1 - Narcotics"),
            db=FakeSession(execute_results=[[cart]]),
            ctx=rn_ctx,
        )
    assert exc_rn.value.status_code == 403

    # Admin renames station -> stamps station_renamed with old_name & new_name
    db_st = FakeSession(execute_results=[[station]])
    st_res = await update_nursing_station(
        station_id=STATION_ID,
        facility_id=FAC_ID,
        payload=NursingStationUpdate(name="Station 2 — East Memory Wing"),
        db=db_st,
        ctx=admin_ctx,
    )
    assert st_res.name == "Station 2 — East Memory Wing"
    st_ledger = [e for e in db_st.added if isinstance(e, LedgerEntry) and e.event_type == "station_renamed"]
    assert len(st_ledger) == 1
    assert st_ledger[0].new_values["old_name"] == "Station 2 — Maple AL"
    assert st_ledger[0].new_values["new_name"] == "Station 2 — East Memory Wing"

    # Admin renames cart -> stamps cart_renamed with old_name & new_name
    db_cart = FakeSession(execute_results=[[cart]])
    cart_res = await update_med_cart(
        cart_id=CART_ID,
        facility_id=FAC_ID,
        payload=MedCartUpdate(name="Cart 1 - Narcotics"),
        db=db_cart,
        ctx=admin_ctx,
    )
    assert cart_res.name == "Cart 1 - Narcotics"
    cart_ledger = [e for e in db_cart.added if isinstance(e, LedgerEntry) and e.event_type == "cart_renamed"]
    assert len(cart_ledger) == 1
    assert cart_ledger[0].new_values["old_name"] == "Cart A — Maple AL"
    assert cart_ledger[0].new_values["new_name"] == "Cart 1 - Narcotics"
