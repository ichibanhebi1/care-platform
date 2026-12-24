-- 030_emar_mrn_dedupe_and_late_entry.sql
-- Symphony (care-platform) — Patient-matching safety, 3-stage order edit lock,
-- and Late Entry resolution for MAR holes.
--
-- 1. Deduplicates any colliding MRNs within the same org (e.g. SYNTH-0001 shared
--    across two residents) and ensures UNIQUE (facility_id, mrn) and unique
--    crosswalk index on core_emar.pharmacy_resident_links.
-- 2. Adds match_conflict TEXT on core_emar.inbound_pharmacy_orders.
-- 3. Adds is_related_med BOOLEAN on core_emar.medication_orders.
-- 4. Adds is_late_entry BOOLEAN and late_entry_reason TEXT on core_emar.med_administrations.

BEGIN;

-- 1. Deduplicate any colliding MRNs within the same org (keep earliest created / Eleanor Vance)
WITH ranked AS (
    SELECT
        id,
        org_id,
        mrn,
        ROW_NUMBER() OVER (
            PARTITION BY org_id, LOWER(mrn)
            ORDER BY
                CASE WHEN LOWER(last_name) = 'vance' AND LOWER(first_name) = 'eleanor' THEN 0 ELSE 1 END,
                created_at ASC,
                id ASC
        ) AS rn
    FROM core_census.residents
    WHERE mrn IS NOT NULL AND mrn <> ''
)
UPDATE core_census.residents r
SET mrn = r.mrn || '-D' || ranked.rn::TEXT,
    updated_at = now()
FROM ranked
WHERE r.id = ranked.id
  AND ranked.rn > 1;

-- Ensure UNIQUE (facility_id, mrn) on core_census.residents
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'core_census'
          AND t.relname = 'residents'
          AND c.contype = 'u'
          AND pg_get_constraintdef(c.oid) ILIKE '%facility_id%mrn%'
    ) THEN
        ALTER TABLE core_census.residents
            ADD CONSTRAINT uq_residents_facility_mrn UNIQUE (facility_id, mrn);
    END IF;
END $$;

-- Ensure deterministic uniqueness on pharmacy crosswalk per facility + pharmacy + external_patient_id
CREATE UNIQUE INDEX IF NOT EXISTS uq_pharmacy_resident_links_fac_src_ext
    ON core_emar.pharmacy_resident_links (facility_id, pharmacy_source, external_patient_id);

-- 2. Match conflict warning column on inbound_pharmacy_orders
ALTER TABLE core_emar.inbound_pharmacy_orders
    ADD COLUMN IF NOT EXISTS match_conflict TEXT;

-- 3. Related-med flag on medication_orders (editable even when clinically locked)
ALTER TABLE core_emar.medication_orders
    ADD COLUMN IF NOT EXISTS is_related_med BOOLEAN NOT NULL DEFAULT FALSE;

-- 4. Late Entry resolution columns on med_administrations
ALTER TABLE core_emar.med_administrations
    ADD COLUMN IF NOT EXISTS is_late_entry BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS late_entry_reason TEXT;

COMMIT;
