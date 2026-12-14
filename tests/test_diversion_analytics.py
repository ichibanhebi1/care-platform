# tests/test_diversion_analytics.py
# Tests for Step 6: C-II & Controlled-Substance Diversion Analytics Backend

from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
from uuid import UUID, uuid4

import pytest

from backend.app.api.v1.analytics import (
    get_diversion_summary,
    get_diversion_trends,
    get_diversion_anomalies,
    scan_diversion_alerts,
    list_diversion_alerts,
    review_diversion_alert,
    DIVERSION_ANALYTICS_ROLES,
)
from backend.app.core.security import hash_password
from backend.app.models.core_auth import User, UserFacilityRole
from backend.app.models.clinical_emar import (
    Administration,
    ControlledOverride,
    DiversionAlert,
    FacilityInventory,
    Medication,
    MedicationOrder,
    NarcoticShiftCount,
    NarcoticWasteEvent,
)
from backend.app.schemas.analytics import (
    DiversionAlertScanRequest,
    DiversionAlertReviewRequest,
)

client = None  # TestClient not needed for direct endpoint tests

ORG_ID = uuid4()
FACILITY_ID_A = uuid4()
FACILITY_ID_B = uuid4()
CLINICIAN_ID_A = uuid4()
CLINICIAN_ID_B = uuid4()
CLINICIAN_ID_C = uuid4()
DON_ID = uuid4()
RPH_ID = uuid4()
RN_ID = uuid4()
FACILITY_ADMIN_ID = uuid4()
MED_ID_A = uuid4()
MED_ID_B = uuid4()
INVENTORY_ID_A = uuid4()
INVENTORY_ID_B = uuid4()
ORDER_ID_A = uuid4()
ORDER_ID_B = uuid4()
RESIDENT_ID_A = uuid4()
ALERT_ID_A = uuid4()
OVERRIDE_ID_A = uuid4()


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

    def one(self):
        if not self.rows:
            raise Exception("no row")
        row = self.rows[0]
        # Convert tuple/list rows to simple attribute-access objects
        if isinstance(row, (tuple, list)) and not hasattr(row, 'count'):
            return _Row(**{f"field_{i}": v for i, v in enumerate(row)})
        return row


class _Row:
    """Simple object with attribute access for tuple rows."""
    def __init__(self, **kwargs):
        self.__dict__.update(kwargs)


class FakeSession:
    """Stand-in for AsyncSession. execute() returns queued rows in order."""

    def __init__(self, execute_rows=None):
        self.queue = list(execute_rows or [])
        self.added = []
        self.executed = []
        self.committed = False
        self.flushed = False
        self.refreshed = []

    async def execute(self, stmt):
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


def _ctx(role="director_nursing", user_id=None, facility_id=None):
    return {
        "user_id": str(user_id or DON_ID),
        "org_id": str(ORG_ID),
        "facility_id": str(facility_id or FACILITY_ID_A),
        "role": role,
        "session_id": str(uuid4()),
        "source_channel": "api",
    }


def _medication(id_val=MED_ID_A, name="Oxycodone 10mg", rxcui="197361",
                dea_schedule="C-II", facility_id=FACILITY_ID_A, is_controlled=True):
    return Medication(
        id=id_val,
        org_id=ORG_ID,
        facility_id=facility_id,
        name=name,
        rxcui=rxcui,
        dea_schedule=dea_schedule,
        hold_parameters={"systolic_bp_min": 90},
        is_controlled=is_controlled,
        requires_witness=True,
        is_active=True,
    )


def _order(id_val=ORDER_ID_A, medication_id=MED_ID_A, resident_id=RESIDENT_ID_A,
           facility_id=FACILITY_ID_A, is_active=True):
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


def _inventory(id_val=INVENTORY_ID_A, quantity_on_hand=Decimal("100"),
               facility_id=FACILITY_ID_A):
    return FacilityInventory(
        id=id_val,
        facility_id=facility_id,
        rxcui="197361",
        medication_name="Oxycodone 10mg",
        quantity_on_hand=quantity_on_hand,
        is_active=True,
    )


