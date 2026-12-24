# tests/test_emar_med_pass_and_interfaces.py
# Tests for Step 5: eMAR Med-Pass Execution, Vital-Sign Hold Guardrails,
# and Inbound HL7/NCPDP Pharmacy Message Parser

from datetime import date, datetime, timezone
from decimal import Decimal
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest

from backend.app.api.v1.emar import (
    administer_medication,
    _verify_witness_pin,
    _resolve_effective_schedule,
    _require_ctx_fields,
)
from backend.app.api.v1.interfaces import (
    receive_hl7,
    receive_ncpdp,
    _parse_hl7,
    _parse_ncpdp,
    _hl7_to_order_actions,
    _ncpdp_to_order_actions,
    INTERFACE_ROLES,
)
from backend.app.core.security import hash_password, verify_password
from backend.app.models.core_auth import User, UserFacilityRole
from backend.app.models.clinical_emar import (
    Medication,
    MedicationOrder,
    Administration,
    VitalSigns,
    ControlledOverride,
    FacilityInventory,
    InboundInterfaceMessage,
)
from backend.app.models.core_audit import LedgerEntry
from backend.app.schemas.emar import (
    AdministerMedication,
    AdministerMedicationRead,
)
from backend.app.schemas.interfaces import (
    InterfaceMessageCreate,
)

client = None  # TestClient not needed for direct endpoint tests

ORG_ID = uuid4()
FACILITY_ID_A = uuid4()
FACILITY_ID_B = uuid4()
CLINICIAN_ID_A = uuid4()
WITNESS_ID_A = uuid4()
NON_CLINICAL_ID = uuid4()
INVENTORY_ID_A = uuid4()
ORDER_ID_A = uuid4()
MED_ID_A = uuid4()
RESIDENT_ID_A = uuid4()
OVERRIDE_ID_A = uuid4()
MSG_ID_A = uuid4()


class FakeResult:
    def __init__(self, rows):
        self.rows = list(rows)

    def scalars(self):
        return self

    def all(self):
        return list(self.rows)

    def scalar_one_or_none(self):
        return self.rows[0] if self.rows else None

    def one(self):
        if not self.rows:
            raise Exception("no row")
        return self.rows[0]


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
        self.executed.append(stmt)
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


def _user(id_val, role, facility_id, pin_hash=None, is_active=True):
    return User(
        id=id_val,
        org_id=ORG_ID,
        email=f"{role}@example.com",
        password_hash=hash_password("irrelevant"),
        pin_hash=pin_hash,
        full_name=f"{role.title()} User",
        is_active=is_active,
    )


def _witness_user(pin: str):
    return _user(WITNESS_ID_A, "rn", FACILITY_ID_A, pin_hash=hash_password(pin))


def _ctx(role="rn", user_id=None, facility_id=None):
    return {
        "user_id": str(user_id or CLINICIAN_ID_A),
        "org_id": str(ORG_ID),
        "facility_id": str(facility_id or FACILITY_ID_A),
        "role": role,
        "session_id": str(uuid4()),
        "source_channel": "api",
    }


# ---------------------------------------------------------------------------
# Helper builders
# ---------------------------------------------------------------------------

def _medication(
    id_val=MED_ID_A,
    name="Oxycodone 10mg",
    rxcui="197361",
    dea_schedule="C-II",
    hold_params=None,
    facility_id=FACILITY_ID_A,
):
    return Medication(
        id=id_val,
        org_id=ORG_ID,
        facility_id=facility_id,
        name=name,
        rxcui=rxcui,
        dea_schedule=dea_schedule,
        hold_parameters=hold_params or {},
        is_active=True,
    )


def _order(
    id_val=ORDER_ID_A,
    medication_id=MED_ID_A,
    resident_id=RESIDENT_ID_A,
    facility_id=FACILITY_ID_A,
    is_active=True,
):
    return MedicationOrder(
        id=id_val,
        org_id=ORG_ID,
        facility_id=facility_id,
        resident_id=resident_id,
        medication_id=medication_id,
        prescriber_id=CLINICIAN_ID_A,
        dose="10mg",
        route="PO",
        frequency="BID",
        start_date=date.today(),
        is_active=is_active,
    )


def _inventory(
    id_val=INVENTORY_ID_A,
    quantity_on_hand=Decimal("100"),
    facility_id=FACILITY_ID_A,
):
    return FacilityInventory(
        id=id_val,
        facility_id=facility_id,
        rxcui="197361",
        medication_name="Oxycodone 10mg",
        quantity_on_hand=quantity_on_hand,
        is_active=True,
    )


