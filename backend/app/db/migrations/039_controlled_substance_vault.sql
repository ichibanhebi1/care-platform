-- 039_controlled_substance_vault.sql
-- Symphony (care-platform) — Track 1: Controlled Substances & C-II Narcotics Vault
--
-- 1. Creates core_emar.controlled_inventory_cards, core_emar.controlled_count_ledger (append-only),
--    core_emar.controlled_shift_counts, and core_emar.controlled_discrepancies.
-- 2. Enables PostgreSQL RLS + tenant isolation policies on all 4 tables.
-- 3. Attaches core_audit.fn_audit_row_change() triggers to all 4 tables per AGENTS.md §4.
-- 4. Seeds 2 realistic active C-II control cards for Willowbrook Main Campus (FAC-10001).

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Controlled Inventory Cards (core_emar.controlled_inventory_cards)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_emar.controlled_inventory_cards (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id           UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE RESTRICT,
    facility_id      UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    cart_id          UUID NOT NULL REFERENCES core_org.med_carts(id) ON DELETE RESTRICT,
    resident_id      UUID NULL REFERENCES core_census.residents(id) ON DELETE SET NULL,
    order_id         UUID NULL,
    medication_name  TEXT NOT NULL,
    strength         TEXT NULL,
    dosage_form      TEXT NULL,
    dea_schedule     TEXT NOT NULL CHECK (dea_schedule IN ('II', 'III', 'IV', 'V')),
    rx_number        TEXT NULL,
    lot_number       TEXT NULL,
    expires_on       DATE NULL,
    initial_quantity NUMERIC(10, 2) NOT NULL CHECK (initial_quantity >= 0),
    current_balance  NUMERIC(10, 2) NOT NULL CHECK (current_balance >= 0),
    unit             TEXT NOT NULL DEFAULT 'tablet',
    is_emergency_kit BOOLEAN NOT NULL DEFAULT FALSE,
    status           TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'depleted', 'discontinued', 'returned', 'destroyed')),
    received_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    received_by      UUID NOT NULL REFERENCES core_auth.users(id) ON DELETE RESTRICT,
    witnessed_by     UUID NOT NULL REFERENCES core_auth.users(id) ON DELETE RESTRICT,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_controlled_card_resident_or_ekit
        CHECK (resident_id IS NOT NULL OR is_emergency_kit = TRUE),
    CONSTRAINT chk_controlled_card_receive_sod
        CHECK (received_by <> witnessed_by)
);

CREATE INDEX IF NOT EXISTS ix_controlled_cards_fac_cart_status
    ON core_emar.controlled_inventory_cards (facility_id, cart_id, status);

CREATE INDEX IF NOT EXISTS ix_controlled_cards_org_schedule
    ON core_emar.controlled_inventory_cards (org_id, dea_schedule);

CREATE INDEX IF NOT EXISTS ix_controlled_cards_resident
    ON core_emar.controlled_inventory_cards (resident_id)
    WHERE resident_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. Controlled Shift Counts (core_emar.controlled_shift_counts)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_emar.controlled_shift_counts (
    id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id                   UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE RESTRICT,
    facility_id              UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    cart_id                  UUID NOT NULL REFERENCES core_org.med_carts(id) ON DELETE RESTRICT,
    shift_label              TEXT NOT NULL,
    outgoing_user_id         UUID NOT NULL REFERENCES core_auth.users(id) ON DELETE RESTRICT,
    incoming_witness_user_id UUID NOT NULL REFERENCES core_auth.users(id) ON DELETE RESTRICT,
    total_cards_counted      INT NOT NULL DEFAULT 0,
    discrepancy_count        INT NOT NULL DEFAULT 0,
    status                   TEXT NOT NULL CHECK (status IN ('balanced', 'discrepancy_flagged')),
    completed_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_controlled_shift_count_sod
        CHECK (outgoing_user_id <> incoming_witness_user_id)
);

CREATE INDEX IF NOT EXISTS ix_controlled_shift_counts_fac_cart_status
    ON core_emar.controlled_shift_counts (facility_id, cart_id, status);

