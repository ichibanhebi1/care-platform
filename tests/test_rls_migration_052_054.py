# tests/test_rls_migration_052_054.py
# Non-superuser RLS verification for migrations 052 and 054.
#
# 052 marks core_tenancy.has_role()/has_any_role() SECURITY DEFINER so RLS
# helper evaluation no longer recurses into core_auth.user_facility_roles RLS.
# 054 enables + forces RLS (with policies) on the clinical_emar inventory /
# inbound tables, core_settings.org_ai_settings, core_census.resident_pharmacy_links
# and core_ai.usage_ledger.
#
# The catalog checks assert the migration objects exist. The behavioural checks
# probe real tenant/facility isolation by assuming a NOSUPERUSER NOBYPASSRLS role
# (either RLS_TEST_ROLE if configured, or a transient role created inside a
# transaction that is always rolled back). If the database is unreachable or the
# environment cannot provide such a role, the tests skip cleanly.

import os
from contextlib import asynccontextmanager
from uuid import uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import create_async_engine

DEFAULT_DATABASE_URL = "postgresql+asyncpg://symphony:***@postgres:5432/symphony"
DATABASE_URL = (
    os.environ.get("TEST_DATABASE_URL")
    or os.environ.get("DATABASE_URL")
    or DEFAULT_DATABASE_URL
)

# Tables migration 054 must leave with ENABLE + FORCE ROW LEVEL SECURITY.
MIGRATION_054_TABLES = [
    ("clinical_emar", "facility_inventory"),
    ("clinical_emar", "cycle_fill_batches"),
    ("clinical_emar", "cycle_fill_items"),
    ("clinical_emar", "narcotic_shift_counts"),
    ("clinical_emar", "narcotic_waste_events"),
    ("clinical_emar", "inbound_interface_messages"),
    ("core_settings", "org_ai_settings"),
    ("core_census", "resident_pharmacy_links"),
    ("core_ai", "usage_ledger"),
]

PLATFORM_DEFAULT_ORG_ID = "00000000-0000-0000-0000-000000000001"


@pytest.fixture
async def engine():
    eng = create_async_engine(DATABASE_URL)
    try:
        async with eng.connect() as conn:
            await conn.execute(text("SELECT 1"))
    except Exception as exc:  # pragma: no cover - environment gate
        await eng.dispose()
        pytest.skip(f"TEST_DATABASE_URL unreachable: {exc}")
    try:
        yield eng
    finally:
        await eng.dispose()


async def _assert_probe_role(conn, role: str) -> None:
    row = (
        await conn.execute(
            text(
                "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = :r"
            ),
            {"r": role},
        )
    ).first()
    assert row is not None, f"probe role {role} does not exist"
    assert row.rolsuper is False, f"probe role {role} must not be SUPERUSER"
    assert row.rolbypassrls is False, f"probe role {role} must not have BYPASSRLS"


@asynccontextmanager
async def _rls_probe(engine):
    """Yield (conn, role) inside a transaction that is always rolled back.

    Assumes a non-superuser NOSUPERUSER NOBYPASSRLS role for the probe; skips
    if the environment does not provide one (RLS_TEST_ROLE unset and the DB
    user lacks CREATEROLE).
    """
    async with engine.connect() as conn:
        trans = await conn.begin()
        role = os.environ.get("RLS_TEST_ROLE", "").strip()
        try:
            if role:
                try:
                    await _assert_probe_role(conn, role)
                except AssertionError as exc:
                    pytest.skip(str(exc))
            else:
                role = f"rt_rls_{uuid4().hex[:12]}"
                try:
                    await conn.execute(
                        text(f"CREATE ROLE {role} NOLOGIN NOSUPERUSER NOBYPASSRLS")
                    )
                except DBAPIError as exc:
                    pytest.skip(
                        "no non-superuser RLS test role available; set RLS_TEST_ROLE "
                        f"or grant CREATEROLE ({exc.__class__.__name__})"
                    )
                await _assert_probe_role(conn, role)

            await conn.execute(
                text(
                    "GRANT USAGE ON SCHEMA core_tenancy, core_auth, core_org, "
                    "core_ai, core_settings, core_census, core_emar, clinical_emar, "
                    "core_audit TO " + role
                )
            )
            await conn.execute(
                text(
                    "GRANT SELECT ON core_ai.usage_ledger, core_settings.org_ai_settings, "
                    "core_census.resident_pharmacy_links, "
                    "clinical_emar.inbound_interface_messages, core_org.facilities, "
                    "core_auth.user_facility_roles TO " + role
                )
            )
            await conn.execute(
                text(
                    "GRANT INSERT, SELECT, UPDATE ON core_ai.usage_ledger TO " + role
                )
            )
            await conn.execute(
                text("GRANT INSERT, SELECT ON core_audit.ledger TO " + role)
            )
            await conn.execute(
                text(f"GRANT USAGE, SELECT ON SEQUENCE core_audit.ledger_id_seq TO {role}")
            )
            yield conn, role
        finally:
            # Transient role creation, grants, seeded rows and GUCs all roll back.
            await trans.rollback()


