# Step 3 — Regulatory Watchdogs Hardening (Code Audit Checkpoint #2)

## Scope
Harden the regulatory watchdog subsystem and the controlled-override eMAR route: fail-closed auth context, DB-level RLS/CHECK guards, least-privilege grants, idempotent watchdog runs, and safe rulebook adoption.

## Backend changes

### `backend/app/api/v1/regulatory.py` (rewritten)
- `POST /emar/controlled-override` removed from this router; it now registers exclusively at `POST /api/v1/emar/controlled-override` in `backend/app/api/v1/emar.py`.
- Fail-closed context: `_require_ctx_fields()` rejects missing `user_id` with HTTP 401 and missing `org_id`/`facility_id` with HTTP 403; all `"00000000-..."` nil-UUID fallbacks removed.
- `apply_audit_context(...)` called at the start of every DB transaction (before reads/writes) in `get_state_rulebooks`, `get_regulatory_updates`, `run_watchdogs_now`, `adopt_regulatory_update`.
- `run_watchdogs_now`: added `await db.commit()`; duplicate-check on `(state_code, watchdog_type, summary, pending_review)` makes repeat runs idempotent (`duplicates_skipped` in response); `state_codes` validated against the tenant's active `Facility.state` values unless `super_admin` (HTTP 403 otherwise).
- `adopt_regulatory_update`: restricted to `org_admin` / `super_admin` (HTTP 403 otherwise); deep-merges `update.diff_jsonb` into the current active `StateRulebook.rules_jsonb` (`deep_merge`, never a wholesale overwrite); deactivates prior active version(s) (`is_active = FALSE`) before inserting the new version.
- FastAPI validation bounds: `limit: int = Query(50, ge=1, le=200)`, `offset: int = Query(0, ge=0)` on `GET /updates`; 2-letter `state_code` on the rulebook path param, the `updates` query param, and `WatchdogRunRequest.state_codes` items.

### `backend/app/api/v1/emar.py`
- Added `POST /api/v1/emar/controlled-override` (moved from regulatory).
- Witness shift PIN verified against `core_auth.users.pin_hash` using `verify_password` (Argon2id — same verifier as `auth.py`); invalid/missing PIN → HTTP 401.
- Self-witnessing (`witness_id == clinician_id`) → HTTP 403 (Segregation of Duties).
- Fail-closed 401/403 checks for missing `user_id`/`org_id`/`facility_id`; `apply_audit_context` at transaction start; `db.commit()` + `db.refresh()`.

### `backend/app/schemas/regulatory.py`
- `ControlledOverrideCreate.shift_pin` renamed to `witness_pin`.
- Added `StateCode` constrained type (exactly 2 letters, uppercased).

### `backend/app/db/migrations/005_regulatory_watchdogs.sql`
- Replaced blanket `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ...` with explicit table-level `SELECT, INSERT, UPDATE` grants (NO `DELETE`) on `core_org.state_rulebooks`, `core_ai.regulatory_updates`, `clinical_emar.controlled_overrides`; same restriction in `ALTER DEFAULT PRIVILEGES`.
- RLS `USING`/`WITH CHECK` policies isolate tenant data via `core_tenancy.current_tenant_id()` / `current_user_id()`; `clinical_emar.controlled_overrides` enforces `clinician_id <> witness_id` via both the `chk_sod_override_witness` CHECK constraint and the create policy's `WITH CHECK`.
- Added `ALTER TABLE core_auth.users ADD COLUMN IF NOT EXISTS pin_hash TEXT` for witness-PIN storage.

### Models (`backend/app/models/`)
- Fixed `Mapped[Numeric(x, y)]` annotations (column instances used as types) → `Mapped[Numeric | None]` with `mapped_column(Numeric(x, y), ...)`, resolving the `MappedAnnotationError` and the resulting duplicate `medications` table registration.
- Fixed `text("... DESC")` index strings, `datetime.date` → `date` annotations; added missing `Session`/`UserFacilityRole` models; re-pointed schema-qualified FKs to bare table names so mapper configuration succeeds; added `pin_hash` on `User`.
- Created missing `backend/app/schemas/residents.py`; fixed double-wrapped `Depends(require_*_role())` calls and missing imports across API modules so the app imports cleanly.

### `tests/test_regulatory_watchdogs.py`
- HTTP-level: auth gating (401/403), old-path 404 for `/api/v1/regulatory/emar/controlled-override`, OpenAPI validation-bounds assertions.
- Direct-logic tests (FakeSession): invalid `witness_pin` → 401; self-witness denial → 403; rulebook adoption deep-merge + prior-version deactivation; adoption restricted to `org_admin`/`super_admin`; idempotent/deduplicated `run-now`.

## Verification
- `pytest -q`: 26 passed, 0 errors across all 5 test files (`test_audit_chain`, `test_bp_hold`, `test_c2_witness`, `test_rbac_denials`, `test_regulatory_watchdogs`).
- `backend/openapi.json` re-exported (18 paths); controlled-override appears under `/api/v1/emar`, not `/api/v1/regulatory`.