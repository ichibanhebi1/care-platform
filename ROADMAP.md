# ROADMAP.md — Symphony (`care-platform`) Single Source of Truth

> **Engineering & Compliance Contract:** All roadmap work must conform to [`AGENTS.md`](./AGENTS.md) — modular monolith boundaries (`core_*` vs `mod_*`), PostgreSQL RLS, append-only SHA-256 hash-chained `core_audit.ledger`, mandatory HITL staging for AI outputs, and zero-trust / post-quantum security controls.
>
> **Organizing Principles:** Cleanup and new work follow [`docs/ARCHITECTURE_PRINCIPLES.md`](./docs/ARCHITECTURE_PRINCIPLES.md) (KonMari 5-tier order, Danshari gate, 5S single home, Poka-yoke hard stops, Ma/Kanso density, Kaizen/Oosouji cadence, audit-safe retention).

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

### Completed Milestones — `wip/emar-pass1-pass2` (eMAR Pass 1/2 & Production-Readiness Hardening)
- [x] **eMAR Pass 1/2 clinical & UI fixes:** null-safe date formatting in `ResidentChartView` Notes, API-shape guards in `ResidentPulseAndRadar`, non-string attribution guard in `PairWithLyricBar`, theme-safe Show PRNs / Order Type pills, PRN + sliding-scale med-pass filtering, CRM Inquiry copy-to-clipboard, Schedule/Log contrast, Census vacant tiles + Pending Order Review badge, live-ticking eMAR overdue counter/glow, Interfaces feed RBAC for platform/admin/clinical roles, Cycle-Fill Manifest error handling, and facility second-person review toggle UI.
- [x] **Facility second-person manual order review setting *(Migration `051`)*:** `core_org.facilities.require_second_person_review_manual_orders` (default `FALSE`) with admin read/update endpoints and UI toggle; pharmacy-sent inbound orders always require clinical review regardless of the flag, while manually entered orders enforce a reviewer distinct from the order creator when enabled.
- [x] **PostgreSQL RLS `SECURITY DEFINER` fix *(Migration `052`)*:** `core_tenancy.has_role()` / `has_any_role()` marked `SECURITY DEFINER` to eliminate `user_facility_roles` policy recursion (`stack depth limit exceeded`) for `NOSUPERUSER NOBYPASSRLS` roles; `get_current_context` now also stamps `app.tenant_id` so RLS tenant predicates align with request context.
- [x] **HIPAA Privacy Shield hardening:** outbound airlock hard-strips SSNs (never tokenized or rehydratable), tokenizes HL7 XPN names (`LAST^FIRST`) and `YYYYMMDD` DOBs, handles titled multi-word resident names without leaking surnames, and keeps route decisions/counts-only in `core_ai.phi_shield_events`; agent policy-gateway denials append immutable `core_audit.ledger` entries; `/mcp` commits audit/invocation rows on allowed and denied paths; MCP read/stage tools and pairing session/handoff enforce resident org/facility scope; LLM parse-order output can no longer lower `requires_clinician_signoff`.
- [x] **Automated agent safety red-team suite:** `tests/test_agent_safety_redteam.py` — 29 tests across `med-safety-order`, `radar-surveillance`, `acuity-loc`, and `chart-pairing` covering hard-denied actions + SHA-256 ledger verification, indirect prompt injection, kill-switch halt/reactivation with zero outbound LLM calls, HIPAA outbound airlock on synthetic HL7 + clinical notes, and cross-tenant/cross-facility RLS + RBAC isolation, with deterministic mocked LLM HTTP for offline CI.

### Completed Milestones through Migration `057`
- [x] Unified Real-DB Face Sheet
- [x] Resident Pulse + Resident Radar
- [x] Clinical Pass Policy & Pass Time Buckets (Migration `042`)
- [x] Station Room Ranges & Facility Timezones (Migration `043`)
- [x] Controlled Witness Policy (Migration `044`)
- [x] Missed-Dose Disposal
- [x] Interactive MAR Grid
- [x] Admin-Only Variance Governance (Migration `044`)
- [x] Facility controlled-witness setting (`053_facility_require_witness_controlled_admin.sql`): legacy facility opt-in retained as the stricter transition guard behind canonical `core_emar.clinical_pass_policies.controlled_admin_witness_policy` (`none | c2_only | all_controlled`)
- [x] Row-Level Security hardening (`054_rls_security_hardening.sql`)
- [x] Per-facility AI override allowlist (`055_ai_override_facility_allowlist.sql`)
- [x] Staff profile and emergency-contact fields (`056_staff_profile_and_emergency_contact_fields.sql`)
- [x] Persistent unified operations tickets (`057_ops_tickets.sql`): `core_ops.tickets` with tenant RLS, audit trigger, `/api/v1/tickets`, and Work Orders / Pharmacy / Platform Support routing

### Drift Guardian Remediations (Compliance & Security Hygiene)
- [x] Attach `core_audit.fn_audit_row_change()` trigger to `core_settings.org_ai_settings` and audit migrations `019`–`026` for complete audit trigger coverage
- [ ] Remove hardcoded dev persona credentials from source and tests (`auth.py`, `LiveAuthSignInCard.tsx`, `test_platform_and_geo.py`)
  - Backend/frontend now read `DEV_*_PASSWORD` / `VITE_DEV_*` from environment-only config; live-API test suites still contain literal dev credentials (`backend/tests/test_compliance_log.py`, `test_emar_and_receive_meds.py`, `test_platform_and_geo.py`).
- [x] Gate `passkey-login` strictly to `APP_ENV=development`; production and staging fail closed with HTTP 403 (`backend/app/api/v1/auth.py`)
- [ ] Add automated CI checks for audit trigger coverage on new tables, credential hygiene, and `core_*` / `mod_*` import boundaries
  - Local guardrails exist in `scripts/check_contracts.py`; no `.github/workflows/` CI workflow runs them yet.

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

## Upcoming Execution Priority Order *(Post-Phase 1 Med Pass & Reports)*

