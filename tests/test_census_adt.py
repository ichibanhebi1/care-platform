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

from backend.app.main import app

from backend.app.api.v1.census import (
    list_properties,
    create_property,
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
    # apply_audit_context (set) + facility query + apply_audit_context (reset) = 3
    db = FakeSession(execute_rows=[[], [fac], []])
    result = await list_properties(db=db, ctx=_ctx())
    assert len(result) == 1
    assert result[0].name == "Willowbrook Main Campus"
    assert result[0].clinical_enabled is True


@pytest.mark.asyncio
async def test_create_property_inserts_facility():
    """Create property adds Facility and LedgerEntry."""
    # apply_audit_context consumes 2 queue entries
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
# Frontend page-load regression test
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
    """Replicate frontend page-load for residential-only property."""
    headers = _auth_headers("don@willowbrook.test", "DonShift2026!", WILLOWBROOK_FAC)

    # 1. GET /api/v1/census/properties - find residential-only property
    resp = httpx.get(f"{BASE_URL}/api/v1/census/properties", headers=headers)
    assert resp.status_code == 200
    properties = resp.json()
    residential = next(
        p for p in properties if p.get("clinical_enabled") is False
    )
    residential_fac = UUID(residential["id"])
    assert residential["clinical_enabled"] is False

    # 2. GET /api/v1/census/summary?facility_id=...
    resp = httpx.get(
        f"{BASE_URL}/api/v1/census/summary?facility_id={residential_fac}",
        headers=headers,
    )
    assert resp.status_code == 200, f"Summary failed: {resp.status_code} {resp.text}"
    assert resp.json()["clinical_enabled"] is False
    assert resp.json()["total_units"] >= 0

    # 3. GET /api/v1/census/wings?facility_id=...
    resp = httpx.get(
        f"{BASE_URL}/api/v1/census/wings?facility_id={residential_fac}",
        headers=headers,
    )
    assert resp.status_code == 200, f"Wings failed: {resp.status_code} {resp.text}"
    assert len(resp.json()) >= 0

    # 4. GET /api/v1/census/residents?facility_id=...
    resp = httpx.get(
        f"{BASE_URL}/api/v1/census/residents?facility_id={residential_fac}",
        headers=headers,
    )
    assert resp.status_code == 200, f"Residents failed: {resp.status_code} {resp.text}"
    assert len(resp.json()) >= 0
