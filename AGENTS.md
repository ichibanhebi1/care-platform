# AGENTS.md — Engineering & Compliance Contract for Symphony

This document encodes **strict, non-negotiable rules** for all agents (Hermes, Google Antigravity, human contributors) working on `care-platform`. Violations are regressions.

> **Product Roadmap:** See [`ROADMAP.md`](./ROADMAP.md) for Symphony's phased delivery plan, current Phase 1 milestones, Drift Guardian remediations, and architectural roadmap.
>
> **Organizing Principles:** Before editing, review [`docs/ARCHITECTURE_PRINCIPLES.md`](./docs/ARCHITECTURE_PRINCIPLES.md) and complete the five PR checks (Single Home, Dan-Gate, Poka-yoke, Ma/Kanso, Audit-Safe).
>
> **UI Design Principles:** Before any `frontend/src/**` change, review [`docs/UI_DESIGN_PRINCIPLES.md`](./docs/UI_DESIGN_PRINCIPLES.md) (High-Density UI spec, non-collapsible safety floor, and 6-item pre-ship UI QA rubric).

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
- `ENABLE_EHR`
- `ENABLE_EMAR`
- `ENABLE_PHARMACY`
- `ENABLE_PROPERTY`
- `ENABLE_BILLING`
- `ENABLE_TICKETING`
- `ENABLE_TIME_TRACKING`
- `ENABLE_FHIR_API`
- `ENABLE_WEBHOOKS`

No other feature flags exist.

---

## 2. Modular Monolith Boundaries

### Kernel Packages (Core)
- `core_org` — organizations, facilities, buildings
- `core_auth` — users, roles, sessions, RBAC
- `core_audit` — append-only ledger, audit triggers, hash-chaining
- `core_ai` — AI gateway, staging queue, privacy routing
- `core_interop` — FHIR R4, SMART on FHIR, Kno2, HealthKit/Health Connect, webhooks

### Domain Anchor
- `mod_org_census` — units, rooms/beds, residents, ADT events

### Feature Modules (`mod_*`)
- `mod_ehr` (guarded by `ENABLE_EHR`) — Care Plans, Assessments, Vitals, Block-Based Clinical Notes, eMAR
- `mod_pharmacy` (guarded by `ENABLE_PHARMACY`)
- `mod_property` (guarded by `ENABLE_PROPERTY`)
- `mod_billing` (guarded by `ENABLE_BILLING`)
- `mod_time_tracking` (guarded by `ENABLE_TIME_TRACKING`) — cross-cutting utility

### Cross-Cutting Persistence (Not `mod_*` Packages)
- `core_ops.tickets` (guarded by `ENABLE_TICKETING` on client surfaces; API RBAC uses `work_orders.*`) — unified operational tickets/cases persisted in `core_ops.tickets` (`057_ops_tickets.sql`) and served by `/api/v1/tickets`; there is no `mod_ticketing` Python package

### Import Rules (Enforced by Architecture Tests)

| From | May Import | May NOT Import |
|------|------------|----------------|
| `mod_*` | `core_*`, `mod_org_census` | Sibling `mod_*` internals |
| `core_*` | Standard lib, each other | **Any** `mod_*` |

**No circular dependencies.** `core_*` is the stable inner core; `mod_*` are pluggable domains.

---

## 3. core_crypto — Post-Quantum Security & Zero-Trust AI Defense

### Crypto-Agility Abstraction (`core_crypto`)
All encryption, key exchange, and digital signatures **must** route through `core_crypto` rather than direct library calls inside `mod_*` packages so algorithms can rotate via config without module rewrites.

### Hybrid Post-Quantum Transport (`X25519MLKEM768`)
External HTTPS termination through Caddy **must** preserve TLS 1.3 with hybrid `X25519MLKEM768` key exchange (never overriding `curves` with classical-only lists) to prevent Harvest-Now, Decrypt-Later (HNDL) interception.

### Quantum-Resistant Data at Rest & Dual-Signed Audit Proofs
Encrypt sensitive PHI columns and backups with `AES-256-GCM`; maintain the append-only `SHA-256` hash chain in `core_audit.ledger` and support hybrid `ECDSA P-384 + ML-DSA-65` (FIPS 204) signatures on exported compliance ledgers, clinician sign-offs, and outbound webhooks.

### Zero-Trust Defenses Against AI-Driven Attacks
Enforce phishing-resistant Passkeys / WebAuthn MFA (`REQUIRE_WEBAUTHN_MFA`), short-lived session tokens with idle timeout, PostgreSQL Row-Level Security (RLS) per tenant, edge rate-limiting via CrowdSec/Caddy, and strict schema validation + sandboxing in `core_ai` so untrusted text (faxes, referrals, wearable payloads) cannot execute direct database mutations.

---

## 4. HIPAA Compliance (45 CFR § 164.312)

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

## 6. AI Cross-Module Reporting & Multi-Format Export (`core_reports`)

### Governed Read-Only `core_reports` & AI Custom Report Builder
A governed read-only `core_reports` capability exposes an **AI Custom Report Builder** allowing authorized roles to query across all domain modules via natural language:

- **Module scope:** `mod_org_census`, `mod_ehr` (Care Plans, Assessments, Vitals, Block-Based Clinical Notes, eMAR), `mod_pharmacy`, `mod_property`, `mod_billing`, `core_ops.tickets` (`057_ops_tickets.sql` via `/api/v1/tickets`; no `mod_ticketing` package), `mod_time_tracking`.

