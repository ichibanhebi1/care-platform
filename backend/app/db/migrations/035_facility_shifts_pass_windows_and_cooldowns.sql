-- 035_facility_shifts_pass_windows_and_cooldowns.sql
-- Symphony (care-platform) — Priority 2: Custom Facility Shifts, Pass Windows
-- & MMORPG-Style Medication Cooldowns
--
-- 1. Creates core_org.shift_templates (org-level Corp defaults + FAC ID overrides).
-- 2. Creates core_org.pass_window_settings (early/late grace minutes + default_frequency_times).
-- 3. Seeds sensible org-level defaults (Day 06:00-14:00, Evening 14:00-22:00,
--    Night 22:00-06:00 crosses_midnight=TRUE, +/-60m grace, standard QD/BID/TID/QID/QHS).
-- 4. Adds min_interval_minutes & max_doses_per_24h on core_emar.medication_order_parts
--    and core_emar.medication_orders, plus cooldown_override & cooldown_override_reason
--    on core_emar.med_administrations, with interval backfill.
-- 5. Attaches core_audit.fn_audit_row_change() triggers to both new tables per AGENTS.md §4.

BEGIN;

-- =============================================================================
-- 1. core_org.shift_templates
-- =============================================================================
CREATE TABLE IF NOT EXISTS core_org.shift_templates (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id            UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id       UUID NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    name              TEXT NOT NULL,
    code              VARCHAR(32) NOT NULL,
    start_time        TIME NOT NULL,
    end_time          TIME NOT NULL,
    crosses_midnight  BOOLEAN NOT NULL DEFAULT FALSE,
    display_order     INTEGER NOT NULL DEFAULT 0,
    is_active         BOOLEAN NOT NULL DEFAULT TRUE,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_shift_templates_org_fac
    ON core_org.shift_templates (org_id, facility_id, is_active, display_order);

CREATE UNIQUE INDEX IF NOT EXISTS ux_shift_templates_org_default_code
    ON core_org.shift_templates (org_id, LOWER(code))
    WHERE facility_id IS NULL AND is_active = TRUE;

CREATE UNIQUE INDEX IF NOT EXISTS ux_shift_templates_facility_code
    ON core_org.shift_templates (facility_id, LOWER(code))
    WHERE facility_id IS NOT NULL AND is_active = TRUE;

-- =============================================================================
-- 2. core_org.pass_window_settings
-- =============================================================================
CREATE TABLE IF NOT EXISTS core_org.pass_window_settings (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id                  UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id             UUID NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    early_grace_minutes     INTEGER NOT NULL DEFAULT 60
        CHECK (early_grace_minutes BETWEEN 0 AND 240),
    late_grace_minutes      INTEGER NOT NULL DEFAULT 60
        CHECK (late_grace_minutes BETWEEN 0 AND 240),
    default_frequency_times JSONB NOT NULL DEFAULT '{
        "QD": ["08:00"],
        "BID": ["08:00", "20:00"],
        "TID": ["08:00", "14:00", "20:00"],
        "QID": ["08:00", "12:00", "17:00", "21:00"],
        "QHS": ["21:00"]
    }'::jsonb,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_pass_window_settings_org_default
    ON core_org.pass_window_settings (org_id)
    WHERE facility_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS ux_pass_window_settings_facility
    ON core_org.pass_window_settings (facility_id)
    WHERE facility_id IS NOT NULL;

-- =============================================================================
-- 3. Seed Org-Level Defaults for Existing Customer Organizations
-- =============================================================================
INSERT INTO core_org.shift_templates (
    org_id, facility_id, name, code, start_time, end_time, crosses_midnight, display_order, is_active
)
SELECT o.id, NULL, s.name, s.code, s.start_time::TIME, s.end_time::TIME, s.crosses_midnight, s.display_order, TRUE
FROM core_org.organizations o
CROSS JOIN (
    VALUES
        ('Day',     'DAY',     '06:00', '14:00', FALSE, 1),
        ('Evening', 'EVENING', '14:00', '22:00', FALSE, 2),
        ('Night',   'NIGHT',   '22:00', '06:00', TRUE,  3)
) AS s(name, code, start_time, end_time, crosses_midnight, display_order)
WHERE o.org_type <> 'platform'
  AND o.id <> '00000000-0000-0000-0000-000000000001'::UUID
  AND NOT EXISTS (
      SELECT 1
      FROM core_org.shift_templates st
      WHERE st.org_id = o.id
        AND st.facility_id IS NULL
        AND LOWER(st.code) = LOWER(s.code)
        AND st.is_active = TRUE
  );

INSERT INTO core_org.pass_window_settings (
    org_id, facility_id, early_grace_minutes, late_grace_minutes, default_frequency_times
)
SELECT
    o.id,
    NULL,
    60,
    60,
    '{
        "QD": ["08:00"],
        "BID": ["08:00", "20:00"],
        "TID": ["08:00", "14:00", "20:00"],
        "QID": ["08:00", "12:00", "17:00", "21:00"],
        "QHS": ["21:00"]
    }'::jsonb