async def _seed_two_tenants(conn) -> dict:
    """Insert two synthetic tenants (everything rolls back with the probe txn)."""
    suffix = uuid4().hex[:8]
    seeded = {}
    for key in ("a", "b"):
        org_id = (
            await conn.execute(
                text(
                    "INSERT INTO core_org.organizations (name, is_corporation) "
                    "VALUES (:n, FALSE) RETURNING id"
                ),
                {"n": f"RLS Probe Org {key.upper()} {suffix}"},
            )
        ).scalar_one()
        fac_id = (
            await conn.execute(
                text(
                    "INSERT INTO core_org.facilities (org_id, name) "
                    "VALUES (:o, :n) RETURNING id"
                ),
                {"o": org_id, "n": f"RLS Probe Facility {key.upper()} {suffix}"},
            )
        ).scalar_one()
        res_id = (
            await conn.execute(
                text(
                    "INSERT INTO core_census.residents "
                    "(org_id, facility_id, first_name, last_name, date_of_birth) "
                    "VALUES (:o, :f, 'Probe', :l, '1950-01-01') RETURNING id"
                ),
                {"o": org_id, "f": fac_id, "l": f"Resident {key.upper()}"},
            )
        ).scalar_one()
        seeded[key] = {"org_id": org_id, "facility_id": fac_id, "resident_id": res_id}

    # Per-tenant rows in the 054 tables.
    a, b = seeded["a"], seeded["b"]
    seeded["usage_a"] = (
        await conn.execute(
            text(
                "INSERT INTO core_ai.usage_ledger (org_id, facility_id, provider, model) "
                "VALUES (:o, :f, 'local', 'probe-a') RETURNING id"
            ),
            {"o": a["org_id"], "f": a["facility_id"]},
        )
    ).scalar_one()
    seeded["usage_b"] = (
        await conn.execute(
            text(
                "INSERT INTO core_ai.usage_ledger (org_id, facility_id, provider, model) "
                "VALUES (:o, :f, 'local', 'probe-b') RETURNING id"
            ),
            {"o": b["org_id"], "f": b["facility_id"]},
        )
    ).scalar_one()
    seeded["settings_a"] = (
        await conn.execute(
            text(
                "INSERT INTO core_settings.org_ai_settings (org_id, provider, model) "
                "VALUES (:o, 'local', 'probe-a') RETURNING id"
            ),
            {"o": a["org_id"]},
        )
    ).scalar_one()
    seeded["settings_b"] = (
        await conn.execute(
            text(
                "INSERT INTO core_settings.org_ai_settings (org_id, provider, model) "
                "VALUES (:o, 'local', 'probe-b') RETURNING id"
            ),
            {"o": b["org_id"]},
        )
    ).scalar_one()
    seeded["msg_a"] = (
        await conn.execute(
            text(
                "INSERT INTO clinical_emar.inbound_interface_messages "
                "(facility_id, source_channel, message_type, external_message_id, raw_payload_hash) "
                "VALUES (:f, 'hl7_interface', 'ADT', :m, 'probe-hash-a') RETURNING id"
            ),
            {"f": a["facility_id"], "m": f"PROBE-A-{suffix}"},
        )
    ).scalar_one()
    seeded["msg_b"] = (
        await conn.execute(
            text(
                "INSERT INTO clinical_emar.inbound_interface_messages "
                "(facility_id, source_channel, message_type, external_message_id, raw_payload_hash) "
                "VALUES (:f, 'hl7_interface', 'ADT', :m, 'probe-hash-b') RETURNING id"
            ),
            {"f": b["facility_id"], "m": f"PROBE-B-{suffix}"},
        )
    ).scalar_one()
    seeded["link_a"] = (
        await conn.execute(
            text(
                "INSERT INTO core_census.resident_pharmacy_links "
                "(org_id, facility_id, resident_id, pharmacy_org_id) "
                "VALUES (:o, :f, :r, :p) RETURNING id"
            ),
            {
                "o": a["org_id"],
                "f": a["facility_id"],
                "r": a["resident_id"],
                "p": a["org_id"],
            },
        )
    ).scalar_one()
    seeded["link_b"] = (
        await conn.execute(
            text(
                "INSERT INTO core_census.resident_pharmacy_links "
                "(org_id, facility_id, resident_id, pharmacy_org_id) "
                "VALUES (:o, :f, :r, :p) RETURNING id"
            ),
            {
                "o": b["org_id"],
                "f": b["facility_id"],
                "r": b["resident_id"],
                "p": b["org_id"],
            },
        )
    ).scalar_one()
    return seeded


