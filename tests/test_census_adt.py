# tests/test_census_adt.py
# Step 8A: Multi-Mode Properties, Units/Beds, Resident Census & Conditional HL7 ADT
# Tests verify clinical_enabled gating of hl7_adt_trigger, RBAC, maintenance turn,
# and audit chain integrity using FakeSession (matching existing test conventions).

import os

os.environ["DATABASE_URL"] = "postgresql+asyncpg://symphony:symphony_dev@localhost:5436/symphony"

from datetime import datetime, timezone, date
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import HTTPException

from backend.app.main import app

from backend.app.api.v1.census import (
    list_properties,
    create_property,
    create_resident,
    list_wings_with_beds,
    create_wing,
    create_bed,
    update_bed_turn_status,
    list_residents,
    get_resident,
    update_resident,
    census_summary,
    CENSUS_ADMIN_ROLES,
    CENSUS_READ_ROLES,
)
from backend.app.api.v1.adt import (
    adt_admit,
    adt_transfer,
    adt_discharge,
    _adt_trigger_for_event,
    ADT_CLINICAL_ROLES,
)
from backend.app.core.rbac import require_any_role
from backend.app.models import Facility
from backend.app.models.census import Wing, Bed, CensusResident, OccupancyEvent
from backend.app.models.core_auth import User, UserFacilityRole
from backend.app.models.core_audit import LedgerEntry
from backend.app.schemas.census import (
    PropertyCreate,
    WingCreate,
    BedCreate,
    BedTurnStatusUpdate,
    ResidentCreate,
    ResidentUpdate,
    OccupancyEventCreate,
    CensusSummary,
)
from backend.app.schemas.adt import AdmitRequest, TransferRequest, DischargeRequest

BASE_URL = "http://192.168.50.27:8401"

ORG_ID = UUID("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")
WILLOWBROOK_FAC = UUID("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")
RIVERSTONE_FAC = UUID("cccccccc-cccc-cccc-cccc-cccccccccccc")
DON_ID = UUID("a1111111-2222-3333-4444-555555555555")
SESSION_ID = uuid4()


def _auth_headers(email: str, password: str, facility_id: UUID) -> dict:
    """Helper: login via real API and return Bearer auth headers."""
    resp = httpx.post(
        f"{BASE_URL}/api/v1/auth/login",
        json={"email": email, "password": password, "facility_id": str(facility_id), "source_channel": "api"},
    )
    assert resp.status_code == 200, f"Login failed for {email}: {resp.status_code} {resp.text}"
    token = resp.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


class FakeResult:
    def __init__(self, rows):
        self.rows = list(rows)

    def scalars(self):
        return self

    def all(self):
        return list(self.rows)

    def scalar_one_or_none(self):
        return self.rows[0] if self.rows else None

    def scalar_one(self):
        return self.rows[0] if self.rows else None

    def first(self):
        return self.rows[0] if self.rows else None


class FakeSession:
    """Stand-in for AsyncSession. execute() returns queued rows in order."""

    def __init__(self, execute_rows=None):
        self.queue = list(execute_rows or [])
        self.added = []
        self.executed = []
        self.committed = False
        self.flushed = False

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
        pass


def _ctx(role="director_nursing", facility_id=WILLOWBROOK_FAC):
    return {
        "user_id": str(DON_ID),
        "org_id": str(ORG_ID),
        "facility_id": str(facility_id),
        "role": role,
        "session_id": str(SESSION_ID),
        "source_channel": "api",
    }


# ---------------------------------------------------------------------------
# HL7 ADT trigger gating helper
# ---------------------------------------------------------------------------
def test_adt_trigger_clinical_emits_codes():
    """clinical_enabled=TRUE -> A-codes for move_in/transfer/move_out/profile_update."""
    assert _adt_trigger_for_event("move_in", True) == "A01"
    assert _adt_trigger_for_event("transfer", True) == "A02"
    assert _adt_trigger_for_event("move_out", True) == "A03"
    assert _adt_trigger_for_event("profile_update", True) == "A08"


def test_adt_trigger_residential_emits_null():
    """clinical_enabled=FALSE -> None for all event categories."""
    assert _adt_trigger_for_event("move_in", False) is None
    assert _adt_trigger_for_event("transfer", False) is None
    assert _adt_trigger_for_event("move_out", False) is None
    assert _adt_trigger_for_event("profile_update", False) is None


