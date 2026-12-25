# Architecture & Organizing Principles — Symphony (KonMari for Clinical Ops)

> Concise operating blueprint for cleanup reviews and all new work in `care-platform`.
> **Safety boundary:** decluttering removes cognitive noise — never clinical safety context (identity, allergies, code status, high-alert meds/dose units) or regulated audit/retention records.

## 1. KonMari 5-tier sequence (strict order)

Discard before organizing; audit by **category**, never page-by-page. Follow the tiers in order:

1. **Core data & identity (Clothes):** tenant/org hierarchy, facilities, units/beds, roles/permissions, resident master records. Deduplicate canonical IDs first.
2. **Rules, policies & docs (Books):** clinical protocols, formulary rules, RBAC matrices, retention schedules. Keep immutable policy separate from UI copy.
3. **Active operational records (Papers):** active medications/orders, eMAR schedules, live census/CRM work, open alerts/tickets. Move history to read-only cold views.
4. **Utilities & minor settings (Komono):** notification channels, print layouts, dashboards, quick filters, helper toggles. Audit globally across all modules.
5. **Legacy & custom exceptions (Sentimental):** bespoke tenant fields, deprecated integrations, sunk-cost workflows. Require executive/clinical sign-off to keep.

## 2. Danshari — refuse before adding, archive before deleting

- **Dan (refuse intake):** every new field, flag, alert, or toggle needs a written justification: which user decision fails without it, and which existing item it replaces or consolidates.
- **Sha (archive):** deprecated/retired records go to immutable read-only archives with retention metadata and a visible archive filter.
- **Ri (drop legacy habits):** remove orphaned/deprecated code paths and UI only after confirming zero audit, reporting, or downstream dependencies.
- **No silent hard deletes:** audit trails, clinical history, and regulated records are never deleted.

## 3. 5S — one category, one canonical home

- **Sort / Set in order / Shine / Standardize / Sustain:** each facility, tenant setting, toggle, and field has exactly **one owner and one canonical path**.
- Ban duplicate toggles across Setup, page layouts, and role screens. Consolidate duplicates to the canonical source and map legacy pointers to it.
- Use **hide/disclose** (drawer or progressive fold) for <10%-of-session admin detail — never hide safety flags or dose warnings.

## 4. Poka-yoke — structural hard stops over popups

- Prefer constraints, scans, forced steps, and server-side validation for fatal/high-cost mistakes over override-prone warnings.
- Alert fatigue is a safety defect: replace broadcast popups with tiered routing; reserve blocking validation for safety, revenue, or compliance integrity.
- Every new alert ships with override/usage telemetry and a 90-day review date.

## 5. Ma & Kanso — calm, high-signal density

- **Ma (negative space):** preserve deliberate whitespace between resident identity, orders, allergies, and alerts; check 100% zoom and tablet widths.
- **Kanso (simplicity):** remove ornamental chrome, duplicate labels, and non-actionable widgets. Every pixel on an eMAR/census card must support safe verification or a decision.
- **High-Density UI spec:** concrete density rules (90/10 neutral-semantic, 44×44px touch targets, ≤2 badges/row, 4.5:1 contrast, 3-zone layout, hairline dividers, non-auto-dismissing errors, keyboard/barcode paths, non-collapsible safety floor) and the 6-item pre-ship UI QA rubric live in [`UI_DESIGN_PRINCIPLES.md`](./UI_DESIGN_PRINCIPLES.md). Run the rubric for every `frontend/src/**` change.

## 6. Kaizen & Oosouji — continuous + scheduled reset

- **Kaizen:** small floor-observed workflow fixes on a regular cadence; review the top overridden alerts monthly with nursing/pharmacy staff.
- **Oosouji:** quarterly/annual deep-clean sprint for schema dead columns, duplicate toggles, stale rules, zombie roles, and retired features. Each retirement has a sunset owner, telemetry, and review date.

## 7. Audit-safe retention

- Keep append-only `core_audit.ledger` and SHA-256 chain intact; every new table ships with RLS and `core_audit.fn_audit_row_change()` coverage.
- Archive, never hard-delete, superseded records/rules/integrations; preserve retention metadata and read-only access for compliance review.
- Migrations are additive and idempotent; new settings/migrations must pass `scripts/check_contracts.py`.

**PR gate:** every pull request completes the five checkboxes in `.github/pull_request_template.md` (Single Home, Dan-Gate, Poka-yoke, Ma/Kanso, Audit-Safe). See `AGENTS.md` for engineering contract and `ROADMAP.md` for phased delivery.
