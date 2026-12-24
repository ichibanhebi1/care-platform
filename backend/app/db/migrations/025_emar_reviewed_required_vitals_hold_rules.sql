-- backend/app/db/migrations/025_emar_reviewed_required_vitals_hold_rules.sql
-- Pass 2A fixes: reviewed_by/reviewed_at on medication_orders, required_vital_ids,
-- hold_rules + max_24h dose on medication_order_parts, org-scoped vital_definitions
-- uniqueness, symmetric related_medications active index, no DELETE grants.
-- Run after: 024_vital_definitions_and_readings.sql

-- ============================================================================
-- core_emar.medication_orders — reviewed_by / reviewed_at + required_vital_ids
-- ============================================================================
ALTER TABLE core_emar.medication_orders
    ADD COLUMN IF NOT EXISTS reviewed_by UUID NULL
        REFERENCES core_auth.users(id);

ALTER TABLE core_emar.medication_orders
    ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ NULL;

ALTER TABLE core_emar.medication_orders
    ADD COLUMN IF NOT EXISTS required_vital_ids UUID[] NOT NULL DEFAULT '{}'::uuid[];

COMMENT ON COLUMN core_emar.medication_orders.reviewed_by IS 'User who reviewed/signed off the order (set server-side when lyric_assisted).';
COMMENT ON COLUMN core_emar.medication_orders.reviewed_at IS 'When the order was reviewed/signed off (set server-side when lyric_assisted).';
COMMENT ON COLUMN core_emar.medication_orders.required_vital_ids IS 'Vital definitions that must be checked before PRN administrations (Require Vitals).';

CREATE INDEX IF NOT EXISTS ix_medication_orders_reviewed_by
    ON core_emar.medication_orders (reviewed_by);
CREATE INDEX IF NOT EXISTS ix_medication_orders_required_vital_ids
    ON core_emar.medication_orders USING GIN (required_vital_ids);

-- ============================================================================
-- core_emar.medication_order_parts — hold_rules + PRN max 24h dose (fresh builds)
-- ============================================================================
ALTER TABLE core_emar.medication_order_parts
    ADD COLUMN IF NOT EXISTS hold_rules JSONB;

ALTER TABLE core_emar.medication_order_parts
    ADD COLUMN IF NOT EXISTS max_24h_dose_amount NUMERIC NULL;

ALTER TABLE core_emar.medication_order_parts
    ADD COLUMN IF NOT EXISTS max_24h_dose_unit TEXT NULL;

COMMENT ON COLUMN core_emar.medication_order_parts.hold_rules IS 'Non-vital clinical / lab hold rules (free text) for the amber Clinical / Lab Hold badge.';
COMMENT ON COLUMN core_emar.medication_order_parts.max_24h_dose_amount IS 'PRN max dose amount in 24 hours (amount half of max_24h_dose).';
COMMENT ON COLUMN core_emar.medication_order_parts.max_24h_dose_unit IS 'PRN max dose unit in 24 hours (unit half of max_24h_dose).';

-- ============================================================================
-- core_vitals.vital_definitions — org-scoped code uniqueness
-- Replace the platform-wide UNIQUE(code) with (COALESCE(org_id, nil), lower(code))
-- so each org can reuse standard codes and custom codes don't collide with seeds.
-- ============================================================================
DROP INDEX IF EXISTS core_vitals.ix_vital_definitions_code;
ALTER TABLE core_vitals.vital_definitions
    DROP CONSTRAINT IF EXISTS vital_definitions_code_key;

CREATE UNIQUE INDEX IF NOT EXISTS ix_vital_definitions_code_org
    ON core_vitals.vital_definitions (COALESCE(org_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(code));

-- ============================================================================
-- core_emar.related_medications — symmetric unique active pair index
-- Prevent duplicate links regardless of which order is "primary" vs "related".
-- ============================================================================
DROP INDEX IF EXISTS core_emar.ix_related_medications_active_pair;

CREATE UNIQUE INDEX IF NOT EXISTS ix_related_medications_active_pair
    ON core_emar.related_medications (
        LEAST(primary_order_id, related_order_id),
        GREATEST(primary_order_id, related_order_id)
    )
    WHERE is_active = TRUE;

-- ============================================================================
-- Grants per project policy: symphony role has SELECT/INSERT/UPDATE only,
-- no DELETE. Soft-unlink is performed via UPDATE (is_active=false), never DELETE.
-- ============================================================================
REVOKE DELETE ON core_emar.related_medications FROM symphony;
REVOKE DELETE ON core_vitals.vital_definitions FROM symphony;
REVOKE DELETE ON core_emar.vital_readings FROM symphony;

SELECT 'Migration 025 applied successfully' AS status;
