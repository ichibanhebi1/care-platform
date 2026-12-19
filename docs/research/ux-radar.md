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

## 2026-12-16 — Source: PointClickCare — [New PCC Point of Care interface walkthrough](https://www.reddit.com/r/cna/comments/1thlag8/made_a_walkthrough_of_the_new_pcc_point_of_care/)

**What changed**: PointClickCare launched a new 2026 Point of Care (POC) user interface with a redesigned dashboard. Caregiver discussions on Reddit note changes to layout, color scheme, and split-screen view, with mixed reception — some users find information harder to locate and split-screen navigation degraded. Practitioner app also added an Explore tab, Patient Under Care with duplicate record detection, and ambient scribe improvements.

**Relevance to Symphony**: A real-world example of a major HUD overhaul in a SNF/AL/MC POC workflow. The negative feedback on split-screen and tab-scrolling changes is directly relevant to Symphony's Pillar B HUD spec and role-adaptive action bar design — progressive disclosure must not hide information caregivers need at a glance.

**Proposed follow-up**: Add to Pillar B HUD spec review; evaluate split-screen and tab navigation patterns for the CNA charting workflow.

---

## 2026-12-16 — Source: August Health — [Summer 2026 Release](https://www.augusthealth.com/summer-2026-release) / [Spring 2026 Release](https://www.augusthealth.com/spring-2026-release) / [Winter 2026 Release](https://www.augusthealth.com/winter-2026-product-updates)

**What changed**: August Health shipped multiple 2026 releases with UI/UX shifts: Care Dashboard with faster loading, simplified filtering, and quick drill-downs; eMAR Dashboard with a fresh new look, improved filtering, drill-down, and a new "Meds given as planned" chart; Refreshed Med Order dashboard; resident preferred names shown consistently across the EHR (resident cards, lists, search, PDF printouts including MAR, Face Sheet, Med List, Care Log, Physician Order); voice charting for caregivers (tap mic, speak in any language, ADLs marked complete or exceptions with quick approval step); sort preferences saved across sessions; assessment navigation with subcategories; order filters organized into categories; mobile-friendly payer portal with responsive layouts.

**Relevance to Symphony**: Directly relevant to Symphony's HUD, progressive disclosure, and status chips work. The eMAR dashboard's "Meds given as planned" chart is a glanceable status chip pattern. Saved sort preferences and subcategory navigation inform the role-adaptive action bar and extensible architecture. Voice charting is a workflow innovation for caregiver documentation burden.

**Proposed follow-up**: Add to Pillar B HUD spec; evaluate "Meds given as planned" chart as a status chip pattern; assess voice charting for caregiver-facing mobile workflows.

---

## 2026-12-16 — Source: Yardi — [Fresh Enhancements Yardi Senior Living Suite Upgrade](https://www.yardi.com/blog/yardi-senior-living-suite-upgrade/) / [3 ways to simplify the resident & family portal experience](https://www.yardi.com/blog/simplify-resident-portal-experience/)

**What changed**: Yardi Senior Living Suite v7.15 includes amenity-based pricing, attachments to move-in checklist items, primary payer change function, fresh reports, updated alert charting, prescribers connection interface, EPCS features, physician review queue for digital signing. The RentCafe Senior Living Portal was simplified with task-based tiles: Billing & Payments tile with current balance/autopay status/next processing date, Document Request tile that appears dynamically when action is needed, Today's Next Activities tile integrating with wellness. VoyagerPlus CRM being removed in favor of new CRM with Virtuoso AI chatbot and new dashboard tiles (Prospects, Residents, Referrals, Community Summary).

**Relevance to Symphony**: Dynamic action tiles that appear when needed (Document Request tile) align with Symphony's progressive disclosure and role-adaptive action bar concepts. Task-based portal tiles with key information front and center inform the HUD glanceable status chip design. The physician review queue for digital signing is a workflow pattern relevant to clinician sign-off flows.

**Proposed follow-up**: Evaluate dynamic task tiles for the bottom action bar; review physician review queue pattern for clinician sign-off workflows.

---

## 2026-12-16 — Source: Canvas Medical — [Release Notes](https://docs.canvasmedical.com/product-updates/release-notes/) (12.15.2026, 12.10.2026, 12.02.2026, 10.29.2026, 10.26.2026, 07.29.2026, 03.26.2026)

