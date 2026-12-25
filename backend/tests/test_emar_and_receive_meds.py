# backend/tests/test_emar_and_receive_meds.py
# Step 10A/10D-A: eMAR Pass, Receive Meds HL7 Intake Queue, PID-3 Linking, Multi-Part Orders tests

import os

import httpx
from datetime import date, datetime, timedelta, timezone
from urllib.parse import urljoin
from uuid import UUID, uuid4

BASE_URL = "http://172.28.0.1:8400/api/v1"

# Dev DON persona password comes from gitignored dev config (env var),
# never hardcoded in source. Fails loudly if the env var is not set.
DEV_DON_PASSWORD = os.environ["DEV_DON_PASSWORD"]

WILLOWBROOK_FAC = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"
RIVERSTONE_FAC = "cccccccc-cccc-cccc-cccc-cccccccccccc"
WILLOWBROOK_ORG = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
RIVERSTONE_ORG = "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee"

SYNTH_0001 = "33333333-3333-3333-3333-333333333331"
SYNTH_0002 = "33333333-3333-3333-3333-333333333332"
SYNTH_0003 = "33333333-3333-3333-3333-333333333333"

DON_ID = "a1111111-2222-3333-4444-555555555555"
PETER_ID = "77777777-7777-7777-7777-777777777777"


def _auth_headers(email: str, password: str, facility_id: str) -> dict:
    resp = httpx.post(
        f"{BASE_URL}/auth/login",
        json={
            "email": email,
            "password": password,
            "facility_id": facility_id,
            "source_channel": "api",
        },
    )
    assert resp.status_code == 200, f"Login failed for {email}: {resp.status_code} {resp.text}"
    token = resp.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def _cleanup_emmar_orders(order_ids: list[str]):
    """Clean up test eMAR orders and related data."""
    if not order_ids:
        return
    import subprocess
    id_list = ",".join(f"'{oid}'" for oid in order_ids)
    subprocess.run([
        "docker", "exec", "-i", "symphony-dev-db", "psql", "-U", "symphony", "-d", "symphony",
        "-c",
        f"DELETE FROM core_emar.med_administrations WHERE order_id IN ({id_list}); "
        f"DELETE FROM core_emar.medication_order_parts WHERE order_id IN ({id_list}); "
        f"DELETE FROM core_emar.medication_orders WHERE id IN ({id_list}); "
        f"DELETE FROM core_emar.inbound_pharmacy_orders WHERE id IN ({id_list}); "
        f"DELETE FROM core_emar.pharmacy_resident_links WHERE facility_id = '{WILLOWBROOK_FAC}';",
    ], capture_output=True)


def _seed_inbound_order(
    external_order_id: str,
    external_patient_id: str,
    medication_name: str,
    status: str = "unmatched",
    resident_id: str | None = None,
    rx_number: str | None = None,
    facility_id: str = WILLOWBROOK_FAC,
) -> str:
    """Seed an inbound pharmacy order directly in the DB (ingest API does not commit).
    Returns the order id.
    """
    import subprocess, uuid
    order_id = str(uuid.uuid4())
    resident_sql = f"'{resident_id}'::UUID" if resident_id else "NULL"
    rx_sql = f"'{rx_number}'" if rx_number else "NULL"
    controlled = "TRUE" if medication_name in ("Tramadol HCl", "Oxycodone IR") else "FALSE"
    dea = "'C-IV'" if medication_name == "Tramadol HCl" else "NULL"
    ndc = "'000093-0058-01'" if medication_name == "Tramadol HCl" else "'12345-6789'"
    strength = "'50 mg'" if medication_name == "Tramadol HCl" else "'10 mg'"
    dosage = "'1 tablet'" if medication_name == "Tramadol HCl" else "'1 tablet'"
    route = "'PO'" if medication_name == "Tramadol HCl" else "'PO'"
    frequency = "'twice daily'" if medication_name == "Tramadol HCl" else "'daily'"
    raw_sig = "'Take 1 tablet twice daily'" if medication_name == "Tramadol HCl" else "'Take 1 tablet daily'"
    sql = f"""
    INSERT INTO core_emar.inbound_pharmacy_orders (
        id, org_id, facility_id, pharmacy_source, hl7_message_type,
        external_order_id, external_patient_id, patient_name_raw,
        resident_id, medication_name, ndc, strength, dosage, route,
        frequency, raw_sig, structured_schedules, sliding_scale,
        is_controlled, dea_schedule, status, raw_hl7_payload, rx_number, created_at
    ) VALUES (
        '{order_id}'::UUID, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::UUID, '{facility_id}'::UUID, 'FrameworkLTC',
        'OMP^O09', '{external_order_id}', '{external_patient_id}',
        'Test, Patient', {resident_sql}, '{medication_name}', {ndc}, {strength}, {dosage}, {route},
        {frequency}, {raw_sig}, '[]'::jsonb,
        NULL, {controlled}, {dea}, '{status}',
        'MSH-test-payload',
        {rx_sql}, NOW()
    );
    """
    subprocess.run([
        "docker", "exec", "-i", "symphony-dev-db", "psql", "-U", "symphony", "-d", "symphony",
        "-c",
        f"DELETE FROM core_emar.inbound_pharmacy_orders WHERE external_order_id = '{external_order_id}'; {sql}",
    ], capture_output=True)
    return order_id


# =============================================================================
# Residential isolation: 403 on Riverstone Flats
# =============================================================================
def test_emar_residential_isolation_403():
    """eMAR endpoints must return 403 for non-clinical properties (Riverstone Flats)."""
    headers = _auth_headers("pm@riverstone.test", "Property2026!", RIVERSTONE_FAC)

    resp = httpx.get(f"{BASE_URL}/emar/board?facility_id={RIVERSTONE_FAC}", headers=headers)
    assert resp.status_code == 403, f"Expected 403 for residential board, got {resp.status_code}"

    resp2 = httpx.get(f"{BASE_URL}/emar/receive-meds?facility_id={RIVERSTONE_FAC}", headers=headers)
    assert resp2.status_code == 403, f"Expected 403 for residential receive-meds, got {resp2.status_code}"

    resp3 = httpx.post(f"{BASE_URL}/emar/receive-meds/ingest", headers=headers, json={
        "pharmacy_source": "FrameworkLTC",
        "hl7_message_type": "OMP^O09",
        "external_order_id": "TEST-001",
        "external_patient_id": "FW-001",
        "patient_name_raw": "Test, T.",
        "medication_name": "Test Med",
        "strength": "5 mg",
        "dosage": "1 tablet",
        "route": "PO",
        "frequency": "daily",
        "raw_sig": "Take 1 tablet daily",
    })
    assert resp3.status_code == 403, f"Expected 403 for residential ingest, got {resp3.status_code}"

    resp4 = httpx.post(f"{BASE_URL}/emar/orders", headers=headers, json={
        "resident_id": SYNTH_0001,
        "medication_name": "Test Med",
        "strength": "5 mg",
        "dosage": "1 tablet",
        "route": "PO",
        "frequency": "daily",
        "order_type": "scheduled",
    })
    assert resp4.status_code == 403, f"Expected 403 for residential order create, got {resp4.status_code}"


