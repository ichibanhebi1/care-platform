# tests/test_emar_pending_search_and_hold_rules.py
# Tests for:
# 1) Unreviewed / pending inbound pharmacy order search (GET /api/v1/search)
#    with Rx # / drug name matching and strict RBAC + facility scoping.
# 2) Med Pass live vitals hold-rule enforcement, clinical override audit logging,
#    vital_definition_id persistence, and lightweight domain-event hooks.
#
# Uses FakeSession (no live DB), synthetic IDs (SYNTH-0001 / SYNTH-0002).

from datetime import date, datetime, timezone
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException

from backend.app.api.v1.emar import (
    ingest_pharmacy_order,
    record_administration,
)
from backend.app.api.v1.platform import (
    enter_org,
    list_users_with_geo,
)
from backend.app.api.v1.search import (
    _search_pending_orders,
    global_search,
)
from backend.app.core.domain_events import (
    EVENT_INBOUND_ORDER_RECEIVED,
    EVENT_MED_PASS_MISSED_OR_HELD,
    clear_subscribers,
    register_subscriber,
)
from backend.app.models.core_audit import LedgerEntry
from backend.app.models.emar import MedAdministration, VitalReading
from backend.app.schemas.emar import (
    AdminVitalReadingInput,
    CreateMedAdministration,
    IngestPharmacyOrder,
)

ORG_ID = UUID("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")
FAC_ID = UUID("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")
RN_ID = UUID("c3333333-4444-5555-6666-777777777777")
MED_AIDE_ID = UUID("bb222222-3333-4444-5555-666666666666")
RES_ID = UUID("99999999-9999-9999-9999-999999999998")
ORDER_ID = UUID("8e705ba4-8989-4b17-9f86-f1cd83a38b48")
INBOUND_ID = UUID("7f705ba4-8989-4b17-9f86-f1cd83a38b49")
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

    def scalar_one_or_none(self):
        return self.rows[0] if self.rows else None

    def mappings(self):
        return self


class FakeSession:
    """Stand-in for AsyncSession. Skips SET LOCAL audit GUC statements from queue."""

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


def _hold_order(vitals_hold_rule=None):
    return SimpleNamespace(
        id=ORDER_ID,
        org_id=ORG_ID,
        facility_id=FAC_ID,
        resident_id=RES_ID,
        medication_name="Metoprolol Succinate",
        strength="50 mg",
        dosage="1 tablet",
        route="PO",
        frequency="daily",
        order_type="scheduled",
        schedules=["08:00"],
        vitals_hold_rule=vitals_hold_rule
        or {"metric": "sbp", "operator": "<", "threshold": 100},
        is_controlled=False,
        dea_schedule=None,
        status="active",
        rx_number="RX-990123",
        start_date=date(2026, 12, 19),
    )


def _vital_defs():
    return [
        SimpleNamespace(id=SBP_DEF_ID, org_id=None, code="sbp", name="Systolic BP", unit="mmHg", is_active=True),
        SimpleNamespace(id=DBP_DEF_ID, org_id=None, code="dbp", name="Diastolic BP", unit="mmHg", is_active=True),
    ]