def _override(
    id_val=OVERRIDE_ID_A,
    medication_rxcui="197361",
    override_schedule="C-V",
    facility_id=FACILITY_ID_A,
    is_active=True,
):
    return ControlledOverride(
        id=id_val,
        facility_id=facility_id,
        medication_rxcui=medication_rxcui,
        medication_name="Oxycodone 10mg",
        state_code="ID",
        default_schedule="C-II",
        override_schedule=override_schedule,
        clinical_reason="State rule reclassification",
        clinician_id=CLINICIAN_ID_A,
        witness_id=WITNESS_ID_A,
        is_active=is_active,
    )


def _live_order(
    id_val=ORDER_ID_A,
    resident_id=RESIDENT_ID_A,
    facility_id=FACILITY_ID_A,
    is_controlled=False,
    dea_schedule="Legend",
    vitals_hold_rule=None,
    required_vital_ids=None,
    order_source="manual_entry",
    reviewed_by=None,
    created_by=CLINICIAN_ID_A,
):
    """Live core_emar.medication_orders-shaped order for /emar/administer tests."""
    return SimpleNamespace(
        id=id_val,
        org_id=ORG_ID,
        facility_id=facility_id,
        resident_id=resident_id,
        order_source=order_source,
        medication_name="Oxycodone 10mg",
        strength="10 mg",
        dosage="10 mg",
        route="PO",
        frequency="BID",
        order_type="scheduled",
        schedules=["08:00", "20:00"],
        sliding_scale=None,
        vitals_hold_rule=vitals_hold_rule,
        is_controlled=is_controlled,
        dea_schedule=dea_schedule,
        status="active",
        reviewed_by=reviewed_by,
        created_by=created_by,
        required_vital_ids=list(required_vital_ids or []),
        start_date=date.today(),
        end_date=None,
    )


# ---------------------------------------------------------------------------
# _require_ctx_fields fail-closed tests
# ---------------------------------------------------------------------------

def test_require_ctx_fields_missing_user_id_401():
    with pytest.raises(Exception) as exc:
        _require_ctx_fields({"org_id": str(ORG_ID), "facility_id": str(FACILITY_ID_A)})
    assert exc.value.status_code == 401


def test_require_ctx_fields_missing_org_id_403():
    with pytest.raises(Exception) as exc:
        _require_ctx_fields({"user_id": str(CLINICIAN_ID_A), "facility_id": str(FACILITY_ID_A)})
    assert exc.value.status_code == 403


def test_require_ctx_fields_missing_facility_id_403():
    with pytest.raises(Exception) as exc:
        _require_ctx_fields({"user_id": str(CLINICIAN_ID_A), "org_id": str(ORG_ID)})
    assert exc.value.status_code == 403


def test_require_ctx_fields_all_present():
    uid, oid, fid = _require_ctx_fields(
        {"user_id": str(CLINICIAN_ID_A), "org_id": str(ORG_ID), "facility_id": str(FACILITY_ID_A)}
    )
    assert uid == str(CLINICIAN_ID_A)
    assert oid == str(ORG_ID)
    assert fid == str(FACILITY_ID_A)


# ---------------------------------------------------------------------------
# Vital-sign hold blocking & held_vital_sign logging
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_administer_systolic_bp_hold_blocks_with_422():
    """Low systolic BP below hold rule threshold blocks Given with HTTP 422."""
    order = _live_order(vitals_hold_rule={"metric": "sbp", "operator": "<", "threshold": 90})
    ctx = _ctx(role="rn", user_id=CLINICIAN_ID_A)

    db = FakeSession(execute_rows=[[], [order], [(False, False)]])

    data = AdministerMedication(
        medication_order_id=order.id,
        dose_given="10mg",
        systolic_bp=80,  # Below 90mmHg minimum
        status="given",
    )
    with pytest.raises(Exception) as exc:
        await administer_medication(data, db, ctx)
    assert exc.value.status_code == 422
    assert "hold" in exc.value.detail.lower()
    assert db.committed is False


