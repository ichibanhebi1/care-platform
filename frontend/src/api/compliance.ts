import { SymphonyApiError, type ApiClientContext, type ApiResult } from './regulatoryClient';
import { isPreviewModeEnabled } from '../utils/previewMode';

// ============================================================================
// Step 9A/9B: State-Indexed Regulatory Change Log & Compliance Attestation API
// Mirrors backend/app/schemas/compliance.py & backend/app/api/v1/compliance.py
// ============================================================================

export type RegulatoryDomainScope = 'clinical' | 'residential' | 'all';
export type RegulatorySeverity = 'critical' | 'high' | 'standard' | 'informational';
export type RegulatoryStatus =
  | 'upcoming'
  | 'action_required'
  | 'in_review'
  | 'attested'
  | 'archived';

export interface RegulatoryAttestationRead {
  id: string;
  org_id: string;
  facility_id?: string | null;
  regulatory_change_id: string;
  attested_by: string;
  attested_by_name: string;
  attested_by_role: string;
  policy_reference?: string | null;
  notes?: string | null;
  attested_at: string;
  created_at: string;
}

export interface RegulatoryAttestationCreate {
  regulatory_change_id: string;
  facility_id?: string | null;
  attested_by_name: string;
  attested_by_role: string;
  policy_reference?: string | null;
  notes?: string | null;
}

export interface RegulatoryChangeRead {
  id: string;
  org_id: string;
  jurisdiction_code: string;
  jurisdiction_name: string;
  agency_code: string;
  citation_number: string;
  title: string;
  summary: string;
  operational_impact: string;
  domain_scope: RegulatoryDomainScope | string;
  severity: RegulatorySeverity | string;
  status: RegulatoryStatus | string;
  published_date: string;
  effective_date: string;
  attestation_due_date?: string | null;
  source_url?: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  days_until_effective?: number | null;
  attestations: RegulatoryAttestationRead[];
}

export interface RegulatoryChangeCreate {
  jurisdiction_code: string;
  jurisdiction_name: string;
  agency_code: string;
  citation_number: string;
  title: string;
  summary: string;
  operational_impact: string;
  domain_scope: RegulatoryDomainScope | string;
  severity: RegulatorySeverity | string;
  status?: RegulatoryStatus | string;
  published_date: string;
  effective_date: string;
  attestation_due_date?: string | null;
  source_url?: string | null;
}

export interface RegulatoryChangeUpdate {
  jurisdiction_code?: string;
  jurisdiction_name?: string;
  agency_code?: string;
  citation_number?: string;
  title?: string;
  summary?: string;
  operational_impact?: string;
  domain_scope?: RegulatoryDomainScope | string;
  severity?: RegulatorySeverity | string;
  status?: RegulatoryStatus | string;
  published_date?: string;
  effective_date?: string;
  attestation_due_date?: string | null;
  source_url?: string | null;
}

export interface ComplianceSummary {
  total_rules: number;
  action_required_count: number;
  upcoming_count: number;
  attested_count: number;
  jurisdictions: string[];
  domain_scope_filter?: string | null;
}

export interface ComplianceSummaryParams {
  facility_id?: string | null;
  include_all?: boolean;
}

export interface ListRegulationsParams {
  jurisdiction_code?: string;
  domain_scope?: string;
  severity?: string;
  status?: string;
  search?: string;
  facility_id?: string | null;
}

const DEFAULT_BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '';

async function parseErrorDetail(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { detail?: string | Array<{ msg?: string }> };
    if (typeof body.detail === 'string') return body.detail;
    if (Array.isArray(body.detail) && body.detail[0]?.msg) {
      return body.detail
        .map((d) => d.msg)
        .filter(Boolean)
        .join('; ');
    }
  } catch {
    // ignore non-JSON body
  }
  return `HTTP ${res.status} ${res.statusText}`;
}

async function requestComplianceJson<T>(
  path: string,
  init: RequestInit,
  ctx?: ApiClientContext
): Promise<T> {
  const base = ctx?.baseUrl ?? DEFAULT_BASE_URL;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    ...(ctx?.authToken ? { Authorization: `Bearer ${ctx.authToken}` } : {}),
  };

  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      ...init,
      headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
    });
  } catch (err) {
    throw new SymphonyApiError(
      0,
      err instanceof Error ? err.message : 'Backend API unreachable.',
      'NETWORK'
    );
  }

  if (!res.ok) {
    const detail = await parseErrorDetail(res);
    throw new SymphonyApiError(res.status, detail);
  }

  return (await res.json()) as T;
}

