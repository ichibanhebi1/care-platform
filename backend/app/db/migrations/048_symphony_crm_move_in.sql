-- backend/app/db/migrations/048_symphony_crm_move_in.sql
-- Symphony (care-platform) — Track 3 Backend (Pass 1): Symphony CRM & Move-In Pipeline
-- Migration 048 of 045–048
--
-- Idempotent: safe to re-run. Purely additive — zero changes to 001–047 tables,
-- columns, RLS policies, or triggers; existing writes stay 100% backward-compatible.
--
-- SCHEMA: core_crm (Symphony CRM — referral sources, prospects, pipeline, move-in)
--
-- 1. core_crm.referral_sources   — referral partner directory (hospital discharge,
--                                    placement agencies, family, physicians, web, etc.)
-- 2. core_crm.prospects          — move-in prospects/pipeline with AI pairing link
-- 3. core_crm.prospect_activities — call/tour/note activity log per prospect
-- 4. core_crm.unit_holds         — soft / deposit-hard unit/bed holds (one active hold
--                                    per bed at a time, enforced by partial unique index)
-- 5. core_crm.move_in_checklists — per-prospect move-in checklist items
--
-- Every table: strict org_id / facility_id scoping, indexes, RLS policy
-- pol_*_tenant (core_tenancy.current_tenant_id() + super_admin / platform_super_admin
-- bypass), and core_audit.fn_audit_row_change() triggers.

BEGIN;

-- ---------------------------------------------------------------------------
-- SCHEMA: core_crm
-- ---------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS core_crm;

-- ---------------------------------------------------------------------------
-- 1. core_crm.referral_sources
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_crm.referral_sources (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id               UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id          UUID NULL REFERENCES core_org.facilities(id) ON DELETE SET NULL,
    name                 TEXT NOT NULL,
    source_type          TEXT NOT NULL
        CHECK (source_type IN (
            'hospital_discharge', 'placement_agency', 'family_referral',
            'physician', 'digital_web', 'community_event', 'other'
        )),
    contact_name         TEXT,
    contact_phone        TEXT,
    contact_email        TEXT,
    commission_notes     TEXT,
    is_active            BOOLEAN NOT NULL DEFAULT TRUE,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_crm_referral_sources_org_fac
    ON core_crm.referral_sources (org_id, facility_id, is_active);
CREATE INDEX IF NOT EXISTS ix_crm_referral_sources_type
    ON core_crm.referral_sources (org_id, source_type)
    WHERE is_active = TRUE;

ALTER TABLE core_crm.referral_sources ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_crm' AND tablename = 'referral_sources'
          AND policyname = 'pol_referral_sources_tenant'
    ) THEN
        CREATE POLICY pol_referral_sources_tenant ON core_crm.referral_sources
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

    IF EXISTS (
        SELECT 1 FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'core_audit' AND p.proname = 'fn_audit_row_change'
    ) AND NOT EXISTS (
        SELECT 1 FROM pg_trigger t
        JOIN pg_class c ON c.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'core_crm' AND c.relname = 'referral_sources'
          AND t.tgname = 'trg_audit_core_crm_referral_sources'
    ) THEN
        CREATE TRIGGER trg_audit_core_crm_referral_sources
            AFTER INSERT OR UPDATE OR DELETE ON core_crm.referral_sources
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
    END IF;
END $$;

COMMENT ON TABLE core_crm.referral_sources IS 'Referral partner directory: hospitals, placement agencies, physicians, family, and community sources scoped to org/facility.';
COMMENT ON COLUMN core_crm.referral_sources.facility_id IS 'NULL for org-wide partners visible to all facilities of the organization.';
COMMENT ON COLUMN core_crm.referral_sources.source_type IS 'hospital_discharge | placement_agency | family_referral | physician | digital_web | community_event | other';