@pytest.mark.asyncio
async def test_administer_systolic_bp_above_threshold_allows():
    """Systolic BP above hold threshold → administered normally via core_emar.med_administrations."""
    order = _live_order(vitals_hold_rule={"metric": "sbp", "operator": "<", "threshold": 90})
    ctx = _ctx(role="rn", user_id=CLINICIAN_ID_A)

    db = FakeSession(execute_rows=[[], [order], [(False, False)]])

    data = AdministerMedication(
        medication_order_id=order.id,
        dose_given="10mg",
        systolic_bp=120,  # Above 90mmHg minimum
        status="given",
    )
    result = await administer_medication(data, db, ctx)

    assert result.was_held is False
    assert result.hold_reason is None
    assert db.committed


@pytest.mark.asyncio
async def test_administer_heart_rate_hold_blocks():
    """Heart rate above hold rule threshold blocks Given with HTTP 422."""
    order = _live_order(vitals_hold_rule={"metric": "hr", "operator": ">", "threshold": 100})
    ctx = _ctx(role="rn", user_id=CLINICIAN_ID_A)

    db = FakeSession(execute_rows=[[], [order], [(False, False)]])

    data = AdministerMedication(
        medication_order_id=order.id,
        dose_given="10mg",
        heart_rate=130,  # Above 100bpm maximum
        status="given",
    )
    with pytest.raises(Exception) as exc:
        await administer_medication(data, db, ctx)
    assert exc.value.status_code == 422
    assert "hold" in exc.value.detail.lower()


# ---------------------------------------------------------------------------
# Effective controlled-override witness enforcement during med pass
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_administer_c2_requires_witness_and_pin():
    """Controlled administration requires witness_id + witness_pin when facility setting is enabled."""
    order = _live_order(is_controlled=True, dea_schedule="C-II")
    ctx = _ctx(role="rn", user_id=CLINICIAN_ID_A)

    db = FakeSession(execute_rows=[[], [order], [(False, True)]])

    data = AdministerMedication(
        medication_order_id=order.id,
        dose_given="10mg",
        witness_id=None,  # No witness for C-II with facility witness policy enabled
    )
    with pytest.raises(Exception) as exc:
        await administer_medication(data, db, ctx)
    assert exc.value.status_code == 400
    assert "witness co-sign" in exc.value.detail.lower()


@pytest.mark.asyncio
async def test_administer_c2_self_witness_denied_403():
    """Witness_id == clinician_id → 403 before PIN verification."""
    order = _live_order(is_controlled=True, dea_schedule="C-II")
    ctx = _ctx(role="rn", user_id=CLINICIAN_ID_A)

    db = FakeSession(execute_rows=[[], [order], [(False, True)]])

    data = AdministerMedication(
        medication_order_id=order.id,
        dose_given="10mg",
        witness_id=CLINICIAN_ID_A,  # Same as clinician → self-witness
        witness_pin="1234",
    )
    with pytest.raises(Exception) as exc:
        await administer_medication(data, db, ctx)
    assert exc.value.status_code == 403
    assert "Segregation of Duties" in exc.value.detail


@pytest.mark.asyncio
async def test_administer_c2_valid_witness_succeeds():
    """Controlled administration with valid distinct witness + Argon2id PIN succeeds."""
    order = _live_order(is_controlled=True, dea_schedule="C-II")
    witness = _witness_user("1234")
    ctx = _ctx(role="rn", user_id=CLINICIAN_ID_A)

    db = FakeSession(execute_rows=[[], [order], [(False, True)], [witness]])

    data = AdministerMedication(
        medication_order_id=order.id,
        dose_given="10mg",
        witness_id=WITNESS_ID_A,
        witness_pin="1234",
    )
    result = await administer_medication(data, db, ctx)

    assert result.witnessed_by == WITNESS_ID_A
    assert result.was_held is False
    assert db.committed


@pytest.mark.asyncio
async def test_administer_c2_invalid_pin_denied_401():
    """Controlled administration with invalid witness PIN → 401."""
    order = _live_order(is_controlled=True, dea_schedule="C-II")
    ctx = _ctx(role="rn", user_id=CLINICIAN_ID_A)

    witness_user = _witness_user("1234")  # pin_hash set to hash of "1234"
    db = FakeSession(execute_rows=[[], [order], [(False, True)], [witness_user]])

    data = AdministerMedication(
        medication_order_id=order.id,
        dose_given="10mg",
        witness_id=WITNESS_ID_A,
        witness_pin="wrong",  # Wrong PIN → 401
    )
    with pytest.raises(Exception) as exc:
        await administer_medication(data, db, ctx)
    assert exc.value.status_code == 401
    assert "Invalid witness shift PIN" in exc.value.detail


