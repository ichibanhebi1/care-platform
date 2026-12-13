-- 006_inventory_and_narcotics.sql
-- Medication Inventory, Pharmacy Cycle-Fill Reconciliation, Shift Narcotic Counts
-- PostgreSQL 16 | Requires: pgcrypto, uuid-ossp (001), core_audit (001), core_org (001),
--                 core_tenancy (002), clinical_emar (002), core_auth (002)
-- Run after: 005_regulatory_watchdogs.sql

-- =============================================================================
-- SCHEMA: clinical_emar (Medication Inventory & Narcotics)
-- =============================================================================
CREATE SCHEMA IF NOT EXISTS clinical_emar;

-- -----------------------------------------------------------------------------
-- facility_inventory: facility-scoped medication stock
-- -----------------------------------------------------------------------------
CREATE TABLE clinical_emar.facility_inventory (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id          UUID NOT NULL,
    resident_id          UUID,                                          -- NULL for house/E-kit stock
    rxcui                TEXT NOT NULL,
    ndc                  TEXT,
    medication_name      TEXT NOT NULL,
    controlled_schedule  TEXT,                                          -- e.g. 'C-II', 'C-III', 'C-V', 'Legend', 'OTC'
    lot_number           TEXT,
    expiration_date      DATE,
    quantity_on_hand     NUMERIC(10, 3) NOT NULL DEFAULT 0,
    unit_of_measure      TEXT NOT NULL DEFAULT 'tablet',
    reorder_threshold    NUMERIC(10, 3) NOT NULL DEFAULT 0,
    storage_location     TEXT NOT NULL DEFAULT 'med_cart_a',            -- med_cart_a | narcotic_safe | emergency_kit
    is_active            BOOLEAN NOT NULL DEFAULT TRUE,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT fk_facility_inventory_facility
        FOREIGN KEY (facility_id) REFERENCES core_org.facilities(id) ON DELETE RESTRICT,
    CONSTRAINT fk_facility_inventory_resident
        FOREIGN KEY (resident_id) REFERENCES mod_org_census.residents(id) ON DELETE SET NULL,
    CONSTRAINT chk_facility_inventory_qty_nonneg
        CHECK (quantity_on_hand >= 0),
    CONSTRAINT chk_facility_inventory_reorder_nonneg
        CHECK (reorder_threshold >= 0)
);

CREATE INDEX ix_facility_inventory_facility ON clinical_emar.facility_inventory (facility_id, is_active);
CREATE INDEX ix_facility_inventory_rxcui ON clinical_emar.facility_inventory (rxcui);
CREATE INDEX ix_facility_inventory_storage ON clinical_emar.facility_inventory (storage_location);

-- -----------------------------------------------------------------------------
-- cycle_fill_batches: pharmacy cycle-fill manifest staging
-- -----------------------------------------------------------------------------
CREATE TABLE clinical_emar.cycle_fill_batches (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id         UUID NOT NULL REFERENCES core_org.facilities(id),
    external_batch_id   TEXT NOT NULL,
    pharmacy_name       TEXT NOT NULL,
    pharmacy_ncpdp_id   TEXT NOT NULL,
    source_channel      TEXT NOT NULL CHECK (source_channel IN ('hl7_interface', 'ncpdp_interface', 'manual')),
    cycle_start_date    DATE NOT NULL,
    cycle_end_date      DATE NOT NULL,
    status              TEXT NOT NULL DEFAULT 'staged'
        CHECK (status IN ('staged', 'reconciling', 'reconciled', 'discrepancy_hold')),
    expected_quantity   NUMERIC(10, 3) NOT NULL DEFAULT 0,
    received_quantity   NUMERIC(10, 3) NOT NULL DEFAULT 0,
    discrepancy_notes   TEXT,
    reconciled_by       UUID REFERENCES core_auth.users(id) ON DELETE SET NULL,
    reconciled_at       TIMESTAMPTZ,
    resolution_notes    TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT chk_cycle_fill_expected_nonneg
        CHECK (expected_quantity >= 0),
    CONSTRAINT chk_cycle_fill_received_nonneg
        CHECK (received_quantity >= 0),
    CONSTRAINT chk_cycle_fill_dates
        CHECK (cycle_end_date >= cycle_start_date)
);

CREATE INDEX ix_cycle_fill_batches_external ON clinical_emar.cycle_fill_batches (external_batch_id);
CREATE INDEX ix_cycle_fill_batches_status ON clinical_emar.cycle_fill_batches (status);
CREATE INDEX ix_cycle_fill_batches_pharmacy ON clinical_emar.cycle_fill_batches (pharmacy_ncpdp_id);

