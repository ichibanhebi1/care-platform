-- backend/app/db/migrations/023_related_medications.sql
-- Related Medications linking: companion orders, co-therapy, combined dose
-- Run after: 022_org_ai_settings_audit_trigger.sql

CREATE TABLE IF NOT EXISTS core_emar.related_medications (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id                UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE CASCADE,
    facility_id           UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    resident_id           UUID NOT NULL REFERENCES core_census.residents(id) ON DELETE CASCADE,
    primary_order_id      UUID NOT NULL REFERENCES core_emar.medication_orders(id) ON DELETE CASCADE,
    related_order_id      UUID NOT NULL REFERENCES core_emar.medication_orders(id) ON DELETE CASCADE,
    relationship_label    TEXT NOT NULL DEFAULT 'Companion'
        CHECK (relationship_label IN ('Companion', 'Co-therapy', 'Combined Dose', 'Other')),
    relationship_note     TEXT NULL,
    is_active             BOOLEAN NOT NULL DEFAULT TRUE,
    unlinked_at           TIMESTAMPTZ NULL,
    created_by            UUID NOT NULL REFERENCES core_auth.users(id),
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT related_medications_different_orders
        CHECK (primary_order_id <> related_order_id)
);

COMMENT ON TABLE core_emar.related_medications IS 'Links related medication orders (e.g. companion drugs, co-therapy, combined dose). Soft-unlink via is_active=false + unlinked_at.';

COMMENT ON COLUMN core_emar.related_medications.relationship_label IS 'Type of relationship: Companion, Co-therapy, Combined Dose, or Other.';
COMMENT ON COLUMN core_emar.related_medications.relationship_note IS 'Free-text note about the relationship.';
COMMENT ON COLUMN core_emar.related_medications.is_active IS 'False when the link has been soft-unlinked.';
COMMENT ON COLUMN core_emar.related_medications.unlinked_at IS 'Timestamp when the link was soft-unlinked.';

-- Unique partial index on active pairs (prevents duplicate active links)
CREATE UNIQUE INDEX IF NOT EXISTS ix_related_medications_active_pair
    ON core_emar.related_medications (primary_order_id, related_order_id)
    WHERE is_active = TRUE;

-- Indexes for lookups
CREATE INDEX IF NOT EXISTS ix_related_medications_resident
    ON core_emar.related_medications (resident_id);
CREATE INDEX IF NOT EXISTS ix_related_medications_primary_order
    ON core_emar.related_medications (primary_order_id);
CREATE INDEX IF NOT EXISTS ix_related_medications_related_order
    ON core_emar.related_medications (related_order_id);

-- RLS
ALTER TABLE core_emar.related_medications ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_emar.related_medications FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pol_related_medications_tenant ON core_emar.related_medications;
CREATE POLICY pol_related_medications_tenant ON core_emar.related_medications
    FOR ALL
    TO symphony
    USING (org_id = current_setting('app.org_id', true)::UUID
           AND facility_id = current_setting('app.facility_id', true)::UUID);

GRANT USAGE ON SCHEMA core_emar TO symphony;
GRANT SELECT, INSERT, UPDATE, DELETE ON core_emar.related_medications TO symphony;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA core_emar TO symphony;

ALTER DEFAULT PRIVILEGES IN SCHEMA core_emar GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO symphony;
ALTER DEFAULT PRIVILEGES IN SCHEMA core_emar GRANT USAGE, SELECT ON SEQUENCES TO symphony;

-- Audit trigger
DROP TRIGGER IF EXISTS trg_audit_related_medications ON core_emar.related_medications;
CREATE TRIGGER trg_audit_related_medications
AFTER INSERT OR UPDATE OR DELETE ON core_emar.related_medications
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