# ---------------------------------------------------------------------------
# 1. Unreviewed / Pending Inbound Pharmacy Order Search
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_search_pending_orders_matches_rx_and_drug_name():
    pending_row = {
        "id": INBOUND_ID,
        "rx_number": "RX-990123",
        "medication_name": "Lisinopril",
        "strength": "10 mg",
        "route": "PO",
        "resident_id": RES_ID,
        "patient_name_raw": "Synth One",
        "external_patient_id": "EXT-01",
        "source_pharmacy": "Omnicare LTC",
        "received_at": datetime(2026, 12, 19, 14, 0, tzinfo=timezone.utc),
        "raw_status": "pending_review",
        "instructions": "Take 1 tablet by mouth daily for hypertension.",
        "is_controlled": False,
        "dea_schedule": None,
        "matched_resident_name": "Synth One",
        "matched_mrn": "SYNTH-0001",
        "facility_name": "Willowbrook Main Campus",
    }
    unmatched_row = {
        **pending_row,
        "id": uuid4(),
        "rx_number": "RX-990124",
        "resident_id": None,
        "raw_status": "unmatched",
        "matched_resident_name": None,
        "matched_mrn": None,
        "patient_name_raw": "Synth Two",
        "external_patient_id": "SYNTH-0002",
    }

    # Search by Rx number
    db_rx = FakeSession(execute_rows=[[], [], [pending_row]])
    res_rx = await global_search("RX-990123", 8, db_rx, _ctx(role="rn"))
    assert len(res_rx.pending_orders) == 1
    p = res_rx.pending_orders[0]
    assert p.id == str(INBOUND_ID)
    assert p.rx_number == "RX-990123"
    assert p.medication_name == "Lisinopril"
    assert p.status == "Pending Review"
    assert p.raw_status == "pending_review"
    assert p.resident_name == "Synth One"
    assert p.mrn == "SYNTH-0001"
    assert p.source_pharmacy == "Omnicare LTC"

    # Verify SQL strictly scopes to facility, clinical_enabled, and matches rx_number & medication_name
    pending_stmt, pending_params = next(
        (s, params)
        for s, params in db_rx.executed
        if "core_emar.inbound_pharmacy_orders" in str(s)
    )
    sql_text = str(pending_stmt)
    assert "ipo.rx_number ILIKE :like" in sql_text
    assert "ipo.medication_name ILIKE :like" in sql_text
    assert "f.clinical_enabled = TRUE" in sql_text
    assert "f.id = :facility_id" in sql_text
    assert pending_params["facility_id"] == str(FAC_ID)

    # Search by drug name returning an unmatched order
    db_drug = FakeSession(execute_rows=[[], [], [unmatched_row]])
    res_drug = await global_search("Lisinopril", 8, db_drug, _ctx(role="rn"))
    assert len(res_drug.pending_orders) == 1
    assert res_drug.pending_orders[0].status == "Unmatched"
    assert res_drug.pending_orders[0].raw_status == "unmatched"
    assert res_drug.pending_orders[0].resident_name == "Synth Two"


@pytest.mark.asyncio
async def test_search_pending_orders_rbac_denial_for_unauthorized_roles():
    for denied_role in ("maintenance", "billing_clerk", "housekeeping", "family_member", ""):
        db = FakeSession(execute_rows=[[{"id": INBOUND_ID}]])
        results = await _search_pending_orders(db, _ctx(role=denied_role), "Lisinopril", 8)
        assert results == []
        # Must return immediately without even touching the database
        assert len(db.executed) == 0


@pytest.mark.asyncio
async def test_search_pending_orders_controlled_flag_enforced_for_med_aide():
    db = FakeSession(execute_rows=[[]])
    await _search_pending_orders(db, _ctx(role="med_aide", user_id=MED_AIDE_ID), "RX-440812", 8)
    stmt, params = db.executed[0]
    assert "COALESCE(ipo.is_controlled, FALSE)" in str(stmt)
    assert ":controlled_ok" in str(stmt)
    assert params["controlled_ok"] is False


@pytest.mark.asyncio
async def test_search_pending_orders_controlled_visible_to_org_admin_and_platform_super_admin():
    controlled_row = {
        "id": INBOUND_ID,
        "rx_number": "RX-440812",
        "medication_name": "Tramadol HCl",
        "strength": "50 mg",
        "route": "PO",
        "resident_id": RES_ID,
        "patient_name_raw": "Synth One",
        "external_patient_id": "SYNTH-0001",
        "source_pharmacy": "Omnicare LTC",
        "received_at": datetime(2026, 12, 19, 14, 0, tzinfo=timezone.utc),
        "raw_status": "pending_review",
        "instructions": "Take 1 tablet by mouth every 6 hours as needed for pain.",
        "is_controlled": True,
        "dea_schedule": "C-IV",
        "matched_resident_name": "Synth One",
        "matched_mrn": "SYNTH-0001",
        "facility_name": "Willowbrook Main Campus",
    }

    for role in ("org_admin", "platform_super_admin"):
        db = FakeSession(execute_rows=[[controlled_row]])
        results = await _search_pending_orders(db, _ctx(role=role), "RX-440812", 8)
        assert len(results) == 1
        assert results[0].rx_number == "RX-440812"
        assert results[0].is_controlled is True
        assert results[0].dea_schedule == "C-IV"
        stmt, params = db.executed[0]
        assert "f.clinical_enabled = TRUE" in str(stmt)
        assert params["controlled_ok"] is True


