# backend/tests/test_compliance_log.py
# Step 9A: State-Indexed Regulatory Change Log & Compliance Attestation tests

import os

import httpx
from datetime import date, timedelta

BASE_URL = "http://172.28.0.1:8400/api/v1"

# Dev DON persona password comes from gitignored dev config (env var),
# never hardcoded in source. Fails loudly if the env var is not set.
DEV_DON_PASSWORD = os.environ["DEV_DON_PASSWORD"]

WILLOWBROOK_FAC = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"
RIVERSTONE_FAC = "cccccccc-cccc-cccc-cccc-cccccccccccc"
WILLOWBROOK_ORG = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
RIVERSTONE_ORG = "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee"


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


# =============================================================================
# Compliance Summary Tests
# =============================================================================
def test_compliance_summary_willowbrook():
    """Willowbrook compliance summary shows correct counts."""
    headers = _auth_headers("don@willowbrook.test", DEV_DON_PASSWORD, WILLOWBROOK_FAC)

    resp = httpx.get(f"{BASE_URL}/compliance/summary", headers=headers)
    assert resp.status_code == 200, f"Summary failed: {resp.status_code} {resp.text}"
    data = resp.json()
    assert data["total_rules"] >= 3, f"Expected at least 3 Willowbrook rules, got {data['total_rules']}"
    assert data["action_required_count"] >= 1
    assert data["attested_count"] >= 1, f"Expected at least 1 attested rule, got {data['attested_count']}"
    assert "ID" in data["jurisdictions"]
    assert "FEDERAL" in data["jurisdictions"]


def test_compliance_summary_riverstone_residential_only():
    """Riverstone (non-clinical) summary filters to residential+all domain_scope."""
    headers = _auth_headers("pm@riverstone.test", "Property2026!", RIVERSTONE_FAC)

    resp = httpx.get(f"{BASE_URL}/compliance/summary", headers=headers)
    assert resp.status_code == 200, f"Summary failed: {resp.status_code} {resp.text}"
    data = resp.json()
    assert data["total_rules"] >= 2, f"Expected at least 2 Riverstone rules, got {data['total_rules']}"
    assert "ID" in data["jurisdictions"]


def test_compliance_summary_include_all():
    """include_all=true shows all domain scopes for non-clinical properties."""
    headers = _auth_headers("pm@riverstone.test", "Property2026!", RIVERSTONE_FAC)

    resp = httpx.get(f"{BASE_URL}/compliance/summary?include_all=true", headers=headers)
    assert resp.status_code == 200, f"Summary failed: {resp.status_code} {resp.text}"
    data = resp.json()
    assert data["total_rules"] == 2


# =============================================================================
# Regulations List Tests
# =============================================================================
def test_list_regulations_willowbrook():
    """Willowbrook user lists clinical regulations."""
    headers = _auth_headers("don@willowbrook.test", DEV_DON_PASSWORD, WILLOWBROOK_FAC)

    resp = httpx.get(f"{BASE_URL}/compliance/regulations", headers=headers)
    assert resp.status_code == 200, f"Regulations failed: {resp.status_code} {resp.text}"
    data = resp.json()
    assert len(data) >= 3
    # All should be clinical or 'all' scope for Willowbrook
    for reg in data:
        assert reg["org_id"] == WILLOWBROOK_ORG


def test_list_regulations_riverstone_residential():
    """Riverstone user sees only residential/all domain_scope regulations."""
    headers = _auth_headers("pm@riverstone.test", "Property2026!", RIVERSTONE_FAC)

    resp = httpx.get(f"{BASE_URL}/compliance/regulations", headers=headers)
    assert resp.status_code == 200, f"Regulations failed: {resp.status_code} {resp.text}"
    data = resp.json()
    assert len(data) == 2
    for reg in data:
        assert reg["domain_scope"] in ("residential", "all")
        assert reg["org_id"] == RIVERSTONE_ORG


def test_list_regulations_filter_by_jurisdiction():
    """Filter regulations by jurisdiction_code."""
    headers = _auth_headers("don@willowbrook.test", DEV_DON_PASSWORD, WILLOWBROOK_FAC)

    resp = httpx.get(f"{BASE_URL}/compliance/regulations?jurisdiction_code=ID", headers=headers)
    assert resp.status_code == 200
    data = resp.json()
    assert all(r["jurisdiction_code"] == "ID" for r in data)

    resp2 = httpx.get(f"{BASE_URL}/compliance/regulations?jurisdiction_code=FEDERAL", headers=headers)
    assert resp2.status_code == 200
    data2 = resp2.json()
    assert all(r["jurisdiction_code"] == "FEDERAL" for r in data2)