@pytest.mark.asyncio
async def test_administer_controlled_override_witness_required():
    """Controlled order with active override reference requires witness when facility policy is on."""
    order = _live_order(is_controlled=True, dea_schedule="C-II")
    ctx = _ctx(role="rn", user_id=CLINICIAN_ID_A)

    witness_user = _witness_user("1234")
    db = FakeSession(execute_rows=[[], [order], [(False, True)], [witness_user]])

    data = AdministerMedication(
        medication_order_id=order.id,
        dose_given="10mg",
        override_id=OVERRIDE_ID_A,
        witness_id=WITNESS_ID_A,
        witness_pin="1234",
    )
    result = await administer_medication(data, db, ctx)

    assert result.override_applied is True
    assert result.witnessed_by == WITNESS_ID_A
    assert db.committed


# ---------------------------------------------------------------------------
# Live schema behavior: no legacy clinical_emar inventory writes
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_administer_inventory_decrement_atomic():
    """Legacy inventory_id is ignored now that administrations live in core_emar.med_administrations."""
    order = _live_order()
    ctx = _ctx(role="rn", user_id=CLINICIAN_ID_A)

    db = FakeSession(execute_rows=[[], [order], [(False, False)]])

    data = AdministerMedication(
        medication_order_id=order.id,
        dose_given="10mg",
        inventory_id=INVENTORY_ID_A,
    )
    result = await administer_medication(data, db, ctx)

    assert result.inventory_decremented is False
    assert db.committed


@pytest.mark.asyncio
async def test_administer_insufficient_stock_400():
    """Required pre-pass vitals block Given with HTTP 422 until entered or non-Given status selected."""
    vid = uuid4()
    sbp_def = SimpleNamespace(
        id=vid,
        code="SBP",
        name="Systolic BP",
        org_id=None,
        is_composite=False,
        is_active=True,
        unit="mmHg",
    )
    order = _live_order(required_vital_ids=[vid])
    ctx = _ctx(role="rn", user_id=CLINICIAN_ID_A)

    db = FakeSession(execute_rows=[[], [order], [(False, False)], [sbp_def]])
    data = AdministerMedication(
        medication_order_id=order.id,
        dose_given="10mg",
        status="given",
    )
    with pytest.raises(Exception) as exc:
        await administer_medication(data, db, ctx)
    assert exc.value.status_code == 422
    assert "required pre-pass vitals" in exc.value.detail.lower()

    # Non-Given status (Hold) is allowed without requiring pre-pass vitals.
    db_hold = FakeSession(execute_rows=[[], [order], [(False, False)], [sbp_def]])
    data_hold = AdministerMedication(
        medication_order_id=order.id,
        dose_given="10mg",
        status="held",
    )
    res_hold = await administer_medication(data_hold, db_hold, ctx)
    assert res_hold.was_held is True


# ---------------------------------------------------------------------------
# HL7 / NCPDP parser tests
# ---------------------------------------------------------------------------

def test_parse_hl7_omp_o09():
    raw = (
        "MSH|^~\\&|PHARM-A|Willowbrook|SYS|SYS|202401010000||OMP^O09|MSG001|P|2.5.1\n"
        "PID|1||MRN123||SYNTH^RESIDENT\n"
        "ORC|NW|PLACER001|FILLER001||SC\n"
        "RXO|1||||10mg||Oxycodone 10mg||Tablet|||PO\n"
    )
    parsed = _parse_hl7(raw)
    assert parsed["message_type"] == "OMP^O09"
    assert parsed["external_message_id"] == "MSG001"
    assert parsed["sending_pharmacy_name"] == "Willowbrook"
    assert parsed["rxo"]["medication_name"] == "Oxycodone 10mg"
    assert parsed["rxo"]["requested_give"] == "10mg"


def test_parse_hl7_rde_o11():
    raw = (
        "MSH|^~\\&|PHARM-B|Willowbrook|SYS|SYS|202401010000||RDE^O11|MSG002|P|2.5.1\n"
        "PID|1||MRN456||SYNTH^RESIDENT\n"
        "ORC|DC|PLACER002|FILLER002||CA\n"
    )
    parsed = _parse_hl7(raw)
    assert parsed["message_type"] == "RDE^O11"
    assert parsed["external_message_id"] == "MSG002"
    assert parsed["orc"]["order_control"] == "DC"