async def _assume_tenant(conn, role: str, *, tenant_id, facility_id, actor_id) -> None:
    await conn.execute(
        text(
            "SELECT set_config('app.tenant_id', :t, true), "
            "set_config('app.org_id', :t, true), "
            "set_config('app.facility_id', :f, true), "
            "set_config('app.actor_id', :u, true), "
            "set_config('app.actor_role', 'org_admin', true), "
            "set_config('app.source_channel', 'api', true)"
        ),
        {"t": str(tenant_id), "f": str(facility_id), "u": str(actor_id)},
    )
    await conn.execute(text(f"SET LOCAL ROLE {role}"))


async def test_migration_052_helpers_are_security_definer(engine):
    """052: has_role()/has_any_role() are SECURITY DEFINER with pinned search_path."""
    async with engine.connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT p.proname, p.prosecdef, p.proconfig "
                    "FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace "
                    "WHERE n.nspname = 'core_tenancy' "
                    "AND p.proname IN ('has_role', 'has_any_role')"
                )
            )
        ).all()

    assert {r.proname for r in rows} == {"has_role", "has_any_role"}, (
        "migration 052 helper functions missing from core_tenancy"
    )
    for r in rows:
        assert r.prosecdef is True, f"core_tenancy.{r.proname} is not SECURITY DEFINER"
        config = [c.replace(" ", "").lower() for c in (r.proconfig or [])]
        assert any(c.startswith("search_path=pg_catalog,public") for c in config), (
            f"core_tenancy.{r.proname} missing pinned search_path: {r.proconfig}"
        )


async def test_migration_054_tables_have_enabled_and_forced_rls(engine):
    """054: every target table has relrowsecurity AND relforcerowsecurity + policies."""
    async with engine.connect() as conn:
        found = {}
        for schema, table in MIGRATION_054_TABLES:
            row = (
                await conn.execute(
                    text(
                        """
                        SELECT c.relrowsecurity AS rls_enabled,
                               c.relforcerowsecurity AS rls_forced,
                               (SELECT count(*) FROM pg_policies p
                                 WHERE p.schemaname = :schema AND p.tablename = :table) AS policies
                        FROM pg_class c
                        JOIN pg_namespace n ON n.oid = c.relnamespace
                        WHERE c.relkind = 'r'
                          AND n.nspname = :schema
                          AND c.relname = :table
                        """
                    ),
                    {"schema": schema, "table": table},
                )
            ).first()
            found[(schema, table)] = row
    for schema, table in MIGRATION_054_TABLES:
        assert (schema, table) in found, f"{schema}.{table} missing from database"
        row = found[(schema, table)]
        assert row.rls_enabled is True, f"{schema}.{table} RLS not ENABLED (054)"
        assert row.rls_forced is True, f"{schema}.{table} RLS not FORCED (054)"
        assert row.policies > 0, f"{schema}.{table} has no RLS policies"


async def test_migration_052_no_recursion_as_non_superuser(engine):
    """052: role helpers resolve under a NOSUPERUSER NOBYPASSRLS role without recursing."""
    async with _rls_probe(engine) as (conn, role):
        await _assume_tenant(
            conn,
            role,
            tenant_id=uuid4(),
            facility_id=uuid4(),
            actor_id=uuid4(),
        )
        row = (
            await conn.execute(
                text(
                    "SELECT core_tenancy.has_role('super_admin'), "
                    "core_tenancy.has_any_role(VARIADIC ARRAY['org_admin','super_admin']::role_key[])"
                )
            )
        ).first()
        assert row[0] is False
        assert row[1] is False