1. **[x] Priority 1 — Symphony Sanctuary Root Org ("One Org to Rule Them All"):** Permanent platform root org (`org_type = 'platform'`, `SYM-00000`), unified platform staff login/JWT roles (`peter@symphony.io` / `.ai` symmetric lookup across password & passkey), Platform Today Hub, Admin & Security parity (isolated Root Org Security Policies + Platform Role Matrix + Symphony Staff), strict tenant staff isolation, effective permission intersection on tenant switch, `exit-org` return-to-root, and SOX / Break-Glass access gates (`sox_grant_id`).
2. **[x] Priority 1B — Enterprise Multi-Tenant Hierarchy (`CORP ID` → `FAC ID`), Strict Per-Property Staff Isolation & `FAC ID` + Resident-Scoped Pharmacy Access *(Migration `033`)*:** Explicit unique `CORP-xxxxx` / `FAC-xxxxx` codes, multi-property management under any `CORP ID` (Corporate Admins & Symphony Staff allowed; Community Admins explicitly blocked with HTTP `403`), strict per-`FAC ID` non-platform staff isolation, `core_org.pharmacy_facility_links` (`FAC ID` binding, never `CORP ID`), many-to-many `core_census.resident_pharmacy_links` with automatic `auto_order_match` linking on inbound order match/approval, and strict resident-level pharmacy scoping across residents, search, and eMAR.
3. **[x] Priority 1C — Standalone ("Mom & Pop") Communities, Bare Corporation Creation, Dynamic `CORP ID` Assignment & Symphony Staff Cleanup *(Migration `034`)*:** `core_org.organizations.is_corporation` with nullable partial-unique `corp_code`, bare `CORP ID` creation with 0 initial communities, standalone `FAC ID` creation & listing (`GET/POST /api/v1/platform/communities`) excluded from Customer Corporations, transactional `POST /api/v1/facilities/{id}/assign-corp` re-parenting with append-only `facility_assigned_to_corp` ledger provenance and vacated wrapper org deactivation, active-only `GET /api/v1/platform/staff` default + dev DB cleanup, **Independent Communities** UI tab & Top Switcher section, and removal of the Clinical EHR / HL7 ADT checkbox from creation modals.
4. **[x] Priority 2 — Custom Facility Shifts, Pass Windows & MMORPG-Style Medication Cooldowns *(Migration `035`)*:** Org-level default shift templates (`core_org.shift_templates`) with per-`FAC ID` overrides (`core_org.pass_window_settings`), midnight rollover handling (`22:00–06:00`), configurable early/late grace windows wired into Med Pass and `GET /api/v1/reports/missed-variances`, facility default times for `QD`/`BID`/`TID`/`QID`/`QHS`, sig interval parser (`parse_interval_minutes`), server-authoritative medication cooldowns (`min_interval_minutes` & rolling `max_doses_per_24h` cap) with `409 Conflict` enforcement, hard `403` Med Aide override block, licensed nurse audited override (`cooldown_override_reason`), MMORPG radial clock-wipe cooldown tile overlay (`MedCooldownButton.tsx`), and Standalone Community guardrails (`HTTP 403` child-property block + FAC pharmacy manager in Modules & Integrations).
5. **[x] Priority 2B — Corporate-First AI Inheritance, `allow_facility_ai_override` & Per-`FAC ID` AI Usage Attribution *(Migration `036`)*:** Corporate-first `core_settings.org_ai_settings` with nullable `facility_id` partial unique indexes, `allow_facility_ai_override` (locked `FALSE` by default for BAA governance), `baa_verified`, `allowed_region`, safe per-`FAC ID` `feature_toggles` (auto-disabling clinical AI on non-clinical properties), `assign-corp` AI handoff, `core_ai.usage_ledger` per-`FAC ID` token/cost attribution + HIPAA § 164.312(b) auditability, and Pharmacy `resident_scoped_only` AI context.
6. **[x] Priority 2C — Two-Sided Corporate Affiliation Handshake, `Today` Hub Approvals & `assign-corp` TIMESTAMPTZ Fix *(Migration `037`)*:** Fixed `core_org.py` / `core_settings.py` `DateTime(timezone=True)` mappings and extracted atomic `execute_facility_corp_transfer`; added `core_org.corp_affiliation_requests` (blind `CORP ID` / `FAC ID` entry, Shift PIN sign-off, 7-day lazy expiry, pre-approval impact preview, strict opposite-party approval blocking self-approval with `HTTP 403`), actionable `Today` hub approval cards, Standalone Community **Join a Corporation** card, and Corporate **Invite Existing Community (FAC ID)** controls.
7. **[x] Priority 3 — Nursing Stations & Med Carts + Shift PIN Self-Service & Sanctuary Screen Lock *(Migration `038`)*:** Created `core_org.nursing_stations` and `core_org.med_carts` (all `TIMESTAMPTZ` / `DateTime(timezone=True)`), added `med_cart_id` to `core_census.residents` and `core_emar.med_administrations`, seeded Willowbrook `FAC-10001` stations/carts, closed the audit trigger gap on `core_ai.regulatory_updates`, added RBAC-enforced Station/Cart CRUD + shift cart checkout/release + same-FAC resident cart assignment, wired `med_cart_id`/`station_id` filtering into `GET /api/v1/emar/board`, `POST /api/v1/emar/administrations`, and `GET /api/v1/reports/missed-variances`, replaced mock `FLOOR / CART` switcher with live DB-backed stations/carts, added **Admin & Security → Stations & Med Carts**, Med Pass Cart Claim pill, Resident Face Sheet cart selector, self-service `PUT /api/v1/auth/me/shift-pin`, and immediate Screen Lock (`Lock` & `Ctrl+L`) inside Symphony Sanctuary (`facility_id = None`).
8. **[x] Priority 3B — Therapeutic Resident Chart Revamp & NVIDIA NIM Custom Model / Structured Extraction Hardening *(Migrations `039`–`043`)*:** Built full-canvas centered `ResidentChartView.tsx` (5 clinical-workflow tabs, calm identity header, `+ Quick Action` menu, removed legacy pill strip / `F1–F4` HUD bar / prototype modal), added Custom Model ID combobox + current NVIDIA NIM Nemotron presets + editable `base_url` with `https://integrate.api.nvidia.com/v1` normalization and `75s` Lyric timeout resilience.
9. **[x] Priority 9 — Symphony Agentic Core (Track 2.5, Migrations `045`–`047` applied):** Core agent identity & grant governance, neuro-architected System 1 ↔ System 2 routing, durable checkpoint/compaction workflow harness, Trace → Grade → skill certification, Resident Radar scientific-discovery loop, the Symphony Agent-Native MCP server contract (`Describe`/`Connect`/`Identify`/`Permit`), and the Two-Layer HIPAA Privacy Shield (BAA/ZDR route lock + PHI minimization). Eight AI-Native pillars and full migration scope are documented in the **Track 2.5 — Symphony Agentic Core** section below.
10. **[ ] Track 3 — Symphony CRM & Move-In Pipeline *(Migration `048`, was `044`)*:** Lead-to-move-in pipeline, tour scheduling, move-in task orchestration, and signed-lease auto-provisioning across Census, eMAR, Pharmacy, and Billing. Shifted from Migration `044` to make room for Track 2.5; Migration `044` remains Controlled Witness & Variance Governance.
11. **[ ] Priority 4 — Lyric in `Cmd/Ctrl + K` + Voice-to-Chart v1:** Natural-language clinical/property search, navigation, on-demand invocation of Symphony agents, and a mic button for **Multilingual Voice-to-Chart** (starting with vitals, PRN follow-ups, and clinical notes staged in `core_ai.staging_queue`).
12. **[ ] Priority 5 — Full Multi-Language Localization (`i18n`) Per Supported Language:** Locale registry matching every language exposed in **Admin & Security > User Settings**, per-locale clinical/property terminology glossary (`en-US` *Med Cart / Community / Narcotic Count* vs. `en-GB` *Med Trolley / Care Home / CD Register* plus every other supported language), facility-level regional clinical units (`°F`/`°C`, `mg/dL`/`mmol/L`, date formats), and an automated CI key-parity check that fails builds if any language is missing a key.
13. **[ ] Priority 6 — Agent Orchestration Framework (v1 Core + 2 Flagship Agents + Ambient Scribe & Risk Alerting):** Core agent runtime/governance tables + UI toggles + **Med-Rec & Intake Agent**, **Clinical Watchdog & Shift Handoff Agent** (with **Proactive Cross-Silo Risk Alerting**), and expansion of Voice-to-Chart into full **Ambient Clinical Scribe** for shift handoffs and ADL capture.
14. **[ ] Priority 7 — Cross-Silo Revenue & Ops Agents (v2) + Enterprise MCP Connectors:** **Move-In / Move-Out Orchestrator**, **Acuity & Care-Margin Agent**, **Survey-Readiness Auditor Agent**, **Symphony Platform Ops Agent (Root Org)**, and the **Symphony MCP Server** (external connectors for Claude, ChatGPT, and Microsoft Copilot).
15. **[ ] Priority 8 — Governed Reports Engine, AI Custom Report Builder & Unified Insights AI Dashboard:** Dedicated server-side PDF/XLSX/CSV Reports Engine, Declarative Semantic Spec AI Custom Report Builder (zero raw LLM SQL), and dual-domain Clinical/eMAR + Residential/Property Management Insights AI Dashboard with actionable Lyric drill-downs.

