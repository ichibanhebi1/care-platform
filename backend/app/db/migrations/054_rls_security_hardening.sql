-- backend/app/db/migrations/054_rls_security_hardening.sql
-- Symphony (care-platform) — Pre-PR RLS security hardening
--
-- Enables (and forces) RLS on tables that were left with relrowsecurity = FALSE:
--   * clinical_emar inventory / narcotics / inbound interface tables
--     (006 set FORCE without ENABLE; 007 created inbound_interface_messages
--      with no RLS at all)
--   * core_settings.org_ai_settings
--   * core_census.resident_pharmacy_links
--   * core_ai.usage_ledger
--
-- Idempotent: policies are created only when absent, and RLS is enabled only
-- after a table is verified to have at least one policy so a table can never
-- be left fail-closed by this migration.
--
-- org_ai_settings note: every tenant must be able to SELECT the Platform
-- Default row (SYM-00000 / 00000000-0000-0000-0000-000000000001) for AI
-- inheritance, but writes to that row remain restricted to tenant/platform
-- admins.

BEGIN;

-- =============================================================================
-- 1. Policies for tables that currently have none
-- =============================================================================

DO $$
BEGIN
    -- clinical_emar.inbound_interface_messages (facility-scoped)
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'clinical_emar'
          AND tablename = 'inbound_interface_messages'
          AND policyname = 'pol_inbound_interface_messages_tenant'
    ) THEN
        CREATE POLICY pol_inbound_interface_messages_tenant
            ON clinical_emar.inbound_interface_messages
            FOR ALL
            USING (
                facility_id IN (
                    SELECT id FROM core_org.facilities
                    WHERE org_id = core_tenancy.current_tenant_id()
                )
                OR core_tenancy.has_role('super_admin')
                OR core_tenancy.has_role('platform_super_admin')
            )
            WITH CHECK (
                facility_id IN (
                    SELECT id FROM core_org.facilities
                    WHERE org_id = core_tenancy.current_tenant_id()
                )
                OR core_tenancy.has_role('super_admin')
                OR core_tenancy.has_role('platform_super_admin')
            );
    END IF;

    -- core_settings.org_ai_settings (org-scoped writes, platform default readable)
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_settings'
          AND tablename = 'org_ai_settings'
          AND policyname = 'pol_org_ai_settings_tenant'
    ) THEN
        CREATE POLICY pol_org_ai_settings_tenant
            ON core_settings.org_ai_settings
            FOR ALL
            USING (
                org_id = core_tenancy.current_tenant_id()
                OR core_tenancy.has_role('super_admin')
                OR core_tenancy.has_role('platform_super_admin')
            )
            WITH CHECK (
                org_id = core_tenancy.current_tenant_id()
                OR core_tenancy.has_role('super_admin')
                OR core_tenancy.has_role('platform_super_admin')
            );
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_settings'
          AND tablename = 'org_ai_settings'
          AND policyname = 'pol_org_ai_settings_platform_default_read'
    ) THEN
        CREATE POLICY pol_org_ai_settings_platform_default_read
            ON core_settings.org_ai_settings
            FOR SELECT
            USING (org_id = '00000000-0000-0000-0000-000000000001'::uuid);
    END IF;

    -- core_census.resident_pharmacy_links (resident org OR pharmacy org)
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_census'
          AND tablename = 'resident_pharmacy_links'
          AND policyname = 'pol_resident_pharmacy_links_tenant'
    ) THEN
        CREATE POLICY pol_resident_pharmacy_links_tenant
            ON core_census.resident_pharmacy_links
            FOR ALL
            USING (
                org_id = core_tenancy.current_tenant_id()
                OR pharmacy_org_id = core_tenancy.current_tenant_id()
                OR core_tenancy.has_role('super_admin')
                OR core_tenancy.has_role('platform_super_admin')
            )
            WITH CHECK (
                org_id = core_tenancy.current_tenant_id()
                OR pharmacy_org_id = core_tenancy.current_tenant_id()
                OR core_tenancy.has_role('super_admin')
                OR core_tenancy.has_role('platform_super_admin')
            );
    END IF;

    -- core_ai.usage_ledger (org-scoped AI usage attribution)
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_ai'
          AND tablename = 'usage_ledger'
          AND policyname = 'pol_usage_ledger_tenant'
    ) THEN
        CREATE POLICY pol_usage_ledger_tenant
            ON core_ai.usage_ledger
            FOR ALL
            USING (
                org_id = core_tenancy.current_tenant_id()
                OR core_tenancy.has_role('super_admin')
                OR core_tenancy.has_role('platform_super_admin')
            )
            WITH CHECK (
                org_id = core_tenancy.current_tenant_id()
                OR core_tenancy.has_role('super_admin')
                OR core_tenancy.has_role('platform_super_admin')
            );
    END IF;
END $$;

-- =============================================================================
-- 2. Enable + force RLS only where at least one policy exists
-- =============================================================================

DO $$
DECLARE
    tbl record;
    policy_count integer;
BEGIN
    FOR tbl IN
        SELECT * FROM (VALUES
            ('clinical_emar', 'facility_inventory'),
            ('clinical_emar', 'cycle_fill_batches'),
            ('clinical_emar', 'cycle_fill_items'),
            ('clinical_emar', 'narcotic_shift_counts'),
            ('clinical_emar', 'narcotic_waste_events'),
            ('clinical_emar', 'inbound_interface_messages'),
            ('core_settings', 'org_ai_settings'),
            ('core_census', 'resident_pharmacy_links'),
            ('core_ai', 'usage_ledger')
        ) AS v(schemaname, tablename)
    LOOP
        SELECT count(*) INTO policy_count
        FROM pg_policies
        WHERE schemaname = tbl.schemaname
          AND tablename = tbl.tablename;

        IF policy_count > 0 THEN
            EXECUTE format(
                'ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY',
                tbl.schemaname, tbl.tablename
            );
            EXECUTE format(
                'ALTER TABLE %I.%I FORCE ROW LEVEL SECURITY',
                tbl.schemaname, tbl.tablename
            );
        ELSE
            RAISE NOTICE '054: skipping RLS for %.% (no policies found)',
                tbl.schemaname, tbl.tablename;
        END IF;
    END LOOP;
END $$;

COMMIT;