function isOfflineFallback(err: unknown, ctx?: ApiClientContext): boolean {
  if (!isPreviewModeEnabled()) return false;
  if (!ctx?.authToken) return true;
  if (err instanceof SymphonyApiError) {
    return err.code === 'NETWORK';
  }
  return false;
}

function computeDaysUntil(dateStr: string): number {
  const target = new Date(`${dateStr}T00:00:00Z`);
  const now = new Date();
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.round((target.getTime() - todayUtc) / 86_400_000);
}

function isoDateOffset(daysOffset: number): string {
  const d = new Date(Date.now() + daysOffset * 86_400_000);
  return d.toISOString().slice(0, 10);
}

// Standalone offline preview store (zero PHI, synthetic organizational compliance rules)
let FALLBACK_REGULATIONS: RegulatoryChangeRead[] = [
  {
    id: 'reg-fallback-id-001',
    org_id: 'org-willowbrook-001',
    jurisdiction_code: 'ID',
    jurisdiction_name: 'Idaho',
    agency_code: 'IDAPA 16.03.22',
    citation_number: 'IDAPA 16.03.22.400.05',
    title: 'Medication Assistance & PRN Follow-Up Documentation Standard',
    summary:
      'Updates Idaho Residential Assisted Living Facility requirements for PRN medication administration effectiveness checks within 60 minutes and explicit delegating RN review.',
    operational_impact:
      'Med Techs and RNs must record PRN effectiveness timers inside eMAR; monthly Pharmacy QA audits must include PRN outcome completion rates.',
    domain_scope: 'clinical',
    severity: 'high',
    status: 'action_required',
    published_date: isoDateOffset(-25),
    effective_date: isoDateOffset(14),
    attestation_due_date: isoDateOffset(10),
    source_url: 'https://adminrules.idaho.gov/rules/current/16/160322.pdf',
    created_by: 'staff-don-001',
    created_at: new Date(Date.now() - 20 * 86_400_000).toISOString(),
    updated_at: new Date(Date.now() - 2 * 86_400_000).toISOString(),
    days_until_effective: 14,
    attestations: [],
  },
  {
    id: 'reg-fallback-fed-002',
    org_id: 'org-willowbrook-001',
    jurisdiction_code: 'FEDERAL',
    jurisdiction_name: 'Federal (United States)',
    agency_code: 'HIPAA 45 CFR 164',
    citation_number: '45 CFR § 164.312(b)',
    title: 'Tamper-Evident Audit Ledger & 6-Year PHI Read Retention Alignment',
    summary:
      'Clarifies electronic audit control expectations for clinical EHR systems, including immutable hash-chained PHI read logging and periodic chain integrity verification.',
    operational_impact:
      'Admin & Security leads verify SHA-256 ledger chain quarterly and archive signed compliance packets.',
    domain_scope: 'clinical',
    severity: 'standard',
    status: 'attested',
    published_date: isoDateOffset(-60),
    effective_date: isoDateOffset(-10),
    attestation_due_date: isoDateOffset(-15),
    source_url: 'https://www.ecfr.gov/current/title-45/subtitle-A/subchapter-C/part-164',
    created_by: 'staff-don-001',
    created_at: new Date(Date.now() - 55 * 86_400_000).toISOString(),
    updated_at: new Date(Date.now() - 12 * 86_400_000).toISOString(),
    days_until_effective: -10,
    attestations: [
      {
        id: 'att-fallback-001',
        org_id: 'org-willowbrook-001',
        facility_id: null,
        regulatory_change_id: 'reg-fallback-fed-002',
        attested_by: 'staff-don-001',
        attested_by_name: 'Elena Vance, RN (DON)',
        attested_by_role: 'director_nursing',
        policy_reference: 'POL-HIPAA-312B-2026',
        notes: 'Verified core_audit.ledger SHA-256 chain integrity and staff PHI read triggers.',
        attested_at: new Date(Date.now() - 12 * 86_400_000).toISOString(),
        created_at: new Date(Date.now() - 12 * 86_400_000).toISOString(),
      },
    ],
  },
  {
    id: 'reg-fallback-id-003',
    org_id: 'org-willowbrook-001',
    jurisdiction_code: 'ID',
    jurisdiction_name: 'Idaho',
    agency_code: 'IDAPA 16.03.22',
    citation_number: 'IDAPA 16.03.22.430',
    title: 'Domestic Hot Water Temperature Safety & Monthly Mixing Valve Log',
    summary:
      'Requires assisted living facilities to maintain resident-accessible hot water between 105°F and 120°F and preserve monthly temperature checks per wing.',
    operational_impact:
      'Maintenance team logs monthly wing checks in Property Operations and opens corrective work orders if readings drift.',
    domain_scope: 'all',
    severity: 'standard',
    status: 'upcoming',
    published_date: isoDateOffset(-12),
    effective_date: isoDateOffset(24),
    attestation_due_date: isoDateOffset(20),
    source_url: null,
    created_by: 'staff-don-001',
    created_at: new Date(Date.now() - 10 * 86_400_000).toISOString(),
    updated_at: new Date(Date.now() - 5 * 86_400_000).toISOString(),
    days_until_effective: 24,
    attestations: [],
  },
  {
    id: 'reg-fallback-res-004',
    org_id: 'org-riverstone-002',
    jurisdiction_code: 'ID',
    jurisdiction_name: 'Idaho',
    agency_code: 'Idaho Landlord-Tenant',
    citation_number: 'Idaho Code § 6-320',
    title: 'Residential Smoke & Carbon Monoxide Detector Turn Inspection Notice',
    summary:
      'Requires documented verification of operational smoke and CO detectors during every unit make-ready turn prior to new tenant occupancy.',
    operational_impact:
      'Property staff must verify detector test checkoff before moving units from Make-Ready Turn to Available.',
    domain_scope: 'residential',
    severity: 'high',
    status: 'action_required',
    published_date: isoDateOffset(-18),
    effective_date: isoDateOffset(19),
    attestation_due_date: isoDateOffset(15),
    source_url: 'https://legislature.idaho.gov/statutesrules/idstat/Title6/T6CH3/SECT6-320/',
    created_by: 'staff-pm-001',
    created_at: new Date(Date.now() - 14 * 86_400_000).toISOString(),
    updated_at: new Date(Date.now() - 3 * 86_400_000).toISOString(),
    days_until_effective: 19,
    attestations: [],
  },
  {
    id: 'reg-fallback-res-005',
    org_id: 'org-riverstone-002',
    jurisdiction_code: 'FEDERAL',
    jurisdiction_name: 'Federal (United States)',
    agency_code: 'HUD Fair Housing',
    citation_number: '24 CFR Part 100',
    title: 'Fair Housing Standardized Tenant Screening & Adverse Action Disclosure',
    summary:
      'Updated guidance for consistent written screening criteria and transparent adverse-action notices across residential apartment portfolios.',
    operational_impact:
      'Leasing office standardizes written move-in screening packet and archives disclosures per application.',
    domain_scope: 'residential',
    severity: 'standard',
    status: 'in_review',
    published_date: isoDateOffset(-8),
    effective_date: isoDateOffset(28),
    attestation_due_date: isoDateOffset(25),
    source_url: 'https://www.hud.gov/program_offices/fair_housing_equal_opp',
    created_by: 'staff-pm-001',
    created_at: new Date(Date.now() - 8 * 86_400_000).toISOString(),
    updated_at: new Date(Date.now() - 1 * 86_400_000).toISOString(),
    days_until_effective: 28,
    attestations: [],
  },
];