-- ---------------------------------------------------------------------------
-- 3. Controlled Count Ledger (Append-Only Running Register)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_emar.controlled_count_ledger (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id                UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE RESTRICT,
    facility_id           UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    cart_id               UUID NOT NULL REFERENCES core_org.med_carts(id) ON DELETE RESTRICT,
    card_id               UUID NOT NULL REFERENCES core_emar.controlled_inventory_cards(id) ON DELETE RESTRICT,
    event_type            TEXT NOT NULL
        CHECK (event_type IN (
            'received',
            'administered',
            'shift_count',
            'waste_destroyed',
            'returned_pharmacy',
            'discrepancy_flagged',
            'discrepancy_resolved'
        )),
    previous_balance      NUMERIC(10, 2) NOT NULL,
    delta                 NUMERIC(10, 2) NOT NULL,
    new_balance           NUMERIC(10, 2) NOT NULL,
    primary_user_id       UUID NOT NULL REFERENCES core_auth.users(id) ON DELETE RESTRICT,
    witness_user_id       UUID NULL REFERENCES core_auth.users(id) ON DELETE RESTRICT,
    shift_count_id        UUID NULL REFERENCES core_emar.controlled_shift_counts(id) ON DELETE SET NULL,
    mar_administration_id UUID NULL,
    notes                 TEXT NULL,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_controlled_ledger_card_created
    ON core_emar.controlled_count_ledger (card_id, created_at DESC);

CREATE INDEX IF NOT EXISTS ix_controlled_ledger_fac_cart_event
    ON core_emar.controlled_count_ledger (facility_id, cart_id, event_type);

-- Append-only mutation guard for controlled_count_ledger (SOX / DEA compliance)
CREATE OR REPLACE FUNCTION core_emar.fn_prevent_controlled_ledger_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'core_emar.controlled_count_ledger is append-only; UPDATE and DELETE are prohibited';
END;
$$ LANGUAGE plpgsql;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_trigger t
        JOIN pg_class c ON c.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'core_emar' AND c.relname = 'controlled_count_ledger'
          AND t.tgname = 'trg_prevent_controlled_count_ledger_mutation'
    ) THEN
        CREATE TRIGGER trg_prevent_controlled_count_ledger_mutation
            BEFORE UPDATE OR DELETE ON core_emar.controlled_count_ledger
            FOR EACH ROW EXECUTE FUNCTION core_emar.fn_prevent_controlled_ledger_mutation();
    END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Controlled Discrepancies (core_emar.controlled_discrepancies)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_emar.controlled_discrepancies (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id          UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE RESTRICT,
    facility_id     UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    cart_id         UUID NOT NULL REFERENCES core_org.med_carts(id) ON DELETE RESTRICT,
    card_id         UUID NOT NULL REFERENCES core_emar.controlled_inventory_cards(id) ON DELETE RESTRICT,
    shift_count_id  UUID NULL REFERENCES core_emar.controlled_shift_counts(id) ON DELETE SET NULL,
    expected_qty    NUMERIC(10, 2) NOT NULL,
    counted_qty     NUMERIC(10, 2) NOT NULL,
    variance        NUMERIC(10, 2) NOT NULL,
    status          TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'under_investigation', 'resolved')),
    reported_by     UUID NOT NULL REFERENCES core_auth.users(id) ON DELETE RESTRICT,
    witness_user_id UUID NULL REFERENCES core_auth.users(id) ON DELETE RESTRICT,
    resolution_note TEXT NULL,
    resolved_by     UUID NULL REFERENCES core_auth.users(id) ON DELETE RESTRICT,
    resolved_at     TIMESTAMPTZ NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_controlled_discrepancies_fac_cart_status
    ON core_emar.controlled_discrepancies (facility_id, cart_id, status);

-- ---------------------------------------------------------------------------
-- 5. Row-Level Security (RLS) Policies (org_id tenant isolation)
-- ---------------------------------------------------------------------------
ALTER TABLE core_emar.controlled_inventory_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_emar.controlled_shift_counts ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_emar.controlled_count_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_emar.controlled_discrepancies ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
    v_tbl TEXT;
    v_pol TEXT;
BEGIN
    FOREACH v_tbl IN ARRAY ARRAY[
        'controlled_inventory_cards',
        'controlled_shift_counts',
        'controlled_count_ledger',
        'controlled_discrepancies'
    ]
    LOOP
        v_pol := 'pol_' || v_tbl || '_tenant';
        IF NOT EXISTS (
            SELECT 1 FROM pg_policies
            WHERE schemaname = 'core_emar' AND tablename = v_tbl AND policyname = v_pol
        ) THEN
            EXECUTE format(
                'CREATE POLICY %I ON core_emar.%I
                 USING (
                     org_id = core_tenancy.current_tenant_id()
                     OR core_tenancy.has_role(''super_admin'')
                     OR core_tenancy.has_role(''platform_super_admin'')
                 )
                 WITH CHECK (
                     org_id = core_tenancy.current_tenant_id()
                     OR core_tenancy.has_role(''super_admin'')
                     OR core_tenancy.has_role(''platform_super_admin'')
                 )',
                v_pol,
                v_tbl
            );
        END IF;
    END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 6. MANDATORY Audit Triggers (AGENTS.md §4)
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    v_tbl TEXT;
    v_trg TEXT;
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'core_audit' AND p.proname = 'fn_audit_row_change'
    ) THEN
        FOREACH v_tbl IN ARRAY ARRAY[
            'controlled_inventory_cards',
            'controlled_shift_counts',
            'controlled_count_ledger',
            'controlled_discrepancies'
        ]
        LOOP
            v_trg := 'trg_audit_' || v_tbl;
            IF NOT EXISTS (
                SELECT 1 FROM pg_trigger t
                JOIN pg_class c ON c.oid = t.tgrelid
                JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = 'core_emar' AND c.relname = v_tbl AND t.tgname = v_trg
            ) THEN
                EXECUTE format(
                    'CREATE TRIGGER %I
                     AFTER INSERT OR UPDATE OR DELETE ON core_emar.%I
                     FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change()',
                    v_trg,
                    v_tbl
                );
            END IF;
        END LOOP;
    END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 7. Seed 2 Realistic Active C-II Cards for Willowbrook Main Campus (FAC-10001)
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    v_fac_id UUID;
    v_org_id UUID;
    v_cart_id UUID;
    v_resident_id UUID;
    v_user_1 UUID;
    v_user_2 UUID;
    v_card_1 UUID := 'c2000000-0000-0000-0000-000000000001'::UUID;
    v_card_2 UUID := 'c2000000-0000-0000-0000-000000000002'::UUID;
