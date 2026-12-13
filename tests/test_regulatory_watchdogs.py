# tests/test_regulatory_watchdogs.py
# Tests for regulatory rulebooks, watchdogs, rulebook adoption, and controlled overrides

from datetime import date
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from fastapi import HTTPException

from backend.app.main import app
from backend.app.api.v1.emar import create_controlled_override
from backend.app.api.v1.regulatory import (
    adopt_regulatory_update,
    run_watchdogs_now,
    deep_merge,
)
from backend.app.core.security import hash_password
from backend.app.models.core_auth import User
from backend.app.models.core_ai import RegulatoryUpdate
from backend.app.models.core_org import StateRulebook
from backend.app.schemas.regulatory import (
    ControlledOverrideCreate,
    AdoptUpdateRequest,
    WatchdogRunRequest,
)

client = TestClient(app)

ORG_ID = uuid4()
FACILITY_ID = uuid4()
CLINICIAN_ID = uuid4()
WITNESS_ID = uuid4()
UPDATE_ID = uuid4()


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
        if not self.rows:
            raise Exception("no row")
        return self.rows[0]


class FakeSession:
    """Stand-in for AsyncSession. execute() returns queued rows in order;
    once the queue is exhausted it returns an empty result (covers SET LOCAL
    / RESET GUC calls from apply_audit_context and UPDATE executions)."""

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


def _witness_user(pin: str):
    return User(
        id=WITNESS_ID,
        org_id=ORG_ID,
        email="witness@example.com",
        password_hash=hash_password("irrelevant"),
        pin_hash=hash_password(pin),
        full_name="Witness RN",
        is_active=True,
    )


def _staged_update(summary: str, state_code: str = "ID"):
    return RegulatoryUpdate(
        id=UPDATE_ID,
        state_code=state_code,
        watchdog_type="controlled_substance",
        summary=summary,
        diff_jsonb={"added": ["Gabapentin"]},
        source_citation="IDAPA 27.01.01",
        status="pending_review",
    )


def _active_rulebook(rules):
    return StateRulebook(
        id=uuid4(),
        state_code="ID",
        rule_category="controlled_substance",
        version_tag="ID-BOP-2024",
        effective_date=date(2024, 1, 1),
        source_citation="ID Code § 37-2705",
        rules_jsonb=rules,
        is_active=True,
    )


def _ctx(role="rn", user_id=None):
    return {
        "user_id": str(user_id or CLINICIAN_ID),
        "org_id": str(ORG_ID),
        "facility_id": str(FACILITY_ID),
        "role": role,
        "session_id": str(uuid4()),
        "source_channel": "api",
    }


# ---------------------------------------------------------------------------
# HTTP-level tests (no DB required: auth gating and FastAPI validation)
# ---------------------------------------------------------------------------

def test_get_state_rulebook_unauthenticated():
    response = client.get("/api/v1/regulatory/rulebooks/ID")
    assert response.status_code in (401, 403)


def test_run_watchdogs_unauthenticated():
    response = client.post("/api/v1/regulatory/watchdogs/run-now")
    assert response.status_code in (401, 403)


def test_controlled_override_unauthenticated():
    response = client.post(
        "/api/v1/emar/controlled-override",
        json={
            "medication_rxcui": "197361",
            "medication_name": "Gabapentin 300mg Cap",
            "state_code": "ID",
            "default_schedule": "Legend",
            "override_schedule": "Schedule V",
            "clinical_reason": "Idaho State Board of Pharmacy emergency reclassification of Gabapentin",
            "witness_id": str(WITNESS_ID),
            "witness_pin": "1234",
        },
    )
    assert response.status_code in (401, 403)


def test_controlled_override_route_moved():
    """POST /emar/controlled-override must NOT be registered under /api/v1/regulatory."""
    response = client.post(
        "/api/v1/regulatory/emar/controlled-override",
        json={"witness_id": str(WITNESS_ID), "witness_pin": "1234"},
    )
    assert response.status_code == 404


