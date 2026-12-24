-- 042_clinical_pass_policy_and_time_buckets.sql
-- Symphony (care-platform) — Track 2 Live Polish:
-- Configurable Library Source Mode, Pass Time Buckets (AM/Midday/PM/HS),
-- and Timing Mode Windows (Standard / Liberal / Time-Critical) per Corp & Facility.

BEGIN;

CREATE TABLE IF NOT EXISTS core_emar.clinical_pass_policies (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id              UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE RESTRICT,
    facility_id         UUID NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    inherit_from_corp   BOOLEAN NOT NULL DEFAULT TRUE,
    library_source_mode TEXT NOT NULL DEFAULT 'both'
        CHECK (library_source_mode IN ('both', 'corp_only', 'facility_only')),
    pass_time_buckets   JSONB NOT NULL DEFAULT '[
        {"id": "am", "label": "AM", "start": "06:00", "end": "10:59"},
        {"id": "midday", "label": "Midday", "start": "11:00", "end": "15:59"},
        {"id": "pm", "label": "PM", "start": "16:00", "end": "20:59"},
        {"id": "hs", "label": "HS", "start": "21:00", "end": "05:59"}
    ]'::jsonb,
    timing_windows      JSONB NOT NULL DEFAULT '{
        "standard": {"before_min": 60, "after_min": 60},
        "liberal": {"before_min": 120, "after_min": 120},
        "strict_time_critical": {"before_min": 30, "after_min": 30}
    }'::jsonb,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_clinical_pass_policies_scope
    ON core_emar.clinical_pass_policies (
        org_id,
        COALESCE(facility_id, '00000000-0000-0000-0000-000000000000'::UUID)
    );

-- RLS policy
ALTER TABLE core_emar.clinical_pass_policies ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_emar'
          AND tablename = 'clinical_pass_policies'
          AND policyname = 'pol_clinical_pass_policies_tenant'
    ) THEN
        CREATE POLICY pol_clinical_pass_policies_tenant ON core_emar.clinical_pass_policies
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

-- Mandatory Audit Trigger (AGENTS.md §4)
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'core_audit' AND p.proname = 'fn_audit_row_change'
    ) AND NOT EXISTS (
        SELECT 1 FROM pg_trigger t
        JOIN pg_class c ON c.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'core_emar'
          AND c.relname = 'clinical_pass_policies'
          AND t.tgname = 'trg_audit_clinical_pass_policies'
    ) THEN
        CREATE TRIGGER trg_audit_clinical_pass_policies
            AFTER INSERT OR UPDATE OR DELETE ON core_emar.clinical_pass_policies
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
    END IF;
END $$;

COMMIT;
