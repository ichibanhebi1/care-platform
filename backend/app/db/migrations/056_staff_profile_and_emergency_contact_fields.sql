-- 056_staff_profile_and_emergency_contact_fields.sql
-- Additive staff profile fields for the Staff & Roles "Edit Staff Member" drawer:
-- title/credential, address, and emergency contact (name / relationship / phone).
-- Note: core_auth.users.phone already exists; migration 048 is already occupied by
-- 048_symphony_crm_move_in.sql, so this additive migration takes the next number.

BEGIN;

ALTER TABLE core_auth.users
    ADD COLUMN IF NOT EXISTS title_credential TEXT NULL,
    ADD COLUMN IF NOT EXISTS address TEXT NULL,
    ADD COLUMN IF NOT EXISTS emergency_contact_name TEXT NULL,
    ADD COLUMN IF NOT EXISTS emergency_contact_relationship TEXT NULL,
    ADD COLUMN IF NOT EXISTS emergency_contact_phone TEXT NULL;

COMMENT ON COLUMN core_auth.users.title_credential IS 'Staff title / credential shown in staff profile (e.g. RN Supervisor, BSN)';
COMMENT ON COLUMN core_auth.users.address IS 'Staff mailing / residential address';
COMMENT ON COLUMN core_auth.users.emergency_contact_name IS 'Emergency contact full name';
COMMENT ON COLUMN core_auth.users.emergency_contact_relationship IS 'Emergency contact relationship to staff member';
COMMENT ON COLUMN core_auth.users.emergency_contact_phone IS 'Emergency contact phone number';

SELECT 'Migration 056 applied: staff profile and emergency contact fields' AS status;

COMMIT;