-- -----------------------------------------------------------------------------
-- cycle_fill_items: individual line items within a cycle-fill batch
-- -----------------------------------------------------------------------------
CREATE TABLE clinical_emar.cycle_fill_items (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    batch_id             UUID NOT NULL,
    rxcui                TEXT NOT NULL,
    medication_name      TEXT NOT NULL,
    controlled_schedule  TEXT,
    expected_quantity    NUMERIC(10, 3) NOT NULL DEFAULT 0,
    received_quantity    NUMERIC(10, 3) NOT NULL DEFAULT 0,
    discrepancy_notes    TEXT,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT fk_cycle_fill_items_batch
        FOREIGN KEY (batch_id) REFERENCES clinical_emar.cycle_fill_batches(id) ON DELETE CASCADE,
    CONSTRAINT chk_cycle_fill_items_expected_nonneg
        CHECK (expected_quantity >= 0),
    CONSTRAINT chk_cycle_fill_items_received_nonneg
        CHECK (received_quantity >= 0)
);

CREATE INDEX ix_cycle_fill_items_batch ON clinical_emar.cycle_fill_items (batch_id);
CREATE INDEX ix_cycle_fill_items_rxcui ON clinical_emar.cycle_fill_items (rxcui);

-- -----------------------------------------------------------------------------
-- narcotic_shift_counts: perpetual C-II through C-V shift-change count logs
-- -----------------------------------------------------------------------------
CREATE TABLE clinical_emar.narcotic_shift_counts (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id          UUID NOT NULL,
    inventory_id         UUID NOT NULL,
    rxcui                TEXT NOT NULL,
    medication_name      TEXT NOT NULL,
    controlled_schedule  TEXT NOT NULL,                                   -- C-II | C-III | C-IV | C-V
    shift_label          TEXT NOT NULL,                                   -- e.g. '0700-1500', '1500-2300', '2300-0700'
    outgoing_clinician_id UUID NOT NULL,
    incoming_witness_id   UUID NOT NULL,
    expected_count       NUMERIC(10, 3) NOT NULL DEFAULT 0,
    actual_count         NUMERIC(10, 3) NOT NULL DEFAULT 0,
    discrepancy_delta    NUMERIC(10, 3) GENERATED ALWAYS AS (actual_count - expected_count) STORED,
    discrepancy_status   TEXT NOT NULL DEFAULT 'unresolved'
        CHECK (discrepancy_status IN ('unresolved', 'resolved')),
    waste_amount         NUMERIC(10, 3) NOT NULL DEFAULT 0,
    clinical_reason      TEXT,
    resolved_by          UUID REFERENCES core_auth.users(id) ON DELETE SET NULL,
    resolved_at          TIMESTAMPTZ,
    resolution_notes     TEXT,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT fk_narcotic_shift_counts_facility
        FOREIGN KEY (facility_id) REFERENCES core_org.facilities(id) ON DELETE RESTRICT,
    CONSTRAINT fk_narcotic_shift_counts_inventory
        FOREIGN KEY (inventory_id) REFERENCES clinical_emar.facility_inventory(id) ON DELETE RESTRICT,
    CONSTRAINT fk_narcotic_shift_counts_outgoing
        FOREIGN KEY (outgoing_clinician_id) REFERENCES core_auth.users(id) ON DELETE RESTRICT,
    CONSTRAINT fk_narcotic_shift_counts_incoming
        FOREIGN KEY (incoming_witness_id) REFERENCES core_auth.users(id) ON DELETE RESTRICT,
    CONSTRAINT chk_narcotic_shift_sod
        CHECK (outgoing_clinician_id <> incoming_witness_id),
    CONSTRAINT chk_narcotic_shift_counts_nonneg
        CHECK (expected_count >= 0 AND actual_count >= 0 AND waste_amount >= 0)
);

CREATE INDEX ix_narcotic_shift_counts_facility ON clinical_emar.narcotic_shift_counts (facility_id, created_at DESC);
CREATE INDEX ix_narcotic_shift_counts_inventory ON clinical_emar.narcotic_shift_counts (inventory_id);
CREATE INDEX ix_narcotic_shift_counts_discrepancy ON clinical_emar.narcotic_shift_counts (discrepancy_status);