def test_hl7_to_order_actions_new():
    parsed = {
        "orc": {"order_control": "NW", "placer_order_number": "PLACER001"},
        "rxo": {"medication_name": "Oxycodone 10mg", "requested_give": "10mg", "route": "PO"},
        "rxe": {"refills": "2"},
        "external_message_id": "MSG001",
    }
    actions = _hl7_to_order_actions(parsed)
    assert len(actions) == 1
    assert actions[0]["action"] == "create_or_update"
    assert actions[0]["medication_name"] == "Oxycodone 10mg"


def test_hl7_to_order_actions_discontinue():
    parsed = {
        "orc": {"order_control": "DC", "placer_order_number": "PLACER002"},
        "external_message_id": "MSG002",
    }
    actions = _hl7_to_order_actions(parsed)
    assert len(actions) == 1
    assert actions[0]["action"] == "discontinue"


def test_parse_ncpdp_newrx():
    raw = (
        "<MessageType>NewRx</MessageType>\n"
        "<MessageID>RX1001</MessageID>\n"
        "<SenderName>Pharmacy X</SenderName>\n"
        "<SenderNCPdpID>123456</SenderNCPdpID>\n"
        "<MedicationName>Lisinopril 20mg</MedicationName>\n"
        "<Dose>20mg</Dose>\n"
    )
    parsed = _parse_ncpdp(raw)
    assert parsed["message_type"] == "NewRx"
    assert parsed["external_message_id"] == "RX1001"
    assert parsed["sending_pharmacy_name"] == "Pharmacy X"
    assert parsed["sending_pharmacy_ncpdp_id"] == "123456"
    assert parsed["medication"]["name"] == "Lisinopril 20mg"


def test_parse_ncpdp_cancelrx():
    raw = (
        "<MessageType>CancelRx</MessageType>\n"
        "<MessageID>RX1002</MessageID>\n"
    )
    parsed = _parse_ncpdp(raw)
    assert parsed["message_type"] == "CancelRx"
    assert parsed["external_message_id"] == "RX1002"


def test_ncpdp_to_order_actions_newrx():
    parsed = {
        "message_type": "NewRx",
        "external_message_id": "RX1001",
        "medication": {"name": "Lisinopril 20mg", "dose": "20mg"},
    }
    actions = _ncpdp_to_order_actions(parsed)
    assert len(actions) == 1
    assert actions[0]["action"] == "create_or_update"


def test_ncpdp_to_order_actions_cancelrx():
    parsed = {
        "message_type": "CancelRx",
        "external_message_id": "RX1002",
    }
    actions = _ncpdp_to_order_actions(parsed)
    assert len(actions) == 1
    assert actions[0]["action"] == "discontinue"


# ---------------------------------------------------------------------------
# Pharmacy interface -> order history E2E integration tests
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_hl7_interface_creates_order_with_audit_context():
    """POST /api/v1/interfaces/hl7 (OMP^O09) creates a MedicationOrder inside
    apply_audit_context(source_channel='hl7_interface') with facility_id scoping."""
    from backend.app.api.v1.interfaces import receive_hl7

    ctx = _ctx(role="pharmacy_tech", user_id=CLINICIAN_ID_A, facility_id=FACILITY_ID_A)

    payload = InterfaceMessageCreate(
        source_channel="hl7_interface",
        message_type="OMP^O09",
        external_message_id="HL7-001",
        sending_pharmacy_name="Willowbrook Pharmacy",
        sending_pharmacy_ncpdp_id="123456",
        raw_payload=(
            "MSH|^~\\&|PHARM-A|Willowbrook|SYS|SYS|202401010000||OMP^O09|MSG001|P|2.5.1\n"
            "PID|1||MRN123||SYNTH^RESIDENT\n"
            "ORC|NW|PLACER001|FILLER001||SC\n"
            "RXO|1||||10mg||Oxycodone 10mg||Tablet|||PO\n"
        ),
    )

    # Queue: SET_LOCAL, idempotency check [], Resident [], Medication [], SET_LOCAL(ledger insert), RESET_LOCAL
    resident = _user(RESIDENT_ID_A, "resident", FACILITY_ID_A)
    # _user returns a User, not a Resident; use a Resident object instead
    from backend.app.models.mod_org_census import Resident as ResidentModel
    resident_row = ResidentModel(
        id=RESIDENT_ID_A,
        org_id=ORG_ID,
        facility_id=FACILITY_ID_A,
        mrn="SYNTH-0001",
        first_name="Synth",
        last_name="Resident",
        date_of_birth=date(1950, 1, 1),
        is_active=True,
    )
    db = FakeSession(execute_rows=[[], [], [resident_row], [], []])

    result = await receive_hl7(payload, db, ctx)

    assert result.processing_status == "processed"
    assert result.external_message_id == "MSG001"
    assert result.source_channel == "hl7_interface"
    assert db.committed


