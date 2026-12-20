-- 038_nursing_stations_and_med_carts.sql
-- Symphony (care-platform) — Priority 3: Nursing Stations & Med Carts + Audit Trigger Hygiene
--
-- 1. Creates core_org.nursing_stations and core_org.med_carts (all timestamps TIMESTAMPTZ).
-- 2. Adds nullable med_cart_id to core_census.residents and core_emar.med_administrations.
-- 3. Seeds realistic default stations & carts for active clinical facilities (including Willowbrook FAC-10001)
--    and assigns existing unassigned clinical residents to matching carts.
-- 4. Attaches core_audit.fn_audit_row_change() to core_org.nursing_stations, core_org.med_carts,
--    and pre-existing core_ai.regulatory_updates per AGENTS.md §4.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Nursing Stations (core_org.nursing_stations)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_org.nursing_stations (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id          UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE RESTRICT,
    facility_id     UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    name            TEXT NOT NULL,
    code            VARCHAR(32) NOT NULL,
    floor_label     TEXT NULL,
    wing_label      TEXT NULL,
    care_level      VARCHAR(16) NOT NULL DEFAULT 'GENERAL'
        CHECK (care_level IN ('IL', 'AL', 'MC', 'SNF', 'GENERAL')),
    location_notes  TEXT NULL,
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (facility_id, code)
);

CREATE INDEX IF NOT EXISTS ix_nursing_stations_facility_active
    ON core_org.nursing_stations (facility_id, is_active);

CREATE INDEX IF NOT EXISTS ix_nursing_stations_org
    ON core_org.nursing_stations (org_id);

-- ---------------------------------------------------------------------------
-- 2. Med Carts (core_org.med_carts)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS core_org.med_carts (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id                  UUID NOT NULL REFERENCES core_org.organizations(id) ON DELETE RESTRICT,
    facility_id             UUID NOT NULL REFERENCES core_org.facilities(id) ON DELETE CASCADE,
    station_id              UUID NULL REFERENCES core_org.nursing_stations(id) ON DELETE SET NULL,
    name                    TEXT NOT NULL,
    code                    VARCHAR(32) NOT NULL,
    cart_type               VARCHAR(24) NOT NULL DEFAULT 'standard'
        CHECK (cart_type IN ('standard', 'narcotics_box', 'emergency_kit', 'mobile_rover')),
    lock_serial             TEXT NULL,
    is_controlled_equipped  BOOLEAN NOT NULL DEFAULT TRUE,
    assigned_nurse_user_id  UUID NULL REFERENCES core_auth.users(id) ON DELETE SET NULL,
    assigned_shift_at       TIMESTAMPTZ NULL,
    is_active               BOOLEAN NOT NULL DEFAULT TRUE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (facility_id, code)
);

CREATE INDEX IF NOT EXISTS ix_med_carts_facility_active
    ON core_org.med_carts (facility_id, is_active);

CREATE INDEX IF NOT EXISTS ix_med_carts_station
    ON core_org.med_carts (station_id);

CREATE INDEX IF NOT EXISTS ix_med_carts_org
    ON core_org.med_carts (org_id);

CREATE INDEX IF NOT EXISTS ix_med_carts_assigned_nurse
    ON core_org.med_carts (assigned_nurse_user_id)
    WHERE assigned_nurse_user_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 3. Resident & Med Administration Cart Links