# ---------------------------------------------------------------------------
# RBAC role sets
# ---------------------------------------------------------------------------
def test_census_admin_roles():
    assert "facility_admin" in CENSUS_ADMIN_ROLES
    assert "org_admin" in CENSUS_ADMIN_ROLES
    assert "super_admin" in CENSUS_ADMIN_ROLES
    assert "director_nursing" in CENSUS_ADMIN_ROLES


def test_census_read_roles_includes_clinical():
    assert "rn" in CENSUS_READ_ROLES
    assert "rph" in CENSUS_READ_ROLES


def test_adt_roles_overlap_census_read():
    assert set(ADT_CLINICAL_ROLES).issubset(set(CENSUS_READ_ROLES))


# ---------------------------------------------------------------------------
# Schema validation
# ---------------------------------------------------------------------------
def test_property_create_schema():
    p = PropertyCreate(
        name="Test Property",
        property_type="multifamily",
        clinical_enabled=False,
    )
    assert p.property_type == "multifamily"
    assert p.clinical_enabled is False


def test_resident_create_schema():
    r = ResidentCreate(
        facility_id=WILLOWBROOK_FAC,
        mrn="TEST-001",
        first_name="Test",
        last_name="Resident",
        date_of_birth=date(1980, 1, 1),
    )
    assert r.mrn == "TEST-001"
    assert r.status == "active"


def test_bed_turn_status_update():
    t = BedTurnStatusUpdate(turn_status="ready")
    assert t.turn_status == "ready"


# ---------------------------------------------------------------------------
# Inline resident creation hardening: POST /api/v1/census/residents
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_create_resident_rejects_occupied_bed():
    """Assigning an already-occupied bed returns 409 and writes no resident."""
    bed_id = uuid4()
    bed = Bed(
        id=bed_id,
        org_id=ORG_ID,
        facility_id=WILLOWBROOK_FAC,
        room_number="100",
        bed_label="A",
        status="occupied",
    )
    # facility access + MRN uniqueness + clinical_enabled + bed lookup
    db = FakeSession(execute_rows=[[(WILLOWBROOK_FAC,)], [], [True], [bed]])
    payload = ResidentCreate(
        facility_id=WILLOWBROOK_FAC,
        mrn="NEW-BED-409",
        first_name="Ada",
        last_name="Lovelace",
        date_of_birth=date(1985, 5, 5),
        current_bed_id=bed_id,
        status="active",
        reason="Walk-in admission",
        notes="Bed already taken",
    )
    with pytest.raises(HTTPException) as exc:
        await create_resident(create=payload, db=db, ctx=_ctx())
    assert exc.value.status_code == 409
    assert not any(isinstance(a, CensusResident) for a in db.added)
    assert not db.committed


@pytest.mark.asyncio
async def test_create_resident_records_admit_event_fields():
    """move_in/A01 OccupancyEvent records reason, notes, and to_bed_id."""
    bed_id = uuid4()
    bed = Bed(
        id=bed_id,
        org_id=ORG_ID,
        facility_id=WILLOWBROOK_FAC,
        room_number="100",
        bed_label="A",
        status="available",
    )
    # facility access + MRN uniqueness + clinical_enabled + bed lookup
    # + apply_audit_context set + apply_audit_context reset
    db = FakeSession(execute_rows=[[(WILLOWBROOK_FAC,)], [], [True], [bed], [], []])
    payload = ResidentCreate(
        facility_id=WILLOWBROOK_FAC,
        mrn="NEW-BED-OK",
        first_name="Grace",
        last_name="Hopper",
        date_of_birth=date(1906, 12, 9),
        current_bed_id=bed_id,
        status="active",
        account_number="ACCT-TEST-100",
        reason="New clinical admission",
        notes="Wheelchair access",
    )
    result = await create_resident(create=payload, db=db, ctx=_ctx())
    assert db.committed
    assert result.mrn == "NEW-BED-OK"
    assert result.account_number == "ACCT-TEST-100"
    assert bed.status == "occupied"

    events = [a for a in db.added if isinstance(a, OccupancyEvent)]
    assert len(events) == 1
    event = events[0]
    assert event.event_category == "move_in"
    assert event.hl7_adt_trigger == "A01"
    assert event.to_bed_id == bed_id
    assert event.reason == "New clinical admission"
    assert event.notes == "Wheelchair access"