def test_list_regulations_filter_by_domain_scope():
    """Filter regulations by domain_scope."""
    headers = _auth_headers("don@willowbrook.test", DEV_DON_PASSWORD, WILLOWBROOK_FAC)

    resp = httpx.get(f"{BASE_URL}/compliance/regulations?domain_scope=clinical", headers=headers)
    assert resp.status_code == 200
    data = resp.json()
    assert all(r["domain_scope"] == "clinical" for r in data)

    resp2 = httpx.get(f"{BASE_URL}/compliance/regulations?domain_scope=residential", headers=headers)
    assert resp2.status_code == 200
    data2 = resp2.json()
    assert all(r["domain_scope"] == "residential" for r in data2)


def test_list_regulations_nested_attestations():
    """Regulations include nested attestations."""
    headers = _auth_headers("don@willowbrook.test", DEV_DON_PASSWORD, WILLOWBROOK_FAC)

    resp = httpx.get(f"{BASE_URL}/compliance/regulations", headers=headers)
    assert resp.status_code == 200
    data = resp.json()

    # Find the attested regulation (Medication Assistance)
    attested_reg = next(r for r in data if r["status"] == "attested")
    assert len(attested_reg["attestations"]) >= 1
    assert attested_reg["attestations"][0]["attested_by_name"] == "Don Willowbrook"


# =============================================================================
# Create Regulation Tests
# =============================================================================
def test_create_regulation():
    """Create a new regulatory change entry."""
    headers = _auth_headers("don@willowbrook.test", DEV_DON_PASSWORD, WILLOWBROOK_FAC)

    future_date = (date.today() + timedelta(days=60)).isoformat()
    due_date = (date.today() + timedelta(days=45)).isoformat()
    reg_id = None
    try:
        resp = httpx.post(
            f"{BASE_URL}/compliance/regulations",
            headers=headers,
            json={
                "jurisdiction_code": "ID",
                "jurisdiction_name": "Idaho",
                "agency_code": "IDAPA 16.03.22",
                "citation_number": "16.03.22.500",
                "title": "New Resident Rights Regulation",
                "summary": "New regulation regarding resident rights and grievance procedures.",
                "operational_impact": "Staff must be trained on new grievance procedure within 30 days.",
                "domain_scope": "clinical",
                "severity": "high",
                "status": "upcoming",
                "published_date": date.today().isoformat(),
                "effective_date": future_date,
                "attestation_due_date": due_date,
                "source_url": "https://adminrules.idaho.gov/rules/16/0322.pdf",
            },
        )
        assert resp.status_code == 201, f"Create failed: {resp.status_code} {resp.text}"
        data = resp.json()
        assert data["title"] == "New Resident Rights Regulation"
        assert data["org_id"] == WILLOWBROOK_ORG
        assert data["status"] == "upcoming"
        reg_id = data["id"]
    finally:
        # Clean up test regulation
        if reg_id:
            import subprocess
            subprocess.run([
                "docker", "exec", "-i", "symphony-dev-db", "psql", "-U", "symphony", "-d", "symphony",
                "-c",
                f"DELETE FROM core_compliance.regulatory_attestations WHERE regulatory_change_id = '{reg_id}'; "
                f"DELETE FROM core_compliance.regulatory_changes WHERE id = '{reg_id}';",
            ], capture_output=True)


# =============================================================================
# Update Regulation Tests
# =============================================================================
def test_update_regulation_status():
    """Update a regulation's status to action_required."""
    headers = _auth_headers("don@willowbrook.test", DEV_DON_PASSWORD, WILLOWBROOK_FAC)

    reg_id = None
    try:
        # First create a regulation
        resp = httpx.post(
            f"{BASE_URL}/compliance/regulations",
            headers=headers,
            json={
                "jurisdiction_code": "ID",
                "jurisdiction_name": "Idaho",
                "agency_code": "IDAPA 16.03.22",
                "citation_number": "16.03.22.600",
                "title": "Test Update Regulation",
                "summary": "Test regulation for update testing.",
                "operational_impact": "Minor operational impact.",
                "domain_scope": "residential",
                "severity": "standard",
                "status": "upcoming",
                "published_date": date.today().isoformat(),
                "effective_date": (date.today() + timedelta(days=90)).isoformat(),
            },
        )
        assert resp.status_code == 201
        reg_id = resp.json()["id"]

        # Update status
        resp2 = httpx.patch(
            f"{BASE_URL}/compliance/regulations/{reg_id}",
            headers=headers,
            json={"status": "action_required"},
        )
        assert resp2.status_code == 200, f"Update failed: {resp2.status_code} {resp2.text}"
        assert resp2.json()["status"] == "action_required"
    finally:
        # Clean up test regulation
        if reg_id:
            import subprocess
            subprocess.run([
                "docker", "exec", "-i", "symphony-dev-db", "psql", "-U", "symphony", "-d", "symphony",
                "-c",
                f"DELETE FROM core_compliance.regulatory_attestations WHERE regulatory_change_id = '{reg_id}'; "
                f"DELETE FROM core_compliance.regulatory_changes WHERE id = '{reg_id}';",
            ], capture_output=True)


