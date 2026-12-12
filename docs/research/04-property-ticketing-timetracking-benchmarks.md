# Property Management, Ticketing, and Workforce Time Tracking: Cross-Domain Benchmarking and Unified Data Architecture

## 1. Executive Summary & Scope

This research document analyzes operational patterns across three distinct software domains—**Property Management Systems (PMS)**, **Ticketing & CRM platforms**, and **Workforce Time Tracking systems**—to propose a unified, zero-PHI data model. 

In multi-site operational environments (such as residential, commercial, and assisted-care facilities), administrative and field teams constantly battle data fragmentation. Maintenance work orders live in PMS platforms, customer service interactions live in ticketing systems, and labor hours live in separate time-and-attendance tools. This silos labor cost accounting, delays operational response times, and obscures asset lifecycle costs.

### Scope & Compliance Boundaries
* **Strict Zero-PHI Enforcement:** All analyzed workflows, schema designs, and identifier models exclude Protected Health Information (PHI) or Personally Identifiable Information (PII) beyond operational roles (e.g., technician ID, unit number, property ID).
* **Regulatory Alignment:** Designed with adherence to Fair Labor Standards Act (FLSA) time-tracking compliance, Occupational Safety and Health Administration (OSHA) incident logging standards, and local property habitability codes.

---

## 2. Domain Benchmarking & Operational Patterns

### 2.1 Property Management Systems (PMS: Yardi, AppFolio, Buildium)
* **Core Functions:** Lease administration, tenant portals, maintenance request intake, vendor dispatch, and unit asset tracking.
* **Work Order Mechanics:** 
  * Initiated by tenants/occupants or generated automatically via recurring preventive maintenance schedules.
  * Structured around physical hierarchy: `Portfolio -> Property -> Building -> Unit -> Asset/Fixture`.
  * Status flows typically include: *Submitted -> Approved -> Scheduled -> Dispatched -> In Progress -> Completed -> Verified*.
* **Limitations:** Weak granular labor tracking (hours worked per work order are often estimated or unlinked from payroll punch clocks) and poor multi-channel ticketing integration outside the PMS ecosystem.

### 2.2 Ticketing & CRM Platforms (Zendesk, Salesforce, Linear)
* **Core Functions:** Multi-channel customer support, issue escalation, SLA (Service Level Agreement) enforcement, and internal request routing.
* **Architectural Strengths:**
  * **Event-Driven Workflows:** Advanced triggers, webhooks, and automation rules based on priority, tag changes, or time elapsed.
  * **SLA Tracking:** First-response time, resolution time, and escalation matrices with real-time timers.
  * **Metadata Flexibility:** Custom fields, tags, and relational parent-child ticket linking (e.g., Epic -> Task in Linear, or Parent -> Child tickets in Zendesk).
* **Limitations:** Lacks physical spatial awareness (no native concept of building floor plans, real estate hierarchies, or physical asset depreciation).

### 2.3 Workforce Time Tracking (Deputy, UKG, Rippling)
* **Core Functions:** Clock-in/clock-out, shift scheduling, geofencing, break enforcement, and wage-and-hour compliance.
* **Architectural Strengths:**
  * **Precision Labor Accounting:** Exact timestamps, GPS geofence validation, and automated overtime/meal-break calculations.
  * **Role-Based Costing:** Different pay rates tied to specific job codes, locations, or certifications (e.g., certified technician rate vs. general maintenance rate).
* **Limitations:** Disconnected from operational context; a time entry records *when* and *where* an employee worked, but rarely *what specific asset, ticket, or work order* was serviced during those hours without manual timesheet annotations.

---

## 3. The Operational Friction Matrix

| Dimension | Property Management (PMS) | Ticketing / CRM | Time Tracking | Unified Impact of Disconnection |
| :--- | :--- | :--- | :--- | :--- |
| **Primary Anchor** | Physical Location / Unit | Customer / Issue ID | Employee / Shift ID | Fragmented audit trails; impossible to calculate true cost per work order. |
| **Labor Accounting** | Flat fee or estimated hours | Unlinked agent time spent | Exact duration, unlinked to task | Wage misallocation, inaccurate job costing, and manual payroll reconciliation overhead. |
| **SLA Tracking** | Basic due dates | Advanced timers & escalation | Shift scheduling / availability | Maintenance delays go unnoticed by dispatchers because operational SLA timers don't sync with staff shifts. |
| **Field Execution** | Mobile app for work orders | Mobile support console | Clock-in/out mobile app | Field workers must juggle 3 separate mobile apps to check instructions, log status, and clock time. |

---

## 4. Unified Data Model Architecture

To eliminate friction, we establish a **Unified Operational Core** where a single transaction thread connects the physical asset, the service request, the customer communication, and the exact labor hours expended.

### 4.1 Core Entity Definitions