function computeFallbackSummary(
  items: RegulatoryChangeRead[],
  clinicalEnabled?: boolean,
  includeAll?: boolean
): ComplianceSummary {
  const scoped =
    clinicalEnabled === false && !includeAll
      ? items.filter((r) => r.domain_scope === 'residential' || r.domain_scope === 'all')
      : items;

  const jurisdictions = Array.from(new Set(scoped.map((r) => r.jurisdiction_code)));
  const actionRequiredCount = scoped.filter((r) => r.status === 'action_required').length;
  const upcomingCount = scoped.filter((r) => {
    const days = r.days_until_effective ?? computeDaysUntil(r.effective_date);
    return (r.status === 'upcoming' || r.status === 'action_required') && days <= 30;
  }).length;
  const attestedCount = scoped.filter((r) => r.status === 'attested').length;

  return {
    total_rules: scoped.length,
    action_required_count: actionRequiredCount,
    upcoming_count: upcomingCount,
    attested_count: attestedCount,
    jurisdictions,
    domain_scope_filter: clinicalEnabled === false && !includeAll ? 'residential+all' : null,
  };
}

export async function fetchComplianceSummary(
  params: ComplianceSummaryParams = {},
  ctx?: ApiClientContext,
  options?: { clinicalEnabled?: boolean }
): Promise<ApiResult<ComplianceSummary>> {
  const qs = new URLSearchParams();
  if (params.include_all) qs.set('include_all', 'true');
  if (params.facility_id) qs.set('facility_id', params.facility_id);
  const query = qs.toString() ? `?${qs.toString()}` : '';

  try {
    if (!ctx?.authToken) throw new SymphonyApiError(0, 'Offline preview', 'NETWORK');
    const data = await requestComplianceJson<ComplianceSummary>(
      `/api/v1/compliance/summary${query}`,
      { method: 'GET' },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isOfflineFallback(err, ctx)) {
      return {
        data: computeFallbackSummary(
          FALLBACK_REGULATIONS,
          options?.clinicalEnabled,
          params.include_all
        ),
        source: 'fallback',
      };
    }
    throw err;
  }
}