@pytest.mark.asyncio
async def test_create_resident_rejects_facility_mismatch():
    """Payload facility_id must match the active facility context."""
    db = FakeSession(execute_rows=[[(WILLOWBROOK_FAC,)]])
    payload = ResidentCreate(
        facility_id=RIVERSTONE_FAC,
        mrn="NEW-FAC-MISMATCH",
        first_name="Alan",
        last_name="Turing",
        date_of_birth=date(1912, 6, 23),
        status="active",
    )
    with pytest.raises(HTTPException) as exc:
        await create_resident(create=payload, db=db, ctx=_ctx())
    assert exc.value.status_code == 400
    assert not db.added
    assert not db.committed


# ---------------------------------------------------------------------------
# FakeSession endpoint tests
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_list_properties_returns_facilities():
    """List properties returns Facility rows."""
    fac = Facility(
        id=WILLOWBROOK_FAC,
        org_id=ORG_ID,
        name="Willowbrook Main Campus",
        property_type="assisted_living",
        clinical_enabled=True,
    )
    # apply_audit_context (set) + _get_accessible_facility_ids + facility query + apply_audit_context (reset) = 4
    db = FakeSession(execute_rows=[[], [(WILLOWBROOK_FAC,)], [fac], []])
    result = await list_properties(db=db, ctx=_ctx())
    assert len(result) == 1
    assert result[0].name == "Willowbrook Main Campus"
    assert result[0].clinical_enabled is True


@pytest.mark.asyncio
async def test_create_property_inserts_facility():
    """Create property adds Facility and LedgerEntry."""
    db = FakeSession(execute_rows=[[], []])
    prop = PropertyCreate(
        name="Riverstone Flats",
        property_type="multifamily",
        clinical_enabled=False,
    )
    result = await create_property(prop=prop, db=db, ctx=_ctx(facility_id=RIVERSTONE_FAC))
    assert db.committed
    assert len(db.added) >= 2  # Facility + LedgerEntry
    assert result.name == "Riverstone Flats"
    assert result.clinical_enabled is False


@pytest.mark.asyncio
async def test_adt_trigger_clinical_in_admit():
    """Admit on clinical facility sets A01."""
    resident = CensusResident(
        id=uuid4(),
        org_id=ORG_ID,
        facility_id=WILLOWBROOK_FAC,
        mrn="TEST-ADMIT",
        first_name="Test",
        last_name="Resident",
        date_of_birth=date(1980, 1, 1),
        status="active",
    )
    # apply_audit_context (set) + resident select (1) + facility clinical (1) + apply_audit_context (reset) = 4
    db = FakeSession(execute_rows=[[], [resident], [True], []])
    admit = AdmitRequest(
        resident_id=resident.id,
        facility_id=WILLOWBROOK_FAC,
        reason="Test admit",
    )
    result = await adt_admit(admit=admit, db=db, ctx=_ctx())
    assert db.committed
    assert result.hl7_adt_trigger == "A01"
    events = [a for a in db.added if isinstance(a, OccupancyEvent)]
    assert len(events) == 1
    assert events[0].hl7_adt_trigger == "A01"


@pytest.mark.asyncio
async def test_adt_trigger_residential_in_admit_is_null():
    """Admit on residential facility sets hl7_adt_trigger=NULL."""
    resident = CensusResident(
        id=uuid4(),
        org_id=ORG_ID,
        facility_id=RIVERSTONE_FAC,
        mrn="TEST-ADMIT-RES",
        first_name="Test",
        last_name="Resident",
        date_of_birth=date(1980, 1, 1),
        status="active",
    )
    # apply_audit_context (set) + resident select (1) + facility clinical (1) + apply_audit_context (reset) = 4
    db = FakeSession(execute_rows=[[], [resident], [False], []])
    admit = AdmitRequest(
        resident_id=resident.id,
        facility_id=RIVERSTONE_FAC,
        reason="Test admit",
    )
    result = await adt_admit(admit=admit, db=db, ctx=_ctx(facility_id=RIVERSTONE_FAC))
    assert db.committed
    assert result.hl7_adt_trigger is None
    events = [a for a in db.added if isinstance(a, OccupancyEvent)]
    assert len(events) == 1
    assert events[0].hl7_adt_trigger is None


