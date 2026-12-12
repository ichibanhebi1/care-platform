# UX Radar Log

This file captures notable UI/UX shifts from competitor platforms, tracked by the `symphony-competitor-ux-radar` cron job (2nd and 16th of each month).

## Rules
- **Proposal-Only Writes**: This job writes Markdown proposals only. It never modifies `AGENTS.md`, `backend/`, `frontend/`, or SQL migrations directly.
- **Strict Zero-PHI Boundary**: Only public release notes, product changelogs, and caregiver UX discussions. No resident/care-team PHI.

## Tracking Targets
- PointClickCare (SNF/AL/MC)
- August Health (AL/MC)
- Yardi Senior Living (Voyager + eMAR)
- Canvas Medical
- Elation Health
- Abridge

## Entry Format
```markdown
## YYYY-MM-DD — Source: [Vendor] — [Release Note / Changelog / Discussion Link]

**What changed**: Brief description of UI/UX shift.

**Relevance to Symphony**: How this informs our HUD, progressive disclosure, role-adaptive action bars, status chips, or extensible architecture.

**Proposed follow-up**: Optional — e.g., "Add to Pillar B HUD spec" or "Evaluate for schema-driven form pattern."
```

---

*First entry will be appended on the next scheduled run.*