-- ---------------------------------------------------------------------------
-- 2. core_crm.prospects
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_crm.prospects (
    id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id                 UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id            UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    first_name             TEXT NOT NULL,
    last_name              TEXT NOT NULL,
    preferred_name         TEXT,
    phone                  TEXT,
    email                  TEXT,
    primary_contact_name   TEXT,
    primary_contact_relation TEXT,
    primary_contact_phone  TEXT,
    care_level_interest    TEXT NOT NULL
        CHECK (care_level_interest IN ('IL', 'AL', 'MC', 'SNF', 'respite')),
    stage                  TEXT NOT NULL
        CHECK (stage IN (
            'inquiry', 'contacted', 'tour_scheduled', 'toured', 'application',
            'deposit_hold', 'move_in_ready', 'moved_in', 'lost'
        ))
        DEFAULT 'inquiry',
    priority               TEXT NOT NULL DEFAULT 'warm'
        CHECK (priority IN ('hot', 'warm', 'cold')),
    target_move_in_date    DATE,
    monthly_budget_cents   INTEGER,
    referral_source_id     UUID NULL REFERENCES core_crm.referral_sources(id) ON DELETE SET NULL,
    assigned_user_id       UUID NULL REFERENCES core_auth.users(id) ON DELETE SET NULL,
    lost_reason            TEXT,
    intake_summary_json    JSONB NOT NULL DEFAULT '{}'::jsonb,
    pairing_session_id     UUID NULL REFERENCES core_ai.pairing_sessions(id) ON DELETE SET NULL,
    converted_resident_id  UUID NULL REFERENCES core_census.residents(id) ON DELETE SET NULL,
    converted_at           TIMESTAMPTZ NULL,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_crm_prospects_org_fac_stage
    ON core_crm.prospects (org_id, facility_id, stage, updated_at DESC);
CREATE INDEX IF NOT EXISTS ix_crm_prospects_priority
    ON core_crm.prospects (org_id, facility_id, priority)
    WHERE stage <> 'moved_in' AND stage <> 'lost';
CREATE INDEX IF NOT EXISTS ix_crm_prospects_assigned
    ON core_crm.prospects (assigned_user_id, updated_at DESC)
    WHERE assigned_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_crm_prospects_referral
    ON core_crm.prospects (referral_source_id)
    WHERE referral_source_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_crm_prospects_pairing
    ON core_crm.prospects (pairing_session_id)
    WHERE pairing_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_crm_prospects_converted
    ON core_crm.prospects (converted_resident_id)
    WHERE converted_resident_id IS NOT NULL;

ALTER TABLE core_crm.prospects ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_crm' AND tablename = 'prospects'
          AND policyname = 'pol_prospects_tenant'
    ) THEN
        CREATE POLICY pol_prospects_tenant ON core_crm.prospects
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

    IF EXISTS (
        SELECT 1 FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'core_audit' AND p.proname = 'fn_audit_row_change'
    ) AND NOT EXISTS (
        SELECT 1 FROM pg_trigger t
        JOIN pg_class c ON c.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'core_crm' AND c.relname = 'prospects'
          AND t.tgname = 'trg_audit_core_crm_prospects'
    ) THEN
        CREATE TRIGGER trg_audit_core_crm_prospects
            AFTER INSERT OR UPDATE OR DELETE ON core_crm.prospects
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
    END IF;
END $$;

COMMENT ON TABLE core_crm.prospects IS 'Move-in prospects and pipeline stage, linked to referral source, assigned user, AI pairing session, and converted resident.';
COMMENT ON COLUMN core_crm.prospects.intake_summary_json IS 'Co-edited intake summary shared with the Lyric chart-pairing agent via core_ai.pairing_sessions (entity_type crm_move_in).';

-- ---------------------------------------------------------------------------
-- 3. core_crm.prospect_activities
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_crm.prospect_activities (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id             UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id        UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    prospect_id        UUID NOT NULL REFERENCES core_crm.prospects(id) ON DELETE CASCADE,
    activity_type      TEXT NOT NULL
        CHECK (activity_type IN (
            'inquiry_logged', 'call', 'email', 'tour_scheduled', 'tour_completed',
            'stage_change', 'hold_placed', 'hold_released', 'checklist_update',
            'converted', 'note'
        )),
    title              TEXT NOT NULL,
    notes              TEXT,
    scheduled_at       TIMESTAMPTZ,
    completed_at       TIMESTAMPTZ,
    outcome            TEXT,
    actor_user_id      UUID NULL REFERENCES core_auth.users(id) ON DELETE SET NULL,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_crm_prospect_activities_prospect
    ON core_crm.prospect_activities (prospect_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_crm_prospect_activities_org_fac
    ON core_crm.prospect_activities (org_id, facility_id, created_at DESC);

ALTER TABLE core_crm.prospect_activities ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_crm' AND tablename = 'prospect_activities'
          AND policyname = 'pol_prospect_activities_tenant'
    ) THEN
        CREATE POLICY pol_prospect_activities_tenant ON core_crm.prospect_activities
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

    IF EXISTS (
        SELECT 1 FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'core_audit' AND p.proname = 'fn_audit_row_change'
    ) AND NOT EXISTS (
        SELECT 1 FROM pg_trigger t
        JOIN pg_class c ON c.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'core_crm' AND c.relname = 'prospect_activities'
          AND t.tgname = 'trg_audit_core_crm_prospect_activities'
    ) THEN
        CREATE TRIGGER trg_audit_core_crm_prospect_activities
            AFTER INSERT OR UPDATE OR DELETE ON core_crm.prospect_activities
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
    END IF;
END $$;

COMMENT ON TABLE core_crm.prospect_activities IS 'Timestamped activity log (calls, emails, tours, stage changes, holds, notes) per prospect.';

-- ---------------------------------------------------------------------------
-- 4. core_crm.unit_holds
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_crm.unit_holds (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id              UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id         UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    prospect_id         UUID NOT NULL REFERENCES core_crm.prospects(id) ON DELETE CASCADE,
    bed_id              UUID NOT NULL REFERENCES core_census.beds(id) ON DELETE RESTRICT,
    hold_type           TEXT NOT NULL DEFAULT 'soft'
        CHECK (hold_type IN ('soft', 'deposit_hard')),
    deposit_amount_cents INTEGER NOT NULL DEFAULT 0,
    status              TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'released', 'expired', 'converted')),
    expires_at          TIMESTAMPTZ,
    placed_by_user_id   UUID NULL REFERENCES core_auth.users(id) ON DELETE SET NULL,
    released_at         TIMESTAMPTZ NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_crm_unit_holds_prospect
    ON core_crm.unit_holds (prospect_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_crm_unit_holds_bed
    ON core_crm.unit_holds (bed_id, status)
    WHERE bed_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_crm_unit_holds_active_bed
    ON core_crm.unit_holds (bed_id) WHERE status = 'active';

ALTER TABLE core_crm.unit_holds ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_crm' AND tablename = 'unit_holds'
          AND policyname = 'pol_unit_holds_tenant'
    ) THEN
        CREATE POLICY pol_unit_holds_tenant ON core_crm.unit_holds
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

    IF EXISTS (
        SELECT 1 FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'core_audit' AND p.proname = 'fn_audit_row_change'
    ) AND NOT EXISTS (
        SELECT 1 FROM pg_trigger t
        JOIN pg_class c ON c.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'core_crm' AND c.relname = 'unit_holds'
          AND t.tgname = 'trg_audit_core_crm_unit_holds'
    ) THEN
        CREATE TRIGGER trg_audit_core_crm_unit_holds
            AFTER INSERT OR UPDATE OR DELETE ON core_crm.unit_holds
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
    END IF;