FROM core_org.organizations o
WHERE o.org_type <> 'platform'
  AND o.id <> '00000000-0000-0000-0000-000000000001'::UUID
  AND NOT EXISTS (
      SELECT 1
      FROM core_org.pass_window_settings pws
      WHERE pws.org_id = o.id
        AND pws.facility_id IS NULL
  );

-- =============================================================================
-- 4. Medication Cooldown Columns on core_emar Tables + Interval Backfill
-- =============================================================================
ALTER TABLE core_emar.medication_order_parts
    ADD COLUMN IF NOT EXISTS min_interval_minutes INTEGER NULL
        CHECK (min_interval_minutes IS NULL OR min_interval_minutes > 0),
    ADD COLUMN IF NOT EXISTS max_doses_per_24h INTEGER NULL
        CHECK (max_doses_per_24h IS NULL OR max_doses_per_24h > 0);

ALTER TABLE core_emar.medication_orders
    ADD COLUMN IF NOT EXISTS min_interval_minutes INTEGER NULL
        CHECK (min_interval_minutes IS NULL OR min_interval_minutes > 0),
    ADD COLUMN IF NOT EXISTS max_doses_per_24h INTEGER NULL
        CHECK (max_doses_per_24h IS NULL OR max_doses_per_24h > 0);

ALTER TABLE core_emar.med_administrations
    ADD COLUMN IF NOT EXISTS cooldown_override BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS cooldown_override_reason TEXT NULL;

-- Backfill min_interval_minutes & max_doses_per_24h on medication_order_parts
-- from existing prn_min_interval_minutes / prn_max_doses_per_day or interval patterns
-- in frequency / part_instructions (e.g., q4h, q6h, q8h, q30min, every 4 hours)
UPDATE core_emar.medication_order_parts p
SET min_interval_minutes = COALESCE(
    CASE
        WHEN p.prn_min_interval_minutes IS NOT NULL AND p.prn_min_interval_minutes > 0
            THEN p.prn_min_interval_minutes
        ELSE NULL
    END,
    CASE
        WHEN COALESCE(p.frequency, '') ~* 'q\s*([0-9]+)\s*(min|m\b)'
            THEN (regexp_match(COALESCE(p.frequency, ''), 'q\s*([0-9]+)\s*(min|m\b)', 'i'))[1]::INTEGER
        WHEN COALESCE(p.frequency, '') ~* 'every\s+([0-9]+)\s*min'
            THEN (regexp_match(COALESCE(p.frequency, ''), 'every\s+([0-9]+)\s*min', 'i'))[1]::INTEGER
        WHEN COALESCE(p.frequency, '') ~* 'q\s*([0-9]+)(\s*-\s*[0-9]+)?\s*(h|hr|hrs|hour|hours)'
            THEN (regexp_match(COALESCE(p.frequency, ''), 'q\s*([0-9]+)(\s*-\s*[0-9]+)?\s*(h|hr|hrs|hour|hours)', 'i'))[1]::INTEGER * 60
        WHEN COALESCE(p.frequency, '') ~* 'every\s+([0-9]+)(\s*-\s*[0-9]+)?\s*(h|hr|hrs|hour|hours)'
            THEN (regexp_match(COALESCE(p.frequency, ''), 'every\s+([0-9]+)(\s*-\s*[0-9]+)?\s*(h|hr|hrs|hour|hours)', 'i'))[1]::INTEGER * 60
        ELSE NULL
    END
)
WHERE p.min_interval_minutes IS NULL;

