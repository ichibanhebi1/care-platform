# ROADMAP.md — Symphony (`care-platform`) Single Source of Truth

> **Engineering & Compliance Contract:** All roadmap work must conform to [`AGENTS.md`](./AGENTS.md) — modular monolith boundaries (`core_*` vs `mod_*`), PostgreSQL RLS, append-only SHA-256 hash-chained `core_audit.ledger`, mandatory HITL staging for AI outputs, and zero-trust / post-quantum security controls.

---

## Product Positioning & Competitive Edge (Dec 2026 CI Benchmark)

Symphony flips the legacy EHR model inside out: instead of bolting AI onto fragmented clinical and property silos, Symphony is an **AI-native clinical + property orchestration platform** backed by strict tenant Row-Level Security (RLS), append-only SHA-256 hash-chained `core_audit`, RxNorm/openFDA clinical grounding, and mandatory human-in-the-loop (HITL) approval gates.

### 5 Move-In / Move-Out Differentiators
Tracked against **August Health, PointClickCare, Yardi, ALIS, and ElderMark**:

| # | Differentiator | Target Phase | Status |
|---|---|---|---|
| 1 | **Signed lease = resident record auto-everywhere** (eMAR + pharmacy feed + care-level billing + unit occupied) | Phase 2 | `[ ]` Planned |
| 2 | **Cross-department Move-In task orchestration** with contributors & dependency gates | Phase 2 | `[ ]` Planned |
| 3 | **One-click Move-Out** (notice → prorated invoice → bed freed → pharmacy DC alert → exit survey → make-ready) | Phase 2 | `[ ]` Planned |
| 4 | **Native version-controlled e-signature & resident binder** | Phase 2 | `[ ]` Planned |
| 5 | **Move-out risk → automated save & waitlist backfill workflow** | Phase 2 | `[ ]` Planned |

---

## Phase 1 — Clinical Core, Med Pass, Reports & Architecture Hygiene *(Current)*

### Completed Milestones (Pass 1 / Pass 2C)
- [x] Lyric AI order parsing + clinician attestation workflow
- [x] Companion order split handling
- [x] Related orders filter
- [x] `TaperStepper` multi-step taper schedule builder
- [x] Custom Vitals catalog
- [x] Order Schedule Editor + `weekly_weekdays` migration (`026`)
- [x] RBAC Raycast Command Palette backed by `GET /api/v1/search`
- [x] Centered `LinkAndAcceptDrawer` for intake review & acceptance

### Drift Guardian Remediations (Compliance & Security Hygiene)
- [x] Attach `core_audit.fn_audit_row_change()` trigger to `core_settings.org_ai_settings` and audit migrations `019`–`026` for complete audit trigger coverage
- [ ] Remove hardcoded dev persona credentials from source and tests (`auth.py`, `LiveAuthSignInCard.tsx`, `test_platform_and_geo.py`)
- [ ] Keep `passkey-login` strictly dev-gated (enforce WebAuthn / Passkey verification in non-dev environments)
- [ ] Add automated CI checks for audit trigger coverage on new tables, credential hygiene, and `core_*` / `mod_*` import boundaries

### Med Pass & Medication Reports
- [x] Shift-window Med Pass cards (due now, overdue, shift-scoped execution)
- [x] Live hold-rule enforcement during administration
- [x] `vital_definition_id` persistence on vitals-gated administrations and orders
- [x] PRN follow-up scheduling, reminders, and effectiveness documentation
- [x] Controlled substance witness & Argon2id PIN SoD enforcement (`witness_id != clinician_id`)
- [x] Monthly MAR grid (full calendar administration history)
- [x] Governed medication reports via `core_reports`: Exception, PRN, Controlled Substance, and Vitals reports (with `SET TRANSACTION READ ONLY`, RLS, role masking, and `PHI_READ` + `REPORT_EXPORT` ledger entries)

### Agent-Ready Hooks *(Built Inline During Med Pass & Reports)*
- [ ] Shared domain events emitted cleanly on state transitions:
  - [x] `inbound_order.received`
  - [x] `med_pass.missed_or_held`
  - [x] `prn.followup_overdue`
  - [ ] `resident.admitted`
  - [ ] `resident.discharged`
- [ ] First-class `Staged Drafts` model (building on `core_ai.staging_queue`):
  - [ ] `source`, `trigger_event`, `status` (`pending_review | approved | dismissed`), `reviewed_by`, and inline clinical/document citations
  - [ ] Mandatory clinician/operator approval before promotion to active clinical or operational tables

---

## Phase 2 — Unified Move-In / Move-Out Engine

Wire all five competitive differentiators into the shared domain-event bus (`mod_org_census` → `mod_ehr`, `mod_pharmacy`, `mod_property`, `mod_billing`, `mod_ticketing`) with full `core_audit` provenance:

- [ ] **Signed lease = resident record auto-everywhere:** Lease execution emits domain events that provision the resident chart, initialize eMAR profile, trigger pharmacy intake feed, activate care-level billing, and mark the unit occupied in one atomic orchestration
- [ ] **Cross-department Move-In task orchestration:** Structured checklists across Nursing, Property/Maintenance, Dining, Billing, and Family Onboarding with named contributors and dependency gates
- [ ] **One-click Move-Out:** Single governed workflow spanning notice → prorated final invoice → bed/unit freed → pharmacy discontinue (`DC`) alert → exit survey → make-ready room-turn checklist
- [ ] **Native version-controlled e-signature & resident binder:** Immutable signed packets (agreements, consents, care addenda) with version history, cryptographic proofs (`core_crypto`), and `core_audit` lineage
- [ ] **Move-out risk → automated save & waitlist backfill workflow:** Early risk signals trigger retention outreach tasks and pre-stage qualified waitlist candidates to minimize vacancy turn time