-- -----------------------------------------------------------------------------
-- narcotic_waste_events: partial-dose wastage records
-- -----------------------------------------------------------------------------
CREATE TABLE clinical_emar.narcotic_waste_events (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id          UUID NOT NULL,
    inventory_id         UUID NOT NULL,
    rxcui                TEXT NOT NULL,
    medication_name      TEXT NOT NULL,
    controlled_schedule  TEXT NOT NULL,
    shift_label          TEXT NOT NULL,
    outgoing_clinician_id UUID NOT NULL,
    incoming_witness_id   UUID NOT NULL,
    waste_amount         NUMERIC(10, 3) NOT NULL DEFAULT 0,
    clinical_reason      TEXT NOT NULL,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT fk_narcotic_waste_events_facility
        FOREIGN KEY (facility_id) REFERENCES core_org.facilities(id) ON DELETE RESTRICT,
    CONSTRAINT fk_narcotic_waste_events_inventory
        FOREIGN KEY (inventory_id) REFERENCES clinical_emar.facility_inventory(id) ON DELETE RESTRICT,
    CONSTRAINT fk_narcotic_waste_events_outgoing
        FOREIGN KEY (outgoing_clinician_id) REFERENCES core_auth.users(id) ON DELETE RESTRICT,
    CONSTRAINT fk_narcotic_waste_events_incoming
        FOREIGN KEY (incoming_witness_id) REFERENCES core_auth.users(id) ON DELETE RESTRICT,
    CONSTRAINT chk_narcotic_waste_sod
        CHECK (outgoing_clinician_id <> incoming_witness_id),
    CONSTRAINT chk_narcotic_waste_amount_pos
        CHECK (waste_amount > 0)
);

CREATE INDEX ix_narcotic_waste_events_facility ON clinical_emar.narcotic_waste_events (facility_id, created_at DESC);
CREATE INDEX ix_narcotic_waste_events_inventory ON clinical_emar.narcotic_waste_events (inventory_id);

-- =============================================================================
-- FORCE ROW LEVEL SECURITY on all new tables
-- =============================================================================
ALTER TABLE clinical_emar.facility_inventory FORCE ROW LEVEL SECURITY;
ALTER TABLE clinical_emar.cycle_fill_batches FORCE ROW LEVEL SECURITY;
ALTER TABLE clinical_emar.cycle_fill_items FORCE ROW LEVEL SECURITY;
ALTER TABLE clinical_emar.narcotic_shift_counts FORCE ROW LEVEL SECURITY;
ALTER TABLE clinical_emar.narcotic_waste_events FORCE ROW LEVEL SECURITY;

-- =============================================================================
-- RLS POLICIES: clinical_emar.facility_inventory
-- =============================================================================
CREATE POLICY pol_facility_inventory_tenant_read ON clinical_emar.facility_inventory
    FOR SELECT
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
    );

CREATE POLICY pol_facility_inventory_tenant_insert ON clinical_emar.facility_inventory
    FOR INSERT
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
    );

CREATE POLICY pol_facility_inventory_tenant_update ON clinical_emar.facility_inventory
    FOR UPDATE
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
    )
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
    );

-- =============================================================================
-- RLS POLICIES: clinical_emar.cycle_fill_batches
-- =============================================================================
CREATE POLICY pol_cycle_fill_batches_tenant_read ON clinical_emar.cycle_fill_batches
    FOR SELECT
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
    );

CREATE POLICY pol_cycle_fill_batches_tenant_insert ON clinical_emar.cycle_fill_batches
    FOR INSERT
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
    );

CREATE POLICY pol_cycle_fill_batches_tenant_update ON clinical_emar.cycle_fill_batches
    FOR UPDATE
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
    )
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
    );

-- =============================================================================
-- RLS POLICIES: clinical_emar.cycle_fill_items
-- =============================================================================
CREATE POLICY pol_cycle_fill_items_tenant_read ON clinical_emar.cycle_fill_items
    FOR SELECT
    USING (
        batch_id IN (
            SELECT id FROM clinical_emar.cycle_fill_batches
        )
    );

CREATE POLICY pol_cycle_fill_items_tenant_insert ON clinical_emar.cycle_fill_items
    FOR INSERT
    WITH CHECK (
        batch_id IN (
            SELECT id FROM clinical_emar.cycle_fill_batches
        )
    );

CREATE POLICY pol_cycle_fill_items_tenant_update ON clinical_emar.cycle_fill_items
    FOR UPDATE
    USING (
        batch_id IN (
            SELECT id FROM clinical_emar.cycle_fill_batches
        )
    )
    WITH CHECK (
        batch_id IN (
            SELECT id FROM clinical_emar.cycle_fill_batches
        )
    );

