# tests/test_clinical_libraries_dropdowns_and_timing.py
# Track 2 (Migration 041): Clinical Order Libraries, Custom Dropdowns, Liberal Timing & Missouri CSR PRN Validation
# Covers:
#   1. Corporate-to-Facility template and dropdown inheritance + scope-aware Admin/DON RBAC (rn/med_aide -> 403)
#   2. Liberal (±120m) vs. Standard (±60m) vs. Strict Time-Critical (±30m) pass-window due-bucket evaluation
#   3. Missouri CSR (2026-06-30) PRN validation (state_code='MO' missing max frequency or reason -> 422;
#      complete PRN -> allowed; non-MO facility allows optional fields)

from datetime import datetime, timezone
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException

from backend.app.api.v1.adt import ADT_CLINICAL_ROLES, adt_transfer
from backend.app.api.v1.clinical_libraries import (
    ClinicalOrderTemplateCreate,
    CustomDropdownOptionCreate,
    create_clinical_order_template,
    create_custom_dropdown,
    list_clinical_order_templates,
    list_custom_dropdowns,
    resolve_order_timing_window,
    validate_missouri_csr_prn_order,
)
from backend.app.schemas.adt import TransferRequest
from backend.app.api.v1.emar import _part_due_bucket
from backend.app.models.core_audit import LedgerEntry

ORG_ID = UUID("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")
FAC_ID = UUID("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")
CORP_ADMIN_ID = UUID("20000000-0000-0000-0000-000000000010")
DON_ID = UUID("20000000-0000-0000-0000-000000000011")
RN_ID = UUID("20000000-0000-0000-0000-000000000012")


class FakeResult:
    def __init__(self, rows=None):
        self.rows = list(rows or [])

    def all(self):
        return list(self.rows)

    def first(self):
        return self.rows[0] if self.rows else None


class FakeSession:
    def __init__(self, execute_results=None):
        self.queue = list(execute_results or [])
        self.added = []
        self.committed = False

    async def execute(self, stmt, params=None):
        sql = str(stmt).lower()
        if "set_config" in sql or "set local" in sql:
            return FakeResult([])
        if not self.queue:
            return FakeResult([])
        return FakeResult(self.queue.pop(0))

    def add(self, obj):
        self.added.append(obj)

    async def commit(self):
        self.committed = True


def _ctx(uid: UUID, role: str, *, facility_id=FAC_ID):
    return SimpleNamespace(
        user_id=uid,
        org_id=ORG_ID,
        facility_id=facility_id,
        role=role,
        session_id=uuid4(),
        source_channel="web",
        user=SimpleNamespace(
            id=uid,
            is_platform_staff=(role == "platform_super_admin"),
            platform_role=(role if role == "platform_super_admin" else None),
        ),
    )