def test_fastapi_validation_bounds():
    """Declarative FastAPI/Pydantic validation bounds are registered on the
    routes (limit/offset range, 2-letter state_code), asserted via OpenAPI so
    no database round-trip is needed."""
    schema = app.openapi()

    update_params = {p["name"]: p for p in schema["paths"]["/api/v1/regulatory/updates"]["get"]["parameters"]}
    limit_schema = update_params["limit"]["schema"]
    assert limit_schema["type"] == "integer"
    assert limit_schema["minimum"] == 1
    assert limit_schema["maximum"] == 200
    assert limit_schema["default"] == 50
    offset_schema = update_params["offset"]["schema"]
    assert offset_schema["type"] == "integer"
    assert offset_schema["minimum"] == 0
    assert offset_schema["default"] == 0
    sc = update_params["state_code"]["schema"]
    assert any(s.get("minLength") == 2 and s.get("maxLength") == 2 for s in sc.get("anyOf", [sc]))

    rb_params = {p["name"]: p for p in schema["paths"]["/api/v1/regulatory/rulebooks/{state_code}"]["get"]["parameters"]}
    assert rb_params["state_code"]["schema"]["minLength"] == 2
    assert rb_params["state_code"]["schema"]["maxLength"] == 2


# ---------------------------------------------------------------------------
# Direct endpoint-logic tests (no real database; FakeSession stands in)
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_invalid_witness_pin_returns_401():
    db = FakeSession(execute_rows=[[], [_witness_user("correct-pin")]])
    data = ControlledOverrideCreate(
        medication_rxcui="197361",
        state_code="ID",
        default_schedule="Legend",
        override_schedule="Schedule V",
        clinical_reason="Emergency reclassification per ID Board of Pharmacy",
        witness_id=WITNESS_ID,
        witness_pin="wrong-pin",
    )
    with pytest.raises(HTTPException) as exc:
        await create_controlled_override(data, db, _ctx(user_id=CLINICIAN_ID))
    assert exc.value.status_code == 401
    assert not db.committed


@pytest.mark.asyncio
async def test_self_witnessing_denied_403():
    db = FakeSession(execute_rows=[[], [_witness_user("correct-pin")]])
    data = ControlledOverrideCreate(
        medication_rxcui="197361",
        state_code="ID",
        default_schedule="Legend",
        override_schedule="Schedule V",
        clinical_reason="Emergency reclassification per ID Board of Pharmacy",
        witness_id=WITNESS_ID,
        witness_pin="correct-pin",
    )
    with pytest.raises(HTTPException) as exc:
        await create_controlled_override(data, db, _ctx(user_id=WITNESS_ID, role="rn"))
    assert exc.value.status_code == 403
    assert not db.committed


@pytest.mark.asyncio
async def test_witness_non_clinical_or_different_facility_denied_403():
    # Witness exists but is NOT active clinical staff at the SAME facility
    # (e.g. a family member, or a clinician at a different facility).
    db = FakeSession(execute_rows=[[], []])
    data = ControlledOverrideCreate(
        medication_rxcui="197361",
        state_code="ID",
        default_schedule="Legend",
        override_schedule="Schedule V",
        clinical_reason="Emergency reclassification per ID Board of Pharmacy",
        witness_id=WITNESS_ID,
        witness_pin="correct-pin",
    )
    with pytest.raises(HTTPException) as exc:
        await create_controlled_override(data, db, _ctx(user_id=CLINICIAN_ID, role="rn"))
    assert exc.value.status_code == 403
    assert not db.committed