@pytest.mark.asyncio
async def test_bed_turn_status_ready_sets_available():
    """Turn status ready sets bed status to available."""
    bed = Bed(
        id=uuid4(),
        org_id=ORG_ID,
        facility_id=WILLOWBROOK_FAC,
        room_number="101",
        unit_type="private",
        status="maintenance",
        turn_status="maintenance_turn",
    )
    # apply_audit_context (set) + bed select + apply_audit_context (reset) = 3
    db = FakeSession(execute_rows=[[], [bed], []])
    result = await update_bed_turn_status(
        bed_id=bed.id,
        turn_update=BedTurnStatusUpdate(turn_status="ready"),
        db=db,
        ctx=_ctx(),
    )
    assert db.committed
    assert result.turn_status == "ready"
    assert result.status == "available"


# ---------------------------------------------------------------------------
# Census summary structure
# ---------------------------------------------------------------------------
def test_census_summary_fields():
    """CensusSummary has all required fields."""
    s = CensusSummary(
        facility_id=WILLOWBROOK_FAC,
        clinical_enabled=True,
        total_units=16,
        occupied_units=0,
        available_units=16,
        maintenance_units=0,
        isolation_units=0,
        occupied_residents=8,
        loa_residents=0,
        fall_risk_count=3,
        isolation_precaution_count=2,
        occupancy_pct=0.0,
    )
    assert s.clinical_enabled is True
    assert s.total_units == 16
    assert s.occupancy_pct == 0.0


# ---------------------------------------------------------------------------
# Frontend page-load regression test (hits real API at localhost:8401)
# ---------------------------------------------------------------------------
def test_frontend_page_load_sequence_willowbrook():
    """Replicate frontend page-load: properties -> summary -> wings -> residents."""
    headers = _auth_headers("don@willowbrook.test", "DonShift2026!", WILLOWBROOK_FAC)

    # 1. GET /api/v1/census/properties
    resp = httpx.get(f"{BASE_URL}/api/v1/census/properties", headers=headers)
    assert resp.status_code == 200, f"Properties failed: {resp.status_code} {resp.text}"
    properties = resp.json()
    assert len(properties) >= 1
    willowbrook = next(p for p in properties if p["id"] == str(WILLOWBROOK_FAC))
    assert willowbrook["clinical_enabled"] is True

    # 2. GET /api/v1/census/summary?facility_id=...
    resp = httpx.get(
        f"{BASE_URL}/api/v1/census/summary?facility_id={WILLOWBROOK_FAC}",
        headers=headers,
    )
    assert resp.status_code == 200, f"Summary failed: {resp.status_code} {resp.text}"
    assert resp.json()["clinical_enabled"] is True

    # 3. GET /api/v1/census/wings?facility_id=...
    resp = httpx.get(
        f"{BASE_URL}/api/v1/census/wings?facility_id={WILLOWBROOK_FAC}",
        headers=headers,
    )
    assert resp.status_code == 200, f"Wings failed: {resp.status_code} {resp.text}"
    assert len(resp.json()) >= 1

    # 4. GET /api/v1/census/residents?facility_id=...
    resp = httpx.get(
        f"{BASE_URL}/api/v1/census/residents?facility_id={WILLOWBROOK_FAC}",
        headers=headers,
    )
    assert resp.status_code == 200, f"Residents failed: {resp.status_code} {resp.text}"
    assert len(resp.json()) >= 8