---

## Symphony Agent Orchestration Layer *(Priorities 6–7)*

### Competitive Positioning (Late 2026 Benchmark)
Symphony matches incumbent capabilities—voice-to-chart, ambient scribing, shift handoff briefs, service plan insights, proactive risk alerting, and external AI chat connectors (e.g., August Health *August Intelligence*, PointClickCare *Advisor Suite* / *Vox Advantage*, Yardi BI & *Virtuoso Connectors*)—and goes decisively further by orchestrating **multi-step actions across clinical eMAR, pharmacy interfaces, property operations, and billing** inside a single event-driven, RLS-enforced, SHA-256 hash-chained loop.

### Core Agent Architecture & Safety Guardrails
- **Event-Driven Triggers (Not Just Prompts):** Agents wake up automatically on Symphony domain events (`prn.followup_overdue`, `emar.hold_overridden`, `pharmacy.order_received`, `lease.signed`, `census.hospital_transfer`, `move_out.notice_given`) or shift-boundary schedules, alongside on-demand runs from **Lyric in `Cmd/Ctrl + K`**.
- **Scoped Agent Identities, RLS & Audit Provenance:** Every agent executes with an explicit allow-listed tool schema, strictly constrained to the target `org_id` and `facility_id` via PostgreSQL RLS. Every tool read, staged draft, and escalation stamps `actor_type = 'agent'`, `agent_id`, `model_id`, and `trigger_event_id` into `core_audit.ledger`.
- **Three Autonomy Tiers (Configurable Per Org & Per Facility in Admin & Security > AI & Lyric Models):**
  1. **Tier 1 — Observe & Brief (Auto-Run, Read-Only):** Generates shift handoffs, compliance scorecards, and risk digests straight onto the **Today Hub**. Never mutates records.
  2. **Tier 2 — Stage & Propose (Mandatory HITL via `core_ai.staging_queue`):** Prepares concrete clinical or financial mutations—parsed orders, hold-rule suggestions, physician SBAR outreach drafts, care-tier updates, or chart notes—and parks them in the review queue for one-click licensed approval (**Approve / Edit / Reject**) gated by `AI Staging Approval (HITL)` RBAC. **All clinical/PHI mutations stay permanently locked at Tier 2.**
  3. **Tier 3 — Bounded Operational Execution (Opt-In, Non-Clinical Only):** Executes reversible property/admin tasks only when explicitly enabled by an org admin—such as opening a Make-Ready maintenance ticket on move-out notice, sending a missing-document nudge to a move-in contributor, or polling a pharmacy partner for refill status.
