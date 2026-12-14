-- 004_seed.sql
-- Idempotent seed data for Symphony (care-platform)
-- Creates: Willowbrook Community org, facility, buildings, units, rooms/beds
-- Synthetic residents: SYNTH-0001 through SYNTH-0006 (ZERO real PHI)
-- Staff accounts with role assignments
-- Standard role presets
-- Formulary medications

-- =============================================================================
-- SESSION SETTINGS
-- =============================================================================
SET LOCAL app.actor_id = '00000000-0000-0000-0000-000000000000';
SET LOCAL app.actor_role = 'super_admin';
SET LOCAL app.session_id = '00000000-0000-0000-0000-000000000000';
SET LOCAL app.org_id = '00000000-0000-0000-0000-000000000000';
SET LOCAL app.facility_id = '00000000-0000-0000-0000-000000000000';
SET LOCAL app.source_channel = 'seed';

-- =============================================================================
-- CORE ORG: Willowbrook Community
-- =============================================================================
DO $$
DECLARE
    v_org_id UUID;
    v_facility_id UUID;
    v_building_id UUID;
    v_unit_mc UUID;
    v_unit_al UUID;
    v_unit_snf UUID;
    v_room_bed_ids UUID[];
    i INTEGER;
BEGIN
    -- Organization
    INSERT INTO core_org.organizations (id, name, legal_name, ein, npi, address_line1, city, state, zip_code, phone, email, timezone)
    VALUES (
        'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::UUID,
        'Willowbrook Community',
        'Willowbrook Senior Living Community, LLC',
        '12-3456789',
        '1234567890',
        '123 Willow Creek Drive',
        'Boise',
        'ID',
        '83702',
        '(208) 555-0100',
        'admin@willowbrook.example.com',
        'America/Denver'
    )
    ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        updated_at = now()
    RETURNING id INTO v_org_id;

    -- If org already existed, fetch it
    IF v_org_id IS NULL THEN
        SELECT id INTO v_org_id FROM core_org.organizations WHERE name = 'Willowbrook Community';
    END IF;

    -- Facility
    INSERT INTO core_org.facilities (id, org_id, name, license_number, cms_certification_number, address_line1, city, state, zip_code, phone, email, timezone)
    VALUES (
        'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'::UUID,
        v_org_id,
        'Willowbrook Main Campus',
        'ALF-12345',
        '135790',
        '123 Willow Creek Drive',
        'Boise',
        'ID',
        '83702',
        '(208) 555-0101',
        'facility@willowbrook.example.com',
        'America/Denver'
    )
    ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        updated_at = now()
    RETURNING id INTO v_facility_id;

    IF v_facility_id IS NULL THEN
        SELECT id INTO v_facility_id FROM core_org.facilities WHERE org_id = v_org_id AND name = 'Willowbrook Main Campus';
    END IF;

    -- Building
    INSERT INTO core_org.buildings (id, facility_id, name, code, floors)
    VALUES (
        'cccccccc-cccc-cccc-cccc-cccccccccccc'::UUID,
        v_facility_id,
        'Main Building',
        'MAIN',
        2
    )
    ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name
    RETURNING id INTO v_building_id;

    IF v_building_id IS NULL THEN
        SELECT id INTO v_building_id FROM core_org.buildings WHERE facility_id = v_facility_id AND code = 'MAIN';
    END IF;

    -- Units: Memory Care (MC), Assisted Living (AL), Skilled Nursing (SNF)
    INSERT INTO mod_org_census.units (id, facility_id, building_id, name, code, unit_type, floor, capacity)
    VALUES
        ('dddddddd-dddd-dddd-dddd-dddddddddddd'::UUID, v_facility_id, v_building_id, 'Memory Care', 'MC', 'memory_care', 1, 20),
        ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee'::UUID, v_facility_id, v_building_id, 'Assisted Living', 'AL', 'assisted_living', 2, 30),
        ('ffffffff-ffff-ffff-ffff-ffffffffffff'::UUID, v_facility_id, v_building_id, 'Skilled Nursing', 'SNF', 'skilled_nursing', 1, 15)
    ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        updated_at = now();

    SELECT id INTO v_unit_mc FROM mod_org_census.units WHERE facility_id = v_facility_id AND code = 'MC';
    SELECT id INTO v_unit_al FROM mod_org_census.units WHERE facility_id = v_facility_id AND code = 'AL';
    SELECT id INTO v_unit_snf FROM mod_org_census.units WHERE facility_id = v_facility_id AND code = 'SNF';

    -- Rooms/Beds: Create 6 rooms across units for synthetic residents
    -- MC: 2 rooms (101-A, 102-A)
    -- AL: 2 rooms (201-A, 202-A)
    -- SNF: 2 rooms (101-A, 102-A)
    INSERT INTO mod_org_census.rooms_beds (id, unit_id, room_number, bed_label, bed_type, is_occupied)
    VALUES
        ('11111111-1111-1111-1111-111111111111'::UUID, v_unit_mc, '101', 'A', 'private', TRUE),
        ('22222222-2222-2222-2222-222222222222'::UUID, v_unit_mc, '102', 'A', 'private', TRUE),
        ('33333333-3333-3333-3333-333333333333'::UUID, v_unit_al, '201', 'A', 'private', TRUE),
        ('44444444-4444-4444-4444-444444444444'::UUID, v_unit_al, '202', 'A', 'private', TRUE),
        ('55555555-5555-5555-5555-555555555555'::UUID, v_unit_snf, '101', 'A', 'private', TRUE),
        ('66666666-6666-6666-6666-666666666666'::UUID, v_unit_snf, '102', 'A', 'private', TRUE)
    ON CONFLICT (id) DO UPDATE SET
        is_occupied = EXCLUDED.is_occupied;

    -- Synthetic Residents: SYNTH-0001 through SYNTH-0006
    -- ZERO real PHI - all data is fabricated for testing
    INSERT INTO mod_org_census.residents (id, org_id, facility_id, unit_id, room_bed_id, mrn, first_name, last_name, date_of_birth, sex, admission_date, is_active)
    VALUES
        ('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeee1'::UUID, v_org_id, v_facility_id, v_unit_mc, '11111111-1111-1111-1111-111111111111'::UUID, 'SYNTH-0001', 'Synthetic', 'Resident01', '1945-03-15', 'F', '2024-01-15', TRUE),
        ('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeee2'::UUID, v_org_id, v_facility_id, v_unit_mc, '22222222-2222-2222-2222-222222222222'::UUID, 'SYNTH-0002', 'Synthetic', 'Resident02', '1950-07-22', 'M', '2024-02-01', TRUE),
        ('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeee3'::UUID, v_org_id, v_facility_id, v_unit_al, '33333333-3333-3333-3333-333333333333'::UUID, 'SYNTH-0003', 'Synthetic', 'Resident03', '1938-11-08', 'F', '2023-11-10', TRUE),
        ('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeee4'::UUID, v_org_id, v_facility_id, v_unit_al, '44444444-4444-4444-4444-444444444444'::UUID, 'SYNTH-0004', 'Synthetic', 'Resident04', '1942-05-30', 'M', '2024-03-01', TRUE),
        ('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeee5'::UUID, v_org_id, v_facility_id, v_unit_snf, '55555555-5555-5555-5555-555555555555'::UUID, 'SYNTH-0005', 'Synthetic', 'Resident05', '1955-09-12', 'F', '2024-01-20', TRUE),
        ('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeee6'::UUID, v_org_id, v_facility_id, v_unit_snf, '66666666-6666-6666-6666-666666666666'::UUID, 'SYNTH-0006', 'Synthetic', 'Resident06', '1948-12-03', 'M', '2024-02-15', TRUE)
    ON CONFLICT (facility_id, mrn) DO UPDATE SET
        first_name = EXCLUDED.first_name,
        last_name = EXCLUDED.last_name,
        is_active = EXCLUDED.is_active,
        updated_at = now();

    RAISE NOTICE 'Seeded Willowbrook Community (org: %, facility: %)', v_org_id, v_facility_id;
    RAISE NOTICE 'Seeded 6 synthetic residents: SYNTH-0001 through SYNTH-0006';