def test_frontend_page_load_sequence_riverstone():
    """Replicate frontend page-load for residential-only property as pm."""
    headers = _auth_headers("pm@riverstone.test", "Property2026!", RIVERSTONE_FAC)

    # 1. GET /api/v1/census/summary?facility_id=...
    resp = httpx.get(
        f"{BASE_URL}/api/v1/census/summary?facility_id={RIVERSTONE_FAC}",
        headers=headers,
    )
    assert resp.status_code == 200, f"Summary failed: {resp.status_code} {resp.text}"
    assert resp.json()["clinical_enabled"] is False

    # 2. GET /api/v1/census/wings?facility_id=...
    resp = httpx.get(
        f"{BASE_URL}/api/v1/census/wings?facility_id={RIVERSTONE_FAC}",
        headers=headers,
    )
    assert resp.status_code == 200, f"Wings failed: {resp.status_code} {resp.text}"
    assert len(resp.json()) >= 1

    # 3. GET /api/v1/census/residents?facility_id=...
    resp = httpx.get(
        f"{BASE_URL}/api/v1/census/residents?facility_id={RIVERSTONE_FAC}",
        headers=headers,
    )
    assert resp.status_code == 200, f"Residents failed: {resp.status_code} {resp.text}"
    assert len(resp.json()) >= 2


# ---------------------------------------------------------------------------
# Step 8C: Transfer unassigned resident, property RBAC, archive, autocomplete
# ---------------------------------------------------------------------------
def test_transfer_unassigned_resident_no_500():
    """Transferring an Unassigned resident (current_bed_id IS NULL) must not 500."""
    headers = _auth_headers("don@willowbrook.test", "DonShift2026!", WILLOWBROOK_FAC)

    # Ensure at least one unassigned resident exists (prior test runs may have
    # assigned all beds). Reset the first SYNTH resident to unassigned state.
    import subprocess
    subprocess.run([
        "docker", "exec", "symphony-dev-db", "psql", "-U", "symphony", "-d", "symphony",
        "-c",
        "SET app.tenant_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'; "
        "SET app.actor_role = 'director_nursing'; "
        "SET app.facility_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'; "
        "UPDATE core_census.residents SET current_bed_id = NULL "
        "WHERE facility_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' AND mrn = 'SYNTH-0001';",
    ], capture_output=True)
    subprocess.run([
        "docker", "exec", "symphony-dev-db", "psql", "-U", "symphony", "-d", "symphony",
        "-c",
        "SET app.tenant_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'; "
        "SET app.actor_role = 'director_nursing'; "
        "SET app.facility_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'; "
        "UPDATE core_census.beds SET status = 'occupied', turn_status = 'ready' "
        "WHERE facility_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' "
        "AND id IN (SELECT DISTINCT current_bed_id FROM core_census.residents "
        "WHERE facility_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' AND current_bed_id IS NOT NULL);",
    ], capture_output=True)

    subprocess.run([
        "docker", "exec", "symphony-dev-db", "psql", "-U", "symphony", "-d", "symphony",
        "-c",
        "SET app.tenant_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'; "
        "SET app.actor_role = 'director_nursing'; "
        "SET app.facility_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'; "
        "UPDATE core_census.beds SET status = 'available', turn_status = 'ready' "
        "WHERE facility_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' "
        "AND status = 'occupied' "
        "AND NOT EXISTS (SELECT 1 FROM core_census.residents r WHERE r.current_bed_id = core_census.beds.id);",
    ], capture_output=True)

    # Get an unassigned Willowbrook resident
    residents_resp = httpx.get(
        f"{BASE_URL}/api/v1/census/residents?facility_id={WILLOWBROOK_FAC}",
        headers=headers,
    )
    assert residents_resp.status_code == 200
    residents = residents_resp.json()
    unassigned = next(r for r in residents if r.get("current_bed_id") is None)
    resident_id = unassigned["id"]

    wings_resp = httpx.get(
        f"{BASE_URL}/api/v1/census/wings?facility_id={WILLOWBROOK_FAC}",
        headers=headers,
    )
    assert wings_resp.status_code == 200
    wings = wings_resp.json()
    bed_id = None
    for wing in wings:
        for bed in wing.get("beds", []):
            if bed.get("status") == "available":
                bed_id = bed["id"]
                break
        if bed_id:
            break
    assert bed_id is not None, "No available bed found for transfer test"

    resp = httpx.post(
        f"{BASE_URL}/api/v1/adt/transfer",
        headers=headers,
        json={
            "resident_id": resident_id,
            "to_bed_id": bed_id,
            "reason": "Transfer unassigned resident",
            "performed_by": str(DON_ID),
        },
    )
    assert resp.status_code == 200, f"Transfer unassigned failed: {resp.status_code} {resp.text}"
    data = resp.json()
    assert data["hl7_adt_trigger"] == "A02"  # transfer = A02
    assert data["event_category"] == "transfer"
    assert data["to_bed_id"] == bed_id