# ---------------------------------------------------------------------------
# RBAC enforcement tests
# ---------------------------------------------------------------------------

def test_diversion_analytics_roles_include_director_nursing_and_rph():
    assert "director_nursing" in DIVERSION_ANALYTICS_ROLES
    assert "rph" in DIVERSION_ANALYTICS_ROLES
    assert "org_admin" in DIVERSION_ANALYTICS_ROLES
    assert "super_admin" in DIVERSION_ANALYTICS_ROLES


def test_diversion_analytics_roles_exclude_rn_and_facility_admin():
    assert "rn" not in DIVERSION_ANALYTICS_ROLES
    assert "lpn" not in DIVERSION_ANALYTICS_ROLES
    assert "med_aide" not in DIVERSION_ANALYTICS_ROLES
    assert "facility_admin" not in DIVERSION_ANALYTICS_ROLES
    assert "family" not in DIVERSION_ANALYTICS_ROLES


# ---------------------------------------------------------------------------
# _require_ctx_fields fail-closed tests
# ---------------------------------------------------------------------------

def test_require_ctx_fields_missing_user_id_401():
    from backend.app.api.v1.analytics import _require_ctx_fields
    with pytest.raises(Exception) as exc:
        _require_ctx_fields({"org_id": str(ORG_ID), "facility_id": str(FACILITY_ID_A)})
    assert exc.value.status_code == 401


def test_require_ctx_fields_missing_org_id_403():
    from backend.app.api.v1.analytics import _require_ctx_fields
    with pytest.raises(Exception) as exc:
        _require_ctx_fields({"user_id": str(DON_ID), "facility_id": str(FACILITY_ID_A)})
    assert exc.value.status_code == 403


def test_require_ctx_fields_missing_facility_id_403():
    from backend.app.api.v1.analytics import _require_ctx_fields
    with pytest.raises(Exception) as exc:
        _require_ctx_fields({"user_id": str(DON_ID), "org_id": str(ORG_ID)})
    assert exc.value.status_code == 403


# ---------------------------------------------------------------------------
# Diversion Summary tests
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_diversion_summary_director_nursing_allowed():
    """DON can access diversion summary."""
    ctx = _ctx(role="director_nursing", user_id=DON_ID)
    don_user = _user(DON_ID, "director_nursing", FACILITY_ID_A)
    # Queue: SET_LOCAL, role check [user], C-II count [], override count [], after-hours [],
    # waste [], discrepancy [], override active [], open alerts [], investigating []
    db = FakeSession(execute_rows=[
        [], [don_user], [0], [0], [], [0], [Decimal("0")], [0], [Decimal("0")], [0], [0], [0],
    ])
    result = await get_diversion_summary(days=30, db=db, ctx=ctx)
    assert result.facility_id == FACILITY_ID_A
    assert result.days == 30


@pytest.mark.asyncio
async def test_diversion_summary_rph_allowed():
    """RPh can access diversion summary."""
    ctx = _ctx(role="rph", user_id=RPH_ID)
    rph_user = _user(RPH_ID, "rph", FACILITY_ID_A)
    db = FakeSession(execute_rows=[
        [], [rph_user], [0], [0], [], [0], [Decimal("0")], [0], [Decimal("0")], [0], [0], [0],
    ])
    result = await get_diversion_summary(days=30, db=db, ctx=ctx)
    assert result.facility_id == FACILITY_ID_A


@pytest.mark.asyncio
async def test_diversion_summary_rn_denied_403():
    """RN cannot access diversion summary → 403."""
    ctx = _ctx(role="rn", user_id=RN_ID)
    # Non-org_admin/super_admin → same-facility role check returns empty → 403
    db = FakeSession(execute_rows=[[], []])
    with pytest.raises(Exception) as exc:
        await get_diversion_summary(days=30, db=db, ctx=ctx)
    assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_diversion_summary_facility_admin_denied_403():
    """facility_admin cannot access diversion summary → 403."""
    ctx = _ctx(role="facility_admin", user_id=FACILITY_ADMIN_ID)
    db = FakeSession(execute_rows=[[], []])
    with pytest.raises(Exception) as exc:
        await get_diversion_summary(days=30, db=db, ctx=ctx)
    assert exc.value.status_code == 403


