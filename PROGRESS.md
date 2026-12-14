# PROGRESS.md — Symphony (care-platform) Single Source of Truth

## Active Commit & Branch
- Branch: `main`
- Milestone: Step 4 + Step 5 + Step 6 + Step 7 (Live Auth, Lock-Screen Shift Roster, and Audit Ledger Console) complete & committed.

## Applied Migrations (symphony-dev-db)
- `001_foundational_core.sql`, `002_core_tenancy_iam.sql`, `003_rls_policies.sql`, `004_seed.sql`, `005_regulatory_watchdogs.sql`, `006_inventory_and_narcotics.sql`, `007_emar_med_pass_and_interfaces.sql`, `008_diversion_analytics.sql`, `009_shift_roster_and_audit_console.sql`
- All migrations applied to `symphony-dev-db`; `core_auth.active_shift_sessions` and `core_audit.ledger` append-only hash chain active.

## Test & OpenAPI Status
- `pytest`: **135 passed, 0 errors, 0 warnings** (including `tests/test_auth_roster_and_audit_console.py`).
- `backend/openapi.json`: **re-exported** — includes `/api/v1/auth/shift-*`, `/api/v1/audit/*`.

## Core Guardrails
- Non-superuser `symphony` role: SELECT, INSERT, UPDATE only — NO DELETE grants; schema USAGE granted per-schema.
- `FORCE ROW LEVEL SECURITY` on every table with explicit `FOR SELECT`/`FOR INSERT`/`FOR UPDATE` policies (never `USING (TRUE)` without tenant scoping).
- `apply_audit_context(...)` sets PostgreSQL GUCs (`app.*`) at start of every transaction; `core_audit.fn_audit_row_change()` writes append-only hash-chained `core_audit.ledger` rows.
- Argon2id witness PIN (`verify_password`) SoD checks: `witness_id <> clinician_id`, active same-facility clinical role, 401 on invalid PIN.

## Next Planned Step
- Step 7C: Frontend auth, shift-roster, and audit-console UI (React components for `/api/v1/auth/shift-*`, `/api/v1/audit/*`), then Step 8: Advanced compliance reporting & audit exports.
- Docker `symphony-dev-web` Nginx reverse proxy live on port `8401` (serves SPA + proxies `/api/` to `symphony-dev-api:8000`), `symphony-dev-api` on port `8400`, `symphony-dev-db` on port `5436`.
