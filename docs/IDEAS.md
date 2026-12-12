# IDEAS.md — Symphony Product Parking Lot

Structured capture for future exploration. Not a backlog — a **parking lot**. Items graduate to specs when validated.

---

## 1. Brand & Philosophy

### Name: **Symphony**
Calm, stress-free alternative to cluttered legacy eMARs. Orchestration over noise.

### Japanese Operational Principles
| Principle | Application |
|-----------|-------------|
| **Seiri** (整理) — Marie Kondo clutter removal | Remove unused fields, deprecated workflows, alert fatigue. Every screen earns its keep. |
| **Poka-Yoke** (ポカヨケ) — Mistake-proofing | Pharmacy-to-eMAR handoffs: barcode verification, dose-range guardrails, duplicate-order detection. |
| **Omotenashi** (おもてなし) — Anticipatory workflows | Pre-stage med passes, surface allergies before they're asked, auto-suggest PRN windows. |

### Parent Company Naming Options
| Option | Meaning | Vibe |
|--------|---------|------|
| **Chowa** (調和) | Harmony | Balanced, unified |
| **Kakehashi** (懸け橋) | Bridge | Connector between pharmacy, facility, family |
| **Enso** (円相) | Zen circle | Incomplete perfection, continuous improvement |
| **Mushin** (無心) | No-mind | Flow state, frictionless execution |

---

## 2. Agnostic Order Intake

**Goal:** Accept orders from **any** source without forcing pharmacies into rigid formats.

| Input Type | Examples | AI Handling |
|------------|----------|-------------|
| **Hybrid orders** | Routine BID + PRN q4h same med | `deep-reasoning` decomposes into discrete schedule lines |
| **Blister-pack photos** | Blurry, angled, partial packs | `vision-ocr` + confidence scoring, human review card |
| **Med-cart voice dictation** | "Give Mrs. Johnson her Lasix 40, hold if BP low" | `fast-extract` → structured intent + clinical flags |
| **HL7 v2** | ADT^A01, ORM^O01, RDE^O11 | `fast-extract` parser, version-tolerant |
| **FHIR R4/R5** | MedicationRequest, ServiceRequest | Native mapping, extension preservation |
| **NCPDP SCRIPT 2023011** | NewRx, RxFill, CancelRx | Standard-compliant parse, pharmacy-agnostic |

**No pharmacy onboarding to a proprietary format.** We adapt to them.

---

## 3. Persistent AI Drawer UX

A context-aware, collapsible **right-hand drawer** present on every clinical screen.

### Drawer Sections
| Section | Content |
|---------|---------|
| **Active Context** | Current resident or unit (name, MRN, location, allergies, active orders) |
| **Side-by-Side Review** | Raw input (photo, voice transcript, HL7 segment) **←→** AI-mapped schedule card |
| **Actions** | Accept, Modify, Reject, Escalate to Pharmacist |
| **History** | Recent AI interactions for this resident/unit |

### Behavior
- Persists across navigation (React context + URL sync).
- Keyboard shortcut: `Ctrl/Cmd + K` to focus.
- Auto-expands on new staging queue items for current context.

---

## 4. Cross-Module Automations (Event-Driven)

All automations emit domain events via `core_audit` → message bus → consumers.

### Admission (`mod_org_census` → `adt_events` type `admission`)
| Triggered In | Action |
|--------------|--------|
| `mod_property` | Stage **room-turn work order** (clean, inspect, certify) |
| `mod_pharmacy` | Create **welcome pharmacy profile** (preferred pharmacy, insurance, allergies) |
| `mod_ticketing` | Open **family onboarding ticket** (consent forms, portal invite, care plan review) |

### Discharge
| Triggered In | Action |
|--------------|--------|
| `mod_property` | Stage **room-turn** (terminal clean, maintenance) |
| `mod_pharmacy` | **Med reconciliation** task, return/destroy controlled substances |
| `mod_ticketing` | **Discharge summary** ticket for family/community provider |

### Order Change (Pharmacy → eMAR)
| Triggered In | Action |
|--------------|--------|
| `mod_org_census` | Update **resident census med list** in real time |
| `mod_ticketing` | **Clinical review** ticket if high-alert med or interaction |

---

## 5. Future Exploration (Unsorted)

- **Family Portal** — Read-only timeline, secure messaging, document signing.
- **Regulatory Reporting** — Automated MDS, CASPER, state survey packets.
- **Workforce Management** — Shift bidding, acuity-based staffing, credential tracking.
- **Revenue Cycle** — PDPM grouper, billing exports, denial management.
- **Interoperability Hub** — TEFCA/QHIN participant, Direct Secure Messaging, CDA/CCD generation.
- **Analytics Lake** — Columnar store (ClickHouse/Apache Iceberg) for population health, quality measures.

---

*Items here are **not committed**. They graduate to `SPEC-XXX.md` when validated with stakeholders and feasibility confirmed.*