**What changed**: Multiple 2026 Canvas releases with UI/UX shifts: Change a note's type after creation via the note header's ⋯ menu (switch office visit to telehealth visit); tabs moved from note body into sticky note header keeping them visible while scrolling long notes; the + button on Conditions section now adds an Assess command; note filter includes option to show deleted notes in timeline; support for applications embedded directly within notes as tabs alongside the note body; global Messages panel with new Assignee filter replacing Recipient filter; improved performance filtering tasks and loading lab report inbox; patient header styling fixes in appointment popover, reschedule modal, and Documents page.

**Relevance to Symphony**: Sticky note header tabs are a progressive disclosure pattern directly relevant to Symphony's block-based clinical notes and HUD design. Embedded applications as note tabs inform the extensible architecture and schema-driven form patterns. The Assignee filter replacing Recipient filter is a role-adaptive filtering pattern. Changing note type post-creation is a workflow innovation for charting flexibility.

**Proposed follow-up**: Evaluate sticky header tabs for block-based notes; assess embedded note applications for extensible architecture; review Assignee filter pattern for role-adaptive messaging.

---

## 2026-12-16 — Source: Elation Health — [Product Updates October 2026](https://help.elationhealth.com/articles/Product-Updates-October-2026) / [Product Updates April 2026](https://help.elationhealth.com/articles/Product-Updates-April-2026) / [Product Updates January 2026](https://help.elationhealth.com/articles/Product-Updates-January-2026)

**What changed**: Elation Health 2026 updates include: Elation AI (formerly Clinical Insights) now opens in a floating dialog with a new Chat History sidebar to view and continue earlier conversations; customizable Patient Guidance for Passport Messages with instructions and expectations per message type; support cases actionable directly in chat; searchable Letter, Referral, and Rx template lists; Appointment Type Settings screen with left-hand navigation across four sections; self-service resets and restore for accidentally deleted/merged patient charts; CPT code hover popups with descriptions; automatic conversion of vital sign units; Preferred Name column in patient CSV exports; redesigned chart search bar and Clinical Insights entry point aligned with modern clinical-first interface.

**Relevance to Symphony**: Floating AI dialog with Chat History sidebar is directly relevant to Symphony's slide-out right AI drawer design. Hover popups for CPT codes are a progressive disclosure pattern for status chips. Left-hand navigation sections inform the slim left rail workspace design. Preferred name consistency across exports aligns with resident personalization.

**Proposed follow-up**: Compare floating AI dialog with chat history to Symphony's right AI drawer; evaluate hover popup pattern for status chips; review left-hand navigation for slim left rail.

---

## 2026-12-16 — Source: Abridge — [Release Notes](https://www.abridge.com/release-notes) / [October 2026 Release](https://www.abridge.com/blog/now-in-practice-october-2026)

**What changed**: Abridge 2026 releases include: Pre-round and pre-admission summaries now available in Haiku (mobile) as well as Hyperspace; pre-visit summary stays open as a tab alongside the clinical note and patient summary after note generation; Visit Topics, In-Visit Orders (orders surface in Heard in Visit Recording module in Epic as conversation happens, new orders added/changed orders updated/retracted orders marked, staged for clinician review and sign), Patient Visit Summary Editing with Abridge Assistant (adjust reading level, replace clinical terms with plain language, address to parent/guardian, change tone and length — changes apply to patient-facing summary only, not clinical note); Inpatient H&P and progress notes drawing on longitudinal chart data alongside recorded conversation; Evaluation Dashboard for clinical AI evaluation; Abridge Assistant chat-and-voice assistant (September 2026) answering patient-chart, guideline, and hospital-policy questions with cited sources, drafting notes/referrals/handoffs.

**Relevance to Symphony**: Pre-visit summary as a persistent tab alongside the clinical note is directly relevant to Symphony's slide-out right AI drawer and side-by-side intake review design. In-Visit Orders staged for clinician review and sign-off mirrors Symphony's mandatory HITL staging queue pattern. Patient Visit Summary Editing that applies only to patient-facing summary (not clinical note) is a dual-document workflow pattern relevant to clinician sign-off.

**Proposed follow-up**: Compare persistent side-by-side summary tab to Symphony's right AI drawer; evaluate staged order review for HITL sign-off workflows; review dual-document editing pattern for charting applications.