export async function fetchComplianceRegulations(
  params: ListRegulationsParams = {},
  ctx?: ApiClientContext,
  options?: { clinicalEnabled?: boolean }
): Promise<ApiResult<RegulatoryChangeRead[]>> {
  const qs = new URLSearchParams();
  if (params.jurisdiction_code) qs.set('jurisdiction_code', params.jurisdiction_code);
  if (params.domain_scope) qs.set('domain_scope', params.domain_scope);
  if (params.severity) qs.set('severity', params.severity);
  if (params.status) qs.set('status', params.status);
  if (params.search?.trim()) qs.set('search', params.search.trim());
  if (params.facility_id) qs.set('facility_id', params.facility_id);
  const query = qs.toString() ? `?${qs.toString()}` : '';

  try {
    if (!ctx?.authToken) throw new SymphonyApiError(0, 'Offline preview', 'NETWORK');
    const data = await requestComplianceJson<RegulatoryChangeRead[]>(
      `/api/v1/compliance/regulations${query}`,
      { method: 'GET' },
      ctx
    );
    const filtered =
      options?.clinicalEnabled === false && !params.domain_scope
        ? data.filter((r) => r.domain_scope !== 'clinical')
        : data;
    return { data: filtered, source: 'live' };
  } catch (err) {
    if (isOfflineFallback(err, ctx)) {
      let list = FALLBACK_REGULATIONS.map((r) => ({
        ...r,
        days_until_effective: computeDaysUntil(r.effective_date),
      }));
      if (options?.clinicalEnabled === false && !params.domain_scope) {
        list = list.filter((r) => r.domain_scope === 'residential' || r.domain_scope === 'all');
      }
      if (params.jurisdiction_code) {
        list = list.filter((r) => r.jurisdiction_code === params.jurisdiction_code);
      }
      if (params.domain_scope) {
        list = list.filter((r) => r.domain_scope === params.domain_scope);
      }
      if (params.severity) {
        list = list.filter((r) => r.severity === params.severity);
      }
      if (params.status) {
        list = list.filter((r) => r.status === params.status);
      }
      if (params.search?.trim()) {
        const needle = params.search.trim().toLowerCase();
        list = list.filter(
          (r) =>
            r.title.toLowerCase().includes(needle) ||
            r.summary.toLowerCase().includes(needle) ||
            r.citation_number.toLowerCase().includes(needle) ||
            r.agency_code.toLowerCase().includes(needle)
        );
      }
      return { data: list, source: 'fallback' };
    }
    throw err;
  }
}