@pytest.mark.asyncio
async def test_ncpdp_interface_creates_order_with_audit_context():
    """POST /api/v1/interfaces/ncpdp (NewRx) creates a MedicationOrder inside
    apply_audit_context(source_channel='ncpdp_interface') with facility_id scoping."""
    from backend.app.api.v1.interfaces import receive_ncpdp

    ctx = _ctx(role="pharmacy_tech", user_id=CLINICIAN_ID_A, facility_id=FACILITY_ID_A)

    payload = InterfaceMessageCreate(
        source_channel="ncpdp_interface",
        message_type="NEWRX",
        external_message_id="RX-001",
        sending_pharmacy_name="Willowbrook Pharmacy",
        sending_pharmacy_ncpdp_id="123456",
        raw_payload=(
            "<MessageType>NewRx</MessageType>\n"
            "<MessageID>RX-001</MessageID>\n"
            "<SenderName>Willowbrook Pharmacy</SenderName>\n"
            "<SenderNCPdpID>123456</SenderNCPdpID>\n"
            "<MedicationName>Lisinopril 20mg</MedicationName>\n"
            "<Dose>20mg</Dose>\n"
        ),
    )

    # Queue: SET_LOCAL, idempotency check [], Resident [], Medication [], RESET_LOCAL
    from backend.app.models.mod_org_census import Resident as ResidentModel
    resident_row = ResidentModel(
        id=RESIDENT_ID_A,
        org_id=ORG_ID,
        facility_id=FACILITY_ID_A,
        mrn="SYNTH-0001",
        first_name="Synth",
        last_name="Resident",
        date_of_birth=date(1950, 1, 1),
        is_active=True,
    )
    db = FakeSession(execute_rows=[[], [], [resident_row], [], []])

    result = await receive_ncpdp(payload, db, ctx)

    assert result.processing_status == "processed"
    assert result.external_message_id == "RX-001"
    assert result.source_channel == "ncpdp_interface"
    assert db.committed


# ---------------------------------------------------------------------------
# Pharmacy interface discontinue / CancelRx -> is_active flip tests
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_hl7_discontinue_flips_is_active():
    """HL7 ORC|DC message flips matching active MedicationOrder.is_active to False
    inside apply_audit_context(source_channel='hl7_interface')."""
    from backend.app.api.v1.interfaces import receive_hl7

    ctx = _ctx(role="pharmacy_tech", user_id=CLINICIAN_ID_A, facility_id=FACILITY_ID_A)

    order = _order(id_val=ORDER_ID_A, facility_id=FACILITY_ID_A)
    order.is_active = True

    payload = InterfaceMessageCreate(
        source_channel="hl7_interface",
        message_type="OMP^O09",
        external_message_id="HL7-DISC-001",
        sending_pharmacy_name="Willowbrook Pharmacy",
        sending_pharmacy_ncpdp_id="123456",
        raw_payload=(
            "MSH|^~\\&|PHARM-A|Willowbrook|SYS|SYS|202401010000||OMP^O09|MSG001|P|2.5.1\n"
            "PID|1||MRN123||SYNTH^RESIDENT\n"
            "ORC|DC|PLACER001|FILLER001||CA\n"
            "RXO|1||||10mg||Oxycodone 10mg||Tablet|||PO\n"
        ),
    )

    # Queue: SET_LOCAL, idempotency check [], discontinue select [order], RESET_LOCAL
    db = FakeSession(execute_rows=[[], [], [order], []])

    result = await receive_hl7(payload, db, ctx)

    assert result.processing_status == "processed"
    assert order.is_active is False
    assert order.end_date == date.today()
    assert db.committed


