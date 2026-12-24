-- 043_station_room_ranges_and_timezone.sql
-- Adds optional room_range on core_org.nursing_stations and ensures valid IANA timezone
-- on core_org.facilities for timezone-aware shift readiness, pass windows, and Auto-Highlight.

ALTER TABLE core_org.nursing_stations
    ADD COLUMN IF NOT EXISTS room_range TEXT NULL;

ALTER TABLE core_org.facilities
    ADD COLUMN IF NOT EXISTS timezone VARCHAR(64) NOT NULL DEFAULT 'America/Denver';

-- Seed sensible room ranges for Willowbrook's 4 stations (idempotent, only when NULL)
UPDATE core_org.nursing_stations
SET room_range = CASE
    WHEN LOWER(name) LIKE '%birch%' THEN 'Rooms 101–120'
    WHEN LOWER(name) LIKE '%maple%' THEN 'Rooms 201–224'
    WHEN LOWER(name) LIKE '%cedar%' THEN 'Rooms 301–318'
    WHEN LOWER(name) LIKE '%oak%'   THEN 'Rooms 401–422'
    ELSE room_range
END
WHERE room_range IS NULL
  AND facility_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

-- Ensure Willowbrook Main Campus has a clean Mountain Time IANA timezone
UPDATE core_org.facilities
SET timezone = 'America/Denver'
WHERE id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
  AND (timezone IS NULL OR timezone = '' OR timezone = 'UTC');