@pytest.mark.asyncio
async def test_rulebook_adoption_deep_merge():
    base_rules = {
        "schedules": {
            "C-II": ["Oxycodone", "Morphine"],
            "C-V": ["Pregabalin"],
        },
        "pdmp_reporting_frequency": "24_hours",
    }
    diff = {
        "schedules": {
            "C-V": ["Gabapentin"],  # partial diff for C-V only
        },
        "pdmp_reporting_frequency": "real_time",
    }
    staged = _staged_update("ID: Gabapentin added to Schedule V with PDMP reporting")
    staged.diff_jsonb = diff
    current = _active_rulebook(base_rules)

    db = FakeSession(execute_rows=[[], [staged], [current]])
    req = AdoptUpdateRequest(version_tag="ID-BOP-2025")

    result = await adopt_regulatory_update(UPDATE_ID, req, db, _ctx(role="org_admin"))

    assert db.committed is True
    # Prior active version deactivated via UPDATE within the transaction
    assert any(
        "UPDATE" in str(s) and "state_rulebooks" in str(s) and "is_active" in str(s)
        for s in db.executed
    ), "expected deactivation UPDATE for prior active rulebook version"
    added = [a for a in db.added if isinstance(a, StateRulebook)]
    assert len(added) == 1
    merged = added[0].rules_jsonb
    assert merged["schedules"]["C-II"] == ["Oxycodone", "Morphine"]  # untouched base
    assert merged["schedules"]["C-V"] == ["Gabapentin"]  # diff replaced C-V list
    assert merged["pdmp_reporting_frequency"] == "real_time"  # diff overrode base
    assert staged.status == "adopted"
    assert staged.reviewed_by == CLINICIAN_ID
    assert result.id == UPDATE_ID


@pytest.mark.asyncio
async def test_adoption_restricted_to_org_admin_or_super_admin():
    staged = _staged_update("ID: Gabapentin added to Schedule V with PDMP reporting")
    current = _active_rulebook({"schedules": {"C-II": ["Oxycodone"]}})
    db = FakeSession(execute_rows=[[staged], [current]])

    with pytest.raises(HTTPException) as exc:
        await adopt_regulatory_update(
            UPDATE_ID, AdoptUpdateRequest(), db, _ctx(role="rn")
        )
    assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_run_watchdogs_now_deduplicates_staged_updates():
    duplicate = _staged_update("ID: Gabapentin added to Schedule V with PDMP reporting")
    oh_nutritional = _staged_update(
        "OH: Added nutritional_status to quarterly assessment requirements", state_code="OH"
    )
    oh_oarrs = _staged_update("OH: OARRS real-time PDMP reporting mandate", state_code="OH")

    db = FakeSession(
        execute_rows=[
            # run 1: SET LOCAL
            [],
            # run 1: tenant facility states
            [("ID",), ("OH",)],
            # run 1: ID CS / OH assessment / OH CS already-staged (nothing pending yet)
            [],
            [],
            [],
            # run 1: RESET LOCAL (apply_audit_context exit)
            [],
            # run 2: SET LOCAL
            [],
            # run 2: tenant facility states
            [("ID",), ("OH",)],
            # run 2: ID CS / OH assessment / OH CS already-staged -> duplicates
            [duplicate],
            [oh_nutritional],
            [oh_oarrs],
        ]
    )
    ctx = _ctx(role="org_admin")
    req = WatchdogRunRequest(state_codes=None, watchdog_types=None)

    run1 = await run_watchdogs_now(req, db, ctx)
    assert run1.updates_staged == 3  # ID CS + OH assessment + OH CS
    assert run1.duplicates_skipped == 0
    assert db.committed is True

    run2 = await run_watchdogs_now(req, db, ctx)
    assert run2.updates_staged == 0
    assert run2.duplicates_skipped == 3
    assert db.committed is True


def test_deep_merge_never_overwrites_whole_rulebook():
    base = {"a": {"x": 1, "y": 2}, "b": 1, "c": {"d": {"e": 3}}}
    diff = {"a": {"x": 10}, "c": {"d": {"f": 4}}}
    assert deep_merge(base, diff) == {
        "a": {"x": 10, "y": 2},
        "b": 1,
        "c": {"d": {"e": 3, "f": 4}},
    }