@pytest.mark.asyncio
async def test_search_resident_last_name_and_nickname_returns_resident_meds_and_matched_pending():
    resident_row = {
        "id": RES_ID,
        "mrn": "SYNTH-0001",
        "name": "Eleanor Vance",
        "preferred_name": "Ellie",
        "status": "active",
        "room_number": None,
        "bed_label": None,
        "wing_name": None,
        "facility_name": "Willowbrook Main Campus",
        "facility_id": FAC_ID,
    }
    med_row = {
        "order_id": ORDER_ID,
        "medication_name": "Metoprolol Succinate",
        "generic_name": None,
        "rx_number": "RX-990123",
        "dea_schedule": None,
        "is_controlled": False,
        "status": "active",
        "order_type": "scheduled",
        "frequency": "daily",
        "schedules": ["08:00"],
        "weekly_weekdays": None,
        "vitals_hold_rule": None,
        "instructions": "Hold if SBP < 100",
        "prescriber_name": "Dr. Patel",
        "strength": "50 mg",
        "dosage": "1 tablet",
        "route": "PO",
        "resident_id": RES_ID,
        "resident_name": "Eleanor Vance",
        "resident_mrn": "SYNTH-0001",
        "facility_name": "Willowbrook Main Campus",
    }
    pending_row = {
        "id": INBOUND_ID,
        "rx_number": "RX-990555",
        "medication_name": "Lisinopril",
        "strength": "10 mg",
        "route": "PO",
        "resident_id": RES_ID,
        "patient_name_raw": "Test, Patient",  # raw pharmacy string differs from resident name!
        "external_patient_id": "EXT-999",
        "source_pharmacy": "FrameworkLTC",
        "received_at": datetime(2026, 12, 20, 10, 0, tzinfo=timezone.utc),
        "raw_status": "pending_review",
        "instructions": "Take 1 tablet daily",
        "is_controlled": False,
        "dea_schedule": None,
        "matched_resident_name": "Eleanor Vance",
        "matched_mrn": "SYNTH-0001",
        "facility_name": "Willowbrook Main Campus",
    }

    for q in ("vance", "ellie"):
        db = FakeSession(execute_rows=[[resident_row], [med_row], [pending_row]])
        res = await global_search(q, 8, db, _ctx(role="rn"))

        assert len(res.residents) == 1
        assert res.residents[0].name == "Eleanor Vance"
        assert res.residents[0].preferred_name == "Ellie"
        assert res.residents[0].room is None  # no stale room when bed isn't occupied

        assert len(res.medications) == 1
        assert res.medications[0].resident_name == "Eleanor Vance"

        assert len(res.pending_orders) == 1
        assert res.pending_orders[0].resident_name == "Eleanor Vance"
        assert res.pending_orders[0].status == "Pending Review"

        # Verify SQL invariants across all 3 queries
        res_sql = str(db.executed[0][0])
        med_sql = str(db.executed[1][0])
        pend_sql = str(db.executed[2][0])

        # Resident query joins current_bed_id + occupied status (never stale occupancy_events)
        assert "r.current_bed_id" in res_sql
        assert "b.status = 'occupied'" in res_sql
        assert "occupancy_events" not in res_sql

        # Medications and pending orders both match resident last_name & preferred_name
        assert "r.last_name ILIKE :like" in med_sql
        assert "r.preferred_name ILIKE :like" in med_sql
        assert "r.last_name ILIKE :like" in pend_sql
        assert "r.preferred_name ILIKE :like" in pend_sql


# ---------------------------------------------------------------------------
# 1B. Zero-Facility Organization Switch & Platform Staff Separation
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_enter_organization_succeeds_for_zero_facility_org():
    zero_fac_org = SimpleNamespace(
        id=ORG_ID,
        name="Riverstone Flats LLC",
        org_type="property_mgmt",
        sox_access_gate_enabled=False,
        is_active=True,
    )
    platform_ctx = SimpleNamespace(
        user_id=RN_ID,
        org_id=UUID("dddddddd-dddd-dddd-dddd-dddddddddddd"),
        facility_id=FAC_ID,
        role="platform_super_admin",
        session_id=uuid4(),
        source_channel="web",
        user=SimpleNamespace(
            id=RN_ID,
            is_platform_staff=True,
            platform_role="platform_super_admin",
        ),
    )
    # Queue: Organization lookup -> Facility lookup (None -> zero facilities)
    db = FakeSession(execute_rows=[[zero_fac_org], []])
    resp = await enter_org(ORG_ID, db=db, ctx=platform_ctx)
    assert resp.org_id == ORG_ID
    assert resp.facility_id is None
    assert resp.has_active_facility is False
    assert resp.role == "platform_super_admin"
    assert resp.access_token
    assert db.committed is True