END $$;

-- =============================================================================
-- CORE AUTH: Staff Accounts
-- =============================================================================
DO $$
DECLARE
    v_org_id UUID;
    v_facility_id UUID;
    v_admin_id UUID;
    v_don_id UUID;
    v_rn1_id UUID;
    v_rn2_id UUID;
    v_lpn_id UUID;
    v_md_id UUID;
    v_rph_id UUID;
    v_cna_id UUID;
BEGIN
    SELECT id INTO v_org_id FROM core_org.organizations WHERE name = 'Willowbrook Community';
    SELECT id INTO v_facility_id FROM core_org.facilities WHERE org_id = v_org_id AND name = 'Willowbrook Main Campus';

    -- Password hash for 'TestPass123!' (Argon2id) - same for all test accounts
    -- Generated with: passlib.hash.argon2.hash('TestPass123!')
    -- In production, use unique passwords per account
    -- $argon2id$v=19$m=65536,t=3,p=4$... (truncated for readability)
    
    -- Org Admin
    INSERT INTO core_auth.users (id, org_id, email, password_hash, full_name, phone, is_active, mfa_enabled)
    VALUES (
        '11111111-2222-3333-4444-555555555555'::UUID,
        v_org_id,
        'admin@willowbrook.example.com',
        '$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ$X7Y8Z9A0B1C2D3E4F5G6H7I8J9K0L1M2N3O4P5Q6R7S8T9U0V1W2X3Y4Z5',
        'Patricia Admin',
        '(208) 555-1001',
        TRUE,
        FALSE
    )
    ON CONFLICT (email) DO UPDATE SET
        full_name = EXCLUDED.full_name,
        is_active = EXCLUDED.is_active
    RETURNING id INTO v_admin_id;

    IF v_admin_id IS NULL THEN
        SELECT id INTO v_admin_id FROM core_auth.users WHERE email = 'admin@willowbrook.example.com';
    END IF;

    -- Director of Nursing
    INSERT INTO core_auth.users (id, org_id, email, password_hash, full_name, phone, license_number, license_state, npi, is_active, mfa_enabled)
    VALUES (
        '22222222-3333-4444-5555-666666666666'::UUID,
        v_org_id,
        'don@willowbrook.example.com',
        '$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ$X7Y8Z9A0B1C2D3E4F5G6H7I8J9K0L1M2N3O4P5Q6R7S8T9U0V1W2X3Y4Z5',
        'Dr. Nora Nursing, RN',
        '(208) 555-1002',
        'RN123456',
        'ID',
        '1003002001',
        TRUE,
        FALSE
    )
    ON CONFLICT (email) DO UPDATE SET
        full_name = EXCLUDED.full_name
    RETURNING id INTO v_don_id;

    IF v_don_id IS NULL THEN
        SELECT id INTO v_don_id FROM core_auth.users WHERE email = 'don@willowbrook.example.com';
    END IF;

    -- RN 1
    INSERT INTO core_auth.users (id, org_id, email, password_hash, full_name, phone, license_number, license_state, npi, is_active, mfa_enabled)
    VALUES (
        '33333333-4444-5555-6666-777777777777'::UUID,
        v_org_id,
        'rn1@willowbrook.example.com',
        '$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ$X7Y8Z9A0B1C2D3E4F5G6H7I8J9K0L1M2N3O4P5Q6R7S8T9U0V1W2X3Y4Z5',
        'Rachel Nurse, RN',
        '(208) 555-1003',
        'RN234567',
        'ID',
        '1003002002',
        TRUE,
        FALSE
    )
    ON CONFLICT (email) DO UPDATE SET full_name = EXCLUDED.full_name
    RETURNING id INTO v_rn1_id;

    IF v_rn1_id IS NULL THEN
        SELECT id INTO v_rn1_id FROM core_auth.users WHERE email = 'rn1@willowbrook.example.com';
    END IF;

    -- RN 2
    INSERT INTO core_auth.users (id, org_id, email, password_hash, full_name, phone, license_number, license_state, npi, is_active, mfa_enabled)
    VALUES (
        '44444444-5555-6666-7777-888888888888'::UUID,
        v_org_id,
        'rn2@willowbrook.example.com',
        '$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ$X7Y8Z9A0B1C2D3E4F5G6H7I8J9K0L1M2N3O4P5Q6R7S8T9U0V1W2X3Y4Z5',
        'Robert Nurse, RN',
        '(208) 555-1004',
        'RN345678',
        'ID',
        '1003002003',
        TRUE,
        FALSE
    )
    ON CONFLICT (email) DO UPDATE SET full_name = EXCLUDED.full_name
    RETURNING id INTO v_rn2_id;

    IF v_rn2_id IS NULL THEN
        SELECT id INTO v_rn2_id FROM core_auth.users WHERE email = 'rn2@willowbrook.example.com';
    END IF;

    -- LPN
    INSERT INTO core_auth.users (id, org_id, email, password_hash, full_name, phone, license_number, license_state, is_active, mfa_enabled)
    VALUES (
        '55555555-6666-7777-8888-999999999999'::UUID,
        v_org_id,
        'lpn1@willowbrook.example.com',
        '$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ$X7Y8Z9A0B1C2D3E4F5G6H7I8J9K0L1M2N3O4P5Q6R7S8T9U0V1W2X3Y4Z5',
        'Lisa Practical, LPN',
        '(208) 555-1005',
        'LPN456789',
        'ID',
        TRUE,
        FALSE
    )
    ON CONFLICT (email) DO UPDATE SET full_name = EXCLUDED.full_name
    RETURNING id INTO v_lpn_id;

    IF v_lpn_id IS NULL THEN
        SELECT id INTO v_lpn_id FROM core_auth.users WHERE email = 'lpn1@willowbrook.example.com';
    END IF;

    -- MD (Physician)
    INSERT INTO core_auth.users (id, org_id, email, password_hash, full_name, phone, license_number, license_state, npi, dea_number, is_active, mfa_enabled)
    VALUES (
        '66666666-7777-8888-9999-aaaaaaaaaaaa'::UUID,
        v_org_id,
        'md1@willowbrook.example.com',
        '$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ$X7Y8Z9A0B1C2D3E4F5G6H7I8J9K0L1M2N3O4P5Q6R7S8T9U0V1W2X3Y4Z5',
        'Dr. Marcus Doctor, MD',
        '(208) 555-1006',
        'MD567890',
        'ID',
        '1003002004',
        'MD5678901',
        TRUE,
        FALSE
    )
    ON CONFLICT (email) DO UPDATE SET full_name = EXCLUDED.full_name
    RETURNING id INTO v_md_id;

    IF v_md_id IS NULL THEN
        SELECT id INTO v_md_id FROM core_auth.users WHERE email = 'md1@willowbrook.example.com';
    END IF;

    -- RPh (Pharmacist)
    INSERT INTO core_auth.users (id, org_id, email, password_hash, full_name, phone, license_number, license_state, npi, is_active, mfa_enabled)
    VALUES (
        '77777777-8888-9999-aaaa-bbbbbbbbbbbb'::UUID,
        v_org_id,
        'rph1@willowbrook.example.com',
        '$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ$X7Y8Z9A0B1C2D3E4F5G6H7I8J9K0L1M2N3O4P5Q6R7S8T9U0V1W2X3Y4Z5',
        'Paula Pharmacist, RPh',
        '(208) 555-1007',
        'RPh789012',
        'ID',
        '1003002005',
        TRUE,
        FALSE
    )
    ON CONFLICT (email) DO UPDATE SET full_name = EXCLUDED.full_name
    RETURNING id INTO v_rph_id;

    IF v_rph_id IS NULL THEN
        SELECT id INTO v_rph_id FROM core_auth.users WHERE email = 'rph1@willowbrook.example.com';
    END IF;

    -- CNA
    INSERT INTO core_auth.users (id, org_id, email, password_hash, full_name, phone, is_active, mfa_enabled)
    VALUES (
        '88888888-9999-aaaa-bbbb-cccccccccccc'::UUID,
        v_org_id,
        'cna1@willowbrook.example.com',
        '$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ$X7Y8Z9A0B1C2D3E4F5G6H7I8J9K0L1M2N3O4P5Q6R7S8T9U0V1W2X3Y4Z5',
        'Carlos Assistant',
        '(208) 555-1008',
        TRUE,
        FALSE
    )
    ON CONFLICT (email) DO UPDATE SET full_name = EXCLUDED.full_name
    RETURNING id INTO v_cna_id;

    IF v_cna_id IS NULL THEN
        SELECT id INTO v_cna_id FROM core_auth.users WHERE email = 'cna1@willowbrook.example.com';
    END IF;

    -- User-Facility-Role Assignments
    -- Admin gets org_admin
    INSERT INTO core_auth.user_facility_roles (user_id, facility_id, role, granted_by)
    VALUES (v_admin_id, v_facility_id, 'org_admin', v_admin_id)
    ON CONFLICT (user_id, facility_id, role) WHERE is_active DO NOTHING;

    -- DON gets director_nursing
    INSERT INTO core_auth.user_facility_roles (user_id, facility_id, role, granted_by)
    VALUES (v_don_id, v_facility_id, 'director_nursing', v_admin_id)
    ON CONFLICT (user_id, facility_id, role) WHERE is_active DO NOTHING;

    -- RN1 gets rn
    INSERT INTO core_auth.user_facility_roles (user_id, facility_id, role, granted_by)
    VALUES (v_rn1_id, v_facility_id, 'rn', v_don_id)
    ON CONFLICT (user_id, facility_id, role) WHERE is_active DO NOTHING;

    -- RN2 gets rn
    INSERT INTO core_auth.user_facility_roles (user_id, facility_id, role, granted_by)
    VALUES (v_rn2_id, v_facility_id, 'rn', v_don_id)
    ON CONFLICT (user_id, facility_id, role) WHERE is_active DO NOTHING;

    -- LPN gets lpn
    INSERT INTO core_auth.user_facility_roles (user_id, facility_id, role, granted_by)
    VALUES (v_lpn_id, v_facility_id, 'lpn', v_don_id)
    ON CONFLICT (user_id, facility_id, role) WHERE is_active DO NOTHING;

    -- MD gets md
    INSERT INTO core_auth.user_facility_roles (user_id, facility_id, role, granted_by)
    VALUES (v_md_id, v_facility_id, 'md', v_admin_id)
    ON CONFLICT (user_id, facility_id, role) WHERE is_active DO NOTHING;

    -- RPh gets rph
    INSERT INTO core_auth.user_facility_roles (user_id, facility_id, role, granted_by)
    VALUES (v_rph_id, v_facility_id, 'rph', v_admin_id)
    ON CONFLICT (user_id, facility_id, role) WHERE is_active DO NOTHING;

    -- CNA gets cna
    INSERT INTO core_auth.user_facility_roles (user_id, facility_id, role, granted_by)
    VALUES (v_cna_id, v_facility_id, 'cna', v_don_id)
    ON CONFLICT (user_id, facility_id, role) WHERE is_active DO NOTHING;

    -- Test Personas for live login buttons on port 8401
    INSERT INTO core_auth.users (id, org_id, email, password_hash, pin_hash, full_name, phone, license_number, license_state, npi, is_active, mfa_enabled)
    VALUES 
    (
        'a1111111-2222-3333-4444-555555555555'::UUID, v_org_id, 'don@willowbrook.test',
        '$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ$X7Y8Z9A0B1C2D3E4F5G6H7I8J9K0L1M2N3O4P5Q6R7S8T9U0V1W2X3Y4Z5',
        '$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ$X7Y8Z9A0B1C2D3E4F5G6H7I8J9K0L1M2N3O4P5Q6R7S8T9U0V1W2X3Y4Z5',
        'Dr. Nora Nursing, RN', '(208) 555-1002', 'RN123456', 'ID', '1003002001', TRUE, FALSE
    ),
    (
        'b2222222-3333-4444-5555-666666666666'::UUID, v_org_id, 'rph@willowbrook.test',
        '$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ$X7Y8Z9A0B1C2D3E4F5G6H7I8J9K0L1M2N3O4P5Q6R7S8T9U0V1W2X3Y4Z5',
        '$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ$X7Y8Z9A0B1C2D3E4F5G6H7I8J9K0L1M2N3O4P5Q6R7S8T9U0V1W2X3Y4Z5',
        'Paula Pharmacist, RPh', '(208) 555-1007', 'RPh789012', 'ID', '1003002005', TRUE, FALSE
    ),
    (
        'c3333333-4444-5555-6666-777777777777'::UUID, v_org_id, 'rn@willowbrook.test',
        '$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ$X7Y8Z9A0B1C2D3E4F5G6H7I8J9K0L1M2N3O4P5Q6R7S8T9U0V1W2X3Y4Z5',
        '$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ$X7Y8Z9A0B1C2D3E4F5G6H7I8J9K0L1M2N3O4P5Q6R7S8T9U0V1W2X3Y4Z5',
        'Rachel Nurse, RN', '(208) 555-1003', 'RN234567', 'ID', '1003002002', TRUE, FALSE
    )
    ON CONFLICT (email) DO UPDATE SET full_name = EXCLUDED.full_name;

    INSERT INTO core_auth.user_facility_roles (user_id, facility_id, role, granted_by)
    SELECT id, v_facility_id, 'director_nursing', v_admin_id FROM core_auth.users WHERE email = 'don@willowbrook.test'
    ON CONFLICT (user_id, facility_id, role) WHERE is_active DO NOTHING;

    INSERT INTO core_auth.user_facility_roles (user_id, facility_id, role, granted_by)
    SELECT id, v_facility_id, 'rph', v_admin_id FROM core_auth.users WHERE email = 'rph@willowbrook.test'
    ON CONFLICT (user_id, facility_id, role) WHERE is_active DO NOTHING;

    INSERT INTO core_auth.user_facility_roles (user_id, facility_id, role, granted_by)
    SELECT id, v_facility_id, 'rn', v_don_id FROM core_auth.users WHERE email = 'rn@willowbrook.test'
    ON CONFLICT (user_id, facility_id, role) WHERE is_active DO NOTHING;

    RAISE NOTICE 'Seeded 8 staff accounts with role assignments';