UPDATE core_emar.medication_order_parts p
SET max_doses_per_24h = p.prn_max_doses_per_day
WHERE p.max_doses_per_24h IS NULL
  AND p.prn_max_doses_per_day IS NOT NULL
  AND p.prn_max_doses_per_day > 0;

-- Backfill min_interval_minutes on medication_orders from frequency / instructions
UPDATE core_emar.medication_orders o
SET min_interval_minutes = CASE
    WHEN COALESCE(o.frequency, '') ~* 'q\s*([0-9]+)\s*(min|m\b)'
        THEN (regexp_match(COALESCE(o.frequency, ''), 'q\s*([0-9]+)\s*(min|m\b)', 'i'))[1]::INTEGER
    WHEN COALESCE(o.frequency, '') ~* 'every\s+([0-9]+)\s*min'
        THEN (regexp_match(COALESCE(o.frequency, ''), 'every\s+([0-9]+)\s*min', 'i'))[1]::INTEGER
    WHEN COALESCE(o.frequency, '') ~* 'q\s*([0-9]+)(\s*-\s*[0-9]+)?\s*(h|hr|hrs|hour|hours)'
        THEN (regexp_match(COALESCE(o.frequency, ''), 'q\s*([0-9]+)(\s*-\s*[0-9]+)?\s*(h|hr|hrs|hour|hours)', 'i'))[1]::INTEGER * 60
    WHEN COALESCE(o.frequency, '') ~* 'every\s+([0-9]+)(\s*-\s*[0-9]+)?\s*(h|hr|hrs|hour|hours)'
        THEN (regexp_match(COALESCE(o.frequency, ''), 'every\s+([0-9]+)(\s*-\s*[0-9]+)?\s*(h|hr|hrs|hour|hours)', 'i'))[1]::INTEGER * 60
    ELSE NULL
END
WHERE o.min_interval_minutes IS NULL;

-- =============================================================================
-- 5. MANDATORY Audit Triggers (AGENTS.md §4)
-- =============================================================================
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'core_audit' AND p.proname = 'fn_audit_row_change'
    ) THEN
        IF NOT EXISTS (
            SELECT 1 FROM pg_trigger t
            JOIN pg_class c ON c.oid = t.tgrelid
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'core_org' AND c.relname = 'shift_templates'
              AND t.tgname = 'trg_audit_shift_templates'
        ) THEN
            CREATE TRIGGER trg_audit_shift_templates
                AFTER INSERT OR UPDATE OR DELETE ON core_org.shift_templates
                FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
        END IF;

        IF NOT EXISTS (
            SELECT 1 FROM pg_trigger t
            JOIN pg_class c ON c.oid = t.tgrelid
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'core_org' AND c.relname = 'pass_window_settings'
              AND t.tgname = 'trg_audit_pass_window_settings'
        ) THEN
            CREATE TRIGGER trg_audit_pass_window_settings
                AFTER INSERT OR UPDATE OR DELETE ON core_org.pass_window_settings
                FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
        END IF;
    END IF;
END $$;

COMMIT;
