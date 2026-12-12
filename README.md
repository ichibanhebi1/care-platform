# Symphony (care-platform)

**Symphony** is an AI-native, pharmacy-agnostic eMAR/EHR and senior living operations modular monolith.

## Stack
- **Backend:** Python 3.12, FastAPI, Pydantic v2, SQLAlchemy 2.0 (async `asyncpg`)
- **Frontend:** React 19, Vite, TypeScript, Tailwind CSS
- **Database:** PostgreSQL 16

## Architecture
Modular monolith with strict boundaries:
- **Kernel packages:** `core_org`, `core_auth`, `core_audit`, `core_ai`
- **Domain anchor:** `mod_org_census`
- **Feature modules:** `mod_pharmacy`, `mod_property`, `mod_ticketing` (toggled via `ENABLE_*` env vars)

## Compliance
- HIPAA (45 CFR § 164.312) — audit triggers on all PHI tables, session GUCs, synthetic test data only
- SOX — append-only hash-chained audit ledger, segregation of duties

## AI Layer
Agnostic gateway (`core_ai`) with 3-tier privacy routing (Local/Edge, BAA-Covered Private, Zero-PHI/Dev). All AI outputs land in `core_ai.staging_queue` for clinician sign-off — models never write directly to clinical tables.
