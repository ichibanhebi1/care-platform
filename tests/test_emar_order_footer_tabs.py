# tests/test_emar_order_footer_tabs.py
# Verifies schema-drift fixes and RBAC gating for:
#   - GET /api/v1/emar/orders/{order_id}/administrations (uses singular prn_followup_note)
#   - GET /api/v1/emar/orders/{order_id}/technical (uses core_emar.medication_orders + HL7 RBAC)

from datetime import datetime, timezone
from uuid import UUID, uuid4

import pytest

from backend.app.api.v1.emar import (
    get_order_administrations,
    get_order_history,
    get_order_technical_details,
)

ORG_ID = UUID("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")
FAC_ID = UUID("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")
ORDER_ID = UUID("cccccccc-cccc-cccc-cccc-cccccccccccc")
USER_ID = UUID("20000000-0000-0000-0000-000000000001")


class FakeResult:
    def __init__(self, rows=None):
        self.rows = list(rows or [])

    def all(self):
        return list(self.rows)

    def first(self):
        return self.rows[0] if self.rows else None

    def scalar_one_or_none(self):
        return self.rows[0] if self.rows else None


class FakeSession:
    def __init__(self, queue=None):
        self.queue = list(queue or [])
        self.executed_sql = []

    async def execute(self, stmt, params=None):
        self.executed_sql.append(str(stmt))
        if not self.queue:
            return FakeResult([])
        nxt = self.queue.pop(0)
        return nxt if isinstance(nxt, FakeResult) else FakeResult(nxt)


@pytest.mark.asyncio
async def test_order_administrations_uses_singular_prn_followup_note():
    now = datetime(2026, 12, 21, 18, 0, tzinfo=timezone.utc)
    db = FakeSession(
        queue=[
            [
                (
                    uuid4(),
                    ORDER_ID,
                    None,
                    "given",
                    "500 mg PO",
                    now,
                    now,
                    USER_ID,
                    "SYNTH RN",
                    {"pain": 5},
                    None,
                    "Headache",
                    5,
                    2,
                    "Resident reported relief",
                    "Tolerated well",
                    False,
                    None,
                    now,
                )
            ]
        ]
    )
    ctx = {
        "user_id": str(USER_ID),
        "org_id": str(ORG_ID),
        "facility_id": str(FAC_ID),
        "role": "rn",
    }
    res = await get_order_administrations(order_id=ORDER_ID, db=db, ctx=ctx)
    assert len(res["administrations"]) == 1
    assert res["administrations"][0]["prn_followup_note"] == "Resident reported relief"
    sql = "\n".join(db.executed_sql)
    assert "prn_followup_note" in sql
    assert "prn_followup_notes" not in sql


@pytest.mark.asyncio
async def test_order_technical_schema_qualified_and_rbac_gates_raw_hl7():
    # RN cannot view raw HL7 payload
    db_rn = FakeSession(
        queue=[
            [(ORDER_ID, "RX-1001", "00093-3109", "hl7")],
        ]
    )
    ctx_rn = {
        "user_id": str(USER_ID),
        "org_id": str(ORG_ID),
        "facility_id": str(FAC_ID),
        "role": "rn",
    }
    res_rn = await get_order_technical_details(order_id=ORDER_ID, db=db_rn, ctx=ctx_rn)
    assert res_rn["can_view_raw_message"] is False
    assert res_rn["raw_message_restricted"] is True
    assert res_rn["raw_message"] is None
    assert "core_emar.medication_orders" in db_rn.executed_sql[0]
    assert "rxcui" not in db_rn.executed_sql[0].lower()

    # platform_super_admin sees raw HL7 payload
    db_admin = FakeSession(
        queue=[
            [(ORDER_ID, "RX-1001", "00093-3109", "hl7")],
            [("OMP^O09", "MSH|^~\\&|PHARM|FAC|SYM|FAC|20261221||OMP^O09", "hl7")],
        ]
    )
    ctx_admin = {
        "user_id": str(USER_ID),
        "org_id": str(ORG_ID),
        "facility_id": str(FAC_ID),
        "role": "platform_super_admin",
        "platform_role": "platform_super_admin",
    }
    res_admin = await get_order_technical_details(order_id=ORDER_ID, db=db_admin, ctx=ctx_admin)
    assert res_admin["can_view_raw_message"] is True
    assert res_admin["raw_message_restricted"] is False
    assert "OMP^O09" in (res_admin["raw_message"] or "")
    assert "core_emar.medication_orders" in db_admin.executed_sql[0]
    assert "rxcui" not in db_admin.executed_sql[0].lower()


@pytest.mark.asyncio
async def test_order_history_uses_schema_qualified_core_emar_table():
    class ScalarEmpty:
        def scalars(self):
            return self

        def all(self):
            return []

    class HistoryFakeSession(FakeSession):
        async def execute(self, stmt, params=None):
            self.executed_sql.append(str(stmt))
            sql = str(stmt).lower()
            if "set_config" in sql or "set local" in sql:
                return FakeResult([])
            if "core_emar.medication_orders" in sql:
                return FakeResult([(ORDER_ID,)])
            return ScalarEmpty()

    db = HistoryFakeSession()
    ctx = {
        "user_id": str(USER_ID),
        "org_id": str(ORG_ID),
        "facility_id": str(FAC_ID),
        "role": "rn",
        "session_id": str(uuid4()),
    }
    res = await get_order_history(order_id=ORDER_ID, db=db, ctx=ctx)
    assert res == []
    assert any("core_emar.medication_orders" in s.lower() for s in db.executed_sql)
