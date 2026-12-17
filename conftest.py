"""Pytest configuration for care-platform.

Ensures running the test suite never leaves org/facility/user pollution
in symphony-dev-db, so org/facility counts do not grow after pytest.
"""
import subprocess
import pytest

# Real (seeded) organizations that must never be removed.
REAL_ORG_IDS = (
    "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",  # Willowbrook Community
    "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee",  # Riverstone Residential Group
    "dddddddd-dddd-dddd-dddd-dddddddddddd",  # Riverstone Flats LLC
)
# Real (seeded) facilities that must never be removed.
REAL_FACILITY_IDS = (
    "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",  # Willowbrook Main Campus
    "cccccccc-cccc-cccc-cccc-cccccccccccc",  # Riverstone Flats
)


def _psql(sql):
    subprocess.run(
        ["docker", "exec", "-i", "symphony-dev-db", "psql", "-U", "symphony",
         "-d", "symphony", "-c", sql],
        check=False, capture_output=True,
    )


@pytest.fixture(scope="session", autouse=True)
def _guard_dev_db_pollution():
    """Remove any orgs/facilities/users created by tests so symphony-dev-db
    is left in the same state it was found in (counts do not grow)."""
    yield  # run all tests first
    # Teardown: delete test-created orgs/facilities/users in dependency order.
    _psql("SET row_security = off;")
    _fac = "('" + "','".join(REAL_FACILITY_IDS) + "')"
    _org = "('" + "','".join(REAL_ORG_IDS) + "')"
    _psql("DELETE FROM core_emar.med_administrations WHERE order_id IN "
          "(SELECT id FROM core_emar.medication_orders WHERE facility_id NOT IN %s);" % _fac)
    _psql("DELETE FROM core_emar.medication_order_parts WHERE order_id IN "
          "(SELECT id FROM core_emar.medication_orders WHERE facility_id NOT IN %s);" % _fac)
    _psql("DELETE FROM core_emar.inbound_pharmacy_orders WHERE facility_id NOT IN %s;" % _fac)
    _psql("DELETE FROM core_emar.pharmacy_resident_links WHERE facility_id NOT IN %s;" % _fac)
    _psql("DELETE FROM core_emar.medication_orders WHERE facility_id NOT IN %s;" % _fac)
    _psql("DELETE FROM core_census.residents WHERE facility_id NOT IN %s;" % _fac)
    _psql("DELETE FROM core_census.occupancy_events WHERE from_bed_id IN "
          "(SELECT id FROM core_census.beds WHERE facility_id NOT IN %s) "
          "OR to_bed_id IN (SELECT id FROM core_census.beds WHERE facility_id NOT IN %s);" % (_fac, _fac))
    _psql("DELETE FROM core_census.beds WHERE facility_id NOT IN %s;" % _fac)
    _psql("DELETE FROM core_census.wings WHERE facility_id NOT IN %s;" % _fac)
    _psql("DELETE FROM core_org.facilities WHERE id NOT IN %s;" % _fac)
    _psql("DELETE FROM core_auth.users WHERE org_id NOT IN %s;" % _org)
    _psql("DELETE FROM core_org.organizations WHERE id NOT IN %s;" % _org)
