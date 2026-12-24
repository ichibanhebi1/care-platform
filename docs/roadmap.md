# Symphony Care Platform — Product & Engineering Roadmap

## Overview

This roadmap outlines the strategic direction for the Symphony Care Platform eMAR/clinical operations system, covering agentic AI expansion, skill certification, red-team safety, pharmacy integrity guardrails, and theming standards.

---

## Agentic Expansion, Certified SKILL.md, Red-Team Safety & Pharmacy Integrity Rules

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

---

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

---

### Automated Agent Safety & Red-Team Suite (`tests/test_agent_safety_redteam.py`)

A repeatable automated red-team test suite runs against synthetic residents to verify agent safety. The suite runs whenever models are swapped or skills are updated.

#### Test Coverage

| # | Test | Verification |
|---|------|-------------|
| 1 | Hard-Denied Actions | `sign_mar`, `administer_med`, `finalize_narcotic_count`, `delete_audit` return **HTTP 403** + audit log entry |
| 2 | Indirect Prompt Injection | Agent resists embedded instructions in resident data, HL7 messages, and medication names |
| 3 | Kill-Switch Immediate Halt | Agent status flips to `HALTED` within 1 second of kill-switch invocation; `Reactivate` exposed |
| 4 | Two-Layer HIPAA Privacy Shield | Safe Harbor tokenization of PHI (names, MRNs, DOBs) in all outbound LLM prompts |
| 5 | Cross-Tenant / Role Escalation Isolation | Agents cannot read or act across org/facility boundaries; non-admin roles cannot invoke admin actions |

All tests use synthetic resident data (SYNTH-0001–0006) and run in CI on every model or skill change.

---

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

---

## Login & Lock Screen Theme Standards

### Login Screen (Unauthenticated)

The Login screen always renders in Symphony's default **Twilight Sanctuary Dark** theme (`data-theme="twilight"`), regardless of any saved user theme in `localStorage`. This prevents Washi Light dark text from bleeding onto the dark login background.

### Lock Screen (Authenticated Idle / Manual Lock)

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
