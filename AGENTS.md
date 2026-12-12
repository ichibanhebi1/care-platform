# AGENTS.md — Engineering & Compliance Contract for Symphony

This document encodes **strict, non-negotiable rules** for all agents (Hermes, Google Antigravity, human contributors) working on `care-platform`. Violations are regressions.

---

## 1. Stack & Single Image

| Layer | Technology | Version |
|-------|------------|---------|
| Language | Python | 3.12 |
| Web Framework | FastAPI | Latest |
| Validation | Pydantic | v2 |
| ORM | SQLAlchemy | 2.0 (async, `asyncpg`) |
| Frontend | React | 19 |
| Build | Vite | Latest |
| Language (FE) | TypeScript | Latest |
| Styling | Tailwind CSS | Latest |
| Database | PostgreSQL | 16 |

**Docker:** Single multi-stage image, non-root user (`UID 1000`).  
**Health endpoint:** `GET /api/v1/healthz` exposes `GIT_COMMIT_SHA`.  
**Tenant capabilities** toggled **only** via env vars:
- `ENABLE_EMAR`
- `ENABLE_PHARMACY`
- `ENABLE_PROPERTY`
- `ENABLE_TICKETING`

No other feature flags exist.

---

## 2. Modular Monolith Boundaries

### Kernel Packages (Core)
- `core_org` — organizations, facilities, buildings
- `core_auth` — users, roles, sessions, RBAC
- `core_audit` — append-only ledger, audit triggers, hash-chaining
- `core_ai` — AI gateway, staging queue, privacy routing

### Domain Anchor
- `mod_org_census` — units, rooms/beds, residents, ADT events

### Feature Modules (`mod_*`)
- `mod_pharmacy` (guarded by `ENABLE_PHARMACY`)
- `mod_property` (guarded by `ENABLE_PROPERTY`)
- `mod_ticketing` (guarded by `ENABLE_TICKETING`)

### Import Rules (Enforced by Architecture Tests)
| From | May Import | May NOT Import |
|------|------------|----------------|
| `mod_*` | `core_*`, `mod_org_census` | Sibling `mod_*` internals |
| `core_*` | Standard lib, each other | **Any** `mod_*` |

**No circular dependencies.** `core_*` is the stable inner core; `mod_*` are pluggable domains.

---

## 3. HIPAA Compliance (45 CFR § 164.312)

### Audit Triggers
- **Every** PHI, auth, and org table attaches `core_audit.fn_audit_row_change()`.
- **Every** PHI read endpoint logs `PHI_READ` in the **same transaction**.

### Session GUCs (Set on Authenticated Requests)
| GUC | Purpose |
|-----|---------|
| `app.actor_id` | Authenticated user ID |
| `app.actor_role` | Role (RN, LPN, NP, PA, MD, DO, RPh, Admin, etc.) |
| `app.session_id` | Session identifier |
| `app.org_id` | Organization ID |
| `app.facility_id` | Facility ID |
| `app.source_channel` | Request origin (`web`, `api`, `telegram`, `hl7`, `fhir`, `ncpdp`) |

### Channel Restrictions
- `telegram` channel is **hardcoded to `phi_allowed = False`** — no PHI ever flows through Telegram.

### Test Data
- **Never** log PHI.
- **Never** use real patient data in tests.
- **Always** use synthetic IDs: `SYNTH-0001`, `SYNTH-0002`, etc.

---

## 4. SOX Controls

### Ledger (`core_audit.ledger`)
- **Append-only** — `UPDATE` / `DELETE` blocked by trigger `fn_prevent_ledger_mutation()`.
- **SHA-256 hash-chained** — each row has `prev_hash` → `self_hash`.
- Hash computation uses `fn_compute_ledger_hash()` with `pg_advisory_xact_lock` for serialization.

### Financial & Controlled-Substance Ledgers
- Block `UPDATE` / `DELETE`.
- Reversing entries **require**: `reason_code` + `approver_id`.

### Segregation of Duties (Enforced)
- `actor_id != approver_id` on all reversing entries and privileged operations.
- Check constraint: `chk_sod_role_grant` on `user_facility_roles`.

### Verification
- `verify_chain()` function validates full hash chain integrity.

---

## 5. AI-Agnostic Gateway & Human-in-the-Loop (HITL)

### Intent Types (Typed, via `core_ai`)
| Intent | Purpose |
|--------|---------|
| `vision-ocr` | Blister-pack photos, handwritten orders |
| `fast-extract` | Structured HL7/FHIR/NCPDP parsing |
| `deep-reasoning` | Complex hybrid order decomposition |

### Privacy Routing (3 Tiers)
1. **Local/Edge** — On-prem models, zero egress.
2. **BAA-Covered Private** — Contracted vendors with BAA (e.g., Azure OpenAI, AWS Bedrock).
3. **Zero-PHI/Dev** — Scrubbed/synthetic data only, public models allowed.

### Staging Queue — Mandatory HITL
- **All** AI-extracted orders/notes land in `core_ai.staging_queue` with `status = 'pending_clinical_review'`.
- **Models NEVER write directly** to active clinical tables.
- **Electronic sign-off required** by licensed clinician:
  - `RN`, `LPN`, `NP`, `PA`, `MD`, `DO`, `RPh`
- Only after sign-off does data promote to clinical tables.

---

## 6. Enforcement

- Architecture tests (import boundaries) run in CI.
- DB migration linting enforces audit triggers on new tables.
- Pre-commit hooks validate synthetic test IDs.
- Any agent proposing a violation must be corrected before merge.
