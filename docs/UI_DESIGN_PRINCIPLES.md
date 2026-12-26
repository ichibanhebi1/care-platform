# UI Design Principles — High-Density Clinical UI

> Companion to [`ARCHITECTURE_PRINCIPLES.md`](./ARCHITECTURE_PRINCIPLES.md). Applies to all `frontend/src/**`; strictest reading for eMAR, Pharmacy, Census, and Admin.
> **Safety boundary:** density never overrides the non-collapsible safety floor below.

## 1. Signal budget

- **90/10 neutral vs. semantic:** ~90% of the surface is neutral (canvas, card, hairline border, ink text); semantic color is reserved for the ~10% that changes a decision or demands action. No decorative semantic color.
- **Color + shape + label** for every status — color alone never encodes state.
- **≤ 2 badges per row**, counting every `rounded-full` chip/status pill/micro-badge across all cells (including conditional ones). Extra metadata is plain text or progressively disclosed.
- **44×44 px tablet touch targets** for every interactive control (icon close, tab pills, row actions, toggles). Smaller visuals need padding/pseudo-element hit area.
- **4.5:1 contrast floor** for body text and meaningful labels (3:1 for large text), verified in the active theme including Washi light.
- **13px type floor** for clinical text — resident identity, dose+unit, hold parameters, status labels, timers, and action labels never go below 13px (12px is the absolute minimum for room/cart metadata). No arbitrary `text-[8px]`–`text-[11px]` utilities on clinical content. Density is won by removing elements (KonMari), never by shrinking type.

## 2. Non-collapsible safety floor

Always visible at full fidelity — never truncated, hover-only, folded, or moved to a drawer:

- Resident identity, **DOB / MRN / room**.
- **Allergies** (and code status when present).
- **High-alert / Tall Man drug names** — full name; no `truncate` or `line-clamp`.
- **Hold parameters** (vitals/lab hold rules) next to the order.
- **Dose + unit** together, `tabular-nums`, **no leading/trailing-zero truncation** (`0.5 mg` stays `0.5 mg`; `10.0 mg` stays `10.0 mg`; never rewrite strengths through `Number()`/`parseFloat`).
- **Collapsed resident Med Pass tiles** (By Resident) carry a non-collapsible safety strip: allergies, code status / fall risk / isolation precautions, high-alert / Tall Man drug names (when the schema has no high-alert attribute, list every active drug name in full), hold parameters, and next due time. Never `truncate` a resident name and never `line-clamp` administration/hold instructions. Overdue residents sort first and are visibly marked, but are not auto-expanded inline (auto-expansion reflows the grid and hides neighbours).

## 3. Layout, disclosure, dividers

- **3-zone shell:** Top Whisper Bar · Slim Left Rail · Center Stage with Contextual Bottom Action Bar + Slide-Out Right AI Drawer.
- **Progressive disclosure ladder:** safety floor → primary card facts → footer tabs/inline expand → drawer → modal. Never put safety context in the drawer while admin noise stays on the card.
- **Hairline dividers over box/zebra soup:** 1px `var(--border-subtle)` hairlines + whitespace; avoid nested rounded boxes and zebra striping as default density tools.
- **Motion guardrails (no strobing):** status, timer, and alert surfaces never use `animate-pulse`, `animate-bounce`, or any repeating animation — urgency is carried by static high-contrast borders, shape, icon, and text (`data-status-signal` elements are explicitly `animation: none`). `prefers-reduced-motion: reduce` must neutralize all animation/transition, including Tailwind utilities. Live countdowns are readable `tabular-nums` text with fixed width that stop at zero and refetch.
- **Execution vs. admin mode:** during an active med pass or triage, hide setup/reporting chrome (bulk import, filters that don't change the pass, schema/admin settings) — never the safety floor, status lane, or the one-tap path to focused detail. Collapsed clinical entity tiles use a compact fixed-slot tile + focused drawer/tray rather than tall inline accordion expansion, and every tile control is a real keyboard-reachable button (no clickable wrapper `div` around nested buttons).
- **Non-auto-dismissing error states:** errors carrying a decision, failed save, blocked scan, or clinical rejection persist until acknowledged/resolved and state what happened, what was kept, and the recovery action.
- **Keyboard and barcode scan paths:** every clinical action reachable by keyboard with visible focus and logical tab order; scanner keyboard-wedge input (Enter/Tab suffix) works without tapping a field first; Escape exits modals.

## 4. Six-item pre-ship UI QA rubric (`frontend/src/**`)

1. **Touch targets** — every tablet-path control is ≥44×44px (including icon close, tab pills, row actions, toggles).
2. **Badge budget** — no row renders >2 badges/chips total across all its cells; excess becomes plain text or disclosed detail.
3. **Safety floor legible** — identity, DOB/MRN/room, allergies, high-alert/Tall Man names, hold parameters, and dose+unit (`tabular-nums`, zero-preserving) are visible, untruncated, non-collapsible.
4. **Semantic signal & contrast** — semantic color ≤10% of surface, no color-only status, ≥4.5:1 contrast in the active/light theme.
5. **Error & recovery states** — decision/failure errors do not auto-dismiss and expose a recovery action.
6. **Keyboard/scan & duplicate controls** — keyboard + barcode-wedge paths work with visible focus, and no action appears twice in the same context.

See also: [`AGENTS.md`](../AGENTS.md) (engineering contract), [`ARCHITECTURE_PRINCIPLES.md`](./ARCHITECTURE_PRINCIPLES.md) (KonMari/5S gate), `.github/pull_request_template.md`.