### Execution & Access Controls (Non-Negotiable)
- **Read-only execution** — all report queries execute in a `SET TRANSACTION READ ONLY` context; `INSERT`/`UPDATE`/`DELETE` rejected at the database level.
- **PostgreSQL Row-Level Security** — every query scoped to `app.tenant_id` via RLS policies; cross-tenant access is impossible.
- **Role-based column & module masking** — sensitive columns (SSN, financial accounts, clinical narratives) and entire modules are masked per role (`RN`, `Admin`, `Auditor`, etc.) before results leave the database.
- **Mandatory audit logging** — every report that includes PHI logs both `PHI_READ` and `REPORT_EXPORT` entries in `core_audit.ledger` in the **same transaction**; exports without PHI log `REPORT_EXPORT` only.

### Universal Export Rendering
All reports render to **five formats** on demand, with optional cryptographic signing:

| Format | Use Case | Signing |
|--------|----------|---------|
| **PDF** | Clinical summaries, compliance binders, board packets | Optional hybrid `ECDSA P-384 + ML-DSA-65` (`ENABLE_PQC_SIGNING`) |
| **CSV** | Bulk data interchange, spreadsheet import | HMAC-SHA256 (`X-Webhook-Signature` style) |
| **XLSX** | Formatted workbooks with conditional styling | Optional hybrid `ML-DSA` (`ENABLE_PQC_SIGNING`) |
| **DOCX / Markdown** | Narrative reports, discharge summaries, SOPs | Optional hybrid `ML-DSA` (`ENABLE_PQC_SIGNING`) |
| **JSON / FHIR (R4 `Bundle` / `Composition`)** | Interop, SMART on FHIR apps, analytics pipelines | Optional hybrid `ML-DSA` (`ENABLE_PQC_SIGNING`) |

**Signing is controlled by `ENABLE_PQC_SIGNING`** and uses `core_crypto` primitives — never direct library calls.

---

## 7. Living Extensible Architecture

### UI Zones & Care-Level Presets
All UI zones, care-level presets (`IL`, `AL`, `MC`, `SNF` with per-resident acuity overrides), and module slots are designed as a **pluggable, non-locking foundation** that can evolve without core rewrites.

### Canonical 3-Zone UI Shell

**Top Whisper Bar:**
- Facility / Wing / Care-Level switcher
- Global `Cmd+K` command palette
- Ambient Shift Time Clock
- Universal `+ Ticket` button
- AI Drawer toggle

**Slim Left Rail:**
- Role- and flag-gated workspaces: `Today`, `Census`, `EHR` (with `eMAR`), `Pharmacy`, `Property`, `Billing`

**Center Stage + Contextual Bottom Action Bar + Slide-Out Right AI Drawer:**
- Warm Washi off-white (`#FAF9F6`) calm aesthetic
- Glanceable status chips (color + shape + label)
- Block-based clinical notes
- Collapsible right-hand AI drawer for side-by-side intake review and clinician sign-off

### Module & Utility Map (Authoritative)

| Package | Type | Guard Flag | Description |
|---------|------|------------|-------------|
| `core_org` | Kernel | — | Organizations, facilities, buildings |
| `core_auth` | Kernel | — | Users, roles, sessions, RBAC |
| `core_audit` | Kernel | — | Append-only ledger, audit triggers, hash-chaining |
| `core_ai` | Kernel | — | AI gateway, staging queue, privacy routing |
| `core_interop` | Kernel | `ENABLE_FHIR_API` | FHIR R4, SMART on FHIR, Kno2, HealthKit/Health Connect, webhooks |
| `mod_org_census` | Domain Anchor | — | Units, rooms/beds, residents, ADT events |
| `mod_ehr` | Domain | `ENABLE_EHR` | Care Plans, Assessments, Vitals, Block-Based Clinical Notes, eMAR |
| `mod_pharmacy` | Domain | `ENABLE_PHARMACY` | Dispensing intake, cycle-fill, STAT, blister packs |
| `mod_property` | Domain | `ENABLE_PROPERTY` | Work orders, assets, preventive maintenance |
| `mod_billing` | Domain | `ENABLE_BILLING` | Resident billing, rate management |
| `core_ops.tickets` | Cross-cutting schema utility | `ENABLE_TICKETING` | Unified tickets/cases in `core_ops.tickets` (`057_ops_tickets.sql`) via `/api/v1/tickets`; no `mod_ticketing` package |
| `mod_time_tracking` | Cross-cutting | `ENABLE_TIME_TRACKING` | Ambient workforce time tracking |

---

## 7. API & Wearable Interoperability (`core_interop`)

Standardized support for:
- **FHIR R4** — `Patient`, `Encounter`, `Observation`, `MedicationRequest`, `MedicationDispense`, `Medication`, `Practitioner`
- **SMART on FHIR** — OAuth 2.0 + PKCE launch/authorize flows
- **Kno2** — Healthcare communication APIs (Direct, FHIR, CDA)
- **Apple HealthKit / Health Connect** — Wearable telemetry intake (steps, HR, SpO₂, sleep)
- **Versioned REST APIs + Signed Outbound Webhooks** — `Api-Version` headers; `X-Webhook-Signature` HMAC-SHA256

**Governed Staging:** All inbound external clinical or wearable records land in `core_ai.staging_queue` with full `core_audit` provenance before entering active charts. No external data bypasses staging.

---

## 8. Enforcement

- Architecture tests (import boundaries) run in CI.
- DB migration linting enforces audit triggers on new tables.
- Pre-commit hooks validate synthetic test IDs.
- Any agent proposing a violation must be corrected before merge.