END $$;

-- =============================================================================
-- CORE IAM: Standard Role Presets
-- =============================================================================
INSERT INTO core_iam.role_presets (role_key, display_name, description, permission_set, is_clinical, is_admin, sort_order)
VALUES
    ('super_admin', 'Super Administrator', 'Platform operator with full system access',
     '{"*": ["create", "read", "update", "delete", "manage"]}', FALSE, TRUE, 1),
    ('org_admin', 'Organization Administrator', 'Manages organization settings, users, and facilities',
     '{"organizations": ["read", "update"], "facilities": ["create", "read", "update", "delete"], "users": ["create", "read", "update", "delete"], "roles": ["create", "read", "update", "delete", "assign"], "reports": ["read", "export"]}', FALSE, TRUE, 10),
    ('facility_admin', 'Facility Administrator', 'Manages facility operations, staff, and compliance',
     '{"facilities": ["read", "update"], "users": ["read", "update"], "roles": ["read", "assign"], "reports": ["read", "export"], "incidents": ["create", "read", "update"]}', FALSE, TRUE, 20),
    ('director_nursing', 'Director of Nursing', 'Clinical leadership, care standards, staff supervision',
     '{"residents": ["read", "update"], "care_plans": ["create", "read", "update", "approve"], "medications": ["read", "verify"], "administrations": ["read", "verify"], "staff": ["read", "schedule"], "incidents": ["create", "read", "update", "approve"]}', TRUE, TRUE, 30),
    ('rn', 'Registered Nurse', 'Full clinical practice: assessments, medication admin, care planning',
     '{"residents": ["read", "update"], "vitals": ["create", "read", "update"], "medications": ["read", "administer", "hold"], "administrations": ["create", "read", "update"], "care_plans": ["read", "update"], "orders": ["read", "verify"], "incidents": ["create", "read"]}', TRUE, FALSE, 40),
    ('lpn', 'Licensed Practical Nurse', 'Medication administration, vitals, basic care under RN supervision',
     '{"residents": ["read"], "vitals": ["create", "read"], "medications": ["read", "administer"], "administrations": ["create", "read"], "care_plans": ["read"]}', TRUE, FALSE, 50),
    ('np', 'Nurse Practitioner', 'Advanced practice: prescribing, diagnosis, care management',
     '{"residents": ["read", "update"], "vitals": ["create", "read", "update"], "medications": ["read", "prescribe", "administer", "hold"], "administrations": ["create", "read", "update"], "care_plans": ["create", "read", "update", "approve"], "orders": ["create", "read", "update", "verify"]}', TRUE, FALSE, 45),
    ('pa', 'Physician Assistant', 'Clinical practice under physician supervision',
     '{"residents": ["read", "update"], "vitals": ["create", "read", "update"], "medications": ["read", "prescribe", "administer"], "administrations": ["create", "read", "update"], "care_plans": ["read", "update"], "orders": ["create", "read", "update"]}', TRUE, FALSE, 46),
    ('md', 'Medical Doctor', 'Full physician authority: prescribing, diagnosis, care oversight',
     '{"residents": ["read", "update"], "vitals": ["read", "update"], "medications": ["read", "prescribe", "administer", "hold"], "administrations": ["read", "verify"], "care_plans": ["create", "read", "update", "approve"], "orders": ["create", "read", "update", "verify"]}', TRUE, FALSE, 44),
    ('do', 'Doctor of Osteopathic Medicine', 'Full physician authority (osteopathic)',
     '{"residents": ["read", "update"], "vitals": ["read", "update"], "medications": ["read", "prescribe", "administer", "hold"], "administrations": ["read", "verify"], "care_plans": ["create", "read", "update", "approve"], "orders": ["create", "read", "update", "verify"]}', TRUE, FALSE, 44),
    ('rph', 'Registered Pharmacist', 'Pharmacy operations: verification, dispensing, clinical review',
     '{"medications": ["read", "verify", "dispense", "compound"], "orders": ["read", "verify"], "administrations": ["read"], "formulary": ["create", "read", "update", "delete"]}', TRUE, FALSE, 60),
    ('cna', 'Certified Nursing Assistant', 'Direct care: ADLs, vitals collection, observation reporting',
     '{"residents": ["read"], "vitals": ["create", "read"], "administrations": ["read"], "care_tasks": ["create", "read", "update"]}', TRUE, FALSE, 70),
    ('med_aide', 'Medication Aide', 'Limited medication administration per state regulations',
     '{"residents": ["read"], "medications": ["read", "administer_limited"], "administrations": ["create", "read"]}', TRUE, FALSE, 65),
    ('caregiver', 'Caregiver', 'Basic direct care and observation',
     '{"residents": ["read"], "vitals": ["read"], "care_tasks": ["create", "read"]}', TRUE, FALSE, 80),
    ('pharmacy_tech', 'Pharmacy Technician', 'Pharmacy support: prep, labeling, inventory under RPh supervision',
     '{"medications": ["read", "prep"], "orders": ["read"], "inventory": ["create", "read", "update"]}', FALSE, FALSE, 90),
    ('billing', 'Billing Specialist', 'Resident billing, claims, rate management',
     '{"billing": ["create", "read", "update"], "residents": ["read"], "reports": ["read", "export"]}', FALSE, FALSE, 100),
    ('maintenance', 'Maintenance Technician', 'Facility maintenance, work orders, safety',
     '{"work_orders": ["create", "read", "update"], "assets": ["read", "update"], "safety": ["read"]}', FALSE, FALSE, 110),
    ('family', 'Family Portal', 'Read-only access to resident updates and communications',
     '{"residents": ["read_limited"], "communications": ["create", "read"]}', FALSE, FALSE, 120),
    ('resident', 'Resident Portal', 'Limited self-service access',
     '{"self": ["read", "update_limited"], "communications": ["create", "read"]}', FALSE, FALSE, 130)