async def test_migration_054_tenant_isolation_usage_ledger_and_inbound(engine):
    """054: tenant A cannot read/update/insert tenant B's usage_ledger or inbound rows."""
    async with _rls_probe(engine) as (conn, role):
        seeded = await _seed_two_tenants(conn)
        a, b = seeded["a"], seeded["b"]

        await _assume_tenant(
            conn,
            role,
            tenant_id=a["org_id"],
            facility_id=a["facility_id"],
            actor_id=uuid4(),
        )

        # --- SELECT isolation (core_ai.usage_ledger) ---
        usage_ids = {
            str(r[0])
            for r in (
                await conn.execute(text("SELECT id FROM core_ai.usage_ledger"))
            ).all()
        }
        assert str(seeded["usage_a"]) in usage_ids
        assert str(seeded["usage_b"]) not in usage_ids, (
            "migration 054 RLS leaked another tenant's core_ai.usage_ledger row"
        )

        # --- SELECT isolation (clinical_emar.inbound_interface_messages) ---
        msg_ids = {
            str(r[0])
            for r in (
                await conn.execute(
                    text("SELECT id FROM clinical_emar.inbound_interface_messages")
                )
            ).all()
        }
        assert str(seeded["msg_a"]) in msg_ids
        assert str(seeded["msg_b"]) not in msg_ids, (
            "migration 054 RLS leaked another tenant's inbound_interface_messages row"
        )

        # --- UPDATE isolation: tenant B's ledger row is invisible to tenant A ---
        res = await conn.execute(
            text(
                "UPDATE core_ai.usage_ledger SET model = 'hijacked' WHERE id = :id"
            ),
            {"id": seeded["usage_b"]},
        )
        assert res.rowcount == 0, "tenant A updated tenant B's usage_ledger row"

        # --- WITH CHECK: tenant A cannot insert a row owned by tenant B ---
        with pytest.raises(DBAPIError) as excinfo:
            async with conn.begin_nested():
                await conn.execute(
                    text(
                        "INSERT INTO core_ai.usage_ledger (org_id, provider, model) "
                        "VALUES (:o, 'local', 'cross-tenant')"
                    ),
                    {"o": b["org_id"]},
                )
        err = str(excinfo.value).lower()
        assert "row-level security" in err or "permission denied" in err, (
            f"unexpected error on cross-tenant insert: {excinfo.value}"
        )


async def test_migration_054_tenant_isolation_settings_and_pharmacy_links(engine):
    """054: org_ai_settings + resident_pharmacy_links isolate tenants; platform default readable."""
    async with _rls_probe(engine) as (conn, role):
        seeded = await _seed_two_tenants(conn)
        a, b = seeded["a"], seeded["b"]

        await _assume_tenant(
            conn,
            role,
            tenant_id=a["org_id"],
            facility_id=a["facility_id"],
            actor_id=uuid4(),
        )

        # --- core_settings.org_ai_settings: own org + shared platform default ---
        settings_orgs = {
            str(r[0])
            for r in (
                await conn.execute(
                    text("SELECT org_id FROM core_settings.org_ai_settings")
                )
            ).all()
        }
        assert str(a["org_id"]) in settings_orgs
        assert PLATFORM_DEFAULT_ORG_ID in settings_orgs, (
            "platform default org_ai_settings row must stay readable for tenants"
        )
        assert str(b["org_id"]) not in settings_orgs, (
            "migration 054 RLS leaked another tenant's org_ai_settings row"
        )

        # --- core_census.resident_pharmacy_links ---
        link_ids = {
            str(r[0])
            for r in (
                await conn.execute(
                    text("SELECT id FROM core_census.resident_pharmacy_links")
                )
            ).all()
        }
        assert str(seeded["link_a"]) in link_ids
        assert str(seeded["link_b"]) not in link_ids, (
            "migration 054 RLS leaked another tenant's resident_pharmacy_links row"
        )

        # Flip to tenant B and confirm the inverse.
        await conn.execute(text("RESET ROLE"))
        await _assume_tenant(
            conn,
            role,
            tenant_id=b["org_id"],
            facility_id=b["facility_id"],
            actor_id=uuid4(),
        )
        settings_orgs_b = {
            str(r[0])
            for r in (
                await conn.execute(
                    text("SELECT org_id FROM core_settings.org_ai_settings")
                )
            ).all()
        }
        assert str(b["org_id"]) in settings_orgs_b
        assert str(a["org_id"]) not in settings_orgs_b
        usage_ids_b = {
            str(r[0])
            for r in (
                await conn.execute(text("SELECT id FROM core_ai.usage_ledger"))
            ).all()
        }
        assert str(seeded["usage_b"]) in usage_ids_b
        assert str(seeded["usage_a"]) not in usage_ids_b