# ---------------------------------------------------------------------------
# 1. Corporate-to-Facility Inheritance & Scope-Aware Admin/DON RBAC
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_corporate_and_facility_libraries_inheritance_and_rbac():
    now = datetime.now(timezone.utc)
    corp_tpl_id = uuid4()
    fac_tpl_id = uuid4()
    rn_ctx = _ctx(RN_ID, "rn")
    med_aide_ctx = _ctx(RN_ID, "med_aide")
    don_ctx = _ctx(DON_ID, "director_nursing")
    corp_ctx = _ctx(CORP_ADMIN_ID, "corp_admin", facility_id=None)

    # RN can read merged Corporate + Facility templates
    corp_row = (
        corp_tpl_id, ORG_ID, None, "Vitamin D3 Liberal", "supplement",
        "Vitamin D3", "2000 IU", "1 softgel", "PO", "QD",
        "liberal", 120, 120, None, None, None, "With meal", True, CORP_ADMIN_ID, now, now,
    )
    fac_row = (
        fac_tpl_id, ORG_ID, FAC_ID, "Facility Custom Topical", "treatment",
        "Zinc Oxide", "20%", "Apply thin layer", "Topical", "BID",
        "standard", None, None, None, None, None, "Skin barrier", True, DON_ID, now, now,
    )
    templates = await list_clinical_order_templates(
        facility_id=FAC_ID,
        category=None,
        include_inactive=False,
        db=FakeSession(execute_results=[[], [corp_row, fac_row]]),
        ctx=rn_ctx,
    )
    assert len(templates) == 2
    assert templates[0].scope == "corporate"
    assert templates[1].scope == "facility"

    # RN and Med Aide blocked from creating templates or dropdowns -> HTTP 403
    for blocked in (rn_ctx, med_aide_ctx):
        with pytest.raises(HTTPException) as exc_t:
            await create_clinical_order_template(
                payload=ClinicalOrderTemplateCreate(
                    scope="facility",
                    template_name="Unauthorized",
                    category="medication",
                    medication_name="Aspirin",
                ),
                db=FakeSession(),
                ctx=blocked,
            )
        assert exc_t.value.status_code == 403

        with pytest.raises(HTTPException) as exc_d:
            await create_custom_dropdown(
                payload=CustomDropdownOptionCreate(
                    scope="facility",
                    list_type="hold_reason",
                    label="Unauthorized Option",
                ),
                db=FakeSession(),
                ctx=blocked,
            )
        assert exc_d.value.status_code == 403

    # DON blocked from creating Corporate-wide template -> HTTP 403, allowed for Facility scope -> 201
    with pytest.raises(HTTPException) as exc_don_corp:
        await create_clinical_order_template(
            payload=ClinicalOrderTemplateCreate(
                scope="corporate",
                template_name="Corp-Wide Attempt",
                category="medication",
                medication_name="Lisinopril",
            ),
            db=FakeSession(),
            ctx=don_ctx,
        )
    assert exc_don_corp.value.status_code == 403

    db_don = FakeSession(execute_results=[[]])
    don_tpl = await create_clinical_order_template(
        payload=ClinicalOrderTemplateCreate(
            scope="facility",
            facility_id=FAC_ID,
            template_name="Willowbrook Custom Hold",
            category="medication",
            medication_name="Metoprolol",
            timing_mode="strict_time_critical",
            liberal_window_before_min=30,
            liberal_window_after_min=30,
        ),
        db=db_don,
        ctx=don_ctx,
    )
    assert don_tpl.scope == "facility"
    assert don_tpl.timing_mode == "strict_time_critical"
    assert db_don.committed is True
    assert any(
        isinstance(e, LedgerEntry) and e.event_type == "clinical_order_template_created"
        for e in db_don.added
    )

    # Corporate Admin can create Corporate-wide dropdowns
    db_corp = FakeSession(execute_results=[[]])
    dd = await create_custom_dropdown(
        payload=CustomDropdownOptionCreate(
            scope="corporate",
            list_type="late_reason",
            label="Emergency Fall Triage",
            requires_note=True,
        ),
        db=db_corp,
        ctx=corp_ctx,
    )
    assert dd.scope == "corporate"
    assert dd.code == "EMERGENCY_FALL_TRIAGE"
    assert db_corp.committed is True

    # Merged dropdowns list returns Corporate + Facility options
    dd_rows = [
        (dd.id, ORG_ID, None, "late_reason", "EMERGENCY_FALL_TRIAGE", "Emergency Fall Triage", 10, True, True, now, now),
        (uuid4(), ORG_ID, FAC_ID, "late_reason", "THERAPY", "At PT Session", 20, False, True, now, now),
    ]
    merged = await list_custom_dropdowns(
        list_type="late_reason",
        facility_id=FAC_ID,
        include_inactive=False,
        db=FakeSession(execute_results=[[], dd_rows]),
        ctx=rn_ctx,
    )
    assert [m.scope for m in merged] == ["corporate", "facility"]