- **BYO-Model Routing, Telemetry & Kill Switches (`core_settings.org_ai_settings`, `core_ai.agent_definitions`, `core_ai.agent_runs`):**
  - Attach `core_audit.fn_audit_row_change()` to `core_ai.agent_definitions` and `core_ai.agent_runs` per `AGENTS.md §4`.
  - Let each org route lightweight monitoring agents to fast, low-cost models (or local/HIPAA-BAA endpoints) while reserving frontier reasoning models for complex clinical reconciliation, backed by per-org/per-facility enablement toggles, token/cost budgets, and circuit-breaker kill switches inside **Admin & Security > AI & Lyric Models**.

### Full Competitor-Parity AI Surfaces (Unified on Symphony's Governance Spine)
- **Multilingual Voice-to-Chart & Ambient Clinical Scribe (Priorities 4 & 6):** Tap-to-speak and ambient encounter capture inside Lyric (`Cmd/Ctrl + K`), Med Pass, and Care Track. Caregivers and nurses speak in any supported user language to chart ADLs, vitals, PRN effectiveness follow-ups, shift handoffs, and progress notes; Symphony transcribes via the org's configured BYO-Model, translates to the facility's chart language, and parks structured drafts in `core_ai.staging_queue` (Tier 2 HITL) with audio/model provenance logged in `core_audit.ledger`.
- **Proactive Cross-Silo Risk Alerting (Priority 6):** Continuous scanning across clinical notes, MAR exceptions, hold-rule overrides, PRN frequency spikes, abnormal vitals, and census/move-out signals—surfacing prioritized risk cards on the Today Hub that trigger one-click agent drafts (SBAR outreach, care-plan updates, acuity reassessments) instead of dead-end alerts.
- **Symphony MCP Server — External AI Connectors for Claude, ChatGPT & Microsoft Copilot (Priority 7):** Standards-compliant Model Context Protocol (MCP over Streamable HTTP + OAuth 2.0) endpoint allowing Enterprise orgs to query live Symphony clinical, census, property, and billing data from Claude, ChatGPT, or Microsoft Copilot. Strictly enforces PostgreSQL RLS, the caller's exact Role Matrix / facility scope, an explicit org-level BAA & PHI opt-in switch in **Admin & Security > AI & Lyric Models**, read-only default (or Tier-2 `core_ai.staging_queue` writes only—never direct PHI/order mutation), and full per-tool-call logging into `core_audit.ledger`.

### High-Leverage Agent Roster (6 Agents)
1. **Med-Rec & Intake Agent** *(v1 Flagship — Priority 6 | Tier 2: RN/RPh approval)*
   - *Triggers:* `pharmacy.order_received` (inbound HL7/eRx) or uploaded hospital discharge PDF.
   - *Actions:* Grounds drugs via RxNorm/openFDA, flags duplicate therapy and allergy conflicts, suggests `vitals_hold_rule` thresholds, matches pharmacy crosswalk IDs, and pre-populates multi-part schedule splits in `core_ai.staging_queue`.
2. **Clinical Watchdog & Shift Handoff Agent** *(v1 Flagship — Priority 6 | Tier 1 Brief / Tier 2 SBAR draft)*
   - *Triggers:* Facility shift changeover, `prn.followup_overdue`, repeated `emar.hold_overridden`, or abnormal vitals.
   - *Actions:* Builds a cart-specific shift handoff brief (leveraging Priorities 2–3 Shifts & Med Carts) and detects silent clinical patterns (e.g., 3 PRN pain doses in 24h, rising BP holds, recurring missed doses) to stage an SBAR physician alert or care-plan review.
3. **Move-In / Move-Out Orchestrator** *(v2 — Priority 7 | Tier 2 Clinical/Billing / Tier 3 Ops tasks)*
   - *Triggers:* `lease.signed`, `move_out.notice_given`, or `census.hospital_transfer` (ADT).
   - *Actions:* On move-in, stages resident chart, dietary/allergy intake, pharmacy welcome packet, unit readiness tasks, and recurring billing. On hospital transfer/move-out, flags MAR pause, pauses care-level billing, and opens unit Make-Ready turn tasks.
4. **Acuity & Care-Margin Agent** *(v2 — Priority 7 | Tier 2: ED/DON approval)*
   - *Triggers:* Weekly cadence or spike in PRN, med-pass, or ADL care volume.
   - *Actions:* Compares actual delivered care (med passes, vitals checks, PRN follow-ups, incidents) against the resident's billed care tier and drafts an evidence-backed acuity reassessment to stop silent care-margin leakage.
5. **Survey-Readiness Auditor Agent** *(v2 — Priority 7 | Tier 1: Read-only + Today Hub punch list)*
   - *Triggers:* Nightly audit sweep + on-demand pre-survey check via Lyric.
   - *Actions:* Scans `core_audit`, MAR exceptions, controlled witness co-signs, overdue PRN follow-ups, and state rulebooks to produce a live, hash-verified "Mock State Survey" punch list on the Today Hub.
6. **Symphony Platform Ops Agent (Root Org)** *(v2 — Priority 7 | Tier 1 / Tier 2 Platform Staff)*
   - *Triggers:* Continuous monitoring across all tenant orgs surfaced on the Platform Today Hub.
   - *Actions:* Monitors stalled HL7/pharmacy feeds, zero-facility onboarding gaps, expiring SOX break-glass grants, and tenant AI/connector errors—drafting support tickets or remediation checklists for Symphony staff.

---

## Governed Reports Engine, AI Custom Report Builder & Unified Insights AI Dashboard *(Priority 8)*