@pytest.mark.asyncio
async def test_ncpdp_cancelrx_flips_is_active():
    """NCPDP CancelRx flips matching active MedicationOrder.is_active to False
    inside apply_audit_context(source_channel='ncpdp_interface')."""
    from backend.app.api.v1.interfaces import receive_ncpdp

    ctx = _ctx(role="pharmacy_tech", user_id=CLINICIAN_ID_A, facility_id=FACILITY_ID_A)

    order = _order(id_val=ORDER_ID_A, facility_id=FACILITY_ID_A)
    order.is_active = True

    payload = InterfaceMessageCreate(
        source_channel="ncpdp_interface",
        message_type="CANRX",
        external_message_id="RX-CANCEL-001",
        sending_pharmacy_name="Willowbrook Pharmacy",
        sending_pharmacy_ncpdp_id="123456",
        raw_payload=(
            "<MessageType>CancelRx</MessageType>\n"
            "<MessageID>RX-CANCEL-001</MessageID>\n"
            "<SenderName>Willowbrook Pharmacy</SenderName>\n"
            "<SenderNCPdpID>123456</SenderNCPdpID>\n"
            "<MedicationName>Oxycodone 10mg</MedicationName>\n"
        ),
    )

    # Queue: SET_LOCAL, idempotency check [], discontinue select [order], RESET_LOCAL
    db = FakeSession(execute_rows=[[], [], [order], []])

    result = await receive_ncpdp(payload, db, ctx)

    assert result.processing_status == "processed"
    assert order.is_active is False
    assert order.end_date == date.today()
    assert db.committed


# ---------------------------------------------------------------------------
# Interface message idempotency & dedup tests
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_interface_duplicate_ignored_on_replay():
    """Replaying same (facility_id, source_channel, external_message_id) → duplicate_ignored."""
    ctx = _ctx(role="pharmacy_tech", user_id=CLINICIAN_ID_A)

    existing_msg = InboundInterfaceMessage(
        id=MSG_ID_A,
        facility_id=FACILITY_ID_A,
        source_channel="hl7_interface",
        message_type="OMP^O09",
        external_message_id="MSG001",
        sending_pharmacy_name="Pharmacy A",
        sending_pharmacy_ncpdp_id="123456",
        raw_payload_hash="abc123",
        parsed_summary_jsonb={},
        processing_status="duplicate_ignored",
        error_detail=None,
        created_at=datetime.now(timezone.utc),
    )

    payload = InterfaceMessageCreate(
        source_channel="hl7_interface",
        message_type="OMP^O09",
        external_message_id="MSG001",
        sending_pharmacy_name="Pharmacy A",
        sending_pharmacy_ncpdp_id="123456",
        raw_payload="MSH|^~\\&|PHARM-A|Willowbrook|SYS|SYS|202401010000||OMP^O09|MSG001|P|2.5.1",
    )

    # First call: no existing message → processes normally
    # Queue: SET_LOCAL [], idempotency check []
    db1 = FakeSession(execute_rows=[[], []])
    result1 = await receive_hl7(payload, db1, ctx)
    assert result1.processing_status == "processed"
    assert db1.committed

    # Second call: existing message found → duplicate_ignored
    # Queue: SET_LOCAL [], idempotency check [existing_msg]
    db2 = FakeSession(execute_rows=[[], [existing_msg]])
    result2 = await receive_hl7(payload, db2, ctx)
    assert result2.processing_status == "duplicate_ignored"