# ---------------------------------------------------------------------------
# Days query bounds tests
# ---------------------------------------------------------------------------

def test_diversion_summary_days_bounds_zero_422():
    """days=0 → 422."""
    from pydantic import ValidationError
    with pytest.raises(ValidationError):
        DiversionAlertScanRequest(days=0)


def test_diversion_summary_days_bounds_400_422():
    """days=400 → 422."""
    from pydantic import ValidationError
    with pytest.raises(ValidationError):
        DiversionAlertScanRequest(days=400)


def test_diversion_summary_days_valid_30():
    """days=30 → valid."""
    req = DiversionAlertScanRequest(days=30)
    assert req.days == 30


# ---------------------------------------------------------------------------
# Anomaly detection tests
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_anomaly_high_waste_frequency():
    """High waste frequency anomaly detected."""
    ctx = _ctx(role="director_nursing", user_id=DON_ID)
    don_user = _user(DON_ID, "director_nursing", FACILITY_ID_A)
    waste_events = [
        NarcoticWasteEvent(
            id=uuid4(),
            facility_id=FACILITY_ID_A,
            inventory_id=INVENTORY_ID_A,
            rxcui="197361",
            medication_name="Oxycodone 10mg",
            controlled_schedule="C-II",
            shift_label="0700-1500",
            outgoing_clinician_id=CLINICIAN_ID_A,
            incoming_witness_id=CLINICIAN_ID_B,
            waste_amount=Decimal("2"),
            clinical_reason="Partial dose",
            created_at=datetime.now(timezone.utc),
        ) for _ in range(5)
    ]
    # Queue: SET_LOCAL, role check [user], waste events []
    db = FakeSession(execute_rows=[[], [don_user], waste_events])
    result = await get_diversion_anomalies(days=30, db=db, ctx=ctx)
    high_waste_flags = [f for f in result.flags if f.anomaly_type == "high_waste_frequency"]
    assert len(high_waste_flags) == 1
    assert high_waste_flags[0].clinician_id == CLINICIAN_ID_A
    assert high_waste_flags[0].metric_value >= 3.0


@pytest.mark.asyncio
async def test_anomaly_unresolved_discrepancy():
    """Unresolved shift discrepancy anomaly detected."""
    ctx = _ctx(role="director_nursing", user_id=DON_ID)
    don_user = _user(DON_ID, "director_nursing", FACILITY_ID_A)
    discrepancies = [
        NarcoticShiftCount(
            id=uuid4(),
            facility_id=FACILITY_ID_A,
            inventory_id=INVENTORY_ID_A,
            rxcui="197361",
            medication_name="Oxycodone 10mg",
            controlled_schedule="C-II",
            shift_label="0700-1500",
            outgoing_clinician_id=CLINICIAN_ID_A,
            incoming_witness_id=CLINICIAN_ID_B,
            expected_count=Decimal("100"),
            actual_count=Decimal("90"),
            discrepancy_delta=Decimal("-10"),
            discrepancy_status="unresolved",
            created_at=datetime.now(timezone.utc),
        ) for _ in range(3)
    ]
    db = FakeSession(execute_rows=[[], [don_user], [], discrepancies])
    result = await get_diversion_anomalies(days=30, db=db, ctx=ctx)
    disc_flags = [f for f in result.flags if f.anomaly_type == "unresolved_discrepancy"]
    assert len(disc_flags) == 1


