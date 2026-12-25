"""Pytest configuration for care-platform.

Runs tests against symphony-dev-db and provides a *strictly scoped* session
safety net so leaked scratch rows do not accumulate. The old guard deleted every
facility/org/user outside a small seeded-id allowlist; that wiped manual
walkthrough tenants such as Stark Industries / Xavier's School. This version
snapshots the row ids present before the test session and only cleans rows that
were created during the session, while never touching protected/manual orgs.
"""
import subprocess
import pytest

# Seeded / platform organizations that must never be removed.
REAL_ORG_IDS = (
    "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",  # Willowbrook Community
    "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee",  # Riverstone Residential Group
    "dddddddd-dddd-dddd-dddd-dddddddddddd",  # Riverstone Flats LLC
    "00000000-0000-0000-0000-000000000001",  # Symphony Sanctuary root org
)
# Manual walkthrough orgs are never cleaned by tests, even for rows created
# mid-session (e.g. while a user is actively in a browser walkthrough).
WALKTHROUGH_ORG_IDS = (
    "2e7ccd30-8f8e-4dd6-a878-b66ba00d025e",  # Stark Industries
)
# Seeded facilities that must never be removed.
REAL_FACILITY_IDS = (
    "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",  # Willowbrook Main Campus
    "cccccccc-cccc-cccc-cccc-cccccccccccc",  # Riverstone Flats
)
NEVER_DELETE_ORG_IDS = set(REAL_ORG_IDS) | set(WALKTHROUGH_ORG_IDS)


def _psql(sql, *, fetch=False):
    """Run SQL against symphony-dev-db. fetch=True returns stdout text or None."""
    cmd = [
        "docker", "exec", "-i", "symphony-dev-db", "psql", "-U", "symphony",
        "-d", "symphony", "-v", "ON_ERROR_STOP=1",
    ]
    if fetch:
        cmd += ["-t", "-A", "-F", "|"]
    cmd += ["-c", sql]
    try:
        proc = subprocess.run(cmd, check=False, capture_output=True, text=True)
    except FileNotFoundError:
        # Inside the API container there is no docker CLI; skip the guard.
        return None
    if proc.returncode != 0:
        return None
    return proc.stdout if fetch else ""


def _fetch_rows(sql):
    out = _psql(sql, fetch=True)
    if out is None:
        return None
    return [tuple(line.split("|")) for line in out.splitlines() if line.strip()]


def _uuid_list(ids):
    return "(" + ",".join("'" + str(i).replace("'", "") + "'" for i in ids) + ")"


def _snapshot():
    orgs = _fetch_rows("SELECT id FROM core_org.organizations")
    facs = _fetch_rows("SELECT id, org_id FROM core_org.facilities")
    users = _fetch_rows("SELECT id, org_id FROM core_auth.users")
    if orgs is None or facs is None or users is None:
        return None
    return {
        "orgs": {row[0] for row in orgs if row and row[0]},
        "facilities": {(row[0], row[1]) for row in facs if len(row) >= 2 and row[0]},
        "users": {(row[0], row[1]) for row in users if len(row) >= 2 and row[0]},
    }


@pytest.fixture(scope="session", autouse=True)
def _guard_dev_db_pollution():
    """Clean ONLY rows created during this pytest session, never manual data."""
    baseline = _snapshot()
    yield  # run all tests first
    if baseline is None:
        return
    current = _snapshot()
    if current is None:
        return

    base_orgs = baseline["orgs"]
    base_facs = {fid for fid, _ in baseline["facilities"]}
    base_users = {uid for uid, _ in baseline["users"]}

    new_org_ids = [
        oid for oid in current["orgs"]
        if oid not in base_orgs and oid not in NEVER_DELETE_ORG_IDS
    ]
    new_fac_ids = [
        fid for fid, org_id in current["facilities"]
        if fid not in base_facs
        and fid not in set(REAL_FACILITY_IDS)
        and org_id not in set(WALKTHROUGH_ORG_IDS)
    ]
    new_user_ids = [
        uid for uid, org_id in current["users"]
        if uid not in base_users and org_id not in set(WALKTHROUGH_ORG_IDS)
    ]

    _psql("SET row_security = off;")

    if new_fac_ids:
        facs = _uuid_list(new_fac_ids)
        for sql in (
            "DELETE FROM core_emar.med_administrations WHERE order_id IN "
            f"(SELECT id FROM core_emar.medication_orders WHERE facility_id IN {facs});",
            "DELETE FROM core_emar.medication_order_parts WHERE order_id IN "
            f"(SELECT id FROM core_emar.medication_orders WHERE facility_id IN {facs});",
            f"DELETE FROM core_emar.inbound_pharmacy_orders WHERE facility_id IN {facs};",
            f"DELETE FROM core_emar.pharmacy_resident_links WHERE facility_id IN {facs};",
            f"DELETE FROM core_emar.medication_orders WHERE facility_id IN {facs};",
            f"DELETE FROM core_census.residents WHERE facility_id IN {facs};",
            "DELETE FROM core_census.occupancy_events WHERE from_bed_id IN "
            f"(SELECT id FROM core_census.beds WHERE facility_id IN {facs}) "
            "OR to_bed_id IN "
            f"(SELECT id FROM core_census.beds WHERE facility_id IN {facs});",
            f"DELETE FROM core_census.beds WHERE facility_id IN {facs};",
            f"DELETE FROM core_census.wings WHERE facility_id IN {facs};",
            f"DELETE FROM core_org.nursing_stations WHERE facility_id IN {facs};",
            f"DELETE FROM core_org.med_carts WHERE facility_id IN {facs};",
            f"DELETE FROM core_auth.user_facility_roles WHERE facility_id IN {facs};",
            f"DELETE FROM core_org.facilities WHERE id IN {facs};",
        ):
            _psql(sql)

    if new_user_ids:
        users = _uuid_list(new_user_ids)
        for sql in (
            f"DELETE FROM core_auth.user_facility_roles WHERE user_id IN {users};",
            f"DELETE FROM core_auth.user_facility_roles WHERE granted_by IN {users};",
            f"DELETE FROM core_auth.sessions WHERE user_id IN {users};",
            f"DELETE FROM core_auth.active_shift_sessions WHERE user_id IN {users};",
            f"DELETE FROM core_auth.users WHERE id IN {users};",
        ):
            _psql(sql)

    if new_org_ids:
        orgs = _uuid_list(new_org_ids)
        for sql in (
            f"DELETE FROM core_emar.med_administrations WHERE org_id IN {orgs};",
            f"DELETE FROM core_emar.medication_orders WHERE org_id IN {orgs};",
            f"DELETE FROM core_emar.inbound_pharmacy_orders WHERE org_id IN {orgs};",
            f"DELETE FROM core_census.residents WHERE org_id IN {orgs};",
            f"DELETE FROM core_settings.org_ai_settings WHERE org_id IN {orgs};",
            f"DELETE FROM core_auth.user_facility_roles WHERE user_id IN "
            f"(SELECT id FROM core_auth.users WHERE org_id IN {orgs});",
            f"DELETE FROM core_auth.users WHERE org_id IN {orgs};",
            f"DELETE FROM core_org.organizations WHERE id IN {orgs};",
        ):
            _psql(sql)