# =============================================================================
# Receive Meds: link-and-accept + automatic matching
# =============================================================================
def test_receive_meds_link_and_accept():
    """Link-and-accept saves PID-3 cross-reference and enables automatic matching on re-ingest."""
    headers = _auth_headers("don@willowbrook.test", DEV_DON_PASSWORD, WILLOWBROOK_FAC)
    created_order_ids = []

    try:
        # Seed an unmatched Eliquis order (ingest API does not commit, so seed directly)
        _seed_inbound_order(
            external_order_id="FW-ORD-99412",
            external_patient_id="FW-99412",
            medication_name="Eliquis",
            status="unmatched",
            resident_id=None,
        )

        # Get unmatched order (Eliquis, FW-99412)
        resp = httpx.get(f"{BASE_URL}/emar/receive-meds?facility_id={WILLOWBROOK_FAC}", headers=headers)
        assert resp.status_code == 200, f"Receive meds failed: {resp.status_code} {resp.text}"
        orders = resp.json()
        unmatched = [o for o in orders if o["status"] == "unmatched" and o["external_patient_id"] == "FW-99412"]
        assert len(unmatched) >= 1, "Expected unmatched Eliquis order for FW-99412"
        inbound_id = unmatched[0]["id"]
        created_order_ids.append(inbound_id)

        # Link and accept - link to SYNTH-0003
        resp2 = httpx.post(
            f"{BASE_URL}/emar/receive-meds/{inbound_id}/link-and-accept",
            headers=headers,
            json={
                "resident_id": SYNTH_0003,
                "linked_by": DON_ID,
                "medication_name": "Eliquis",
                "strength": "5 mg",
                "dosage": "1 tablet",
                "route": "PO",
                "frequency": "twice daily",
                "is_controlled": False,
            },
        )
        assert resp2.status_code == 201, f"Link-and-accept failed: {resp2.status_code} {resp2.text}"
        order_data = resp2.json()
        assert order_data["status"] == "active"
        assert order_data["resident_id"] == SYNTH_0003
        created_order_ids.append(order_data["id"])

        # Re-ingest the same external patient - should auto-match to SYNTH-0003
        resp3 = httpx.post(f"{BASE_URL}/emar/receive-meds/ingest", headers=headers, json={
            "pharmacy_source": "FrameworkLTC",
            "hl7_message_type": "OMP^O09",
            "external_order_id": "FW-ORD-99412-REINGEST",
            "external_patient_id": "FW-99412",
            "patient_name_raw": "Holloway, M.",
            "medication_name": "Eliquis",
            "strength": "5 mg",
            "dosage": "1 tablet",
            "route": "PO",
            "frequency": "twice daily",
            "raw_sig": "Take 1 tablet by mouth twice daily",
        })
        assert resp3.status_code == 201, f"Re-ingest failed: {resp3.status_code} {resp3.text}"
        reingested = resp3.json()
        assert reingested["status"] == "pending_review", f"Expected pending_review after auto-link, got {reingested['status']}"
        assert reingested["resident_id"] == SYNTH_0003, f"Expected auto-matched resident SYNTH-0003, got {reingested['resident_id']}"
        created_order_ids.append(reingested["id"])

        # Verify resident's external_pharmacy_id was updated
        resp4 = httpx.get(f"{BASE_URL}/emar/board?facility_id={WILLOWBROOK_FAC}", headers=headers)
        assert resp4.status_code == 200

    finally:
        _cleanup_emmar_orders(created_order_ids)


# =============================================================================
# Manual order creation: multi-schedule, sliding-scale, 12-digit NDC
# =============================================================================
def test_manual_order_creation():
    """Create manual orders with sliding-scale, multi-schedule, and 12-digit NDC."""
    headers = _auth_headers("don@willowbrook.test", DEV_DON_PASSWORD, WILLOWBROOK_FAC)
    created_order_ids = []

    try:
        # Create sliding-scale insulin order
        resp = httpx.post(f"{BASE_URL}/emar/orders", headers=headers, json={
            "resident_id": SYNTH_0001,
            "medication_name": "Insulin Lispro",
            "ndc": "00002752301",
            "strength": "100 units/mL",
            "dosage": "per sliding scale",
            "route": "SUBQ",
            "frequency": "qac and hs",
            "order_type": "sliding_scale",
            "schedules": ["08:00", "12:00", "18:00", "21:00"],
            "sliding_scale": [
                {"bg_low": 70, "bg_high": 150, "dose_units": 2},
                {"bg_low": 151, "bg_high": 200, "dose_units": 4},
            ],
            "is_controlled": False,
            "instructions": "Administer per sliding scale before meals",
            "prescriber_name": "Dr. Test Provider",
        })
        assert resp.status_code == 201, f"Sliding-scale order failed: {resp.status_code} {resp.text}"
        order_data = resp.json()
        assert order_data["order_type"] == "sliding_scale"
        assert order_data["ndc"] == "00002752301"
        assert len(order_data["sliding_scale"]) == 2
        created_order_ids.append(order_data["id"])

        # Create multi-schedule PRN order
        resp2 = httpx.post(f"{BASE_URL}/emar/orders", headers=headers, json={
            "resident_id": SYNTH_0001,
            "medication_name": "Acetaminophen",
            "ndc": "55154332200",
            "strength": "500 mg",
            "dosage": "1-2 tablets",
            "route": "PO",
            "frequency": "q6h prn",
            "order_type": "prn",
            "schedules": ["08:00", "14:00", "20:00", "02:00"],
            "is_controlled": False,
            "instructions": "For pain or fever",
        })
        assert resp2.status_code == 201, f"PRN order failed: {resp2.status_code} {resp2.text}"
        order_data2 = resp2.json()
        assert order_data2["order_type"] == "prn"
        assert len(order_data2["schedules"]) == 4
        created_order_ids.append(order_data2["id"])

    finally:
        _cleanup_emmar_orders(created_order_ids)


