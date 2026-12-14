# PROGRESS.md — Symphony (care-platform) Single Source of Truth

## Active Commit & Branch
- Branch: `main` @ `ff493ab`
- Milestone: Step 4 (Medication Inventory, Cycle-Fill Reconciliation, Shift Narcotic Counts, Order Audit History) + Step 5 (eMAR Med-Pass Execution, Vital-Sign Hold Guardrails, HL7/NCPDP Parser) + Step 6 (C-II & Controlled-Substance Diversion Analytics Backend) complete & committed.

## Applied Migrations (symphony-dev-db)
- `001_foundational_core.sql`, `002_core_tenancy_iam.sql`, `003_rls_policies.sql`, `004_seed.sql`, `005_regulatory_watchdogs.sql`, `006_inventory_and_narcotics.sql`, `007_emar_med_pass_and_interfaces.sql`, `008_diversion_analytics.sql`
- All migrations applied to `symphony-dev-db`; `clinical_emar` contains 7 tables (facility_inventory, cycle_fill_batches, cycle_fill_items, narcotic_shift_counts, narcotic_waste_events, inbound_interface_messages, diversion_alerts) + `administrations` extended with `inventory_id`/`override_id`.

## Test & OpenAPI Status
- `pytest -v`: **106 passed, 0 errors, 0 warnings** across 7 test files.
- `backend/openapi.json`: **re-exported** — 40 paths including `/api/v1/emar/administer`, `/api/v1/interfaces/hl7`, `/api/v1/interfaces/ncpdp`, `/api/v1/inventory/*`, `/api/v1/narcotics/*`, `/api/v1/analytics/*`.

## Core Guardrails
- Non-superuser `symphony` role: SELECT, INSERT, UPDATE only — NO DELETE grants; schema USAGE granted per-schema.
- `FORCE ROW LEVEL SECURITY` on every table with explicit `FOR SELECT`/`FOR INSERT`/`FOR UPDATE` policies (never `USING (TRUE)` without tenant scoping).
- `apply_audit_context(...)` sets PostgreSQL GUCs (`app.*`) at start of every transaction; `core_audit.fn_audit_row_change()` writes append-only hash-chained `core_audit.ledger` rows.
- Argon2id witness PIN (`verify_password`) SoD checks: `witness_id <> clinician_id`, active same-facility clinical role, 401 on invalid PIN.
- Twilight Sanctuary / 8-locale UI rules: enforced at the API layer (not in this milestone's backend scope).

## Next Planned Step
- Step 6C: Frontend diversion analytics dashboard UI (React components for `/api/v1/analytics/diversion-*`), then Step 7: Advanced reporting & compliance exports.
- Docker `symphony-dev-web` Nginx reverse proxy live on port `8401` (serves SPA + proxies `/api/` to `symphony-dev-api:8000`), `symphony-dev-api` on port `8400`, `symphony-dev-db` on port `5436`.