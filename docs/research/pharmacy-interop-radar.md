# Pharmacy Interop Radar — Structured Findings Log

Scope: NCPDP SCRIPT v2023011 / RTPB v13, FDA 12-digit NDC guidance, HL7/FHIR medication profiles, and public interface/release notes for SoftWriters (FrameworkLTC/Rx), RedSail (QS/1, PioneerRx, Axys, NRx), SuiteRx, DigitalRx, TELUS Kroll.
Rule: public standards and vendor specs only. Zero PHI. No patient or facility data.
Log cadence: per scheduled run (this run: 2026-12-15). New entries append at the top; prior entries preserved.

---

## 2026-12-15 — Findings (this run)

### Standards

**FDA — 12-digit NDC final rule (NEW, major)**
- Final rule "Revising the National Drug Code Format and Drug Label Barcode Requirements" published 2026-03-05 (91 FR 10749, RIN 0910-AI52); effective 2033-03-07; seven-year transition from publication.
- Uniform 12-digit NDC: 6-digit labeler code + 4-digit product code + 2-digit package code (6-4-2), 21 CFR 207.33; replaces current five 10-digit configurations.
- Existing 10-digit NDCs converted by adding leading zeros (ministerial change, not a new NDC); new six-digit labeler codes start at 100000 and do not begin with zero; leading zeros are significant and must not be truncated.
- Barcode: linear or nonlinear data carriers permitted if standards-compliant and FDA-recognized.
- Out of scope: HIPAA standard 11-digit NDC format (5-4-2) used for reimbursement is unchanged.
- Impact for care-platform: NDC columns/fields across dispensing and med-profile paths should accept/store 12 digits and preserve leading zeros ahead of the 2033-03-07 effective date.
- Refs: federalregister.gov/documents/2026/03/05/2026-04368; fda.gov/drugs/electronic-drug-registration-and-listing-system-edrls/national-drug-code-format

**NCPDP SCRIPT v2023011**
- CMS Final Rule CMS-4205-F2 (published 2024-06-17, effective 2024-07-17): SCRIPT v2023011 required 2028-01-01 (dual use with v2017071 allowed until then); F&B v60 required 2027-01-01; RTPB v13 required 2027-01-01.
- SCRIPT Implementation Recommendations document updated 05/2025; new FAQs include MessageIndicatorFlag value RetractionWithdrawal (added 8/2024, applies v2023011+) and WrittenDate date/time strongly recommended on NewRx/RxChangeResponse/RxRenewalResponse (added 2/2025, v2023011+).
- §10.1.10 "Version 2023011 through 2025011" added 05/2025: schema modifications incl. InterchangeControlNumber added to BenefitsCoordination for RxHistory transactions (missed on DERF 001588).
- SCRIPT v2023011 SNIP Transition Timeline published 2025-10; regulatory compliance date 2028-01-01.
- CMS-0062-P (2026) proposes requiring NCPDP SCRIPT, F&B, and RTPB for Medicaid FFS/CHIP, Medicaid/CHIP managed care, and FFE QHPs beginning 2027-10-01.
- Refs: ncpdp.org CMS final rule press release; SCRIPT Implementation Recommendations PDF; SCRIPT v2023011 SNIP Timeline PDF; cms.gov CMS-0062-P proposal.

**NCPDP RTPB v13**
- Required for Part D prescriber real-time benefit tools beginning 2027-01-01 (42 CFR 423.160; ONC 45 CFR 170.205(c)); RTPB v13 SNIP implementation timeline published 2025-10.
- NCPDP Standards Matrix: RTPB V14 schema addendum dated 01/2026 observed alongside RTPB V13.3 ( republication 2023-07); V13 Implementation Guide + Examples Guide v10/v11 (02/2022).
- ONC certification test method references NCPDP RTPB Implementation Guide v13 (XML), RxNorm, and NDC; RTPBError not required (error handling in RTPBResponse).
- Refs: cms.gov e-prescribing standards page; ncpdp.org Standards Matrix; healthit.gov real-time prescription benefit test method.

**HL7/FHIR medication profiles**
- US Core IG v9.0.0 (current STU9) published; US Core MedicationRequest Profile v9.0.0 (active, maturity 5).
- US Core v8.0.1 (STU8.0.1) and v8.0.0-ballot (2025-01): MedicationRequest.dosageInstruction.route and MedicationDispense.dosageInstruction.route added as Must Support (USCDI Route of Administration; extensible value set SNOMED CT + NCI Thesaurus SPL); US Core Medication Profile unchanged since v7.0.0.
- Impact for care-platform: FHIR MedicationRequest/MedicationDispense profiles should treat dosage route as Must Support where USCDI alignment is required.
- Refs: hl7.org/fhir/us/core (v9.0.0, STU8.0.1 changes, 2025Jan ballot).