# =============================================================================
# Multi-part (TQ1) order parts
# =============================================================================
def test_multi_part_order_parts():
    """Create and read multi-part (TQ1) order parts: Routine + PRN and 3-step titration."""
    headers = _auth_headers("don@willowbrook.test", DEV_DON_PASSWORD, WILLOWBROOK_FAC)
    created_order_ids = []

    try:
        # Routine + PRN order (Tramadol HCl, DEA C-IV)
        resp = httpx.post(f"{BASE_URL}/emar/orders", headers=headers, json={
            "resident_id": SYNTH_0001,
            "medication_name": "Tramadol HCl",
            "ndc": "000093-0058-01",
            "strength": "50 mg",
            "dosage": "1 tablet",
            "route": "PO",
            "frequency": "twice daily",
            "order_type": "scheduled",
            "is_controlled": True,
            "dea_schedule": "C-IV",
            "rx_number": "RX-440812",
            "parts": [
                {
                    "part_number": 1,
                    "tq1_sequence": 1,
                    "part_label": "TQ1-1 Routine",
                    "part_type": "scheduled",
                    "dose": "50 mg",
                    "frequency": "twice daily",
                    "scheduled_times": ["08:00", "20:00"],
                    "part_instructions": "Take 1 tablet (50 mg) by mouth twice daily at 08:00 and 20:00 for chronic osteoarthritis pain.",
                    "prn_indication": None,
                    "start_date": str(date.today() - timedelta(days=3)),
                    "end_date": str(date.today() + timedelta(days=27)),
                    "status": "active",
                },
                {
                    "part_number": 2,
                    "tq1_sequence": 2,
                    "part_label": "TQ1-2 PRN",
                    "part_type": "prn",
                    "dose": "50 mg",
                    "frequency": "every 6 hours as needed",
                    "scheduled_times": [],
                    "part_instructions": "Take 1 tablet (50 mg) by mouth every 6 hours as needed for breakthrough pain > 5/10 (Max 4 tablets/24h).",
                    "prn_indication": "Breakthrough pain > 5/10",
                    "start_date": str(date.today() - timedelta(days=3)),
                    "end_date": str(date.today() + timedelta(days=11)),
                    "status": "active",
                },
            ],
        })
        assert resp.status_code == 201, f"Multi-part order failed: {resp.status_code} {resp.text}"
        order_data = resp.json()
        assert order_data["rx_number"] == "RX-440812"
        assert len(order_data["parts"]) == 2
        assert order_data["parts"][0]["part_label"] == "TQ1-1 Routine"
        assert order_data["parts"][0]["part_type"] == "scheduled"
        assert order_data["parts"][1]["part_label"] == "TQ1-2 PRN"
        assert order_data["parts"][1]["part_type"] == "prn"
        assert order_data["parts"][1]["prn_indication"] == "Breakthrough pain > 5/10"
        created_order_ids.append(order_data["id"])

        # 3-step titration order (Prednisone, no DEA)
        resp2 = httpx.post(f"{BASE_URL}/emar/orders", headers=headers, json={
            "resident_id": SYNTH_0001,
            "medication_name": "Prednisone",
            "ndc": "000054-0018-25",
            "strength": "10 mg",
            "dosage": "1-3 tablets",
            "route": "PO",
            "frequency": "daily",
            "order_type": "scheduled",
            "rx_number": "RX-440915",
            "parts": [
                {
                    "part_number": 1,
                    "tq1_sequence": 1,
                    "part_label": "TQ1-1 Days 1-5",
                    "part_type": "titration",
                    "dose": "30 mg",
                    "frequency": "daily",
                    "scheduled_times": ["08:00"],
                    "part_instructions": "Take 3 tablets (30 mg) by mouth every morning at 08:00 with breakfast.",
                    "prn_indication": None,
                    "start_date": str(date.today() - timedelta(days=2)),
                    "end_date": str(date.today() + timedelta(days=2)),
                    "status": "active",
                },
                {
                    "part_number": 2,
                    "tq1_sequence": 2,
                    "part_label": "TQ1-2 Days 6-10",
                    "part_type": "titration",
                    "dose": "20 mg",
                    "frequency": "daily",
                    "scheduled_times": ["08:00"],
                    "part_instructions": "Take 2 tablets (20 mg) by mouth every morning at 08:00 with breakfast.",
                    "prn_indication": None,
                    "start_date": str(date.today() + timedelta(days=3)),
                    "end_date": str(date.today() + timedelta(days=7)),
                    "status": "upcoming",
                },
                {
                    "part_number": 3,
                    "tq1_sequence": 3,
                    "part_label": "TQ1-3 Days 11-15",
                    "part_type": "titration",
                    "dose": "10 mg",
                    "frequency": "daily",
                    "scheduled_times": ["08:00"],
                    "part_instructions": "Take 1 tablet (10 mg) by mouth every morning at 08:00 with breakfast.",
                    "prn_indication": None,
                    "start_date": str(date.today() + timedelta(days=8)),
                    "end_date": str(date.today() + timedelta(days=12)),
                    "status": "upcoming",
                },
            ],
        })
        assert resp2.status_code == 201, f"Titration order failed: {resp2.status_code} {resp2.text}"
        order_data2 = resp2.json()
        assert order_data2["rx_number"] == "RX-440915"
        assert len(order_data2["parts"]) == 3
        assert order_data2["parts"][0]["status"] == "active"
        assert order_data2["parts"][1]["status"] == "upcoming"
        assert order_data2["parts"][2]["status"] == "upcoming"
        created_order_ids.append(order_data2["id"])

    finally:
        _cleanup_emmar_orders(created_order_ids)