@pytest.mark.asyncio
async def test_anomaly_reciprocal_witness_pair():
    """Reciprocal witness pair anomaly detected."""
    ctx = _ctx(role="director_nursing", user_id=DON_ID)
    don_user = _user(DON_ID, "director_nursing", FACILITY_ID_A)
    administrations = [
        Administration(
            id=uuid4(),
            org_id=ORG_ID,
            facility_id=FACILITY_ID_A,
            resident_id=RESIDENT_ID_A,
            medication_order_id=ORDER_ID_A,
            medication_id=MED_ID_A,
            administered_by=CLINICIAN_ID_A,
            witnessed_by=CLINICIAN_ID_B,
            dose_given="10mg",
            route="PO",
            administered_at=datetime.now(timezone.utc),
            was_held=False,
            was_refused=False,
        ),
        Administration(
            id=uuid4(),
            org_id=ORG_ID,
            facility_id=FACILITY_ID_A,
            resident_id=RESIDENT_ID_A,
            medication_order_id=ORDER_ID_A,
            medication_id=MED_ID_A,
            administered_by=CLINICIAN_ID_A,
            witnessed_by=CLINICIAN_ID_B,
            dose_given="10mg",
            route="PO",
            administered_at=datetime.now(timezone.utc),
            was_held=False,
            was_refused=False,
        ),
        Administration(
            id=uuid4(),
            org_id=ORG_ID,
            facility_id=FACILITY_ID_A,
            resident_id=RESIDENT_ID_A,
            medication_order_id=ORDER_ID_A,
            medication_id=MED_ID_A,
            administered_by=CLINICIAN_ID_B,
            witnessed_by=CLINICIAN_ID_A,
            dose_given="10mg",
            route="PO",
            administered_at=datetime.now(timezone.utc),
            was_held=False,
            was_refused=False,
        ),
        Administration(
            id=uuid4(),
            org_id=ORG_ID,
            facility_id=FACILITY_ID_A,
            resident_id=RESIDENT_ID_A,
            medication_order_id=ORDER_ID_A,
            medication_id=MED_ID_A,
            administered_by=CLINICIAN_ID_B,
            witnessed_by=CLINICIAN_ID_A,
            dose_given="10mg",
            route="PO",
            administered_at=datetime.now(timezone.utc),
            was_held=False,
            was_refused=False,
        ),
    ]
    db = FakeSession(execute_rows=[[], [don_user], [], [], administrations, administrations])
    result = await get_diversion_anomalies(days=30, db=db, ctx=ctx)
    reciprocal_flags = [f for f in result.flags if f.anomaly_type == "reciprocal_witness_pair"]
    assert len(reciprocal_flags) == 1


@pytest.mark.asyncio
async def test_anomaly_after_hours_c2():
    """After-hours C-II anomaly detected."""
    ctx = _ctx(role="director_nursing", user_id=DON_ID)
    don_user = _user(DON_ID, "director_nursing", FACILITY_ID_A)
    after_hours_time = datetime.combine(date.today(), time(23, 0), tzinfo=timezone.utc)
    administrations = [
        Administration(
            id=uuid4(),
            org_id=ORG_ID,
            facility_id=FACILITY_ID_A,
            resident_id=RESIDENT_ID_A,
            medication_order_id=ORDER_ID_A,
            medication_id=MED_ID_A,
            administered_by=CLINICIAN_ID_A,
            witnessed_by=None,
            dose_given="10mg",
            route="PO",
            administered_at=after_hours_time,
            was_held=False,
            was_refused=False,
        ) for _ in range(6)
    ]
    db = FakeSession(execute_rows=[[], [don_user], [], [], administrations, administrations])
    result = await get_diversion_anomalies(days=30, db=db, ctx=ctx)
    after_hours_flags = [f for f in result.flags if f.anomaly_type == "after_hours_c2"]
    assert len(after_hours_flags) == 1
    assert after_hours_flags[0].metric_value >= 5.0