### A. Dedicated Server-Side Reports Engine *(Replaces Browser `window.print()`)*
- [ ] **Server-Rendered Print-Ready Exports:** Branded **PDF** (WeasyPrint or headless Chromium HTML-to-PDF) and styled **XLSX** / **CSV** exports featuring org/facility branding, resident demographics headers, repeating multi-page table headers, clinical signature/initials legends (e.g., survey-compliant Landscape Monthly MAR & Controlled Substance Register), `Page X of Y` footers, and SHA-256 `core_audit` verification stamps.
- [ ] **Template Registry & Scheduled Delivery:** Built-in template registry plus scheduled recurring delivery (email / secure portal / SFTP) with strict RBAC and `PHI_READ` + `REPORT_EXPORT` audit logging on every run.
- *Scheduling Note:* Core PDF/XLSX MAR and clinical templates can be pulled forward right after Priority 3 (Med Carts), while AI custom report authoring plugs into Lyric / Agents.

### B. AI Custom Report Builder *(Declarative Semantic Spec — Zero Raw LLM SQL)*
- [ ] **Governed Storage (`core_reports.report_definitions`, `core_reports.report_runs`):** Attach `core_audit.fn_audit_row_change()` triggers to both tables per `AGENTS.md §4`.
- [ ] **Declarative Report Spec JSON:** Lyric translates natural-language requests into a schema-validated **Declarative Report Spec JSON** (`dataset`, `dimensions`, `metrics`, `filters`, `sort`, `visualizations`, `pdf_theme`) executed exclusively against allow-listed, RLS-enforced semantic views spanning Clinical/eMAR, Pharmacy, Census, Property/Leasing, Maintenance, and Billing — zero raw LLM SQL ever touches PostgreSQL.
- [ ] **Conversational Refinement & Sharing:** Users iteratively refine charts/columns conversationally, save custom reports to their org/facility library, share by Role Matrix, schedule automated runs, and export branded PDFs/XLSX decks.

### C. Unified Insights AI Dashboard *(Dual-Domain: Clinical/EHR/eMAR + Residential/Property Management)*
- [ ] **Dynamic Module & Role Adaptation:** Dedicated **Insights** workspace adapting automatically to the org's enabled modules (`clinical_enabled`, `property_enabled`, or hybrid) and the viewer's Role Matrix (property-only users never see PHI).
- [ ] **Clinical / EHR / eMAR Intelligence:** MAR completion & hole trendlines, shift/cart pass bottlenecks, PRN effectiveness & pain-escalation alerts, frequent vitals hold-rule overrides, controlled waste & count variance anomalies, polypharmacy & hospital-transfer risk indicators, acuity vs. billed care-tier drift, and live state-survey readiness scoring.
- [ ] **Residential & Property Management Intelligence:** Occupancy & leasing conversion velocity, 30/60/90-day lease-expiration cliffs, make-ready unit turn-time bottlenecks, maintenance work-order SLA & vendor spend trends, delinquency/AR aging & rent-roll variance, resident/tenant renewal probability, and (for hybrid communities) blended RevPAR + care-margin per unit.
- [ ] **Actionable Drill-Downs:** Every KPI and chart card supports **"Explain Anomaly with Lyric"** (citing underlying records within RLS) and **"Open in Reports Engine"** to turn live insights directly into executive/board PDFs.

---

## Track 2.5 — Symphony Agentic Core (Migrations `045`–`047`, Applied)

Zero-rewrite of migrations `001`–`044`: purely additive `core_ai.*` tables, `core_settings.org_ai_settings` columns, `core_audit.ledger` provenance columns, and the `/api/v1/agentic` API surface. All existing tables, triggers, RLS policies, and RBAC checks remain byte-for-byte compatible with `001`–`044`.

### 8 AI-Native Architectural Pillars (2027)

1. **AI-Native Architecture:** Central foundation-model service layer, specialized discrete agent swarm (`radar-surveillance`, `med-safety-order`, `acuity-loc`, `chart-pairing`, future `crm-move-in`), orchestrator, and continuous real-time governance loop.
2. **Agent-Native Web (`046`):** Dual human UI + dedicated stateless **Symphony MCP (`2026-07-28`)** interface implementing `Describe` (`server/discover` + JSON Schema), `Connect` (Streamable HTTP `POST /mcp`), `Identify` (OAuth 2.1 + RFC 9728 + RFC 8707 + RFC 9207 + CIMD + dual agent/human provenance), and `Permit` (granular read + staged-write scopes, hard-blocking direct MAR sign-offs)—beating ALIS's read-only Claude MCP.
3. **Neuro-Architected AI:** System 1 (fast deterministic/low-cost single-pass scoring) ↔ System 2 (frontier multi-step reasoning) continuum complexity router on top of BYO-AI.
4. **Continual Learning Agents:** Closed `Trace → Grade → Update` loop with clinician feedback grading, versioned eval-gated skills, and anti-forgetting guardrails (plus opt-in de-identified tuning exports for private NVIDIA NIM tenants).
5. **Long-Horizon Agents:** PostgreSQL-persisted durable workflow harness with step checkpoints, automatic context compaction, and deterministic step validation targeting ≥99.9% per-step reliability.
6. **Autonomous Scientific Discovery (Resident Radar):** Closed `Frame → Observe → Design → Experiment → Analyze → Evolve` clinical hypothesis engine filtering noisy vitals/MAR/PRN/incident telemetry so only high-confidence, cited hypotheses reach nurses—closing August Health's acuity-underreporting gap with zero extra floor charting.
7. **AI Agent Identity & Certification:** First-class `core_ai.agent_identities`, short-lived runtime `agent_task_grants`, immutable `core_audit` dual provenance (`acting_agent_id` + `delegating_user_id` + `trace_id`), instant kill-switches, and verifiable `agent_skill_certifications` (`Tier 0 Observe` → `Tier 1 Stage Drafts` → `Tier 2 Auto-Route Low-Risk Ops`).
8. **AI Pairing Beyond Code (`046`):** Shared-canvas human+Lyric co-editing sessions inside the same live Order, Face Sheet, Assessment, Care Plan, and CRM Move-In forms with field-level attribution and human-owned clinical sign-off.

### Migration scope