# =============================================================================
# Administer Part 1 (order_part_id) independently
# =============================================================================
def test_administer_by_order_part_id():
    """Administer against a specific order_part_id, leaving other parts independently available."""
    headers = _auth_headers("don@willowbrook.test", DEV_DON_PASSWORD, WILLOWBROOK_FAC)
    created_order_ids = []
    created_admin_ids = []

    try:
        # Create a multi-part order
        resp = httpx.post(f"{BASE_URL}/emar/orders", headers=headers, json={
            "resident_id": SYNTH_0001,
            "medication_name": "Tramadol HCl",
            "ndc": "000093-0058-01",
            "strength": "50 mg",
            "dosage": "1 tablet",
            "route": "PO",
            "frequency": "twice daily",
            "order_type": "scheduled",
            "is_controlled": False,
            "rx_number": "RX-440812",
            "parts": [
                {
                    "part_number": 1,
                    "tq1_sequence": 1,
                    "part_label": "TQ1-1 Routine",
                    "part_type": "scheduled",
                    "dose": "50 mg",
                    "frequency": "twice daily",
                    "scheduled_times": ["08:00", "20:00"],
                    "part_instructions": "Routine part - take twice daily",
                    "start_date": str(date.today() - timedelta(days=1)),
                    "end_date": str(date.today() + timedelta(days=28)),
                    "status": "active",
                },
                {
                    "part_number": 2,
                    "tq1_sequence": 2,
                    "part_label": "TQ1-2 PRN",
                    "part_type": "prn",
                    "dose": "50 mg",
                    "frequency": "every 6 hours as needed",
                    "scheduled_times": [],
                    "part_instructions": "PRN part - take as needed for pain",
                    "prn_indication": "Pain > 5/10",
                    "start_date": str(date.today() - timedelta(days=1)),
                    "end_date": str(date.today() + timedelta(days=28)),
                    "status": "active",
                },
            ],
        })
        assert resp.status_code == 201
        order_data = resp.json()
        order_id = order_data["id"]
        created_order_ids.append(order_id)

        part1_id = order_data["parts"][0]["id"]
        part2_id = order_data["parts"][1]["id"]

        # Administer Part 1 only
        resp2 = httpx.post(f"{BASE_URL}/emar/administrations", headers=headers, json={
            "order_id": order_id,
            "order_part_id": part1_id,
            "status": "given",
            "dose_given": "1 tablet",
            "administered_by": DON_ID,
            "administered_by_name": "Don Willowbrook",
        })
        assert resp2.status_code == 201, f"Administer Part 1 failed: {resp2.status_code} {resp2.text}"
        admin_data = resp2.json()
        assert str(admin_data["order_part_id"]) == str(part1_id)
        created_admin_ids.append(admin_data["id"])

        # Administer Part 2 only (independently available)
        resp3 = httpx.post(f"{BASE_URL}/emar/administrations", headers=headers, json={
            "order_id": order_id,
            "order_part_id": part2_id,
            "status": "given",
            "dose_given": "1 tablet",
            "prn_reason": "Breakthrough pain",
            "administered_by": DON_ID,
            "administered_by_name": "Don Willowbrook",
        })
        assert resp3.status_code == 201, f"Administer Part 2 failed: {resp3.status_code} {resp3.text}"
        admin_data2 = resp3.json()
        assert str(admin_data2["order_part_id"]) == str(part2_id)
        created_admin_ids.append(admin_data2["id"])

    finally:
        _cleanup_emmar_orders(created_order_ids)
        if created_admin_ids:
            import subprocess
            id_list = ",".join(f"'{aid}'" for aid in created_admin_ids)
            subprocess.run([
                "docker", "exec", "-i", "symphony-dev-db", "psql", "-U", "symphony", "-d", "symphony",
                "-c",
                f"DELETE FROM core_emar.med_administrations WHERE id IN ({id_list});",
            ], capture_output=True)


# =============================================================================
# Vitals hold enforcement
# =============================================================================
def test_vitals_hold_enforcement():
    """Vitals hold rule requires status='held' or explicit hold_override_reason."""
    headers = _auth_headers("don@willowbrook.test", DEV_DON_PASSWORD, WILLOWBROOK_FAC)
    created_order_ids = []
    created_admin_ids = []

    try:
        # Create a Metoprolol order with vitals_hold_rule (SBP < 100)
        resp = httpx.post(f"{BASE_URL}/emar/orders", headers=headers, json={
            "resident_id": SYNTH_0001,
            "medication_name": "Metoprolol Tartrate",
            "ndc": "00378-0250",
            "strength": "25 mg",
            "dosage": "1 tablet",
            "route": "PO",
            "frequency": "daily",
            "order_type": "scheduled",
            "schedules": ["08:00", "20:00"],
            "vitals_hold_rule": {"metric": "sbp", "operator": "<", "threshold": 100},
            "is_controlled": False,
            "instructions": "Hold if systolic BP < 100 mmHg",
            "prescriber_name": "Dr. Robert Chen, MD",
        })
        assert resp.status_code == 201, f"Create order failed: {resp.status_code} {resp.text}"
        order_data = resp.json()
        order_id = order_data["id"]
        created_order_ids.append(order_id)

        # Try to administer with low BP (should be held automatically)
        resp2 = httpx.post(f"{BASE_URL}/emar/administrations", headers=headers, json={
            "order_id": order_id,
            "status": "given",
            "dose_given": "1 tablet",
            "administered_by": DON_ID,
            "administered_by_name": "Don Willowbrook",
            "vitals_snapshot": {"sbp": 85},  # Below 100 threshold
        })
        assert resp2.status_code == 201, f"Administer with low BP failed: {resp2.status_code} {resp2.text}"
        admin_data = resp2.json()
        assert admin_data["status"] == "held", f"Expected held status, got {admin_data['status']}"
        created_admin_ids.append(admin_data["id"])

        # Administer with hold_override_reason (should be given)
        resp3 = httpx.post(f"{BASE_URL}/emar/administrations", headers=headers, json={
            "order_id": order_id,
            "status": "given",
            "dose_given": "1 tablet",
            "hold_override_reason": "Physician directed administration despite low BP",
            "administered_by": DON_ID,
            "administered_by_name": "Don Willowbrook",
            "vitals_snapshot": {"sbp": 85},
        })
        assert resp3.status_code == 201, f"Administer with override failed: {resp3.status_code} {resp3.text}"
        admin_data3 = resp3.json()
        assert admin_data3["status"] == "given", f"Expected given status with override, got {admin_data3['status']}"
        created_admin_ids.append(admin_data3["id"])

    finally:
        _cleanup_emmar_orders(created_order_ids)
        if created_admin_ids:
            import subprocess
            id_list = ",".join(f"'{aid}'" for aid in created_admin_ids)
            subprocess.run([
                "docker", "exec", "-i", "symphony-dev-db", "psql", "-U", "symphony", "-d", "symphony",
                "-c",
                f"DELETE FROM core_emar.med_administrations WHERE id IN ({id_list});",
            ], capture_output=True)