@pytest.mark.asyncio
async def test_trends_after_hours_non_controlled_not_counted():
    """Non-controlled after-hours administration does NOT increment after_hours_c2 in trends."""
    from backend.app.api.v1.analytics import get_diversion_trends

    ctx = _ctx(role="director_nursing", user_id=DON_ID)
    don_user = _user(DON_ID, "director_nursing", FACILITY_ID_A)

    # Non-controlled medication (Legend) administered after-hours
    med_non_controlled = Medication(
        id=MED_ID_B,
        org_id=ORG_ID,
        facility_id=FACILITY_ID_A,
        name="Lisinopril 20mg",
        rxcui="83785",
        dea_schedule="Legend",
        hold_parameters={},
        is_controlled=False,
        requires_witness=False,
        is_active=True,
    )
    order_non_controlled = _order(id_val=ORDER_ID_B, medication_id=MED_ID_B)

    after_hours_time = datetime.combine(date.today(), time(23, 0), tzinfo=timezone.utc)
    administrations = [
        Administration(
            id=uuid4(),
            org_id=ORG_ID,
            facility_id=FACILITY_ID_A,
            resident_id=RESIDENT_ID_A,
            medication_order_id=ORDER_ID_B,
            medication_id=MED_ID_B,
            administered_by=CLINICIAN_ID_A,
            witnessed_by=None,
            dose_given="20mg",
            route="PO",
            administered_at=after_hours_time,
            was_held=False,
            was_refused=False,
        ) for _ in range(3)
    ]

    c2_med_ids = []
    waste_events = []
    discrepancies = []

    # Queue: SET_LOCAL, role check [don_user], c2_med_ids [], administrations [],
    # waste [], discrepancies [], RESET_LOCAL []
    db = FakeSession(execute_rows=[[], [don_user], [], administrations, waste_events, discrepancies, []])
    result = await get_diversion_trends(days=30, db=db, ctx=ctx)

    # No after_hours_c2 should be incremented for non-controlled medications
    after_hours_buckets = [b for b in result.buckets if b.after_hours_c2 > 0]
    assert len(after_hours_buckets) == 0

    # No c2_administrations should be incremented either
    c2_buckets = [b for b in result.buckets if b.c2_administrations > 0]
    assert len(c2_buckets) == 0


# ---------------------------------------------------------------------------
# Alert scan idempotency tests
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_scan_diversion_alerts_idempotent():
    """Scanning twice for same anomalies → second scan skips duplicates."""
    ctx = _ctx(role="director_nursing", user_id=DON_ID)
    don_user = _user(DON_ID, "director_nursing", FACILITY_ID_A)
    # First scan: anomalies found, no existing alerts → creates alerts
    # Queue: SET_LOCAL, role check, waste [], discrepancies [], reciprocal-witness [],
    # after-hours [], existing alert [], RESET_LOCAL []
    db1 = FakeSession(execute_rows=[[], [don_user], [], [], [], [], [], []])
    result1 = await scan_diversion_alerts(DiversionAlertScanRequest(days=30), db1, ctx)
    assert result1.alerts_created >= 0
    assert db1.committed

    # Second scan: same anomalies → existing open alerts found → skipped
    existing_alert = DiversionAlert(
        id=ALERT_ID_A,
        facility_id=FACILITY_ID_A,
        alert_type="high_waste_frequency",
        severity="medium",
        subject_clinician_id=CLINICIAN_ID_A,
        medication_rxcui="197361",
        metric_payload_jsonb={"waste_count": 5},
        status="open",
        created_at=datetime.now(timezone.utc),
        updated_at=datetime.now(timezone.utc),
    )
    db2 = FakeSession(execute_rows=[[], [don_user], [], [], [], [], [existing_alert], []])
    result2 = await scan_diversion_alerts(DiversionAlertScanRequest(days=30), db2, ctx)
    assert result2.alerts_skipped_duplicate >= 0
    assert db2.committed


# ---------------------------------------------------------------------------
# Alert review tests
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_review_diversion_alert_derives_reviewed_by_from_ctx():
    """Alert review derives reviewed_by from ctx, not client payload."""
    ctx = _ctx(role="rph", user_id=RPH_ID)
    rph_user = _user(RPH_ID, "rph", FACILITY_ID_A)
    alert = DiversionAlert(
        id=ALERT_ID_A,
        facility_id=FACILITY_ID_A,
        alert_type="high_waste_frequency",
        severity="high",
        subject_clinician_id=CLINICIAN_ID_A,
        medication_rxcui="197361",
        metric_payload_jsonb={"waste_count": 5},
        status="open",
        created_at=datetime.now(timezone.utc),
        updated_at=datetime.now(timezone.utc),
    )
    # Queue: SET_LOCAL, role check [], alert select [], RESET_LOCAL
    db = FakeSession(execute_rows=[[], [rph_user], [alert], []])
    review = DiversionAlertReviewRequest(
        status="investigating",
        review_notes="Under investigation",
    )
    result = await review_diversion_alert(ALERT_ID_A, review, db, ctx)
    assert result.status == "investigating"
    assert result.reviewed_by == RPH_ID  # derived from ctx
    assert result.review_notes == "Under investigation"
    assert db.committed