export async function createComplianceRegulation(
  payload: RegulatoryChangeCreate,
  ctx?: ApiClientContext
): Promise<ApiResult<RegulatoryChangeRead>> {
  try {
    if (!ctx?.authToken) throw new SymphonyApiError(0, 'Offline preview', 'NETWORK');
    const data = await requestComplianceJson<RegulatoryChangeRead>(
      '/api/v1/compliance/regulations',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isOfflineFallback(err, ctx)) {
      const nowIso = new Date().toISOString();
      const created: RegulatoryChangeRead = {
        id: `reg-fallback-${Date.now()}`,
        org_id: 'org-local-preview',
        jurisdiction_code: payload.jurisdiction_code.toUpperCase(),
        jurisdiction_name: payload.jurisdiction_name,
        agency_code: payload.agency_code,
        citation_number: payload.citation_number,
        title: payload.title,
        summary: payload.summary,
        operational_impact: payload.operational_impact,
        domain_scope: payload.domain_scope,
        severity: payload.severity,
        status: payload.status ?? 'upcoming',
        published_date: payload.published_date,
        effective_date: payload.effective_date,
        attestation_due_date: payload.attestation_due_date ?? null,
        source_url: payload.source_url ?? null,
        created_by: 'local-preview-user',
        created_at: nowIso,
        updated_at: nowIso,
        days_until_effective: computeDaysUntil(payload.effective_date),
        attestations: [],
      };
      FALLBACK_REGULATIONS = [created, ...FALLBACK_REGULATIONS];
      return { data: created, source: 'fallback' };
    }
    throw err;
  }
}

export async function updateComplianceRegulation(
  regId: string,
  payload: RegulatoryChangeUpdate,
  ctx?: ApiClientContext
): Promise<ApiResult<RegulatoryChangeRead>> {
  try {
    if (!ctx?.authToken) throw new SymphonyApiError(0, 'Offline preview', 'NETWORK');
    const data = await requestComplianceJson<RegulatoryChangeRead>(
      `/api/v1/compliance/regulations/${encodeURIComponent(regId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isOfflineFallback(err, ctx)) {
      const nowIso = new Date().toISOString();
      let updated: RegulatoryChangeRead | null = null;
      FALLBACK_REGULATIONS = FALLBACK_REGULATIONS.map((item) => {
        if (item.id !== regId) return item;
        updated = {
          ...item,
          ...payload,
          updated_at: nowIso,
          days_until_effective: computeDaysUntil(payload.effective_date ?? item.effective_date),
        };
        return updated;
      });
      if (!updated) {
        throw new SymphonyApiError(404, 'Regulatory change not found.');
      }
      return { data: updated, source: 'fallback' };
    }
    throw err;
  }
}

export async function attestComplianceRegulation(
  regId: string,
  payload: RegulatoryAttestationCreate,
  ctx?: ApiClientContext
): Promise<ApiResult<RegulatoryAttestationRead>> {
  try {
    if (!ctx?.authToken) throw new SymphonyApiError(0, 'Offline preview', 'NETWORK');
    const data = await requestComplianceJson<RegulatoryAttestationRead>(
      `/api/v1/compliance/regulations/${encodeURIComponent(regId)}/attest`,
      {
        method: 'POST',
        body: JSON.stringify({
          ...payload,
          regulatory_change_id: regId,
        }),
      },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isOfflineFallback(err, ctx)) {
      const nowIso = new Date().toISOString();
      const att: RegulatoryAttestationRead = {
        id: `att-fallback-${Date.now()}`,
        org_id: 'org-local-preview',
        facility_id: payload.facility_id ?? null,
        regulatory_change_id: regId,
        attested_by: 'local-preview-user',
        attested_by_name: payload.attested_by_name,
        attested_by_role: payload.attested_by_role,
        policy_reference: payload.policy_reference ?? null,
        notes: payload.notes ?? null,
        attested_at: nowIso,
        created_at: nowIso,
      };
      FALLBACK_REGULATIONS = FALLBACK_REGULATIONS.map((item) =>
        item.id === regId
          ? {
              ...item,
              status: 'attested',
              updated_at: nowIso,
              attestations: [att, ...item.attestations],
            }
          : item
      );
      return { data: att, source: 'fallback' };
    }
    throw err;
  }
}