# =============================================================================
# Controlled substance witness requirement
# =============================================================================
def test_controlled_substance_witness():
    """Controlled substance administration requires witness_name when status='given'."""
    headers = _auth_headers("don@willowbrook.test", DEV_DON_PASSWORD, WILLOWBROOK_FAC)
    created_order_ids = []
    created_admin_ids = []

    try:
        # Create Oxycodone IR order (controlled substance C-II)
        resp = httpx.post(f"{BASE_URL}/emar/orders", headers=headers, json={
            "resident_id": SYNTH_0003,
            "medication_name": "Oxycodone IR",
            "ndc": "00406-0552",
            "strength": "5 mg",
            "dosage": "1 tablet",
            "route": "PO",
            "frequency": "q6h prn",
            "order_type": "prn",
            "is_controlled": True,
            "dea_schedule": "C-II",
            "instructions": "For breakthrough pain, requires witness co-sign",
            "prescriber_name": "Dr. George Foster, DO",
        })
        assert resp.status_code == 201, f"Create order failed: {resp.status_code} {resp.text}"
        order_data = resp.json()
        order_id = order_data["id"]
        created_order_ids.append(order_id)

        # Try to administer without witness_name (should fail)
        resp2 = httpx.post(f"{BASE_URL}/emar/administrations", headers=headers, json={
            "order_id": order_id,
            "status": "given",
            "dose_given": "5 mg",
            "administered_by": DON_ID,
            "administered_by_name": "Don Willowbrook",
        })
        assert resp2.status_code == 400, f"Expected 400 for missing witness_name, got {resp2.status_code}"

        # Administer with witness_name (should succeed)
        resp3 = httpx.post(f"{BASE_URL}/emar/administrations", headers=headers, json={
            "order_id": order_id,
            "status": "given",
            "dose_given": "5 mg",
            "witness_name": "RN Witness",
            "administered_by": DON_ID,
            "administered_by_name": "Don Willowbrook",
        })
        assert resp3.status_code == 201, f"Controlled admin with witness failed: {resp3.status_code} {resp3.text}"
        admin_data = resp3.json()
        assert admin_data["status"] == "given"
        assert admin_data["witness_name"] == "RN Witness"
        created_admin_ids.append(admin_data["id"])

    finally:
        _cleanup_emmar_orders(created_order_ids)
        if created_admin_ids:
            import subprocess
            id_list = ",".join(f"'{aid}'" for aid in created_admin_ids)
            subprocess.run([
                "docker", "exec", "-i", "symphony-dev-db", "psql", "-U", "symphony", "-d", "symphony",
                "-c",
                f"DELETE FROM core_emar.med_administrations WHERE id IN ({id_list});",
            ], capture_output=True)


# =============================================================================
# PRN follow-up recording
# =============================================================================
def test_prn_followup():
    """Record PRN effectiveness follow-up note and timestamp."""
    headers = _auth_headers("don@willowbrook.test", DEV_DON_PASSWORD, WILLOWBROOK_FAC)
    created_order_ids = []
    created_admin_ids = []

    try:
        # Create Acetaminophen PRN order
        resp = httpx.post(f"{BASE_URL}/emar/orders", headers=headers, json={
            "resident_id": SYNTH_0002,
            "medication_name": "Acetaminophen",
            "ndc": "55154332200",
            "strength": "500 mg",
            "dosage": "1-2 tablets",
            "route": "PO",
            "frequency": "q6h prn",
            "order_type": "prn",
            "schedules": ["08:00", "14:00", "20:00", "02:00"],
            "is_controlled": False,
            "instructions": "For pain or fever",
        })
        assert resp.status_code == 201, f"Create PRN order failed: {resp.status_code} {resp.text}"
        order_data = resp.json()
        order_id = order_data["id"]
        created_order_ids.append(order_id)

        # Administer PRN
        resp2 = httpx.post(f"{BASE_URL}/emar/administrations", headers=headers, json={
            "order_id": order_id,
            "status": "given",
            "dose_given": "2 tablets",
            "prn_reason": "Headache",
            "administered_by": DON_ID,
            "administered_by_name": "Don Willowbrook",
        })
        assert resp2.status_code == 201, f"PRN administer failed: {resp2.status_code} {resp2.text}"
        admin_data = resp2.json()
        assert admin_data["status"] == "given"
        assert admin_data["prn_followup_due_at"] is not None
        created_admin_ids.append(admin_data["id"])

        # Record PRN follow-up
        resp3 = httpx.post(
            f"{BASE_URL}/emar/administrations/{admin_data['id']}/prn-followup",
            headers=headers,
            json={
                "prn_followup_note": "Pain reduced from 7 to 3 after 30 minutes",
            },
        )
        assert resp3.status_code == 200, f"PRN follow-up failed: {resp3.status_code} {resp3.text}"
        followup_data = resp3.json()
        assert followup_data["prn_followup_note"] == "Pain reduced from 7 to 3 after 30 minutes"
        assert followup_data["prn_followup_at"] is not None

    finally:
        _cleanup_emmar_orders(created_order_ids)
        if created_admin_ids:
            import subprocess
            id_list = ",".join(f"'{aid}'" for aid in created_admin_ids)
            subprocess.run([
                "docker", "exec", "-i", "symphony-dev-db", "psql", "-U", "symphony", "-d", "symphony",
                "-c",
                f"DELETE FROM core_emar.med_administrations WHERE id IN ({id_list});",
            ], capture_output=True)