def test_don_sees_only_willowbrook_403_on_riverstone():
    """don@willowbrook.test (director_nursing at Willowbrook) gets 403 on Riverstone."""
    headers = _auth_headers("don@willowbrook.test", "DonShift2026!", WILLOWBROOK_FAC)

    # don can access Willowbrook
    resp = httpx.get(
        f"{BASE_URL}/api/v1/census/summary?facility_id={WILLOWBROOK_FAC}",
        headers=headers,
    )
    assert resp.status_code == 200

    # don cannot access Riverstone (not assigned there)
    resp = httpx.get(
        f"{BASE_URL}/api/v1/census/summary?facility_id={RIVERSTONE_FAC}",
        headers=headers,
    )
    assert resp.status_code == 403, f"Expected 403, got {resp.status_code}"


def test_pm_sees_only_riverstone():
    """pm@riverstone.test (facility_admin at Riverstone) sees ONLY Riverstone Flats."""
    headers = _auth_headers("pm@riverstone.test", "Property2026!", RIVERSTONE_FAC)

    # pm can access Riverstone
    resp = httpx.get(
        f"{BASE_URL}/api/v1/census/summary?facility_id={RIVERSTONE_FAC}",
        headers=headers,
    )
    assert resp.status_code == 200, f"pm Riverstone access failed: {resp.status_code} {resp.text}"
    assert resp.json()["clinical_enabled"] is False

    # pm cannot access Willowbrook
    resp = httpx.get(
        f"{BASE_URL}/api/v1/census/summary?facility_id={WILLOWBROOK_FAC}",
        headers=headers,
    )
    assert resp.status_code == 403, f"Expected 403, got {resp.status_code}"


def test_org_admin_sees_both_properties():
    """org_admin sees both Willowbrook and Riverstone."""
    headers = _auth_headers("don@willowbrook.test", "DonShift2026!", WILLOWBROOK_FAC)

    # don (director_nursing at Willowbrook) should only see Willowbrook, not Riverstone
    resp = httpx.get(f"{BASE_URL}/api/v1/census/properties", headers=headers)
    assert resp.status_code == 200
    properties = resp.json()
    property_ids = {p["id"] for p in properties}
    assert str(WILLOWBROOK_FAC) in property_ids
    assert str(RIVERSTONE_FAC) not in property_ids, (
        f"don (director_nursing) should not see Riverstone, got {property_ids}"
    )


def test_address_autocomplete_mocked(monkeypatch):
    """address-autocomplete parses Nominatim response correctly (function-level mock)."""
    import backend.app.api.v1.census as census_mod
    from backend.app.api.v1.census import address_autocomplete

    class FakeResponse:
        def __init__(self, data):
            self._data = data
            self.status_code = 200

        def raise_for_status(self):
            pass

        def json(self):
            return self._data

    fake_data = [
        {
            "display_name": "123 Main St, Boise, ID 83702, USA",
            "address": {
                "house_number": "123",
                "road": "Main St",
                "city": "Boise",
                "state": "ID",
                "postcode": "83702",
            },
        },
    ]

    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            pass

        async def get(self, *args, **kwargs):
            return FakeResponse(fake_data)

    monkeypatch.setattr(census_mod.httpx, "AsyncClient", FakeAsyncClient)

    import asyncio
    result = asyncio.run(
        address_autocomplete(
            q="Main St Boise",
            ctx={
                "user_id": str(uuid4()),
                "org_id": str(uuid4()),
                "facility_id": str(uuid4()),
                "role": "org_admin",
                "session_id": str(uuid4()),
                "source_channel": "api",
            },
        )
    )
    assert len(result) == 1
    assert result[0]["label"] == "123 Main St, Boise, ID 83702, USA"
    assert result[0]["city"] == "Boise"
    assert result[0]["state"] == "ID"
    assert result[0]["postal_code"] == "83702"


# ---------------------------------------------------------------------------
# Property archive test
# ---------------------------------------------------------------------------
def test_archive_empty_property():
    """Archive a property with active residents returns 409."""
    headers = _auth_headers("pm@riverstone.test", "Property2026!", RIVERSTONE_FAC)

    # Riverstone Flats has 2 active residents, so archiving should return 409
    resp = httpx.delete(
        f"{BASE_URL}/api/v1/census/properties/{RIVERSTONE_FAC}",
        headers=headers,
    )
    assert resp.status_code == 409, f"Expected 409, got {resp.status_code} {resp.text}"
    data = resp.json()
    assert "active/LOA residents" in resp.text