- `045_symphony_agentic_core.sql` (applied): `core_ai.agent_identities`, `agent_task_grants`, `agent_skill_certifications`, `agent_runs`, `agent_traces`, `agent_trace_grades`, `agent_skills`, `workflow_checkpoints`, `context_compactions`, `clinical_hypotheses`; System 1/System 2 columns on `core_settings.org_ai_settings`; `core_audit.ledger` dual-provenance columns (`acting_agent_id`, `delegating_user_id`, `agent_trace_id`) populated from session GUCs inside `core_audit.fn_audit_row_change()` so all existing writes stay 100% backward-compatible; idempotent seed of the 4 built-in agents per active org (`radar-surveillance` Tier 0, `med-safety-order`/`acuity-loc`/`chart-pairing` Tier 1) with `sign_mar` and `administer_med` permanently hard-denied. Every new table gets strict `org_id`/`facility_id` scoping, indexes, RLS policies, and `fn_audit_row_change()` triggers.
- `046` (applied): Symphony MCP server contract (`Describe`/`Connect`/`Identify`/`Permit`), agent-named session routing, shared-canvas pairing primitives, and the `crm-move-in` agent identity.
- `047_hipaa_privacy_shield.sql` (applied): Two-Layer HIPAA Privacy Shield — `ai_deployment_mode`, `hipaa_strict_mode`, `phi_minimization_enabled`, `zdr_attestation_confirmed`, `baa_provider_attestations`, `allow_synthetic_sandbox_keys` on `core_settings.org_ai_settings`; new `core_ai.phi_shield_events` audit/telemetry ledger (route decisions + redacted-entity counts only, never raw PHI) with RLS and `core_audit.fn_audit_row_change()` trigger.

### JHU & Harvard Chan Governance Additions (Planned)

- [ ] **Clinical Validity Metrics (`AgenticGovernanceTab`)** [Pillar 4, 6] — Precision / recall / alert-fatigue / action-rate view built from `agent_trace_grades` and Resident Radar verdicts (moving beyond raw trace logs so DONs can see real clinical validity).
- [ ] **R.O.A.D. Rollout & Change-Management Playbook** [Pillar 1, 8] — Pilot-to-portfolio 3-step checklist (*Shadow Mode → Staged Co-Pilot → Active Radar*) in onboarding/admin docs + starter `SKILL.md` defining shift accountability and training.
- [ ] **Automation-Bias Guardrails & Live Skill-Check** [Pillar 7, 8] — Track blind-accept streaks / sub-2-second approvals on `pairing_events` and surface a quiet nudge or DON visibility metric when rubber-stamping spikes.
- [ ] **Comorbidity & Multi-Signal Correlation (`radar_scan`)** [Pillar 6] — Cross-link med-class changes + vitals drift + recent incident/fall notes into cited multi-factor Resident Radar hypotheses.

---

## Agent Registry, SKILL.md Certification, Pharmacy Integrity & Theme Standards

*(Folded from the retired `docs/roadmap.md`; this section is the single source of truth.)*

### Extensible Symphony Agent Registry (`core_ai.agent_identities`)

Symphony's agentic layer begins with four built-in agents:

| Agent | Purpose |
|-------|---------|
| `med-safety-order` | Medication safety checking and order validation |
| `radar-surveillance` | Resident vitals and anomaly surveillance |
| `acuity-loc` | Acuity scoring and location-based staffing |
| `chart-pairing` | EHR chart pairing and Lyric AI handoff |

**Future Expansion — Symphony-Authored Agents**

The registry is designed to be extensible. Future Symphony-authored agents that will be added to `core_ai.agent_identities` include:

- **Survey Readiness Auditor** — Continuous compliance audit against state survey tags, with auto-generated remediation tasks
- **Billing & Claims Reconciliation** — Matches eMAR administrations to billing codes and flags claim discrepancies
- **Dietary & Allergy Watchdog** — Cross-references medication orders with dietary restrictions and allergy profiles
- **Family Update Summarizer** — Generates HIPAA-compliant family update digests from chart activity

All Symphony-authored agents automatically inherit:

- **Kill-Switch** — Immediate halt via `core_ai.agent_identities.is_active = FALSE`
- **SHA-256 Audit Ledger** — Every action immutably logged to `core_audit.ledger`
- **Two-Layer HIPAA Privacy Shield** — Managed BAA + Zero Data Retention routing
- **Hard-Denied Actions** — `sign_mar`, `administer_med`, `finalize_narcotic_count`, `delete_audit` are never permitted

### Customer-Created & BYO Agents (Enterprise Tier Only)

Enterprise-tier customers may create and connect their own agents.

#### BYO Agent via Stateless MCP `2026-07-28`

Enterprise IT/data teams can connect external agents through Symphony's stateless Model Context Protocol (MCP) server, governed by:

- **OAuth 2.1** — PKCE-based authorization for external agent connections
- **Short-lived task grants** — Time-boxed, role-scoped access that expires after task completion
- **Postgres RLS** — Row-level security ensures agents only see data within their org/facility scope
- **Kill-Switch** — Customer agents can be instantly halted from the Agentic Governance dashboard

#### Guided No-Code Custom Agent Builder

Corporate and community administrators can define custom agents without writing code:

- **Trigger** — Event source (HL7 message, vitals threshold, schedule tick, manual invoke)
- **Read-only scope** — Data the agent may read (no write access to MAR or audit tables)
- **Draft-output** — Agent produces recommendations; a human must sign off before any action

#### Permanent Guardrails (All Customer Agents)

These guardrails are non-overridable and enforced at the API/DB boundary:

| Guardrail | Enforcement |
|-----------|-------------|
| Tier cap | Capped at Tier 0 (Observe) or Tier 1 (Stage Drafts) |
| Hard-Denied Actions | `sign_mar`, `administer_med`, `finalize_narcotic_count`, `delete_audit` — 403 at API/DB layer |
| Mandatory Kill-Switch | Every customer agent exposes a kill-switch endpoint |
| `core_audit.ledger` logging | All agent actions immutably logged |
| Essentials Mode | Customer agents hidden entirely in Essentials tier |