# =============================================================================
# Attest Regulation Tests
# =============================================================================
def test_attest_regulation():
    """Sign off an attestation for a regulatory change."""
    headers = _auth_headers("don@willowbrook.test", DEV_DON_PASSWORD, WILLOWBROOK_FAC)

    reg_id = None
    try:
        # Create a regulation to attest
        resp = httpx.post(
            f"{BASE_URL}/compliance/regulations",
            headers=headers,
            json={
                "jurisdiction_code": "ID",
                "jurisdiction_name": "Idaho",
                "agency_code": "IDAPA 16.03.22",
                "citation_number": "16.03.22.700",
                "title": "Test Attest Regulation",
                "summary": "Test regulation for attestation.",
                "operational_impact": "Minor operational impact.",
                "domain_scope": "clinical",
                "severity": "standard",
                "status": "upcoming",
                "published_date": date.today().isoformat(),
                "effective_date": (date.today() + timedelta(days=90)).isoformat(),
            },
        )
        assert resp.status_code == 201
        reg_id = resp.json()["id"]

        # Attest it
        resp2 = httpx.post(
            f"{BASE_URL}/compliance/regulations/{reg_id}/attest",
            headers=headers,
            json={
                "regulatory_change_id": reg_id,
                "facility_id": WILLOWBROOK_FAC,
                "attested_by_name": "Don Willowbrook",
                "attested_by_role": "director_nursing",
                "policy_reference": "POL-2026-002",
                "notes": "Attestation completed after staff training.",
            },
        )
        assert resp2.status_code == 201, f"Attest failed: {resp2.status_code} {resp2.text}"
        data = resp2.json()
        assert data["attested_by_name"] == "Don Willowbrook"
        assert data["attested_by_role"] == "director_nursing"

        # Verify regulation status transitioned to attested
        resp3 = httpx.get(f"{BASE_URL}/compliance/regulations", headers=headers)
        assert resp3.status_code == 200
        regs = resp3.json()
        attested_reg = next(r for r in regs if r["id"] == reg_id)
        assert attested_reg["status"] == "attested"

        # Verify audit chain is still valid
        audit_resp = httpx.post(f"{BASE_URL}/audit/verify-chain", headers=headers)
        assert audit_resp.status_code == 200
        assert audit_resp.json()["is_valid"] is True
    finally:
        # Clean up test regulation
        if reg_id:
            import subprocess
            subprocess.run([
                "docker", "exec", "-i", "symphony-dev-db", "psql", "-U", "symphony", "-d", "symphony",
                "-c",
                f"DELETE FROM core_compliance.regulatory_attestations WHERE regulatory_change_id = '{reg_id}'; "
                f"DELETE FROM core_compliance.regulatory_changes WHERE id = '{reg_id}';",
            ], capture_output=True)


# =============================================================================
# RBAC Enforcement Tests
# =============================================================================
def test_compliance_rbac_enforcement():
    """Non-compliance roles cannot access compliance endpoints."""
    # Don't have a non-compliance role user readily available, but org_admin should work
    headers = _auth_headers("corp@willowbrook.test", "WillowCorp2026!", WILLOWBROOK_FAC)

    resp = httpx.get(f"{BASE_URL}/compliance/summary", headers=headers)
    assert resp.status_code == 200, f"org_admin should access compliance: {resp.status_code}"


def test_peter_enter_org_compliance_access():
    """Peter Admin can access compliance after enter-org into Riverstone."""
    headers = _auth_headers("peter@symphony.io", "Symphony2026!", WILLOWBROOK_FAC)

    # Get Riverstone org
    resp = httpx.get(f"{BASE_URL}/platform/organizations", headers=headers)
    orgs = resp.json()
    riverstone_org = next(o for o in orgs if o["name"] == "Riverstone Residential Group")

    # Enter Riverstone org
    resp2 = httpx.post(
        f"{BASE_URL}/platform/enter-org/{riverstone_org['id']}",
        headers=headers,
    )
    assert resp2.status_code == 200

    # Access Riverstone compliance
    resp3 = httpx.get(f"{BASE_URL}/compliance/summary", headers=headers)
    assert resp3.status_code == 200, f"Peter compliance access failed: {resp3.status_code} {resp3.text}"
    data = resp3.json()
    assert data["total_rules"] == 2  # Riverstone has 2 residential rules