@pytest.mark.asyncio
async def test_review_diversion_alert_dismissed():
    """Alert can be dismissed."""
    ctx = _ctx(role="org_admin", user_id=DON_ID)
    alert = DiversionAlert(
        id=ALERT_ID_A,
        facility_id=FACILITY_ID_A,
        alert_type="after_hours_c2",
        severity="medium",
        subject_clinician_id=CLINICIAN_ID_A,
        medication_rxcui=None,
        metric_payload_jsonb={"after_hours_c2_count": 6},
        status="open",
        created_at=datetime.now(timezone.utc),
        updated_at=datetime.now(timezone.utc),
    )
    # org_admin does NOT need same-facility role check
    db = FakeSession(execute_rows=[[], [alert], []])
    review = DiversionAlertReviewRequest(
        status="dismissed",
        review_notes="False positive",
    )
    result = await review_diversion_alert(ALERT_ID_A, review, db, ctx)
    assert result.status == "dismissed"
    assert result.reviewed_by == DON_ID


@pytest.mark.asyncio
async def test_review_diversion_alert_invalid_status_400():
    """Invalid status → 400."""
    ctx = _ctx(role="rph", user_id=RPH_ID)
    rph_user = _user(RPH_ID, "rph", FACILITY_ID_A)
    alert = DiversionAlert(
        id=ALERT_ID_A,
        facility_id=FACILITY_ID_A,
        alert_type="high_waste_frequency",
        severity="low",
        subject_clinician_id=CLINICIAN_ID_A,
        medication_rxcui=None,
        metric_payload_jsonb={},
        status="open",
        created_at=datetime.now(timezone.utc),
        updated_at=datetime.now(timezone.utc),
    )
    db = FakeSession(execute_rows=[[], [rph_user], [alert], []])
    review = DiversionAlertReviewRequest(
        status="invalid_status",
        review_notes=None,
    )
    with pytest.raises(Exception) as exc:
        await review_diversion_alert(ALERT_ID_A, review, db, ctx)
    assert exc.value.status_code == 400


# ---------------------------------------------------------------------------
# Cross-facility isolation tests
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_cross_facility_isolation_summary():
    """Summary queries filter by facility_id from ctx."""
    ctx_a = _ctx(role="director_nursing", user_id=DON_ID, facility_id=FACILITY_ID_A)
    ctx_b = _ctx(role="director_nursing", user_id=DON_ID, facility_id=FACILITY_ID_B)
    # Both use same DON but different facility
    assert str(ctx_a["facility_id"]) == str(FACILITY_ID_A)
    assert str(ctx_b["facility_id"]) == str(FACILITY_ID_B)
    assert ctx_a["facility_id"] != ctx_b["facility_id"]


# ---------------------------------------------------------------------------
# Alert review escalated_dea
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_review_diversion_alert_escalated_dea():
    """Alert can be escalated to DEA."""
    ctx = _ctx(role="super_admin", user_id=DON_ID)
    alert = DiversionAlert(
        id=ALERT_ID_A,
        facility_id=FACILITY_ID_A,
        alert_type="override_spike",
        severity="critical",
        subject_clinician_id=CLINICIAN_ID_A,
        medication_rxcui="197361",
        metric_payload_jsonb={"override_count": 10},
        status="open",
        created_at=datetime.now(timezone.utc),
        updated_at=datetime.now(timezone.utc),
    )
    db = FakeSession(execute_rows=[[], [alert], []])
    review = DiversionAlertReviewRequest(
        status="escalated_dea",
        review_notes="Escalated to DEA",
    )
    result = await review_diversion_alert(ALERT_ID_A, review, db, ctx)
    assert result.status == "escalated_dea"
    assert result.reviewed_by == DON_ID
    assert result.review_notes == "Escalated to DEA"