# ---------------------------------------------------------------------------
# 2. Liberal (±120m) vs. Standard (±60m) vs. Strict Time-Critical (±30m)
# ---------------------------------------------------------------------------


def test_pass_window_timing_modes_standard_liberal_and_time_critical():
    # Scheduled at 08:00, current time is 09:40 (+100 minutes late)
    now_940 = datetime(2026, 12, 21, 9, 40, tzinfo=timezone.utc)
    part = SimpleNamespace(
        id=uuid4(),
        start_date=None,
        part_type="scheduled",
        scheduled_times=["08:00"],
    )

    # Standard (±60m): +100m is OVERDUE
    std_e, std_l = resolve_order_timing_window("standard", 60, 60)
    assert (std_e, std_l) == (60, 60)
    assert _part_due_bucket(part, 9, now_940, set(), early_grace_minutes=std_e, late_grace_minutes=std_l) == "overdue"

    # Liberal (±120m): +100m is STILL DUE_NOW (no false late flag!)
    lib_e, lib_l = resolve_order_timing_window("liberal", 60, 60)
    assert (lib_e, lib_l) == (120, 120)
    assert _part_due_bucket(part, 9, now_940, set(), early_grace_minutes=lib_e, late_grace_minutes=lib_l) == "due_now"

    # Strict Time-Critical (±30m): at 08:40 (+40m late), Standard is due_now but Time-Critical is OVERDUE
    now_840 = datetime(2026, 12, 21, 8, 40, tzinfo=timezone.utc)
    tc_e, tc_l = resolve_order_timing_window("strict_time_critical", 60, 60)
    assert (tc_e, tc_l) == (30, 30)
    assert _part_due_bucket(part, 8, now_840, set(), early_grace_minutes=std_e, late_grace_minutes=std_l) == "due_now"
    assert _part_due_bucket(part, 8, now_840, set(), early_grace_minutes=tc_e, late_grace_minutes=tc_l) == "overdue"


# ---------------------------------------------------------------------------
# 3. Missouri CSR (2026-06-30) PRN Order Validation
# ---------------------------------------------------------------------------


def test_missouri_csr_prn_validation_enforced_in_mo_and_optional_elsewhere():
    # MO facility PRN missing prn_max_frequency -> HTTP 422 citing Missouri CSR (2026-06-30)
    with pytest.raises(HTTPException) as exc_freq:
        validate_missouri_csr_prn_order(
            state_code="MO",
            order_type="prn",
            prn_max_frequency=None,
            prn_reason_for_admin="Mild pain 1-5/10",
        )
    assert exc_freq.value.status_code == 422
    assert "Missouri CSR (2026-06-30)" in str(exc_freq.value.detail)

    # MO facility PRN missing prn_reason_for_admin -> HTTP 422
    with pytest.raises(HTTPException) as exc_reason:
        validate_missouri_csr_prn_order(
            state_code="MO",
            order_type="prn",
            prn_max_frequency="q6h max 3000 mg/24h",
            prn_reason_for_admin="   ",
        )
    assert exc_reason.value.status_code == 422
    assert "Missouri CSR (2026-06-30)" in str(exc_reason.value.detail)

    # MO facility PRN with BOTH fields present -> passes cleanly
    validate_missouri_csr_prn_order(
        state_code="MO",
        order_type="prn",
        prn_max_frequency="q6h max 3000 mg/24h",
        prn_reason_for_admin="Pain 1-5/10 or fever >= 100.4F",
    )

    # Non-MO facility (e.g., ID) allows optional PRN fields
    validate_missouri_csr_prn_order(
        state_code="ID",
        order_type="prn",
        prn_max_frequency=None,
        prn_reason_for_admin=None,
    )