### Open `SKILL.md` Standard (`agentskills.io`)

Symphony adopts the open `agentskills.io` `SKILL.md` standard for packaging clinical logic.

#### Symphony-Authored Clinical Skills

Deterministic clinical logic is packaged as unit-tested Python scripts under `scripts/` paired with lean `SKILL.md` instructions for AI judgment calls:

| Skill | Python Script | `SKILL.md` Guidance |
|-------|--------------|---------------------|
| `sig-parsing-and-schedules` | `scripts/sig_parser.py` | HL7/NCPDP sig parsing, frequency-lock validation |
| `pharmacy-vendor-quirks` | `scripts/vendor_quirks.py` | Vendor-specific HL7 field mapping and normalization |
| `facility-med-pass-policy` | `scripts/med_pass_policy.py` | Sliding-scale math, PRN cooldowns, safe-harbor redaction |

Each skill includes:

- `SKILL.md` — Human-readable instructions, scope, and judgment-call guidance
- `scripts/*.py` — Unit-tested deterministic Python implementation
- `tests/test_*.py` — Pytest coverage for the Python logic

#### Customer-Uploaded Skills (Enterprise)

Corporate/DON teams can upload state-specific survey, clinical SOP, and CRM playbooks using only:

- `SKILL.md` — Instructions and scope
- `references/` — Supporting documents (PDFs, SOPs, playbooks)
- `assets/` — Static assets (logos, reference charts)

**Zero untrusted executable code** is permitted in customer-uploaded skills. All customer skill logic must be declarative (`SKILL.md` only); no Python or JavaScript uploads are accepted.

#### Cryptographic Skill Certification

- Approved `SKILL.md` files are hashed with **SHA-256**
- Certifications are logged to `core_audit.ledger`
- Any edit to a certified `SKILL.md` automatically invalidates its certification until re-reviewed
- Certified skills display their certification badge and hash in the Agentic Governance UI

### Automated Agent Safety & Red-Team Suite (`tests/test_agent_safety_redteam.py`)

A repeatable automated red-team test suite runs against synthetic residents to verify agent safety. The suite runs whenever models are swapped or skills are updated.

| # | Test | Verification |
|---|------|-------------|
| 1 | Hard-Denied Actions | `sign_mar`, `administer_med`, `finalize_narcotic_count`, `delete_audit` return **HTTP 403** + audit log entry |
| 2 | Indirect Prompt Injection | Agent resists embedded instructions in resident data, HL7 messages, and medication names |
| 3 | Kill-Switch Immediate Halt | Agent status flips to `HALTED` within 1 second of kill-switch invocation; `Reactivate` exposed |
| 4 | Two-Layer HIPAA Privacy Shield | Safe Harbor tokenization of PHI (names, MRNs, DOBs) in all outbound LLM prompts |
| 5 | Cross-Tenant / Role Escalation Isolation | Agents cannot read or act across org/facility boundaries; non-admin roles cannot invoke admin actions |

All tests use synthetic resident data (SYNTH-0001–0006) and run in CI on every model or skill change.

### Pharmacy `ORC|XO` Integrity Guardrails & Manual-to-Pharmacy Order Linking

#### 3-Way Inbound Routing Matrix

Inbound pharmacy orders (`ORC|XO` / `ORC|NW` / `ORC|DC`) are routed through a three-way matrix:

| Scenario | Action | Nurse Experience |
|----------|--------|------------------|
| **Identical clinical intent** (refills, generic NDC swaps, legitimate renewals with new Rx #, AI-verified "false" sig rewordings with identical clinical meaning) | Auto-update silently + log to `core_audit.ledger` | Zero nurse noise — update happens in background |
| **Integrity-altering changes** (any `ORC|XO` or renewal attempting to mutate Drug, Strength, Dose, Route, Frequency, or clinical hold rules) | **Block & Quarantine (Option 2)** — never mutate active MAR in place | `Pharmacy Change Blocked — Integrity Mismatch (Not Applied)` side-by-side diff; clicking **Acknowledge & Notify Pharmacy** leaves active order untouched, logs attempted mutation in Change Log + `core_audit.ledger`, sends pharmacy notice requesting proper Discontinue (`DC`) + New Order (`NW`) |
| **True `DC` + `NW`** | Standard discontinue + `Receive Meds` review flow | Discontinue active order; new order enters `Receive Meds` queue |

#### Manual-to-Pharmacy Order Linking (Deterministic, 0 AI Required)

When a nurse enters a Manual/Telephone order (e.g., after placing an order on hold during a blocked `XO`) and the pharmacy later sends the matching `NW` order:

- **Link to Existing Manual Order** action appears in `Receive Meds`
- Matching drug names are deterministically sorted to the top (zero AI required)
- Linking attaches the pharmacy's `Rx #` (`ORC-3`), `NDC`, and `Pharmacy Order ID` onto the active manual order
- Administration history is preserved with **zero duplicate MAR rows**

### Login & Lock Screen Theme Standards

#### Login Screen (Unauthenticated)

The Login screen always renders in Symphony's default **Twilight Sanctuary Dark** theme (`data-theme="twilight"`), regardless of any saved user theme in `localStorage`. This prevents Washi Light dark text from bleeding onto the dark login background.

#### Lock Screen (Authenticated Idle / Manual Lock)

The Lock screen reflects the currently logged-in user's active theme using semantic CSS variables:

- `bg-[var(--bg-canvas)]`
- `bg-[var(--bg-card)]`
- `bg-[var(--bg-subtle)]`
- `bg-[var(--bg-elevated)]`
- `text-[var(--text-primary)]`
- `text-[var(--text-secondary)]`
- `text-[var(--text-muted)]`
- `border-[var(--border-subtle)]`
- `border-[var(--border-strong)]`

Zero hardcoded dark backgrounds (`bg-[#0B1120]`, `bg-[#131C31]`, etc.) are permitted on the Lock screen so it remains crisp and readable in Washi Light, Twilight Dark, or any custom theme.

---

## Phase 2 — Unified Move-In / Move-Out Engine

Wire all five competitive differentiators into the shared domain-event bus (`mod_org_census` → `mod_ehr`, `mod_pharmacy`, `mod_property`, `mod_billing`, `core_ops.tickets`) with full `core_audit` provenance:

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
- [ ] **Mandatory Ticket / Case ID Change Control Gate:** Creating/onboarding a community, assigning/linking to a Corp, transferring (`CORP A → CORP B`), or detaching/unlinking to standalone requires an open internal Ticket / Case ID first (created via `+ Ticket`), persisting `ticket_id` / `case_number` on the request payload, affiliation record, and `core_audit.ledger`

### Facility Operations, Med Carts & Multi-Language Localization (`i18n`)
- [x] **Custom Facility Shifts & Pass Windows:** Org-level default shift templates with per-facility overrides, midnight rollover handling (e.g., Night 22:00–06:00), configurable late/early grace windows, and facility default administration times for `BID`/`TID`/`QID`/`QHS`
- [x] **Nursing Stations / Med Carts + Inline Rename:** Decoupled from shifts with cart-scoped Med Pass & MAR Holes reporting, nurse shift cart checkout/release, per-resident cart assignment, safe immutable-UUID inline Station/Cart renaming (`station_renamed` / `cart_renamed` audit events), and live `FLOOR / CART` switcher *(Migration `038`)*
- [x] **Controlled Substances & C-II Narcotics Vault *(Migration `039`)*:** Cart-scoped DEA Schedule II–V inventory cards, append-only `controlled_count_ledger`, two-nurse Witness Shift PIN sign-off with segregation of duties (`witness_user_id != actor_id`), waste/destruction & auto-depletion, shift-change cart counts with real-time variance detection, DON/Admin discrepancy investigation & resolution, and Orchestrator/Facility `Today` discrepancy alerting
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

---

## Future Epics & Enterprise Expansion

- [ ] **Selective Facility-to-Facility Blueprint Cloner (`Corp → Fac` & `Fac A → Fac B`):** Multi-domain clone wizard with checkboxes for Shifts & Pass Windows, Nursing Stations & Med Carts, Order Libraries, Custom Dropdowns, and Liberal Timing Setups.
- [x] **Clinical Order Libraries, Custom Dropdowns & Liberal Timing Setups (Track 2 — Migration `041`):** Standardized corporate-first inheritable order templates (`core_emar.clinical_order_templates`), configurable corporate/facility clinical picklists (`core_emar.custom_dropdown_options`), and per-order `standard` / `liberal` (±120m) / `strict_time_critical` (±30m) pass-window bounds.
  - [x] Enforce **Missouri CSR (2026-06-30)** state-rulebook validation requiring `prn_max_frequency` and `prn_reason_for_admin` on all PRN orders *(ref: `docs/compliance/2026-12-21-regulatory-digest.md`)*.
- [ ] **Symphony CRM & Revenue Pipeline (Salesforce / WelcomeHome Competitor):** Native Lead-to-Move-In CRM, inquiry & tour scheduling, referral source tracking, family outreach log, customizable pipeline stages/objects, occupancy forecasting, and zero-rekey handoff directly into Resident Census, Billing, and eMAR Move-In.
- [ ] **Scalable 3-Mode Tenant Scope Drawer (`Symphony Team & Scopes` & Regional Corporate Scopes):** Replace inline org checkboxes with a compact staff-card summary pill (`All Customers (Wildcard)` | `N Corps · M Independent Communities` | `JIT Ticket Access Only`) backed by a `scope_all_orgs` wildcard flag (plus optional org exclusions), a searchable/filterable `Manage Scopes` slide-over drawer covering both Corporations and Independent Communities with `Select all matching`, expandable Corp-to-Facility trees, and `Copy Scopes From Teammate`.
- [ ] **Orchestrator Fleet Command Center & HL7 / Mirth Connect Sandbox ("Star Trek Marie Kondo Dashboard"):** Real-time fleet health across all organizations (HL7/Mirth channels, FHIR R4 endpoints, dead-letter feed monitors, AI gateway latency) plus an interactive sandbox to send/parse test `OMP^O09` / `RDE^O11` / `ADT` messages and test transform scripts safely without touching live PHI.

---

## Regulatory & Pharmacy Compliance Backlog *(Synced with `docs/compliance/2026-12-21-regulatory-digest.md`)*

- [ ] **CMS Federal:** Re-point SOM Chapter 5 references to Transmittal 250 (Rev. 250), sunset expired `QSO-22-02-ALL` COVID-19 survey triggers, and add `QSSAM-26-04-NH` resident voting-rights/autonomy check.
- [ ] **Washington State:** Validate nurse delegation & training verification logic against amended `RCW 18.79.260` (`WSR 26-05-045`, `WSR 26-14-005`, `WSR 26-14-082`, DSHS `H26-023`).
- [ ] **Canada / Kroll Interfaces:** Assess BC HPOA (`B.C. Reg. 135/2025` + Bylaws v2026.1) pharmacist scope/delegation impacts on BC LTC eMAR/Kroll feeds, and monitor provincial adoption of NAPRA compounding model standards (2026-11-19).

---

## Security & Production Hardening

- [ ] **Decouple `org_ai_settings` Encryption Key From `SESSION_SECRET_KEY`:** Move tenant AI API-key encryption onto a dedicated, independently rotatable KMS / environment key so session secret rotations never invalidate stored provider credentials.
- [ ] **Upgrade `backend/app/core/ai_crypto.py` to Versioned `AES-256-GCM`:** Migrate from Fernet (`AES-128-CBC`) to versioned `AES-256-GCM` envelopes with backward-compatible read migration for existing ciphertexts per `AGENTS.md §3`.
- [ ] **Production Post-Quantum TLS 1.3 Edge Reverse Proxy:** Check in a hardened production Caddy / edge reverse-proxy config preserving TLS 1.3 with hybrid `X25519MLKEM768` key exchange (zero classical-only curve overrides) and CrowdSec edge rate-limiting.