---

## Platform Governance — "Symphony Root Org" ("One Org to Rule Them All") *(Phase 1 / Phase 2 Governance)*

- [ ] **Symphony Root Organization (`org_type = 'platform'`):** Internal Symphony employees belong to the Symphony root org, governed by the exact same **Security & Access Policies** (password length/rotation/history, idle auto-lock, MFA) and **Role Matrix** (workspace visibility & capability toggles) used by customer orgs
- [ ] **Platform Today Hub:** When operating in the Symphony root org, the left-hand **Today** workspace surfaces operator action items (pending SOX access requests, zero-facility orgs needing onboarding, failed pharmacy feeds, and drift/audit alerts)
- [ ] **Strict Tenant Isolation & Effective Permissions:** Symphony staff live exclusively under **Symphony Teams & Scopes** (never in customer Staff Accounts). When switching into a customer org within their **Customer Corporation Scopes**, effective access is the intersection of their Symphony Role Matrix and the target org's enabled modules (preventing property-only Symphony staff from accessing clinical/eMAR PHI)
- [ ] **SOX / Break-Glass Gate:** Orgs with SOX protection enabled display a `SOX` indicator and require a formal Request Access / approval grant before switching in, stamping `sox_grant_id` on every `core_audit` ledger entry made during the session

### Facility Operations, Med Carts & Multi-Language Localization (`i18n`)
- [ ] **Custom Facility Shifts & Pass Windows:** Org-level default shift templates with per-facility overrides, midnight rollover handling (e.g., Night 22:00–06:00), configurable late/early grace windows, and facility default administration times for `BID`/`TID`/`QID`/`QHS`
- [ ] **Nursing Stations / Med Carts:** Decoupled from shifts so Night nurses can select multiple carts in one pass; residents auto-assigned by Unit/Wing/Room with optional per-resident cart override; controlled-substance counts anchored per cart at shift handoff
- [ ] **Full Multi-Language Localization (`i18n`) Per Supported Language:** Audit every language exposed in **Admin & Security > User Settings** (`en-US`, `en-GB`, `es`, `fr`, `ja`, `de`, `pt-BR`, `ko`), maintain a per-locale clinical/property terminology glossary (e.g., `en-US` *Med Cart / Community / Narcotic Count* vs. `en-GB` *Med Trolley / Care Home / CD Register* plus all other supported languages), keep facility regional units (`°F`/`°C`, `mg/dL`/`mmol/L`, date/24h format) tied to the facility profile, and enforce an automated CI key-parity check (`verify-locales.cjs`) so no language ships with missing translations

---

## Phase 3 — BYO-Model & "Create Your Own Agents" Builder

### Provider-Agnostic BYO-Model Gateway
- [ ] Tenant-configurable model routing via `core_settings.org_ai_settings` supporting **Claude, Gemini, OpenAI, and local/HIPAA-BAA endpoints** (respecting the 3 privacy routing tiers in `AGENTS.md`: Local/Edge, BAA-Covered Private, Zero-PHI/Dev)

### Non-Negotiable Agent Guardrails
- [ ] **Scoped Triggers + Read/Draft Permissions:** Agents subscribe only to explicit domain events and operate with least-privilege read + draft-only scopes
- [ ] **Hard Approval Gates:** All clinical and financial mutations land in `Staged Drafts` / `core_ai.staging_queue` (`pending_review`) and require licensed clinician or authorized approver sign-off; models never write directly to active clinical or financial tables
- [ ] **Full SHA-256 `core_audit` Lineage:** Every trigger, prompt/model metadata reference, draft creation, citation, and human review decision is linked in the append-only hash-chained ledger

### Day-One Agent Templates
- [ ] **Move-In Readiness Checker** — verifies lease, care assessment, pharmacy profile, and room-ready status against move-in dependency gates
- [ ] **Controlled Substance & PRN Drift Watcher** — monitors missed/held passes, overdue PRN follow-ups, and narcotic count/witness anomalies
- [ ] **State Survey Prep Agent** — compiles read-only compliance binders, MAR exception summaries, and audit proofs across modules
- [ ] **Move-Out & Turnover Coordinator** — tracks notice-to-ready handoffs across billing proration, pharmacy DC alerts, and room-turn checklists

### Command Palette Integration
- [ ] On-demand agent triggers inside the Raycast `Cmd/Ctrl + K` Command Palette (RBAC-gated, context-aware for active resident/unit/facility)

---

## Phase 4 — Full UI/UX Overhaul & Refactor

- [ ] Decompose the `EmarModals.tsx` monolith into focused, maintainable feature components
- [ ] Unify the design system across **Clinical, Property, Reports, and Agent Review Queues** — standardizing on Symphony's canonical 3-Zone UI Shell (Top Whisper Bar, Slim Left Rail, Center Stage + Contextual Bottom Bar + Slide-Out Right AI Drawer), care-level presets (`IL`, `AL`, `MC`, `SNF`), and Warm Washi calm aesthetic