@pytest.mark.asyncio
async def test_list_users_with_geo_excludes_platform_staff_for_customer_org():
    customer_user = SimpleNamespace(
        id=uuid4(),
        email="rn@willowbrook.synth",
        full_name="Nurse Synth",
        is_active=True,
        is_platform_staff=False,
        platform_role=None,
        org_id=ORG_ID,
        geo_restriction_enabled=False,
        geo_enforcement_mode="enforce",
        geo_allowed_countries=[],
        geo_allowed_states=[],
        geo_allowed_cidrs=[],
        geo_allow_private_lan=True,
        password_expires_at=None,
        force_password_change=False,
    )
    platform_ctx = SimpleNamespace(
        user_id=RN_ID,
        org_id=ORG_ID,
        facility_id=FAC_ID,
        role="platform_super_admin",
        user=SimpleNamespace(
            id=RN_ID,
            is_platform_staff=True,
            platform_role="platform_super_admin",
        ),
    )
    # Queue: org_type -> users list -> facility_ids for customer_user
    db = FakeSession(execute_rows=[["senior_living"], [customer_user], [(FAC_ID,)]])
    users = await list_users_with_geo(ORG_ID, db=db, ctx=platform_ctx)
    assert len(users) == 1
    assert users[0].email == "rn@willowbrook.synth"
    # Verify SQL excludes is_platform_staff and platform_role accounts
    user_stmt = next(s for s, _ in db.executed if "core_auth.users" in str(s) or "is_platform_staff" in str(s))
    sql_str = str(user_stmt)
    assert "is_platform_staff" in sql_str
    assert "platform_role" in sql_str


# ---------------------------------------------------------------------------
# 2. Med Pass Live Hold Rules, vital_definition_id Persistence & Domain Events
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_med_pass_hold_rule_blocks_given_without_override_reason():
    order = _hold_order({"metric": "sbp", "operator": "<", "threshold": 100})
    # Queue: Facility.clinical_enabled -> Order -> VitalDefinitions
    db = FakeSession(execute_rows=[[True], [order], _vital_defs()])
    payload = CreateMedAdministration(
        order_id=ORDER_ID,
        status="given",
        dose_given="50 mg",
        vitals_snapshot={"sbp": 88, "dbp": 56},
        administered_by=RN_ID,
        administered_by_name="Nurse Synth",
    )

    with pytest.raises(HTTPException) as exc_info:
        await record_administration(payload, db=db, ctx=_ctx(role="rn"))

    assert exc_info.value.status_code == 422
    assert "hold rule" in exc_info.value.detail.lower()
    assert db.committed is False


@pytest.mark.asyncio
async def test_med_pass_hold_rule_held_persists_vitals_and_emits_domain_event():
    clear_subscribers()
    received_events = []
    register_subscriber(
        EVENT_MED_PASS_MISSED_OR_HELD,
        lambda name, payload: received_events.append((name, payload)),
    )
    try:
        order = _hold_order({"metric": "sbp", "operator": "<", "threshold": 100})
        db = FakeSession(execute_rows=[[True], [order], _vital_defs()])
        payload = CreateMedAdministration(
            order_id=ORDER_ID,
            status="held",
            dose_given="50 mg",
            vitals_snapshot={"sbp": 88, "dbp": 56},
            notes="Held per vitals hold rule: Hold if SBP < 100 (recorded 88)",
            administered_by=RN_ID,
            administered_by_name="Nurse Synth",
        )

        result = await record_administration(payload, db=db, ctx=_ctx(role="rn"))
        assert result.status == "held"
        assert db.committed is True

        # Both SBP and DBP persisted as VitalReading rows with vital_definition_id
        vital_rows = [obj for obj in db.added if isinstance(obj, VitalReading)]
        assert len(vital_rows) == 2
        by_def = {vr.vital_definition_id: vr.value_numeric for vr in vital_rows}
        assert by_def[SBP_DEF_ID] == 88.0
        assert by_def[DBP_DEF_ID] == 56.0

        # Domain event recorded in core_audit.ledger and dispatched to subscriber
        ledger_entries = [obj for obj in db.added if isinstance(obj, LedgerEntry)]
        domain_entries = [
            e for e in ledger_entries if e.event_type == f"domain_event:{EVENT_MED_PASS_MISSED_OR_HELD}"
        ]
        assert len(domain_entries) == 1
        assert domain_entries[0].new_values["hold_required"] is True
        assert len(received_events) == 1
        assert received_events[0][0] == EVENT_MED_PASS_MISSED_OR_HELD
    finally:
        clear_subscribers()


