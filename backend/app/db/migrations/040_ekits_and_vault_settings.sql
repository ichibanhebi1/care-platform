-- 040_ekits_and_vault_settings.sql
-- Symphony (care-platform) — C-II Narcotics Vault Pass 2:
--   1. Per-facility optional toggles on core_org.facilities:
--      enable_controlled_inventory_count (default TRUE), enable_ekits (default FALSE)
--   2. Named Floor/Station E-Kits table (core_emar.facility_ekits) with seal tracking,
--      PostgreSQL RLS, indexes, and core_audit.fn_audit_row_change() trigger.
--   3. Link core_emar.controlled_inventory_cards to named E-Kits (ekit_id) with nullable cart_id
--      and strict cart/ekit + resident/ekit CHECK constraints.
--   4. Idempotent Willowbrook Main Campus (FAC-10001) seed for "Main Med Room C-II E-Kit".

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Per-Facility Optional Vault & E-Kit Toggles
-- ---------------------------------------------------------------------------
ALTER TABLE core_org.facilities
    ADD COLUMN IF NOT EXISTS enable_controlled_inventory_count BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE core_org.facilities
    ADD COLUMN IF NOT EXISTS enable_ekits BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE core_org.facilities
SET enable_controlled_inventory_count = TRUE,
    enable_ekits = TRUE,
    updated_at = NOW()
WHERE id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'::UUID
   OR fac_code = 'FAC-10001';

-- ---------------------------------------------------------------------------
-- 2. Named Facility E-Kits (core_emar.facility_ekits)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_emar.facility_ekits (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id               UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE RESTRICT,
    facility_id          UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    station_id           UUID NULL REFERENCES core_org.nursing_stations(id) ON DELETE SET NULL,
    cart_id              UUID NULL REFERENCES core_org.med_carts(id) ON DELETE SET NULL,
    name                 TEXT NOT NULL,
    kit_type             TEXT NOT NULL DEFAULT 'controlled'
        CHECK (kit_type IN ('controlled', 'non_controlled', 'mixed')),
    pharmacy_name        TEXT NULL,
    current_seal_number  TEXT NULL,
    last_seal_changed_at TIMESTAMPTZ NULL,
    last_seal_changed_by UUID NULL REFERENCES core_auth.users(id) ON DELETE SET NULL,
    is_active            BOOLEAN NOT NULL DEFAULT TRUE,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_facility_ekits_fac_station_active
    ON core_emar.facility_ekits (facility_id, station_id, is_active);

CREATE INDEX IF NOT EXISTS ix_facility_ekits_org
    ON core_emar.facility_ekits (org_id);

-- RLS policy
ALTER TABLE core_emar.facility_ekits ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'core_emar'
          AND tablename = 'facility_ekits'
          AND policyname = 'pol_facility_ekits_tenant'
    ) THEN
        CREATE POLICY pol_facility_ekits_tenant ON core_emar.facility_ekits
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
          AND c.relname = 'facility_ekits'
          AND t.tgname = 'trg_audit_facility_ekits'
    ) THEN
        CREATE TRIGGER trg_audit_facility_ekits
            AFTER INSERT OR UPDATE OR DELETE ON core_emar.facility_ekits
            FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
    END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 3. Link Controlled Inventory Cards to Named E-Kits
-- ---------------------------------------------------------------------------
ALTER TABLE core_emar.controlled_inventory_cards
    ADD COLUMN IF NOT EXISTS ekit_id UUID NULL REFERENCES core_emar.facility_ekits(id) ON DELETE SET NULL;

ALTER TABLE core_emar.controlled_inventory_cards
    ALTER COLUMN cart_id DROP NOT NULL;

CREATE INDEX IF NOT EXISTS ix_controlled_cards_ekit
    ON core_emar.controlled_inventory_cards (ekit_id)
    WHERE ekit_id IS NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_controlled_card_cart_or_ekit'
          AND conrelid = 'core_emar.controlled_inventory_cards'::regclass
    ) THEN
        ALTER TABLE core_emar.controlled_inventory_cards
            ADD CONSTRAINT chk_controlled_card_cart_or_ekit
            CHECK (cart_id IS NOT NULL OR ekit_id IS NOT NULL);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_controlled_card_ekit_no_resident'
          AND conrelid = 'core_emar.controlled_inventory_cards'::regclass
    ) THEN
        ALTER TABLE core_emar.controlled_inventory_cards
            ADD CONSTRAINT chk_controlled_card_ekit_no_resident
            CHECK (NOT (ekit_id IS NOT NULL AND resident_id IS NOT NULL));
    END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Seed Named E-Kit for Willowbrook Main Campus (FAC-10001) & Link Morphine Card
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    v_fac_id UUID;
    v_org_id UUID;
    v_cart_id UUID;
    v_user_id UUID;
    v_ekit_id UUID := 'e1000000-0000-0000-0000-000000000001'::UUID;
    v_morphine_card_id UUID := 'c2000000-0000-0000-0000-000000000002'::UUID;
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

    SELECT id INTO v_user_id
    FROM core_auth.users
    WHERE is_active = TRUE
    ORDER BY CASE WHEN org_id = v_org_id THEN 0 ELSE 1 END, created_at
    LIMIT 1;

    INSERT INTO core_emar.facility_ekits (
        id, org_id, facility_id, station_id, cart_id,
        name, kit_type, pharmacy_name,
        current_seal_number, last_seal_changed_at, last_seal_changed_by,
        is_active
    )
    VALUES (
        v_ekit_id, v_org_id, v_fac_id, NULL, v_cart_id,
        'Main Med Room C-II E-Kit', 'controlled', 'Willowbrook Partner LTC Pharmacy',
        'SEAL-482910', NOW(), v_user_id,
        TRUE
    )
    ON CONFLICT (id) DO NOTHING;

    UPDATE core_emar.controlled_inventory_cards
    SET ekit_id = v_ekit_id,
        is_emergency_kit = TRUE,
        resident_id = NULL,
        updated_at = NOW()
    WHERE id = v_morphine_card_id
      AND ekit_id IS NULL;
END $$;

COMMIT;