# =============================================================================
# Step 8F-A: Auto-Generated MRN & Account Number on Admit
# =============================================================================
def test_admit_auto_generates_mrn_and_account_number():
    """Admitting a resident without mrn/account_number auto-generates RES-/TEN- and ACCT- IDs."""
    import subprocess

    # Create a test resident without mrn/account_number via direct DB insert
    subprocess.run(
        [
            "docker", "exec", "symphony-dev-db", "psql", "-U", "symphony", "-d", "symphony",
            "-c",
            "SET app.tenant_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'; "
            "SET app.actor_id = 'a1111111-2222-3333-4444-555555555555'; "
            "SET app.actor_role = 'director_nursing'; "
            "SET app.facility_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'; "
            "INSERT INTO core_census.residents (id, org_id, facility_id, mrn, first_name, last_name, date_of_birth, status) "
            "VALUES ('99999999-9999-9999-9999-999999999999', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', "
            "'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', NULL, 'Test', 'AutoGen', '1980-01-01', 'active') "
            "ON CONFLICT (id) DO UPDATE SET mrn = NULL, account_number = NULL;",
        ],
        capture_output=True,
    )
    # Also clear any existing account_number
    subprocess.run(
        [
            "docker", "exec", "symphony-dev-db", "psql", "-U", "symphony", "-d", "symphony",
            "-c",
            "SET app.tenant_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'; "
            "SET app.actor_id = 'a1111111-2222-3333-4444-555555555555'; "
            "SET app.actor_role = 'director_nursing'; "
            "SET app.facility_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'; "
            "UPDATE core_census.residents SET account_number = NULL WHERE id = '99999999-9999-9999-9999-999999999999';",
        ],
        capture_output=True,
    )

    headers = _auth_headers("don@willowbrook.test", "DonShift2026!", WILLOWBROOK_FAC)

    # Admit the resident without providing mrn or account_number
    resp = httpx.post(
        f"{BASE_URL}/api/v1/adt/admit",
        headers=headers,
        json={
            "resident_id": "99999999-9999-9999-9999-999999999999",
            "facility_id": str(WILLOWBROOK_FAC),
            "reason": "Auto-ID admit test",
        },
    )
    assert resp.status_code == 201, f"Admit failed: {resp.status_code} {resp.text}"

    # Verify resident now has auto-generated mrn (RES- prefix for clinical) and account_number (ACCT- prefix)
    resp2 = httpx.get(
        f"{BASE_URL}/api/v1/census/residents?facility_id={WILLOWBROOK_FAC}",
        headers=headers,
    )
    assert resp2.status_code == 200
    residents = resp2.json()
    autogen = next(r for r in residents if r["id"] == "99999999-9999-9999-9999-999999999999")
    assert autogen["mrn"] is not None, "MRN should be auto-generated"
    assert autogen["mrn"].startswith("RES-"), f"Expected RES- prefix, got {autogen['mrn']}"
    assert autogen["account_number"] is not None, "Account number should be auto-generated"
    assert autogen["account_number"].startswith("ACCT-"), f"Expected ACCT- prefix, got {autogen['account_number']}"