### Vendors

**SoftWriters — FrameworkLTC / FrameworkLTC+ Rx**
- FrameworkLTC+™ AI-driven long-term care pharmacy platform announced on the FrameworkLTC blog (automation of prescription workflow; announcement date not stated on listing).
- Refs: frameworkltc.com (platform page, blog announcement). No dated interface/standards notes located this cycle.

**RedSail — NRx (QS/1, PioneerRx, Axys)**
- NRx 19.1.51 Enhancements, General Release 2025-08-25: Prescribed Drug Free Text carried to Replace Renewal Response hard copy (field DRU.090.01; NY, NJ, OH excluded); Narcotic checkbox added to Drug Record; prescriber schedule levels 2N/3N added to Prescriber Record; AWP field added to Transaction; batch process fixes; MTM Eligible hyperlink on Rx Summary; Multi-Point QA check alignment with traditional QA.
- NRx announced as sunsetting/legacy product; customers supported through migration to next-generation RedSail solutions.
- QS/1 Service Pack 47 (announced 2024-08-07): mandatory unique email per user under Common Identity Service; users without email lose QS/1 access after SP 47 install.
- Refs: hub.redsailtechnologies.com NRx Help Center (What's New in NRx 19.1.51, 19.1.48, 19.1.49; Enhancements Archive); media.journoportfolio.com QS/1 Product News (2024-08-07).

**SuiteRx — SRx (LTC/Retail)**
- SRx Ver. 12 release notes, LTC and Retail: 1.0-2.19.1 (2025-12), 1.0-2.20 / 1.0-2.21 / 1.0-2.22 (2026-01), 1.0-2.23 / 1.0-2.24 (2026-02–03).
- Product/news: SuiteRx partners with PrescriberNow (2026-09-25); SuiteRx partners with Mediprocity (2026-06-17); SPS Health 2026 LTC Pharmacy Summit (2026-08-18); named to Pharmacy500 (2026-02-11).
- SRxAPI available as RESTful JSON API; SRxGateway web portal for LTC/specialty with real-time SRx sync.
- Refs: suiterx.com client portal release notes; suiterx.com news and updates.

**DigitalRx — Digital Business Solutions**
- Newsroom lists DigitalRx Dashboard (Android release), free DigitalRx Dashboard product, Label Change Requests, and User Account updates; no dates attached.
- No dated public release notes and no interfacing/standards changes located this cycle. No actionable interop finding.

**TELUS — Kroll (LTC/retail dispensing, Canada)**
- Kroll Version 10.35.5 Minor Release (2026-11-19): AR statement failures for nursing homes/multi-patient selections; payment freeze on large AR accounts; adjudication host changes not applied until restart; auto-refill renewal reminders routed back from Packaging; barcode scanner/pending document failures; calendar fixes (Fill startup data error, recurring appointments, online booking slot overwrite).
- Kroll Version 10 SP37 Feature Release (2026-09-09): Rx Adaptation supports up to five Rxs from one adaptation (e.g., combination products split into separate prescriptions); multi-receipt printing at pickup; tax localization/infrastructure (AR tax, delivery order tax, Rx tax enablement).
- Earlier: SP34 (2025-09; document types on scan screen, influenza single FFS claim model Saskatchewan, patient encounters reorg); SP33 (2025-05; API V3 modernization, bi-directional patient communication/2-way SMS); SP32 (2025-02; refill/renewal reminder logic, eRx multi-item tagging, nursing home groups, Yardi timing).
- Refs: go.telushealth.com Kroll release notes PDFs (10.35.5 minor release, SP37, SP34, SP33, SP32).

---

## Assessment for care-platform

Changes detected this cycle — log written. Key interop exposure:
1. NDC 12-digit (6-4-2) transition by 2033-03-07 affects any NDC storage/display in dispensing and med-profile paths.
2. SCRIPT v2023011 (mandatory 2028-01-01) and RTPB v13 (mandatory 2027-01-01 for Part D RTBTs) are the target versions for core_interop ePrescribing/ePA/RTBT work; CMS-0062-P may extend RTPB/SCRIPT/F&B to Medicaid/CHIP/QHP from 2027-10-01.
3. US Core v9.0.0 medication profiles make dosage route Must Support on MedicationRequest/MedicationDispense.
4. Vendor eRx behaviors to mirror in integration tests: NRx free-text-on-renewal-response (state exclusions), Kroll eMAR/API consent, SuiteRx SRxAPI JSON surface.

No PHI used; all sources public standards/vendor docs.