-- =============================================================================
-- RLS POLICIES: clinical_emar.narcotic_shift_counts
-- =============================================================================
CREATE POLICY pol_narcotic_shift_counts_tenant_read ON clinical_emar.narcotic_shift_counts
    FOR SELECT
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
    );

CREATE POLICY pol_narcotic_shift_counts_tenant_insert ON clinical_emar.narcotic_shift_counts
    FOR INSERT
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND outgoing_clinician_id = core_tenancy.current_user_id()
    );

CREATE POLICY pol_narcotic_shift_counts_tenant_update ON clinical_emar.narcotic_shift_counts
    FOR UPDATE
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
    )
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
    );

-- =============================================================================
-- RLS POLICIES: clinical_emar.narcotic_waste_events
-- =============================================================================
CREATE POLICY pol_narcotic_waste_events_tenant_read ON clinical_emar.narcotic_waste_events
    FOR SELECT
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
    );

CREATE POLICY pol_narcotic_waste_events_tenant_insert ON clinical_emar.narcotic_waste_events
    FOR INSERT
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
        AND outgoing_clinician_id = core_tenancy.current_user_id()
    );

CREATE POLICY pol_narcotic_waste_events_tenant_update ON clinical_emar.narcotic_waste_events
    FOR UPDATE
    USING (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
    )
    WITH CHECK (
        facility_id IN (
            SELECT id FROM core_org.facilities WHERE org_id = core_tenancy.current_tenant_id()
        )
    );

-- =============================================================================
-- GRANT PERMISSIONS TO SYMPHONY ROLE (SELECT, INSERT, UPDATE only - NO DELETE)
-- =============================================================================
GRANT USAGE ON SCHEMA clinical_emar TO symphony;

GRANT SELECT, INSERT, UPDATE ON clinical_emar.facility_inventory TO symphony;
GRANT SELECT, INSERT, UPDATE ON clinical_emar.cycle_fill_batches TO symphony;
GRANT SELECT, INSERT, UPDATE ON clinical_emar.cycle_fill_items TO symphony;
GRANT SELECT, INSERT, UPDATE ON clinical_emar.narcotic_shift_counts TO symphony;
GRANT SELECT, INSERT, UPDATE ON clinical_emar.narcotic_waste_events TO symphony;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA clinical_emar TO symphony;

ALTER DEFAULT PRIVILEGES IN SCHEMA clinical_emar GRANT SELECT, INSERT, UPDATE ON TABLES TO symphony;
ALTER DEFAULT PRIVILEGES IN SCHEMA clinical_emar GRANT USAGE, SELECT ON SEQUENCES TO symphony;

-- =============================================================================
-- AUDIT TRIGGERS on new tables (core_audit.fn_audit_row_change from 001)
-- =============================================================================
CREATE TRIGGER trg_audit_facility_inventory
AFTER INSERT OR UPDATE OR DELETE ON clinical_emar.facility_inventory
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

CREATE TRIGGER trg_audit_cycle_fill_batches
AFTER INSERT OR UPDATE OR DELETE ON clinical_emar.cycle_fill_batches
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

CREATE TRIGGER trg_audit_cycle_fill_items
AFTER INSERT OR UPDATE OR DELETE ON clinical_emar.cycle_fill_items
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

CREATE TRIGGER trg_audit_narcotic_shift_counts
AFTER INSERT OR UPDATE OR DELETE ON clinical_emar.narcotic_shift_counts
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

CREATE TRIGGER trg_audit_narcotic_waste_events
AFTER INSERT OR UPDATE OR DELETE ON clinical_emar.narcotic_waste_events
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

-- =============================================================================
-- AUDIT TRIGGERS on existing clinical_emar tables (pharmacy + manual edits)
-- =============================================================================
CREATE TRIGGER trg_audit_medications
AFTER INSERT OR UPDATE OR DELETE ON clinical_emar.medications
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

DROP TRIGGER IF EXISTS trg_audit_medication_orders ON clinical_emar.medication_orders;
CREATE TRIGGER trg_audit_medication_orders
AFTER INSERT OR UPDATE OR DELETE ON clinical_emar.medication_orders
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();

CREATE TRIGGER trg_audit_administrations
AFTER INSERT OR UPDATE OR DELETE ON clinical_emar.administrations
FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