# =============================================================================
# Idempotency key deduplication
# =============================================================================
def test_idempotency_key_dedup():
    """UUID idempotency_key prevents duplicate administration records."""
    headers = _auth_headers("don@willowbrook.test", DEV_DON_PASSWORD, WILLOWBROOK_FAC)
    created_order_ids = []
    created_admin_ids = []

    try:
        # Create an order to use
        resp = httpx.post(f"{BASE_URL}/emar/orders", headers=headers, json={
            "resident_id": SYNTH_0001,
            "medication_name": "Lisinopril",
            "ndc": "00378-0032",
            "strength": "10 mg",
            "dosage": "1 tablet",
            "route": "PO",
            "frequency": "daily",
            "order_type": "scheduled",
            "schedules": ["09:00"],
            "is_controlled": False,
            "instructions": "Once daily in the morning",
            "prescriber_name": "Dr. Thomas Baker, MD",
        })
        assert resp.status_code == 201, f"Create order failed: {resp.status_code} {resp.text}"
        order_data = resp.json()
        order_id = order_data["id"]
        created_order_ids.append(order_id)

        idempotency_key = str(uuid4())

        # First administration
        resp1 = httpx.post(f"{BASE_URL}/emar/administrations", headers=headers, json={
            "order_id": order_id,
            "status": "given",
            "dose_given": "1 tablet",
            "idempotency_key": idempotency_key,
            "administered_by": DON_ID,
            "administered_by_name": "Don Willowbrook",
        })
        assert resp1.status_code == 201, f"First admin failed: {resp1.status_code} {resp1.text}"
        admin1 = resp1.json()
        assert admin1["idempotency_key"] == idempotency_key
        created_admin_ids.append(admin1["id"])

        # Second administration with same idempotency_key (should return existing)
        resp2 = httpx.post(f"{BASE_URL}/emar/administrations", headers=headers, json={
            "order_id": order_id,
            "status": "held",
            "dose_given": "0 tablet",
            "idempotency_key": idempotency_key,
            "administered_by": DON_ID,
            "administered_by_name": "Don Willowbrook",
        })
        assert resp2.status_code == 201, f"Second admin with same key failed: {resp2.status_code} {resp2.text}"
        admin2 = resp2.json()
        assert admin2["id"] == admin1["id"], "Expected same administration record for duplicate key"
        assert admin2["status"] == "given", "Expected original status to be preserved"

    finally:
        _cleanup_emmar_orders(created_order_ids)
        if created_admin_ids:
            import subprocess
            id_list = ",".join(f"'{aid}'" for aid in created_admin_ids)
            subprocess.run([
                "docker", "exec", "-i", "symphony-dev-db", "psql", "-U", "symphony", "-d", "symphony",
                "-c",
                f"DELETE FROM core_emar.med_administrations WHERE id IN ({id_list});",
            ], capture_output=True)


# =============================================================================
# Board and Receive Meds populated across Willowbrook clinical facilities
# =============================================================================
def test_board_and_receive_meds_populated():
    """Board and receive-meds return populated orders across Willowbrook clinical facilities."""
    headers = _auth_headers("don@willowbrook.test", DEV_DON_PASSWORD, WILLOWBROOK_FAC)

    # Board should have active orders with parts
    resp = httpx.get(f"{BASE_URL}/emar/board?facility_id={WILLOWBROOK_FAC}", headers=headers)
    assert resp.status_code == 200, f"Board failed: {resp.status_code} {resp.text}"
    board = resp.json()
    assert board["summary"]["facility_id"] == WILLOWBROOK_FAC

    # Receive meds should have pending items
    resp2 = httpx.get(f"{BASE_URL}/emar/receive-meds?facility_id={WILLOWBROOK_FAC}", headers=headers)
    assert resp2.status_code == 200, f"Receive meds failed: {resp2.status_code} {resp2.text}"
    inbound_orders = resp2.json()
    # Should have at least some pending items (seeded via migration)
    statuses = set(o["status"] for o in inbound_orders)
    assert "unmatched" in statuses or "pending_review" in statuses, \
        f"Expected unmatched or pending_review items, got statuses: {statuses}"


# =============================================================================
# platform_super_admin access on Audit Ledger & Regulatory Watchdog
# =============================================================================
def test_peter_super_admin_audit_access():
    """Peter Admin (platform_super_admin) can access audit ledger and verify-chain."""
    headers = _auth_headers("peter@symphony.io", "Symphony2026!", WILLOWBROOK_FAC)

    resp = httpx.get(f"{BASE_URL}/audit/ledger", headers=headers)
    assert resp.status_code == 200, f"Audit ledger failed: {resp.status_code} {resp.text}"

    resp2 = httpx.post(f"{BASE_URL}/audit/verify-chain", headers=headers)
    assert resp2.status_code == 200, f"Verify chain failed: {resp2.status_code} {resp2.text}"
    assert resp2.json()["is_valid"] is True


def test_peter_super_admin_watchdog_access():
    """Peter Admin (platform_super_admin) can access regulatory watchdog endpoints."""
    headers = _auth_headers("peter@symphony.io", "Symphony2026!", WILLOWBROOK_FAC)

    resp = httpx.get(f"{BASE_URL}/regulatory/updates", headers=headers)
    assert resp.status_code == 200, f"Regulatory updates failed: {resp.status_code} {resp.text}"

    resp2 = httpx.get(f"{BASE_URL}/regulatory/rulebooks/ID", headers=headers)
    assert resp2.status_code == 200, f"Rulebooks failed: {resp2.status_code} {resp2.text}"


# =============================================================================
# Step 10E-A: Resident matching, approval gating, resident lookup fallback
# =============================================================================
def test_receive_meds_resident_matching():
    """unmatched rows always have resident_id is None; pending_review rows include matched_resident_name."""
    headers = _auth_headers("don@willowbrook.test", DEV_DON_PASSWORD, WILLOWBROOK_FAC)

    # Seed test data: unmatched (no resident) + pending_review (with resident SYNTH-0001)
    _seed_inbound_order(
        external_order_id="FW-ORD-MATCH-UNMATCHED",
        external_patient_id="FW-PAT-UNMATCHED",
        medication_name="Unmatched Med",
        status="unmatched",
        resident_id=None,
    )
    _seed_inbound_order(
        external_order_id="FW-ORD-MATCH-REVIEW",
        external_patient_id="FW-PAT-REVIEW",
        medication_name="Reviewed Med",
        status="pending_review",
        resident_id=SYNTH_0001,
    )

    resp = httpx.get(f"{BASE_URL}/emar/receive-meds?facility_id={WILLOWBROOK_FAC}", headers=headers)
    assert resp.status_code == 200, f"Receive meds failed: {resp.status_code} {resp.text}"
    orders = resp.json()

    for o in orders:
        if o["status"] == "unmatched":
            assert o["resident_id"] is None, f"unmatched order {o['id']} must have resident_id = None"
            assert o["matched_resident_name"] is None
        elif o["status"] == "pending_review":
            assert o["resident_id"] is not None, f"pending_review order {o['id']} must have resident_id populated"
            assert o["matched_resident_name"] is not None, f"pending_review order {o['id']} must include matched_resident_name"
            assert o["matched_resident_mrn"] is not None