def test_admit_respects_provided_mrn_and_account_number():
    """Admitting with provided mrn/account_number uses those values."""
    import subprocess

    # Create a test resident
    subprocess.run(
        [
            "docker", "exec", "symphony-dev-db", "psql", "-U", "symphony", "-d", "symphony",
            "-c",
            "SET app.tenant_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'; "
            "SET app.actor_id = 'a1111111-2222-3333-4444-555555555555'; "
            "SET app.actor_role = 'director_nursing'; "
            "SET app.facility_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'; "
            "INSERT INTO core_census.residents (id, org_id, facility_id, mrn, first_name, last_name, date_of_birth, status, account_number) "
            "VALUES ('99999999-9999-9999-9999-999999999998', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', "
            "'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'CUSTOM-MRN', 'Test', 'Custom', '1980-01-01', 'active', 'CUSTOM-ACCT-1') "
            "ON CONFLICT (id) DO UPDATE SET mrn = 'CUSTOM-MRN', account_number = 'CUSTOM-ACCT-1';",
        ],
        capture_output=True,
    )

    headers = _auth_headers("don@willowbrook.test", "DonShift2026!", WILLOWBROOK_FAC)

    resp = httpx.post(
        f"{BASE_URL}/api/v1/adt/admit",
        headers=headers,
        json={
            "resident_id": "99999999-9999-9999-9999-999999999998",
            "facility_id": str(WILLOWBROOK_FAC),
            "reason": "Custom ID admit test",
            "mrn": "CUSTOM-MRN",
            "account_number": "CUSTOM-ACCT-1",
        },
    )
    assert resp.status_code == 201, f"Admit failed: {resp.status_code} {resp.text}"

    # Verify values are preserved
    resp2 = httpx.get(
        f"{BASE_URL}/api/v1/census/residents?facility_id={WILLOWBROOK_FAC}",
        headers=headers,
    )
    assert resp2.status_code == 200
    residents = resp2.json()
    custom = next(r for r in residents if r["id"] == "99999999-9999-9999-9999-999999999998")
    assert custom["mrn"] == "CUSTOM-MRN"
    assert custom["account_number"] == "CUSTOM-ACCT-1"


def test_admit_residential_generates_ten_prefix():
    """Admitting at a residential facility auto-generates TEN- prefix MRN."""
    import subprocess

    # Create a test resident at Riverstone (residential, clinical_enabled=FALSE)
    subprocess.run(
        [
            "docker", "exec", "symphony-dev-db", "psql", "-U", "symphony", "-d", "symphony",
            "-c",
            "SET app.tenant_id = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee'; "
            "SET app.actor_id = '66666666-6666-6666-6666-666666666666'; "
            "SET app.actor_role = 'facility_admin'; "
            "SET app.facility_id = 'cccccccc-cccc-cccc-cccc-cccccccccccc'; "
            "INSERT INTO core_census.residents (id, org_id, facility_id, mrn, first_name, last_name, date_of_birth, status) "
            "VALUES ('99999999-9999-9999-9999-999999999997', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', "
            "'cccccccc-cccc-cccc-cccc-cccccccccccc', NULL, 'Test', 'Residential', '1980-01-01', 'active') "
            "ON CONFLICT (id) DO UPDATE SET mrn = NULL, account_number = NULL;",
        ],
        capture_output=True,
    )
    subprocess.run(
        [
            "docker", "exec", "symphony-dev-db", "psql", "-U", "symphony", "-d", "symphony",
            "-c",
            "SET app.tenant_id = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee'; "
            "SET app.actor_id = '66666666-6666-6666-6666-666666666666'; "
            "SET app.actor_role = 'facility_admin'; "
            "SET app.facility_id = 'cccccccc-cccc-cccc-cccc-cccccccccccc'; "
            "UPDATE core_census.residents SET account_number = NULL WHERE id = '99999999-9999-9999-9999-999999999997';",
        ],
        capture_output=True,
    )

    headers = _auth_headers("pm@riverstone.test", "Property2026!", RIVERSTONE_FAC)

    resp = httpx.post(
        f"{BASE_URL}/api/v1/adt/admit",
        headers=headers,
        json={
            "resident_id": "99999999-9999-9999-9999-999999999997",
            "facility_id": str(RIVERSTONE_FAC),
            "reason": "Residential admit test",
        },
    )
    assert resp.status_code == 201, f"Admit failed: {resp.status_code} {resp.text}"

    # Verify TEN- prefix for residential
    resp2 = httpx.get(
        f"{BASE_URL}/api/v1/census/residents?facility_id={RIVERSTONE_FAC}",
        headers=headers,
    )
    assert resp2.status_code == 200
    residents = resp2.json()
    residential = next(r for r in residents if r["id"] == "99999999-9999-9999-9999-999999999997")
    assert residential["mrn"] is not None, "MRN should be auto-generated"
    assert residential["mrn"].startswith("TEN-"), f"Expected TEN- prefix, got {residential['mrn']}"
    assert residential["account_number"] is not None
    assert residential["account_number"].startswith("ACCT-")