```
+--------------------+       +--------------------+       +--------------------+
|     Location       |       |     WorkOrder      |       |     Resource       |
|--------------------|       |--------------------|       |--------------------|
| id (PK)            |<------| location_id (FK)   |       | id (PK)            |
| parent_id          |       | id (PK)            |       | user_id            |
| site_name          |       | ticket_id (FK)     |------>| default_pay_rate   |
| address            |       | priority, status   |       +--------------------+
+--------------------+       +--------------------+                 |
          ^                             |                           |
          |                             v                           v
+--------------------+       +--------------------+       +--------------------+
|       Asset        |       |       Ticket       |       |     TimeEntry      |
|--------------------|       |--------------------|       |--------------------|
| id (PK)            |       | id (PK)            |       | id (PK)            |
| location_id (FK)   |       | subject, status    |       | resource_id (FK)   |
| serial_number      |       | requester_id       |       | work_order_id (FK) |
+--------------------+       +--------------------+       | clock_in, clock_out|
                                                          +--------------------+
```

### 4.2 Relational Schema Specification

1. **`locations` (Spatial Hierarchy)**
   * `id` (UUID, PK)
   * `parent_id` (UUID, FK, nullable for root portfolios)
   * `name` (VARCHAR) — e.g., "Building A" or "Floor 2"
   * `type` (ENUM: `portfolio`, `property`, `building`, `unit`, `common_area`)
   * `metadata` (JSONB)

2. **`assets` (Physical Equipment)**
   * `id` (UUID, PK)
   * `location_id` (UUID, FK)
   * `name` (VARCHAR) — e.g., "HVAC Unit #4"
   * `category` (VARCHAR)
   * `status` (ENUM: `active`, `maintenance_required`, `decommissioned`)

3. **`tickets` (Customer / Operational Requests)**
   * `id` (UUID, PK)
   * `location_id` (UUID, FK)
   * `asset_id` (UUID, FK, nullable)
   * `title` (VARCHAR)
   * `description` (TEXT) — *Zero-PHI enforced via automated sanitization filters*
   * `channel` (ENUM: `tenant_portal`, `phone`, `internal_audit`, `recurring_pm`)
   * `priority` (ENUM: `p1_emergency`, `p2_urgent`, `p3_normal`, `p4_low`)
   * `status` (ENUM: `new`, `open`, `pending`, `resolved`, `closed`)
   * `sla_due_at` (TIMESTAMP)

4. **`work_orders` (Execution Bridge)**
   * `id` (UUID, PK)
   * `ticket_id` (UUID, FK, nullable — supports standalone PM work orders)
   * `assigned_team_id` (UUID, FK)
   * `scheduled_start` (TIMESTAMP)
   * `scheduled_end` (TIMESTAMP)
   * `completion_notes` (TEXT)

5. **`resources` (Workforce & Personnel)**
   * `id` (UUID, PK)
   * `external_user_id` (UUID)
   * `primary_skill_set` (ARRAY[VARCHAR])
   * `hourly_burden_rate` (DECIMAL)

6. **`time_entries` (Labor Tracking & Cost Accounting)**
   * `id` (UUID, PK)
   * `resource_id` (UUID, FK)
   * `work_order_id` (UUID, FK, nullable — allows general indirect time tracking)
   * `clock_in_at` (TIMESTAMP)
   * `clock_out_at` (TIMESTAMP)
   * `geofence_verified` (BOOLEAN)
   * `break_duration_minutes` (INTEGER)
   * `compliance_status` (ENUM: `compliant`, `overtime_flagged`, `meal_break_violated`)

---

## 5. State Machine & Event-Driven Synchronization

To keep the unified model responsive across modules, state transitions trigger asynchronous system events:

* **Event: `ticket.created`**
  * *Action:* Evaluates location hierarchy, assigns default SLA based on priority, and provisions a draft `work_order` if maintenance category matches.
* **Event: `work_order.dispatched`**
  * *Action:* Notifies assigned `resource`, pushes mobile task card, and opens a geofenced check-in window.
* **Event: `resource.clock_in`**
  * *Action:* Validates mobile GPS coordinates against `locations.address` geofence radius. Links the active `time_entry` directly to the currently active `work_order`.
* **Event: `work_order.completed`**
  * *Action:* Automatically closes associated `ticket`, stops active `time_entry` timer if running, and calculates total fully burdened labor cost (`duration * hourly_burden_rate`) for property ROI reporting.

---

## 6. UX & Compliance Recommendations

1. **Single-Pane Field App:** Replace the three-app juggle for field technicians with a unified mobile interface where clicking "Start Work" automatically logs time, updates ticket status, and records diagnostic notes against the property asset.
2. **Automated Wage & Hour Safeguards:** Build hard stops into the time-tracking layer to prevent off-the-clock maintenance work (FLSA compliance) and enforce mandatory meal breaks based on regional labor codes.
3. **Strict Data Sanitization:** Enforce middleware regex inspection on all `ticket.description` and `work_order.completion_notes` fields to block accidental entry of sensitive personal information, preserving zero-PHI operational hygiene.