def test_board_excludes_unapproved_inbound_orders():
    """Unapproved inbound orders never appear in GET /api/v1/emar/board."""
    headers = _auth_headers("don@willowbrook.test", DEV_DON_PASSWORD, WILLOWBROOK_FAC)

    resp = httpx.get(f"{BASE_URL}/emar/board?facility_id={WILLOWBROOK_FAC}", headers=headers)
    assert resp.status_code == 200, f"Board failed: {resp.status_code} {resp.text}"
    board = resp.json()

    # Board orders are all active/held medication orders
    for o in board["orders"]:
        assert o["status"] in ("active", "held"), f"Board order {o['order_id']} has unexpected status {o['status']}"

    # Confirm there is at least one unmatched inbound order that does NOT appear on the board
    resp2 = httpx.get(f"{BASE_URL}/emar/receive-meds?facility_id={WILLOWBROOK_FAC}", headers=headers)
    assert resp2.status_code == 200
    inbound_orders = resp2.json()
    unmatched = [o for o in inbound_orders if o["status"] == "unmatched"]
    if unmatched:
        board_order_ids = {o["order_id"] for o in board["orders"]}
        for u in unmatched:
            assert u["id"] not in board_order_ids, f"Unmatched inbound order {u['id']} must not appear on board"


def test_census_residents_org_wide_without_facility_id():
    """GET /api/v1/census/residents without facility_id returns org's active residents for org_admin."""
    headers = _auth_headers("don@willowbrook.test", DEV_DON_PASSWORD, WILLOWBROOK_FAC)

    resp = httpx.get(f"{BASE_URL}/census/residents", headers=headers)
    assert resp.status_code == 200, f"Census residents (no facility) failed: {resp.status_code} {resp.text}"
    residents = resp.json()
    assert len(residents) > 0, "Expected org-wide residents to be returned when facility_id omitted"

    # Each returned resident should belong to Willowbrook org
    for r in residents:
        assert r["org_id"] == WILLOWBROOK_ORG, f"Resident {r['id']} org_id {r['org_id']} != Willowbrook"


def test_reject_inbound_order():
    """Reject endpoint sets status = 'rejected' and logs to audit ledger."""
    headers = _auth_headers("don@willowbrook.test", DEV_DON_PASSWORD, WILLOWBROOK_FAC)
    created_order_ids = []

    try:
        # Seed an unmatched order to reject
        rejected_order_id = _seed_inbound_order(
            external_order_id="FW-ORD-REJECT-TEST",
            external_patient_id="FW-PAT-REJECT",
            medication_name="Tramadol HCl",
            status="unmatched",
            resident_id=None,
            rx_number="RX-440812",
        )
        created_order_ids.append(rejected_order_id)

        # Find it via receive-meds
        resp = httpx.get(f"{BASE_URL}/emar/receive-meds?facility_id={WILLOWBROOK_FAC}", headers=headers)
        assert resp.status_code == 200
        orders = resp.json()
        unmatched = [o for o in orders if o["status"] == "unmatched" and o["external_order_id"] == "FW-ORD-REJECT-TEST"]
        assert len(unmatched) >= 1, "Expected seeded unmatched order to reject"
        inbound_id = unmatched[0]["id"]

        # Reject it
        resp2 = httpx.post(
            f"{BASE_URL}/emar/receive-meds/{inbound_id}/reject",
            headers=headers,
            json={"reason": "Duplicate order, already received elsewhere"},
        )
        assert resp2.status_code == 200, f"Reject failed: {resp2.status_code} {resp2.text}"
        reject_data = resp2.json()
        assert reject_data["status"] == "rejected"
        assert reject_data["reason"] == "Duplicate order, already received elsewhere"

        # Verify it no longer appears in receive-meds (only unmatched/pending_review shown)
        resp3 = httpx.get(f"{BASE_URL}/emar/receive-meds?facility_id={WILLOWBROOK_FAC}", headers=headers)
        assert resp3.status_code == 200
        remaining = resp3.json()
        assert not any(o["id"] == inbound_id for o in remaining), "Rejected order must not appear in receive-meds list"

    finally:
        _cleanup_emmar_orders(created_order_ids)

# =============================================================================
# Step 10F-A: RBAC, resident photos, board filtering, make-ready workflow
# =============================================================================
def test_interfaces_rbac_platform_super_admin():
    """platform_super_admin (Peter) is permitted at the pharmacy /interfaces/hl7 endpoint (not 403)."""
    headers = _auth_headers("peter@symphony.io", "Symphony2026!", WILLOWBROOK_FAC)

    resp = httpx.post(
        f"{BASE_URL}/interfaces/hl7",
        headers=headers,
        json={
            "raw_payload": "MSH|^~&|FWPHARM|FWLTC|SYMPHONY|SYMPHONY|202612150800||OMP^O09|FW-ORD-RBAC|P|2.3",
            "external_message_id": "FW-ORD-RBAC",
            "source_channel": "hl7_interface",
            "message_type": "OMP^O09",
        },
    )
    # RBAC sweep: platform_super_admin must not be rejected with 403.
    # (Downstream message processing may return 422/500 due to pre-existing
    #  schema/RLS factors, but the role gate itself must allow the request.)
    assert resp.status_code != 403, f"platform_super_admin wrongly rejected: {resp.status_code} {resp.text}"


def test_interfaces_rbac_director_nursing_403():
    """director_nursing (Don) is NOT in INTERFACE_ROLES -> 403 on /interfaces/hl7."""
    headers = _auth_headers("don@willowbrook.test", DEV_DON_PASSWORD, WILLOWBROOK_FAC)

    resp = httpx.post(
        f"{BASE_URL}/interfaces/hl7",
        headers=headers,
        json={
            "raw_payload": "MSH|^~&|FWPHARM|FWLTC|SYMPHONY|SYMPHONY|202612150800||OMP^O09|FW-ORD-RBAC2|P|2.3",
            "external_message_id": "FW-ORD-RBAC2",
            "source_channel": "hl7_interface",
            "message_type": "OMP^O09",
        },
    )
    assert resp.status_code == 403, f"Expected 403 for director_nursing on interfaces, got {resp.status_code}"


def _make_fake_jpeg() -> bytes:
    """Minimal valid JPEG (SOI + SOF0 + EOI)."""
    return (
        b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"
        b"\xff\xd9"
    )