# ---------------------------------------------------------------------------
# 4. Track 2 Polish: Custom Policy timing_windows & library_source_mode
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_policy_library_source_mode_and_custom_timing_windows():
    # Custom policy timing_windows override default liberal/time-critical bounds
    custom_tw = {
        "standard": {"before_min": 45, "after_min": 45},
        "liberal": {"before_min": 180, "after_min": 150},
        "strict_time_critical": {"before_min": 15, "after_min": 20},
    }
    assert resolve_order_timing_window("standard", 60, 60, policy_timing_windows=custom_tw) == (45, 45)
    assert resolve_order_timing_window("liberal", 60, 60, policy_timing_windows=custom_tw) == (180, 150)
    assert resolve_order_timing_window("strict_time_critical", 60, 60, policy_timing_windows=custom_tw) == (15, 20)
    # Explicit per-order override beats policy
    assert resolve_order_timing_window("liberal", 60, 60, 90, 90, policy_timing_windows=custom_tw) == (90, 90)

    # list_clinical_order_templates applies library_source_mode='corp_only' SQL clause
    class CapturingSession(FakeSession):
        def __init__(self, execute_results=None):
            super().__init__(execute_results)
            self.sqls = []

        async def execute(self, stmt, params=None):
            self.sqls.append(str(stmt))
            return await super().execute(stmt, params)

    policy_row = (
        FAC_ID,
        False,  # inherit_from_corp=False
        "corp_only",
        [{"id": "am", "label": "Breakfast", "start": "06:00", "end": "10:59"}],
        custom_tw,
        "c2_only",   # controlled_admin_witness_policy
        datetime.now(timezone.utc),  # updated_at
    )
    cap_db = CapturingSession(execute_results=[[policy_row], []])
    await list_clinical_order_templates(
        facility_id=FAC_ID,
        category=None,
        include_inactive=False,
        db=cap_db,
        ctx=_ctx(RN_ID, "rn"),
    )
    assert any("facility_id IS NULL" in s for s in cap_db.sqls[-1:])


# ---------------------------------------------------------------------------
# 5. Bed Transfer (A02): platform_super_admin Allowed & Unassigned Resident
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_adt_transfer_a02_allows_platform_super_admin_and_unassigned_resident():
    assert "platform_super_admin" in ADT_CLINICAL_ROLES
    assert "corp_admin" in ADT_CLINICAL_ROLES
    assert "executive_director" in ADT_CLINICAL_ROLES

    now = datetime.now(timezone.utc)
    res_id = uuid4()
    to_bed_id = uuid4()
    resident = SimpleNamespace(
        id=res_id,
        facility_id=FAC_ID,
        current_bed_id=None,  # Unassigned!
        updated_at=now,
    )
    target_bed = SimpleNamespace(
        id=to_bed_id,
        status="available",
        updated_at=now,
    )

    class ScalarFakeSession(FakeSession):
        async def execute(self, stmt, params=None):
            res = await super().execute(stmt, params)
            res.scalar_one_or_none = lambda: res.rows[0] if res.rows else None
            res.scalar_one = lambda: res.rows[0]
            return res

        async def flush(self):
            return None

        async def refresh(self, obj):
            if getattr(obj, "id", None) is None:
                obj.id = uuid4()
            if getattr(obj, "created_at", None) is None:
                obj.created_at = now

    db = ScalarFakeSession(execute_results=[[resident], [True], [target_bed]])
    plat_ctx = {
        "user_id": str(uuid4()),
        "org_id": str(ORG_ID),
        "facility_id": str(FAC_ID),
        "role": "platform_super_admin",
        "session_id": str(uuid4()),
        "source_channel": "web",
    }
    res_ev = await adt_transfer(
        transfer=TransferRequest(resident_id=res_id, to_bed_id=to_bed_id, reason="Room assignment"),
        db=db,
        ctx=plat_ctx,
    )
    assert resident.current_bed_id == to_bed_id
    assert target_bed.status == "occupied"
    assert res_ev.hl7_adt_trigger == "A02"
    assert res_ev.from_bed_id is None
    assert res_ev.to_bed_id == to_bed_id
    assert db.committed is True