END $$;

COMMENT ON TABLE core_crm.unit_holds IS 'Soft and deposit-hard unit/bed holds for prospects. One active hold per bed at a time (see ux_crm_unit_holds_active_bed).';
COMMENT ON COLUMN core_crm.unit_holds.bed_id IS 'core_census.beds.id — the held unit/bed.';
-- ---------------------------------------------------------------------------
-- 5. core_crm.move_in_checklists
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_crm.move_in_checklists (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id             UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id        UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    prospect_id        UUID NOT NULL REFERENCES core_crm.prospects(id) ON DELETE CASCADE,
    category           TEXT NOT NULL
        CHECK (category IN ('financial', 'clinical', 'legal', 'operations')),
    item_key           TEXT NOT NULL,
    label              TEXT NOT NULL,
    is_required        BOOLEAN NOT NULL DEFAULT TRUE,
    status             TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'in_progress', 'completed', 'waived')),
    document_ref       TEXT,
    notes              TEXT,
    completed_by_user_id UUID NULL REFERENCES core_auth.users(id) ON DELETE SET NULL,
    completed_at       TIMESTAMPTZ NULL,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_crm_move_in_checklists_prospect_item
    ON core_crm.move_in_checklists (prospect_id, item_key);
CREATE INDEX IF NOT EXISTS ix_crm_move_in_checklists_prospect_status
    ON core_crm.move_in_checklists (prospect_id, status);

ALTER TABLE core_crm.move_in_checklists ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_crm' AND tablename = 'move_in_checklists'
          AND policyname = 'pol_move_in_checklists_tenant'
    ) THEN
        CREATE POLICY pol_move_in_checklists_tenant ON core_crm.move_in_checklists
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

    IF EXISTS (
        SELECT 1 FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'core_audit' AND p.proname = 'fn_audit_row_change'
    ) AND NOT EXISTS (
        SELECT 1 FROM pg_trigger t
        JOIN pg_class c ON c.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'core_crm' AND c.relname = 'move_in_checklists'
          AND t.tgname = 'trg_audit_core_crm_move_in_checklists'
    ) THEN
        CREATE TRIGGER trg_audit_core_crm_move_in_checklists
            AFTER INSERT OR UPDATE OR DELETE ON core_crm.move_in_checklists
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
    END IF;
END $$;

COMMENT ON TABLE core_crm.move_in_checklists IS 'Per-prospect move-in checklist items (financial / clinical / legal / operations).';
COMMENT ON COLUMN core_crm.move_in_checklists.item_key IS 'Stable machine key for the checklist item (unique per prospect).';
COMMENT ON COLUMN core_crm.move_in_checklists.is_required IS 'When TRUE, item must be completed or waived before conversion.';

-- ---------------------------------------------------------------------------
-- GRANTS (app connects as the symphony role)
-- ---------------------------------------------------------------------------
GRANT USAGE ON SCHEMA core_crm TO symphony;
GRANT SELECT, INSERT, UPDATE ON core_crm.referral_sources TO symphony;
GRANT SELECT, INSERT, UPDATE ON core_crm.prospects TO symphony;
GRANT SELECT, INSERT, UPDATE ON core_crm.prospect_activities TO symphony;
GRANT SELECT, INSERT, UPDATE ON core_crm.unit_holds TO symphony;
GRANT SELECT, INSERT, UPDATE ON core_crm.move_in_checklists TO symphony;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA core_crm TO symphony;
ALTER DEFAULT PRIVILEGES IN SCHEMA core_crm GRANT SELECT, INSERT, UPDATE ON TABLES TO symphony;
ALTER DEFAULT PRIVILEGES IN SCHEMA core_crm GRANT USAGE, SELECT ON SEQUENCES TO symphony;

COMMIT;