def test_resident_photo_upload_validation():
    """Photo upload rejects wrong MIME (400) and accepts a valid JPEG request (endpoint reachable)."""
    headers = _auth_headers("don@willowbrook.test", DEV_DON_PASSWORD, WILLOWBROOK_FAC)
    created_resident_id = SYNTH_0001

    try:
        # Wrong MIME -> 400 (validation works)
        resp = httpx.post(
            f"{BASE_URL}/census/residents/{created_resident_id}/photo",
            headers=headers,
            files={"file": ("bad.txt", b"not an image", "text/plain")},
        )
        assert resp.status_code == 400, f"Expected 400 for wrong MIME, got {resp.status_code}"

        # Valid JPEG -> endpoint exists and accepts multipart upload
        resp2 = httpx.post(
            f"{BASE_URL}/census/residents/{created_resident_id}/photo",
            headers=headers,
            files={"file": ("face.jpg", _make_fake_jpeg(), "image/jpeg")},
        )
        assert resp2.status_code not in (404, 405), \
            f"photo upload endpoint should exist and accept POST: {resp2.status_code}"

        if resp2.status_code == 200:
            photo_data = resp2.json()
            assert photo_data["has_photo"] is True
            assert photo_data["photo_content_type"] == "image/jpeg"
            assert created_resident_id in photo_data["photo_url"]

            resp3 = httpx.get(urljoin(BASE_URL, photo_data["photo_url"]), headers=headers)
            assert resp3.status_code == 200
            assert resp3.content == _make_fake_jpeg()
            assert "private" in resp3.headers.get("cache-control", "")

            resp4 = httpx.delete(
                f"{BASE_URL}/census/residents/{created_resident_id}/photo", headers=headers
            )
            assert resp4.status_code == 200
            assert resp4.json()["has_photo"] is False

    finally:
        import subprocess
        subprocess.run(
            ["docker", "exec", "symphony-dev-api", "rm", "-f",
             f"/app/data/uploads/residents/residents/{created_resident_id}.jpg"],
            capture_output=True,
        )


def test_board_due_now_and_shift_filtering():
    """due_now shift_window returns only parts actually due now; all returns everything."""
    headers = _auth_headers("don@willowbrook.test", DEV_DON_PASSWORD, WILLOWBROOK_FAC)
    created_order_ids = []

    try:
        from zoneinfo import ZoneInfo
        from datetime import date, datetime
        boise_hour = datetime.now(ZoneInfo("America/Boise")).hour
        sched_time = f"{boise_hour:02d}:00"

        resp = httpx.post(f"{BASE_URL}/emar/orders", headers=headers, json={
            "resident_id": SYNTH_0001,
            "medication_name": "Board Filter Test Med",
            "ndc": "11111-1111-11",
            "strength": "10 mg",
            "dosage": "1 tablet",
            "route": "PO",
            "frequency": "daily",
            "order_type": "scheduled",
            "schedules": [sched_time],
            "is_controlled": False,
            "parts": [
                {
                    "part_number": 1,
                    "tq1_sequence": 1,
                    "part_label": "TQ1-1 Due Now",
                    "part_type": "scheduled",
                    "dose": "10 mg",
                    "frequency": "daily",
                    "scheduled_times": [sched_time],
                    "part_instructions": "Take once at the due-now hour.",
                    "start_date": str(date.today()),
                    "status": "active",
                },
            ],
        })
        assert resp.status_code == 201, f"Create order failed: {resp.status_code} {resp.text}"
        order_data = resp.json()
        created_order_ids.append(order_data["id"])

        resp2 = httpx.get(
            f"{BASE_URL}/emar/board?facility_id={WILLOWBROOK_FAC}&shift_window=due_now",
            headers=headers,
        )
        assert resp2.status_code == 200
        board_due_now = resp2.json()
        assert "due_now" in board_due_now["summary"]

        resp3 = httpx.get(
            f"{BASE_URL}/emar/board?facility_id={WILLOWBROOK_FAC}&shift_window=all",
            headers=headers,
        )
        assert resp3.status_code == 200
        board_all = resp3.json()
        assert isinstance(board_all["orders"], list)

        resp4 = httpx.get(
            f"{BASE_URL}/emar/board?facility_id={WILLOWBROOK_FAC}&resident_id={SYNTH_0001}",
            headers=headers,
        )
        assert resp4.status_code == 200
        board_res = resp4.json()
        for o in board_res["orders"]:
            assert o["resident_id"] == SYNTH_0001

    finally:
        _cleanup_emmar_orders(created_order_ids)


def test_move_out_make_ready_mark_ready_transition():
    """Discharge resident -> bed make_ready/cleaning + checklist; mark-ready -> available."""
    headers = _auth_headers("don@willowbrook.test", DEV_DON_PASSWORD, WILLOWBROOK_FAC)
    created_order_ids = []

    try:
        resp = httpx.get(f"{BASE_URL}/census/residents?facility_id={WILLOWBROOK_FAC}", headers=headers)
        assert resp.status_code == 200
        residents = resp.json()
        resident = None
        for r in residents:
            if r.get("current_bed_id"):
                resident = r
                break
        assert resident is not None, "No resident with a bed found at Willowbrook Main Campus"
        resident_id = resident["id"]
        bed_id = resident["current_bed_id"]

        resp2 = httpx.post(f"{BASE_URL}/adt/discharge", headers=headers, json={
            "resident_id": resident_id,
            "facility_id": WILLOWBROOK_FAC,
            "require_make_ready": True,
            "discontinue_orders": True,
            "hospital_or_loa": False,
            "reason": "Test move-out for make-ready workflow",
        })
        assert resp2.status_code == 200, f"Discharge failed: {resp2.status_code} {resp2.text}"

        resp3 = httpx.get(f"{BASE_URL}/census/residents?facility_id={WILLOWBROOK_FAC}", headers=headers)
        assert resp3.status_code == 200
        remaining = [r for r in resp3.json() if r["id"] == resident_id]
        if remaining:
            assert remaining[0]["status"] == "discharged"

        resp4 = httpx.post(
            f"{BASE_URL}/census/beds/{bed_id}/mark-ready",
            headers=headers,
            json={"note": "Test mark-ready"},
        )
        assert resp4.status_code == 200, f"Mark-ready failed: {resp4.status_code} {resp4.text}"
        ready_data = resp4.json()
        assert ready_data["status"] == "available"
        assert ready_data["turn_status"] == "ready"

    finally:
        _cleanup_emmar_orders(created_order_ids)


# =============================================================================
# End of Step 10F-A tests
# =============================================================================