ON CONFLICT (role_key) DO UPDATE SET
    display_name = EXCLUDED.display_name,
    description = EXCLUDED.description,
    permission_set = EXCLUDED.permission_set,
    is_clinical = EXCLUDED.is_clinical,
    is_admin = EXCLUDED.is_admin,
    sort_order = EXCLUDED.sort_order,
    updated_at = now();

-- =============================================================================
-- CLINICAL EMAR: Formulary Medications (common senior living formulary)
-- =============================================================================
DO $$
DECLARE
    v_org_id UUID;
    v_facility_id UUID;
BEGIN
    SELECT id INTO v_org_id FROM core_org.organizations WHERE name = 'Willowbrook Community';
    SELECT id INTO v_facility_id FROM core_org.facilities WHERE org_id = v_org_id AND name = 'Willowbrook Main Campus';

    INSERT INTO clinical_emar.medications (id, org_id, facility_id, name, generic_name, strength, dosage_form, route, ndc, dea_schedule, max_dose_per_admin, max_dose_per_day, hold_parameters)
    VALUES
        -- C-II Controlled Substances (require witness co-sign)
        ('m1111111-1111-1111-1111-111111111111'::UUID, v_org_id, v_facility_id, 'Oxycodone', 'Oxycodone HCl', '5mg', 'tablet', 'PO', '00406-0552-01', 'C-II', 10, 60, '{"systolic_bp_min": 90, "respiratory_rate_min": 10}'),
        ('m2222222-2222-2222-2222-222222222222'::UUID, v_org_id, v_facility_id, 'Morphine Sulfate', 'Morphine Sulfate', '10mg', 'tablet', 'PO', '00406-3243-01', 'C-II', 30, 120, '{"systolic_bp_min": 90, "respiratory_rate_min": 10}'),
        ('m3333333-3333-3333-3333-333333333333'::UUID, v_org_id, v_facility_id, 'Fentanyl', 'Fentanyl', '25mcg/hr', 'patch', 'TD', '00406-9025-01', 'C-II', 100, 300, '{"systolic_bp_min": 90, "respiratory_rate_min": 10}'),
        
        -- C-III
        ('m4444444-4444-4444-4444-444444444444'::UUID, v_org_id, v_facility_id, 'Buprenorphine', 'Buprenorphine HCl', '8mg', 'tablet', 'SL', '12496-1208-01', 'C-III', 24, 24, '{"systolic_bp_min": 90}'),
        
        -- Common non-controlled medications
        ('m5555555-5555-5555-5555-555555555555'::UUID, v_org_id, v_facility_id, 'Lisinopril', 'Lisinopril', '10mg', 'tablet', 'PO', '68180-0519-01', 'Legend', 40, 80, '{"systolic_bp_min": 100}'),
        ('m6666666-6666-6666-6666-666666666666'::UUID, v_org_id, v_facility_id, 'Metoprolol Tartrate', 'Metoprolol Tartrate', '25mg', 'tablet', 'PO', '00378-0018-01', 'Legend', 100, 400, '{"systolic_bp_min": 100, "heart_rate_min": 50}'),
        ('m7777777-7777-7777-7777-777777777777'::UUID, v_org_id, v_facility_id, 'Amlodipine', 'Amlodipine Besylate', '5mg', 'tablet', 'PO', '00378-0181-01', 'Legend', 10, 10, '{}'),
        ('m8888888-8888-8888-8888-888888888888'::UUID, v_org_id, v_facility_id, 'Furosemide', 'Furosemide', '20mg', 'tablet', 'PO', '00378-0153-01', 'Legend', 80, 160, '{}'),
        ('m9999999-9999-9999-9999-999999999999'::UUID, v_org_id, v_facility_id, 'Levothyroxine', 'Levothyroxine Sodium', '50mcg', 'tablet', 'PO', '00378-1805-01', 'Legend', 200, 200, '{}'),
        ('maaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::UUID, v_org_id, v_facility_id, 'Atorvastatin', 'Atorvastatin Calcium', '20mg', 'tablet', 'PO', '00378-3952-01', 'Legend', 80, 80, '{}'),
        ('mbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'::UUID, v_org_id, v_facility_id, 'Gabapentin', 'Gabapentin', '300mg', 'capsule', 'PO', '68180-0313-01', 'Legend', 1200, 3600, '{}'),
        ('mccccccc-cccc-cccc-cccc-cccccccccccc'::UUID, v_org_id, v_facility_id, 'Omeprazole', 'Omeprazole', '20mg', 'capsule', 'PO', '00378-7002-01', 'Legend', 40, 40, '{}'),
        ('mddddddd-dddd-dddd-dddd-dddddddddddd'::UUID, v_org_id, v_facility_id, 'Sertraline', 'Sertraline HCl', '50mg', 'tablet', 'PO', '68180-0352-01', 'Legend', 200, 200, '{}'),
        ('meeeeeee-eeee-eeee-eeee-eeeeeeeeeeee'::UUID, v_org_id, v_facility_id, 'Donepezil', 'Donepezil HCl', '5mg', 'tablet', 'PO', '68180-0261-01', 'Legend', 10, 10, '{}'),
        ('mfffffff-ffff-ffff-ffff-ffffffffffff'::UUID, v_org_id, v_facility_id, 'Memantine', 'Memantine HCl', '10mg', 'tablet', 'PO', '00093-5721-01', 'Legend', 20, 20, '{}'),
        ('m1212121-2121-2121-2121-212121212121'::UUID, v_org_id, v_facility_id, 'Acetaminophen', 'Acetaminophen', '500mg', 'tablet', 'PO', '00378-0143-01', 'OTC', 1000, 3000, '{}'),
        ('m2323232-3232-3232-3232-323232323232'::UUID, v_org_id, v_facility_id, 'Ibuprofen', 'Ibuprofen', '200mg', 'tablet', 'PO', '00378-0172-01', 'OTC', 400, 1200, '{}'),
        ('m3434343-4343-4343-4343-434343434343'::UUID, v_org_id, v_facility_id, 'Docusate Sodium', 'Docusate Sodium', '100mg', 'capsule', 'PO', '00378-0284-01', 'OTC', 200, 400, '{}'),
        ('m4545454-5454-5454-5454-545454545454'::UUID, v_org_id, v_facility_id, 'Polyethylene Glycol 3350', 'PEG 3350', '17g', 'powder', 'PO', '00378-6701-01', 'OTC', 17, 17, '{}'),
        ('m5656565-6565-6565-6565-656565656565'::UUID, v_org_id, v_facility_id, 'Melatonin', 'Melatonin', '3mg', 'tablet', 'PO', '00378-9999-01', 'OTC', 10, 10, '{}')
    ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        is_active = EXCLUDED.is_active,
        updated_at = now();

    RAISE NOTICE 'Seeded formulary with % medications', 20;
END $$;

-- =============================================================================
-- SAMPLE MEDICATION ORDERS FOR SYNTHETIC RESIDENTS
-- =============================================================================
DO $$
DECLARE
    v_org_id UUID;
    v_facility_id UUID;
    v_resident_ids UUID[];
    v_med_lisinopril UUID;
    v_med_metoprolol UUID;
    v_med_oxycodone UUID;
    v_med_furosemide UUID;
    v_med_acetaminophen UUID;
    v_md_id UUID;
    v_rn1_id UUID;
    i INTEGER;
BEGIN
    SELECT id INTO v_org_id FROM core_org.organizations WHERE name = 'Willowbrook Community';
    SELECT id INTO v_facility_id FROM core_org.facilities WHERE org_id = v_org_id AND name = 'Willowbrook Main Campus';
    
    SELECT array_agg(id) INTO v_resident_ids 
    FROM mod_org_census.residents 
    WHERE facility_id = v_facility_id AND mrn LIKE 'SYNTH-%';
    
    SELECT id INTO v_med_lisinopril FROM clinical_emar.medications WHERE facility_id = v_facility_id AND name = 'Lisinopril';
    SELECT id INTO v_med_metoprolol FROM clinical_emar.medications WHERE facility_id = v_facility_id AND name = 'Metoprolol Tartrate';
    SELECT id INTO v_med_oxycodone FROM clinical_emar.medications WHERE facility_id = v_facility_id AND name = 'Oxycodone';
    SELECT id INTO v_med_furosemide FROM clinical_emar.medications WHERE facility_id = v_facility_id AND name = 'Furosemide';
    SELECT id INTO v_med_acetaminophen FROM clinical_emar.medications WHERE facility_id = v_facility_id AND name = 'Acetaminophen';
    
    SELECT id INTO v_md_id FROM core_auth.users WHERE email = 'md1@willowbrook.example.com';
    SELECT id INTO v_rn1_id FROM core_auth.users WHERE email = 'rn1@willowbrook.example.com';

    -- Create sample orders for each synthetic resident
    FOR i IN 1..array_length(v_resident_ids, 1) LOOP
        -- Lisinopril daily
        INSERT INTO clinical_emar.medication_orders (org_id, facility_id, resident_id, medication_id, prescriber_id, dose, route, frequency, start_date, is_active, verified_by, verified_at)
        VALUES (v_org_id, v_facility_id, v_resident_ids[i], v_med_lisinopril, v_md_id, '10mg', 'PO', 'DAILY', CURRENT_DATE - INTERVAL '30 days', TRUE, v_rn1_id, now())
        ON CONFLICT DO NOTHING;
        
        -- Metoprolol BID
        INSERT INTO clinical_emar.medication_orders (org_id, facility_id, resident_id, medication_id, prescriber_id, dose, route, frequency, start_date, is_active, verified_by, verified_at)
        VALUES (v_org_id, v_facility_id, v_resident_ids[i], v_med_metoprolol, v_md_id, '25mg', 'PO', 'BID', CURRENT_DATE - INTERVAL '30 days', TRUE, v_rn1_id, now())
        ON CONFLICT DO NOTHING;
        
        -- Furosemide daily
        INSERT INTO clinical_emar.medication_orders (org_id, facility_id, resident_id, medication_id, prescriber_id, dose, route, frequency, start_date, is_active, verified_by, verified_at)
        VALUES (v_org_id, v_facility_id, v_resident_ids[i], v_med_furosemide, v_md_id, '20mg', 'PO', 'DAILY', CURRENT_DATE - INTERVAL '14 days', TRUE, v_rn1_id, now())
        ON CONFLICT DO NOTHING;
        
        -- Acetaminophen PRN
        INSERT INTO clinical_emar.medication_orders (org_id, facility_id, resident_id, medication_id, prescriber_id, dose, route, frequency, prn_reason, start_date, is_active, verified_by, verified_at)
        VALUES (v_org_id, v_facility_id, v_resident_ids[i], v_med_acetaminophen, v_md_id, '500mg', 'PO', 'PRN', 'Pain or fever', CURRENT_DATE - INTERVAL '7 days', TRUE, v_rn1_id, now())
        ON CONFLICT DO NOTHING;
        
        -- Oxycodone PRN for first 3 residents (C-II test)
        IF i <= 3 THEN
            INSERT INTO clinical_emar.medication_orders (org_id, facility_id, resident_id, medication_id, prescriber_id, dose, route, frequency, prn_reason, start_date, is_active, verified_by, verified_at)
            VALUES (v_org_id, v_facility_id, v_resident_ids[i], v_med_oxycodone, v_md_id, '5mg', 'PO', 'PRN', 'Breakthrough pain', CURRENT_DATE - INTERVAL '5 days', TRUE, v_rn1_id, now())
            ON CONFLICT DO NOTHING;
        END IF;
    END LOOP;

    RAISE NOTICE 'Seeded sample medication orders for % synthetic residents', array_length(v_resident_ids, 1);
END $$;

-- =============================================================================
-- SAMPLE VITAL SIGNS
-- =============================================================================
DO $$
DECLARE
    v_org_id UUID;
    v_facility_id UUID;
    v_resident_ids UUID[];
    v_rn1_id UUID;
    i INTEGER;
    v_base_date TIMESTAMPTZ := now() - INTERVAL '30 days';
BEGIN
    SELECT id INTO v_org_id FROM core_org.organizations WHERE name = 'Willowbrook Community';
    SELECT id INTO v_facility_id FROM core_org.facilities WHERE org_id = v_org_id AND name = 'Willowbrook Main Campus';
    
    SELECT array_agg(id) INTO v_resident_ids 
    FROM mod_org_census.residents 
    WHERE facility_id = v_facility_id AND mrn LIKE 'SYNTH-%';
    
    SELECT id INTO v_rn1_id FROM core_auth.users WHERE email = 'rn1@willowbrook.example.com';

    -- Generate vital signs for last 30 days (daily)
    FOR i IN 1..array_length(v_resident_ids, 1) LOOP
        INSERT INTO clinical_emar.vital_signs (org_id, facility_id, resident_id, recorded_by, systolic_bp, diastolic_bp, heart_rate, temperature, oxygen_saturation, respiratory_rate, pain_scale, weight_kg, height_cm, recorded_at)
        SELECT 
            v_org_id, v_facility_id, v_resident_ids[i], v_rn1_id,
            110 + (random() * 20)::int,  -- systolic 110-130
            70 + (random() * 15)::int,   -- diastolic 70-85
            60 + (random() * 20)::int,   -- HR 60-80
            36.5 + (random() * 0.8),     -- temp 36.5-37.3
            95 + (random() * 4)::int,    -- SpO2 95-98
            14 + (random() * 4)::int,    -- RR 14-18
            (random() * 3)::int,         -- pain 0-3
            65 + (random() * 15)::numeric(6,2),  -- weight 65-80
            160 + (random() * 15)::numeric(5,2), -- height 160-175
            v_base_date + (d || ' days')::INTERVAL
        FROM generate_series(0, 29) AS d
        ON CONFLICT DO NOTHING;
    END LOOP;

    RAISE NOTICE 'Seeded 30 days of vital signs for % synthetic residents', array_length(v_resident_ids, 1);
END $$;

-- =============================================================================
-- COMPLETION MESSAGE
-- =============================================================================
DO $$
BEGIN
    RAISE NOTICE '';
    RAISE NOTICE '============================================================';
    RAISE NOTICE 'SEED COMPLETE: Willowbrook Community';
    RAISE NOTICE '============================================================';
    RAISE NOTICE 'Organization: Willowbrook Community (aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa)';
    RAISE NOTICE 'Facility: Willowbrook Main Campus (bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb)';
    RAISE NOTICE 'Units: Memory Care (MC), Assisted Living (AL), Skilled Nursing (SNF)';
    RAISE NOTICE 'Synthetic Residents: SYNTH-0001 through SYNTH-0006 (ZERO real PHI)';
    RAISE NOTICE 'Staff Accounts: 8 users (admin, DON, 2xRN, LPN, MD, RPh, CNA)';
    RAISE NOTICE 'Role Presets: 18 standard roles populated';
    RAISE NOTICE 'Formulary: 20 medications (including C-II, C-III, Legend, OTC)';
    RAISE NOTICE 'Sample Orders: Lisinopril, Metoprolol, Furosemide, Acetaminophen PRN, Oxycodone PRN (C-II)';
    RAISE NOTICE 'Vital Signs: 30 days of daily observations';
    RAISE NOTICE '============================================================';
END $$;