BEGIN
    SELECT id, org_id INTO v_fac_id, v_org_id
    FROM core_org.facilities
    WHERE id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'::UUID OR fac_code = 'FAC-10001'
    LIMIT 1;

    IF v_fac_id IS NULL THEN
        RETURN;
    END IF;

    SELECT id INTO v_cart_id
    FROM core_org.med_carts
    WHERE facility_id = v_fac_id AND is_active = TRUE AND is_controlled_equipped = TRUE
    ORDER BY CASE WHEN code = 'CART-AL2' THEN 0 ELSE 1 END, created_at
    LIMIT 1;

    IF v_cart_id IS NULL THEN
        RETURN;
    END IF;

    SELECT id INTO v_resident_id
    FROM core_census.residents
    WHERE facility_id = v_fac_id
    ORDER BY created_at
    LIMIT 1;

    -- Pick two distinct users for receive + witness SoD
    SELECT id INTO v_user_1
    FROM core_auth.users
    WHERE is_active = TRUE
    ORDER BY CASE WHEN org_id = v_org_id THEN 0 ELSE 1 END, created_at
    LIMIT 1;

    SELECT id INTO v_user_2
    FROM core_auth.users
    WHERE is_active = TRUE AND id <> v_user_1
    ORDER BY CASE WHEN org_id = v_org_id THEN 0 ELSE 1 END, created_at
    LIMIT 1;

    IF v_user_1 IS NULL OR v_user_2 IS NULL THEN
        RETURN;
    END IF;

    -- Card 1: Resident-specific C-II Oxycodone 5 mg blister card (or E-Kit fallback if no resident)
    INSERT INTO core_emar.controlled_inventory_cards (
        id, org_id, facility_id, cart_id, resident_id,
        medication_name, strength, dosage_form, dea_schedule,
        rx_number, lot_number, expires_on,
        initial_quantity, current_balance, unit, is_emergency_kit,
        status, received_by, witnessed_by
    )
    VALUES (
        v_card_1, v_org_id, v_fac_id, v_cart_id, v_resident_id,
        'Oxycodone HCl', '5 mg', 'Tablet (Blister Pack)', 'II',
        'RX-C2-884102', 'LOT-26C2A', (CURRENT_DATE + INTERVAL '270 days')::DATE,
        30.00, 24.00, 'tablet', (v_resident_id IS NULL),
        'active', v_user_1, v_user_2
    )
    ON CONFLICT (id) DO NOTHING;

    IF NOT EXISTS (
        SELECT 1 FROM core_emar.controlled_count_ledger WHERE card_id = v_card_1
    ) THEN
        INSERT INTO core_emar.controlled_count_ledger (
            org_id, facility_id, cart_id, card_id, event_type,
            previous_balance, delta, new_balance,
            primary_user_id, witness_user_id, notes
        )
        VALUES (
            v_org_id, v_fac_id, v_cart_id, v_card_1, 'received',
            0.00, 24.00, 24.00,
            v_user_1, v_user_2, 'Initial C-II blister card intake verified at Willowbrook Main Campus'
        );
    END IF;

    -- Card 2: Facility Emergency Kit (E-Kit) C-II Morphine Sulfate oral solution
    INSERT INTO core_emar.controlled_inventory_cards (
        id, org_id, facility_id, cart_id, resident_id,
        medication_name, strength, dosage_form, dea_schedule,
        rx_number, lot_number, expires_on,
        initial_quantity, current_balance, unit, is_emergency_kit,
        status, received_by, witnessed_by
    )
    VALUES (
        v_card_2, v_org_id, v_fac_id, v_cart_id, NULL,
        'Morphine Sulfate (Roxanol) E-Kit', '20 mg/mL', 'Oral Solution', 'II',
        'RX-EKIT-99104', 'LOT-26M09', (CURRENT_DATE + INTERVAL '180 days')::DATE,
        30.00, 30.00, 'mL', TRUE,
        'active', v_user_1, v_user_2
    )
    ON CONFLICT (id) DO NOTHING;

    IF NOT EXISTS (
        SELECT 1 FROM core_emar.controlled_count_ledger WHERE card_id = v_card_2
    ) THEN
        INSERT INTO core_emar.controlled_count_ledger (
            org_id, facility_id, cart_id, card_id, event_type,
            previous_balance, delta, new_balance,
            primary_user_id, witness_user_id, notes
        )
        VALUES (
            v_org_id, v_fac_id, v_cart_id, v_card_2, 'received',
            0.00, 30.00, 30.00,
            v_user_1, v_user_2, 'Sealed E-Kit C-II stock received with dual-nurse verification'
        );
    END IF;
END $$;

COMMIT;