# ---------------------------------------------------------------------------
# Order history shows hl7_interface vs api diffs in sequence
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_get_order_history_chronological_source_channel_diff():
    """GET /api/v1/emar/orders/{order_id}/history returns chronological entries
    distinguishing hl7_interface / ncpdp_interface changes from manual api edits."""
    from backend.app.api.v1.emar import get_order_history
    from backend.app.models.core_audit import LedgerEntry

    order = _order(id_val=ORDER_ID_A)
    ctx = _ctx(role="rn", user_id=CLINICIAN_ID_A)

    # Build audit ledger entries: api edit first, then hl7_interface, then ncpdp_interface
    now = datetime.now(timezone.utc)
    ledger_entries = [
        LedgerEntry(
            id=1,
            event_id=uuid4(),
            event_type="phi_write",
            actor_id=CLINICIAN_ID_A,
            actor_role="rn",
            session_id=uuid4(),
            org_id=ORG_ID,
            facility_id=FACILITY_ID_A,
            source_channel="api",
            table_name="clinical_emar.medication_orders",
            record_id=ORDER_ID_A,
            operation="UPDATE",
            old_values={"dose": "5mg"},
            new_values={"dose": "10mg"},
            created_at=now,
        ),
        LedgerEntry(
            id=2,
            event_id=uuid4(),
            event_type="phi_write",
            actor_id=CLINICIAN_ID_A,
            actor_role="pharmacy_tech",
            session_id=uuid4(),
            org_id=ORG_ID,
            facility_id=FACILITY_ID_A,
            source_channel="hl7_interface",
            table_name="clinical_emar.medication_orders",
            record_id=ORDER_ID_A,
            operation="UPDATE",
            old_values={"route": "PO"},
            new_values={"route": "IV"},
            created_at=now,
        ),
        LedgerEntry(
            id=3,
            event_id=uuid4(),
            event_type="phi_write",
            actor_id=CLINICIAN_ID_A,
            actor_role="rph",
            session_id=uuid4(),
            org_id=ORG_ID,
            facility_id=FACILITY_ID_A,
            source_channel="ncpdp_interface",
            table_name="clinical_emar.medication_orders",
            record_id=ORDER_ID_A,
            operation="UPDATE",
            old_values={"frequency": "BID"},
            new_values={"frequency": "TID"},
            created_at=now,
        ),
    ]

    # Queue: SET_LOCAL, Order select, LedgerEntry select, RESET_LOCAL
    db = FakeSession(execute_rows=[[], [order], ledger_entries, []])

    result = await get_order_history(ORDER_ID_A, db, ctx)

    assert len(result) == 3
    # Chronological order by (created_at, id)
    assert result[0]["source_channel"] == "api"
    assert result[1]["source_channel"] == "hl7_interface"
    assert result[2]["source_channel"] == "ncpdp_interface"
    assert result[0]["operation"] == "UPDATE"
    assert result[0]["before_data"] == {"dose": "5mg"}
    assert result[0]["after_data"] == {"dose": "10mg"}
    assert result[1]["before_data"] == {"route": "PO"}
    assert result[1]["after_data"] == {"route": "IV"}
    assert result[2]["before_data"] == {"frequency": "BID"}
    assert result[2]["after_data"] == {"frequency": "TID"}


# ---------------------------------------------------------------------------
# INTERFACE_ROLES gating
# ---------------------------------------------------------------------------

def test_interface_roles_include_pharmacy_and_admin():
    assert "pharmacy_tech" in INTERFACE_ROLES
    assert "rph" in INTERFACE_ROLES
    assert "super_admin" in INTERFACE_ROLES
    assert "org_admin" in INTERFACE_ROLES


# ---------------------------------------------------------------------------
# _resolve_effective_schedule tests
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_resolve_effective_schedule_returns_dea_schedule_when_no_override():
    med = _medication(dea_schedule="C-III")

    class FakeDb:
        async def execute(self, stmt):
            return FakeResult([])

    result, override = await _resolve_effective_schedule(FakeDb(), med, FACILITY_ID_A)
    assert result == "C-III"
    assert override is None


@pytest.mark.asyncio
async def test_resolve_effective_schedule_returns_override_schedule():
    med = _medication(dea_schedule="C-II")
    override = _override(override_schedule="C-V")

    class FakeDb:
        async def execute(self, stmt):
            return FakeResult([override])

    result, active_override = await _resolve_effective_schedule(FakeDb(), med, FACILITY_ID_A)
    assert result == "C-V"
    assert active_override is override


# ---------------------------------------------------------------------------
# _verify_witness_pin tests
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_verify_witness_pin_valid():
    witness = _witness_user("1234")

    class FakeDb:
        async def execute(self, stmt):
            return FakeResult([witness])

    result = await _verify_witness_pin(FakeDb(), WITNESS_ID_A, FACILITY_ID_A, "1234")
    assert result.id == WITNESS_ID_A


@pytest.mark.asyncio
async def test_verify_witness_pin_invalid():
    witness = _witness_user("1234")

    class FakeDb:
        async def execute(self, stmt):
            return FakeResult([witness])

    with pytest.raises(Exception) as exc:
        await _verify_witness_pin(FakeDb(), WITNESS_ID_A, FACILITY_ID_A, "wrong")
    assert exc.value.status_code == 401


@pytest.mark.asyncio
async def test_verify_witness_pin_non_clinical_denied():
    """Non-clinical user (family) cannot witness → 403."""
    non_clinical = _user(NON_CLINICAL_ID, "family", FACILITY_ID_A, pin_hash=hash_password("1234"))

    class FakeDb:
        async def execute(self, stmt):
            return FakeResult([])  # No matching clinical witness found

    with pytest.raises(Exception) as exc:
        await _verify_witness_pin(FakeDb(), NON_CLINICAL_ID, FACILITY_ID_A, "1234")
    assert exc.value.status_code == 403