-- ---------------------------------------------------------------------------
ALTER TABLE core_census.residents
    ADD COLUMN IF NOT EXISTS med_cart_id UUID NULL REFERENCES core_org.med_carts(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS ix_census_residents_med_cart
    ON core_census.residents (facility_id, med_cart_id)
    WHERE med_cart_id IS NOT NULL;

ALTER TABLE core_emar.med_administrations
    ADD COLUMN IF NOT EXISTS med_cart_id UUID NULL REFERENCES core_org.med_carts(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS ix_emar_med_administrations_med_cart
    ON core_emar.med_administrations (facility_id, med_cart_id)
    WHERE med_cart_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 4. Seed Default Nursing Stations & Med Carts for Active Clinical Facilities
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    v_fac RECORD;
    v_st_il UUID;
    v_st_al UUID;
    v_st_mc UUID;
    v_st_snf UUID;
    v_cart_il UUID;
    v_cart_al UUID;
    v_cart_mc UUID;
    v_cart_snf UUID;
BEGIN
    FOR v_fac IN
        SELECT f.id, f.org_id, f.name, f.fac_code
        FROM core_org.facilities f
        JOIN core_org.organizations o ON o.id = f.org_id
        WHERE f.is_active = TRUE
          AND f.clinical_enabled = TRUE
          AND o.org_type <> 'platform'
    LOOP
        IF v_fac.id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'::UUID OR v_fac.fac_code = 'FAC-10001' THEN
            -- Willowbrook Main Campus: 4 care-level stations + 4 med carts
            INSERT INTO core_org.nursing_stations (org_id, facility_id, name, code, floor_label, wing_label, care_level, location_notes)
            VALUES (v_fac.org_id, v_fac.id, 'Station 1 — Birch IL', 'ST-IL1', 'Floor 1', 'Birch Wing', 'IL', 'Independent Living wellness desk')
            ON CONFLICT (facility_id, code) DO NOTHING;

            INSERT INTO core_org.nursing_stations (org_id, facility_id, name, code, floor_label, wing_label, care_level, location_notes)
            VALUES (v_fac.org_id, v_fac.id, 'Station 2 — Maple AL', 'ST-AL2', 'Floor 2', 'Maple Wing', 'AL', 'Assisted Living central med room')
            ON CONFLICT (facility_id, code) DO NOTHING;

            INSERT INTO core_org.nursing_stations (org_id, facility_id, name, code, floor_label, wing_label, care_level, location_notes)
            VALUES (v_fac.org_id, v_fac.id, 'Station 3 — Cedar MC', 'ST-MC3', 'Floor 3', 'Cedar Wing', 'MC', 'Memory Care secured nursing station')
            ON CONFLICT (facility_id, code) DO NOTHING;

            INSERT INTO core_org.nursing_stations (org_id, facility_id, name, code, floor_label, wing_label, care_level, location_notes)
            VALUES (v_fac.org_id, v_fac.id, 'Station 4 — Oak SNF', 'ST-SNF4', 'Floor 4', 'Oak Wing', 'SNF', 'Skilled Nursing rehab & IV station')
            ON CONFLICT (facility_id, code) DO NOTHING;

            SELECT id INTO v_st_il FROM core_org.nursing_stations WHERE facility_id = v_fac.id AND code = 'ST-IL1';
            SELECT id INTO v_st_al FROM core_org.nursing_stations WHERE facility_id = v_fac.id AND code = 'ST-AL2';
            SELECT id INTO v_st_mc FROM core_org.nursing_stations WHERE facility_id = v_fac.id AND code = 'ST-MC3';
            SELECT id INTO v_st_snf FROM core_org.nursing_stations WHERE facility_id = v_fac.id AND code = 'ST-SNF4';

            INSERT INTO core_org.med_carts (org_id, facility_id, station_id, name, code, cart_type, lock_serial, is_controlled_equipped)
            VALUES (v_fac.org_id, v_fac.id, v_st_il, 'Cart 1 — Birch IL', 'CART-IL1', 'mobile_rover', 'LK-WB-101', FALSE)
            ON CONFLICT (facility_id, code) DO NOTHING;

            INSERT INTO core_org.med_carts (org_id, facility_id, station_id, name, code, cart_type, lock_serial, is_controlled_equipped)
            VALUES (v_fac.org_id, v_fac.id, v_st_al, 'Cart A — Maple AL', 'CART-AL2', 'standard', 'LK-WB-201', TRUE)
            ON CONFLICT (facility_id, code) DO NOTHING;

            INSERT INTO core_org.med_carts (org_id, facility_id, station_id, name, code, cart_type, lock_serial, is_controlled_equipped)
            VALUES (v_fac.org_id, v_fac.id, v_st_mc, 'Cart B — Cedar MC', 'CART-MC3', 'standard', 'LK-WB-301', TRUE)
            ON CONFLICT (facility_id, code) DO NOTHING;

            INSERT INTO core_org.med_carts (org_id, facility_id, station_id, name, code, cart_type, lock_serial, is_controlled_equipped)
            VALUES (v_fac.org_id, v_fac.id, v_st_snf, 'Cart C — Oak SNF', 'CART-SNF4', 'narcotics_box', 'LK-WB-401', TRUE)
            ON CONFLICT (facility_id, code) DO NOTHING;

            SELECT id INTO v_cart_il FROM core_org.med_carts WHERE facility_id = v_fac.id AND code = 'CART-IL1';
            SELECT id INTO v_cart_al FROM core_org.med_carts WHERE facility_id = v_fac.id AND code = 'CART-AL2';
            SELECT id INTO v_cart_mc FROM core_org.med_carts WHERE facility_id = v_fac.id AND code = 'CART-MC3';
            SELECT id INTO v_cart_snf FROM core_org.med_carts WHERE facility_id = v_fac.id AND code = 'CART-SNF4';

            -- Assign unassigned Willowbrook residents to matching care-level carts
            UPDATE core_census.residents r
            SET med_cart_id = CASE UPPER(COALESCE(r.care_level_tier, ''))
                WHEN 'IL' THEN v_cart_il
                WHEN 'MC' THEN v_cart_mc
                WHEN 'SNF' THEN v_cart_snf
                ELSE v_cart_al
            END
            WHERE r.facility_id = v_fac.id
              AND r.med_cart_id IS NULL;
        ELSE
            -- Any other active clinical facility gets a default Station 1 + Cart A if none exist
            IF NOT EXISTS (SELECT 1 FROM core_org.nursing_stations WHERE facility_id = v_fac.id) THEN
                INSERT INTO core_org.nursing_stations (org_id, facility_id, name, code, floor_label, wing_label, care_level)
                VALUES (v_fac.org_id, v_fac.id, 'Main Nursing Station', 'ST-MAIN', 'Floor 1', 'Main Wing', 'GENERAL')
                ON CONFLICT (facility_id, code) DO NOTHING;

                SELECT id INTO v_st_al FROM core_org.nursing_stations WHERE facility_id = v_fac.id AND code = 'ST-MAIN';

                INSERT INTO core_org.med_carts (org_id, facility_id, station_id, name, code, cart_type, is_controlled_equipped)
                VALUES (v_fac.org_id, v_fac.id, v_st_al, 'Cart A — Main', 'CART-A', 'standard', TRUE)
                ON CONFLICT (facility_id, code) DO NOTHING;

                SELECT id INTO v_cart_al FROM core_org.med_carts WHERE facility_id = v_fac.id AND code = 'CART-A';

                UPDATE core_census.residents
                SET med_cart_id = v_cart_al
                WHERE facility_id = v_fac.id
                  AND med_cart_id IS NULL;
            END IF;
        END IF;
    END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 5. MANDATORY Audit Triggers (AGENTS.md §4)
--    Covers core_org.nursing_stations, core_org.med_carts, and core_ai.regulatory_updates
-- ---------------------------------------------------------------------------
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
            WHERE n.nspname = 'core_org' AND c.relname = 'nursing_stations'
              AND t.tgname = 'trg_audit_nursing_stations'
        ) THEN
            CREATE TRIGGER trg_audit_nursing_stations
                AFTER INSERT OR UPDATE OR DELETE ON core_org.nursing_stations
                FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
        END IF;

        IF NOT EXISTS (
            SELECT 1 FROM pg_trigger t
            JOIN pg_class c ON c.oid = t.tgrelid
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'core_org' AND c.relname = 'med_carts'
              AND t.tgname = 'trg_audit_med_carts'
        ) THEN
            CREATE TRIGGER trg_audit_med_carts
                AFTER INSERT OR UPDATE OR DELETE ON core_org.med_carts
                FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
        END IF;

        IF EXISTS (
            SELECT 1 FROM information_schema.tables
            WHERE table_schema = 'core_ai' AND table_name = 'regulatory_updates'
        ) AND NOT EXISTS (
            SELECT 1 FROM pg_trigger t
            JOIN pg_class c ON c.oid = t.tgrelid
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'core_ai' AND c.relname = 'regulatory_updates'
              AND t.tgname = 'trg_audit_regulatory_updates'
        ) THEN
            CREATE TRIGGER trg_audit_regulatory_updates
                AFTER INSERT OR UPDATE OR DELETE ON core_ai.regulatory_updates
                FOR EACH ROW EXECUTE FUNCTION core_audit.fn_audit_row_change();
        END IF;
    END IF;
END $$;

COMMIT;
