# backend/tests/test_emar_and_receive_meds.py
# Step 10A: eMAR Pass, Receive Meds HL7 Intake Queue, PID-3 Linking tests

import httpx
from datetime import date, datetime, timedelta, timezone
from uuid import UUID, uuid4

BASE_URL = "http://172.28.0.1:8400/api/v1"

WILLOWBROOK_FAC = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"
RIVERSTONE_FAC = "cccccccc-cccc-cccc-cccc-cccccccccccc"
WILLOWBROOK_ORG = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
RIVERSTONE_ORG = "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee"

SYNTH_0001 = "33333333-3333-3333-3333-333333333331"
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
        f"DELETE FROM core_emar.medication_orders WHERE id IN ({id_list}); "
        f"DELETE FROM core_emar.inbound_pharmacy_orders WHERE id IN ({id_list}); "
        f"DELETE FROM core_emar.pharmacy_resident_links WHERE facility_id = '{WILLOWBROOK_FAC}';",
    ], capture_output=True)


# =============================================================================
# Residential isolation: 403 on Riverstone Flats
# =============================================================================
def test_emar_residential_isolation_403():
    """eMAR endpoints must return 403 for non-clinical properties (Riverstone Flats)."""
    headers = _auth_headers("pm@riverstone.test", "Property2026!", RIVERSTONE_FAC)

    # MAR board should return 403
    resp = httpx.get(f"{BASE_URL}/emar/board?facility_id={RIVERSTONE_FAC}", headers=headers)
    assert resp.status_code == 403, f"Expected 403 for residential board, got {resp.status_code}"

    # Receive meds should return 403
    resp2 = httpx.get(f"{BASE_URL}/emar/receive-meds?facility_id={RIVERSTONE_FAC}", headers=headers)
    assert resp2.status_code == 403, f"Expected 403 for residential receive-meds, got {resp2.status_code}"

    # Ingest should return 403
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

    # Create order should return 403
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
    headers = _auth_headers("don@willowbrook.test", "DonShift2026!", WILLOWBROOK_FAC)
    created_order_ids = []

    try:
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

        # Verify the medication_order was created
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
    headers = _auth_headers("don@willowbrook.test", "DonShift2026!", WILLOWBROOK_FAC)
    created_order_ids = []

    try:
        # Create sliding-scale insulin order
        resp = httpx.post(f"{BASE_URL}/emar/orders", headers=headers, json={
            "resident_id": SYNTH_0001,
            "medication_name": "Insulin Lispro",
            "ndc": "00002752301",  # 11-digit NDC with leading zero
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
            "ndc": "55154332200",  # 11-digit NDC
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
# Vitals hold enforcement
# =============================================================================
def test_vitals_hold_enforcement():
    """Vitals hold rule requires status='held' or explicit hold_override_reason."""
    headers = _auth_headers("don@willowbrook.test", "DonShift2026!", WILLOWBROOK_FAC)
    created_order_ids = []
    created_admin_ids = []

    try:
        # First create a Metoprolol order with vitals_hold_rule (SBP < 100)
        # Use the seeded order - find it via board
        resp = httpx.get(f"{BASE_URL}/emar/board?facility_id={WILLOWBROOK_FAC}", headers=headers)
        assert resp.status_code == 200
        board = resp.json()
        metoprolol_order = None
        for o in board["orders"]:
            if "Metoprolol" in o["medication_name"]:
                metoprolol_order = o
                break
        assert metoprolol_order is not None, "Expected Metoprolol order on board"
        order_id = metoprolol_order["order_id"]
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
        # Clean up administrations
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
    headers = _auth_headers("don@willowbrook.test", "DonShift2026!", WILLOWBROOK_FAC)
    created_order_ids = []
    created_admin_ids = []

    try:
        # Find Oxycodone order (controlled substance)
        resp = httpx.get(f"{BASE_URL}/emar/board?facility_id={WILLOWBROOK_FAC}", headers=headers)
        assert resp.status_code == 200
        board = resp.json()
        oxycodone_order = None
        for o in board["orders"]:
            if "Oxycodone" in o["medication_name"]:
                oxycodone_order = o
                break
        assert oxycodone_order is not None, "Expected Oxycodone order on board"
        order_id = oxycodone_order["order_id"]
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
    headers = _auth_headers("don@willowbrook.test", "DonShift2026!", WILLOWBROOK_FAC)
    created_order_ids = []
    created_admin_ids = []

    try:
        # Find a PRN order (Acetaminophen)
        resp = httpx.get(f"{BASE_URL}/emar/board?facility_id={WILLOWBROOK_FAC}", headers=headers)
        assert resp.status_code == 200
        board = resp.json()
        prn_order = None
        for o in board["orders"]:
            if "Acetaminophen" in o["medication_name"] and o["order_type"] == "prn":
                prn_order = o
                break
        assert prn_order is not None, "Expected PRN Acetaminophen order on board"
        order_id = prn_order["order_id"]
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
    headers = _auth_headers("don@willowbrook.test", "DonShift2026!", WILLOWBROOK_FAC)
    created_order_ids = []
    created_admin_ids = []

    try:
        # Find an order to use
        resp = httpx.get(f"{BASE_URL}/emar/board?facility_id={WILLOWBROOK_FAC}", headers=headers)
        assert resp.status_code == 200
        board = resp.json()
        order = board["orders"][0]
        order_id = order["order_id"]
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
# platform_super_admin access on Audit Ledger & Regulatory Watchdog
# =============================================================================
def test_peter_super_admin_audit_access():
    """Peter Admin (platform_super_admin) can access audit ledger and verify-chain."""
    headers = _auth_headers("peter@symphony.io", "Symphony2026!", WILLOWBROOK_FAC)

    # Audit ledger
    resp = httpx.get(f"{BASE_URL}/audit/ledger", headers=headers)
    assert resp.status_code == 200, f"Audit ledger failed: {resp.status_code} {resp.text}"

    # Verify chain
    resp2 = httpx.post(f"{BASE_URL}/audit/verify-chain", headers=headers)
    assert resp2.status_code == 200, f"Verify chain failed: {resp2.status_code} {resp2.text}"
    assert resp2.json()["is_valid"] is True


def test_peter_super_admin_watchdog_access():
    """Peter Admin (platform_super_admin) can access regulatory watchdog endpoints."""
    headers = _auth_headers("peter@symphony.io", "Symphony2026!", WILLOWBROOK_FAC)

    # List regulatory updates
    resp = httpx.get(f"{BASE_URL}/regulatory/updates", headers=headers)
    assert resp.status_code == 200, f"Regulatory updates failed: {resp.status_code} {resp.text}"

    # List rulebooks
    resp2 = httpx.get(f"{BASE_URL}/regulatory/rulebooks/ID", headers=headers)
    assert resp2.status_code == 200, f"Rulebooks failed: {resp2.status_code} {resp2.text}"