@pytest.mark.asyncio
async def test_med_pass_hold_rule_override_logs_to_audit_and_persists_explicit_vital_readings():
    order = _hold_order({"metric": "sbp", "operator": "<", "threshold": 100})
    db = FakeSession(execute_rows=[[True], [order], _vital_defs()])
    override_reason = "MD Dr. Patel verbal order to administer after reassessment"
    payload = CreateMedAdministration(
        order_id=ORDER_ID,
        status="given",
        dose_given="50 mg",
        vital_readings=[
            AdminVitalReadingInput(
                vital_definition_id=SBP_DEF_ID,
                value_numeric=92.0,
                unit="mmHg",
            ),
            AdminVitalReadingInput(
                vital_definition_id=DBP_DEF_ID,
                value_numeric=60.0,
                unit="mmHg",
            ),
        ],
        hold_override_reason=override_reason,
        administered_by=RN_ID,
        administered_by_name="Nurse Synth",
    )

    result = await record_administration(payload, db=db, ctx=_ctx(role="rn"))
    assert result.status == "given"
    assert result.hold_override_reason == override_reason
    assert db.committed is True

    # Explicit vital_readings persisted against their exact vital_definition_id
    vital_rows = [obj for obj in db.added if isinstance(obj, VitalReading)]
    assert len(vital_rows) == 2
    assert {vr.vital_definition_id for vr in vital_rows} == {SBP_DEF_ID, DBP_DEF_ID}

    # Administration record carries merged vitals_snapshot
    admin_rows = [obj for obj in db.added if isinstance(obj, MedAdministration)]
    assert len(admin_rows) == 1
    assert admin_rows[0].vitals_snapshot["sbp"] == 92.0

    # Audit ledger logs override reason + persisted_vital_definition_ids
    admin_audit = next(
        e
        for e in db.added
        if isinstance(e, LedgerEntry) and e.event_type == "emar_administration_recorded"
    )
    assert admin_audit.new_values["hold_rule_overridden"] is True
    assert admin_audit.new_values["hold_override_reason"] == override_reason
    assert str(SBP_DEF_ID) in admin_audit.new_values["persisted_vital_definition_ids"]


@pytest.mark.asyncio
async def test_ingest_pharmacy_order_emits_inbound_order_received_domain_event():
    clear_subscribers()
    received_events = []
    register_subscriber(
        EVENT_INBOUND_ORDER_RECEIVED,
        lambda name, payload: received_events.append((name, payload)),
    )
    try:
        # Queue: Facility.clinical_enabled -> PharmacyResidentLink (none)
        db = FakeSession(execute_rows=[[True], [None]])
        ingest = IngestPharmacyOrder(
            pharmacy_source="Omnicare LTC",
            hl7_message_type="RDE^O11",
            external_order_id="EXT-ORD-101",
            external_patient_id="SYNTH-0001",
            patient_name_raw="Synth One",
            medication_name="Metoprolol Succinate",
            strength="50 mg",
            dosage="1 tablet",
            route="PO",
            frequency="daily",
            raw_sig="Take 1 tablet daily",
            structured_schedules=["08:00"],
        )
        res = await ingest_pharmacy_order(ingest, db=db, ctx=_ctx(role="rn"))
        assert res.status == "unmatched"
        assert len(received_events) == 1
        assert received_events[0][0] == EVENT_INBOUND_ORDER_RECEIVED
        assert received_events[0][1]["medication_name"] == "Metoprolol Succinate"
    finally:
        clear_subscribers()
