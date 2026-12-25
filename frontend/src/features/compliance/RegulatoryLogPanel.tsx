import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  Clock,
  ExternalLink,
  FileCheck2,
  Globe2,
  Plus,
  RefreshCw,
  Scale,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  attestComplianceRegulation,
  createComplianceRegulation,
  fetchComplianceRegulations,
  fetchComplianceSummary,
  formatFriendlyApiError,
  updateComplianceRegulation,
  type ComplianceSummary,
  type RegulatoryChangeCreate,
  type RegulatoryChangeRead,
  type RegulatoryDomainScope,
  type RegulatorySeverity,
  type RegulatoryStatus,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { useLiveAuth } from '../auth/LiveAuthContext';

const BASE_JURISDICTIONS = ['ID', 'CA', 'WA', 'TX', 'FEDERAL'] as const;

const JURISDICTION_NAMES: Record<string, string> = {
  ID: 'Idaho',
  CA: 'California',
  WA: 'Washington',
  TX: 'Texas',
  OH: 'Ohio',
  OR: 'Oregon',
  UT: 'Utah',
  MT: 'Montana',
  FEDERAL: 'Federal (United States)',
};

const AUTHORIZED_ROLES = new Set([
  'director_nursing',
  'rph',
  'facility_admin',
  'org_admin',
  'super_admin',
  'platform_super_admin',
]);

export interface RegulatoryLogPanelProps {
  facilityId?: string | null;
  clinicalEnabled?: boolean;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function futureIso(daysAhead: number): string {
  return new Date(Date.now() + daysAhead * 86_400_000).toISOString().slice(0, 10);
}

function formatDateShort(iso?: string | null): string {
  if (!iso) return '—';
  const parsed = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function formatTimestamp(iso?: string | null): string {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const RegulatoryLogPanel: React.FC<RegulatoryLogPanelProps> = ({
  facilityId,
  clinicalEnabled,
}) => {
  const {
    activeProperty,
    activePropertyId,
    isActivePropertyClinical,
    activeRole,
    activeStaff,
    getApiClientContext,
    pushToast,
    t,
  } = useSymphony();
  const { profile: liveProfile, isPlatformSuperAdmin } = useLiveAuth();

  const resolvedFacilityId =
    facilityId !== undefined
      ? facilityId
      : activePropertyId && activePropertyId !== 'all'
        ? activePropertyId
        : activeProperty?.id ?? null;

  const resolvedClinicalEnabled =
    clinicalEnabled !== undefined ? clinicalEnabled : isActivePropertyClinical;

  const canonicalRole = useMemo(() => {
    if (isPlatformSuperAdmin) return 'platform_super_admin';
    if (liveProfile?.active_role) return liveProfile.active_role.trim().toLowerCase();
    const code = activeRole.shortCode.toLowerCase();
    if (code === 'corp') return 'super_admin';
    if (code === 'admin') return 'org_admin';
    if (code === 'don') return 'director_nursing';
    if (code === 'rph') return 'rph';
    return code;
  }, [isPlatformSuperAdmin, liveProfile?.active_role, activeRole.shortCode]);

  const canManageRegulations = AUTHORIZED_ROLES.has(canonicalRole);

  const actorDisplayName = liveProfile?.full_name || activeStaff.name || 'Compliance Reviewer';
  const actorRoleLabel = liveProfile?.active_role || canonicalRole || activeRole.shortCode;

  // Data state
  const [summary, setSummary] = useState<ComplianceSummary | null>(null);
  const [regulations, setRegulations] = useState<RegulatoryChangeRead[]>([]);
  const [dataSource, setDataSource] = useState<'live' | 'fallback'>('live');
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Filter state
  const [jurisdictionFilter, setJurisdictionFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [searchInput, setSearchInput] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');

  // Slide-over drawer state
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [updatingStatus, setUpdatingStatus] = useState<boolean>(false);
  const [policyRef, setPolicyRef] = useState<string>('');
  const [attestNotes, setAttestNotes] = useState<string>('');
  const [attesting, setAttesting] = useState<boolean>(false);
  const [drawerError, setDrawerError] = useState<string | null>(null);
  const [showAdditionalAttestForm, setShowAdditionalAttestForm] = useState<boolean>(false);

  // Create modal state
  const [isCreateOpen, setIsCreateOpen] = useState<boolean>(false);
  const [creating, setCreating] = useState<boolean>(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [formState, setFormState] = useState<RegulatoryChangeCreate>(() => ({
    jurisdiction_code: 'ID',
    jurisdiction_name: 'Idaho',
    agency_code: '',
    citation_number: '',
    title: '',
    summary: '',
    operational_impact: '',
    domain_scope: resolvedClinicalEnabled ? 'clinical' : 'residential',
    severity: 'high',
    status: 'action_required',
    published_date: todayIso(),
    effective_date: futureIso(21),
    attestation_due_date: futureIso(14),
    source_url: '',
  }));

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(searchInput.trim()), 260);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    setFormState((prev) => ({
      ...prev,
      domain_scope: resolvedClinicalEnabled ? prev.domain_scope : 'residential',
    }));
  }, [resolvedClinicalEnabled]);

  const loadComplianceData = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    const ctx = getApiClientContext();
    try {
      const [sumRes, listRes] = await Promise.all([
        fetchComplianceSummary(
          { facility_id: resolvedFacilityId },
          ctx,
          { clinicalEnabled: resolvedClinicalEnabled }
        ),
        fetchComplianceRegulations(
          {
            jurisdiction_code: jurisdictionFilter !== 'ALL' ? jurisdictionFilter : undefined,
            status: statusFilter !== 'ALL' ? statusFilter : undefined,
            search: debouncedSearch || undefined,
            facility_id: resolvedFacilityId,
          },
          ctx,
          { clinicalEnabled: resolvedClinicalEnabled }
        ),
      ]);
      setSummary(sumRes.data);
      setRegulations(listRes.data);
      setDataSource(listRes.source);
    } catch (err) {
      setErrorMsg(formatFriendlyApiError(err));
    } finally {
      setLoading(false);
    }
  }, [
    debouncedSearch,
    getApiClientContext,
    jurisdictionFilter,
    resolvedClinicalEnabled,
    resolvedFacilityId,
    statusFilter,
  ]);

  useEffect(() => {
    void loadComplianceData();
  }, [loadComplianceData]);

  const selectedRegulation = useMemo(
    () => regulations.find((item) => item.id === selectedId) ?? null,
    [regulations, selectedId]
  );

  // Close drawer/modal on Escape
  useEffect(() => {
    if (!selectedId && !isCreateOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isCreateOpen) setIsCreateOpen(false);
        else if (selectedId) setSelectedId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedId, isCreateOpen]);

  const availableJurisdictions = useMemo(() => {
    const set = new Set<string>(BASE_JURISDICTIONS);
    summary?.jurisdictions.forEach((j) => {
      if (j) set.add(j.toUpperCase());
    });
    regulations.forEach((r) => {
      if (r.jurisdiction_code) set.add(r.jurisdiction_code.toUpperCase());
    });
    return Array.from(set);
  }, [summary?.jurisdictions, regulations]);

  const cl = t.complianceLog;

  const statusLabel = (status: string): string => {
    switch (status) {
      case 'action_required':
        return cl.statusActionRequired;
      case 'upcoming':
        return cl.statusUpcoming;
      case 'in_review':
        return cl.statusInReview;
      case 'attested':
        return cl.statusAttested;
      case 'archived':
        return cl.statusArchived;
      default:
        return status;
    }
  };

  const severityLabel = (severity: string): string => {
    switch (severity) {
      case 'critical':
        return cl.severityCritical;
      case 'high':
        return cl.severityHigh;
      case 'standard':
        return cl.severityStandard;
      case 'informational':
        return cl.severityInformational;
      default:
        return severity;
    }
  };

  const scopeLabel = (scope: string): string => {
    switch (scope) {
      case 'clinical':
        return cl.scopeClinical;
      case 'residential':
        return cl.scopeResidential;
      case 'all':
        return cl.scopeAll;
      default:
        return scope;
    }
  };

  const countdownLabel = (days?: number | null): string => {
    if (days === null || days === undefined) return '—';
    if (days === 0) return cl.effectiveToday;
    if (days > 0) return cl.inDaysPrefix.replace('{n}', String(days));
    return cl.daysAgoPrefix.replace('{n}', String(Math.abs(days)));
  };

  const statusBadgeClasses = (status: string): string => {
    switch (status) {
      case 'action_required':
        return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
      case 'upcoming':
        return 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30';
      case 'in_review':
        return 'bg-sky-500/15 text-sky-300 border-sky-500/30';
      case 'attested':
        return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
      case 'archived':
        return 'bg-slate-500/15 text-slate-400 border-slate-500/30';
      default:
        return 'bg-white/5 text-[var(--text-secondary)] border-white/10';
    }
  };

  const severityDotClass = (severity: string): string => {
    switch (severity) {
      case 'critical':
        return 'bg-rose-400';
      case 'high':
        return 'bg-amber-400';
      case 'standard':
        return 'bg-indigo-400';
      default:
        return 'bg-slate-400';
    }
  };

  const openDrawer = (item: RegulatoryChangeRead) => {
    setSelectedId(item.id);
    setPolicyRef('');
    setAttestNotes('');
    setDrawerError(null);
    setShowAdditionalAttestForm(false);
  };

  const handleStatusChange = async (newStatus: RegulatoryStatus) => {
    if (!selectedRegulation || !canManageRegulations) return;
    setUpdatingStatus(true);
    setDrawerError(null);
    try {
      await updateComplianceRegulation(
        selectedRegulation.id,
        { status: newStatus },
        getApiClientContext()
      );
      pushToast({
        title: cl.statusUpdatedToast,
        detail: `${selectedRegulation.citation_number} → ${statusLabel(newStatus)}`,
        tone: 'indigo',
      });
      await loadComplianceData();
    } catch (err) {
      setDrawerError(formatFriendlyApiError(err));
    } finally {
      setUpdatingStatus(false);
    }
  };

  const handleAttestSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRegulation || !canManageRegulations) return;
    setAttesting(true);
    setDrawerError(null);
    try {
      await attestComplianceRegulation(
        selectedRegulation.id,
        {
          regulatory_change_id: selectedRegulation.id,
          facility_id: resolvedFacilityId,
          attested_by_name: actorDisplayName,
          attested_by_role: actorRoleLabel,
          policy_reference: policyRef.trim() || null,
          notes: attestNotes.trim() || null,
        },
        getApiClientContext()
      );
      setPolicyRef('');
      setAttestNotes('');
      setShowAdditionalAttestForm(false);
      pushToast({
        title: cl.attestedToastTitle,
        detail: cl.attestedToastDetail,
        tone: 'matcha',
      });
      await loadComplianceData();
    } catch (err) {
      setDrawerError(formatFriendlyApiError(err));
    } finally {
      setAttesting(false);
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageRegulations) return;
    if (
      !formState.jurisdiction_code.trim() ||
      !formState.agency_code.trim() ||
      !formState.citation_number.trim() ||
      !formState.title.trim() ||
      !formState.summary.trim() ||
      !formState.operational_impact.trim()
    ) {
      setCreateError(cl.requiredFieldsError);
      return;
    }

    setCreating(true);
    setCreateError(null);
    try {
      const codeUpper = formState.jurisdiction_code.trim().toUpperCase();
      const payload: RegulatoryChangeCreate = {
        ...formState,
        jurisdiction_code: codeUpper,
        jurisdiction_name:
          formState.jurisdiction_name.trim() || JURISDICTION_NAMES[codeUpper] || codeUpper,
        agency_code: formState.agency_code.trim(),
        citation_number: formState.citation_number.trim(),
        title: formState.title.trim(),
        summary: formState.summary.trim(),
        operational_impact: formState.operational_impact.trim(),
        attestation_due_date: formState.attestation_due_date || null,
        source_url: formState.source_url?.trim() || null,
      };
      const res = await createComplianceRegulation(payload, getApiClientContext());
      setIsCreateOpen(false);
      setFormState({
        jurisdiction_code: 'ID',
        jurisdiction_name: 'Idaho',
        agency_code: '',
        citation_number: '',
        title: '',
        summary: '',
        operational_impact: '',
        domain_scope: resolvedClinicalEnabled ? 'clinical' : 'residential',
        severity: 'high',
        status: 'action_required',
        published_date: todayIso(),
        effective_date: futureIso(21),
        attestation_due_date: futureIso(14),
        source_url: '',
      });
      pushToast({
        title: cl.createdToastTitle,
        detail: `${res.data.jurisdiction_code} · ${res.data.citation_number}`,
        tone: 'matcha',
      });
      await loadComplianceData();
      setSelectedId(res.data.id);
    } catch (err) {
      setCreateError(formatFriendlyApiError(err));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-base font-semibold text-[var(--text-primary)] tracking-tight flex items-center gap-2">
              <Scale className="h-4 w-4 text-indigo-400" />
              {cl.title}
            </h2>
            <span className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)]">
              {resolvedClinicalEnabled ? cl.scopeBadgeClinical : cl.scopeBadgeResidential}
            </span>
            {dataSource === 'fallback' && (
              <span className="inline-flex items-center rounded-full border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                {cl.previewModeBadge}
              </span>
            )}
          </div>
          <p className="text-xs text-[var(--text-secondary)] max-w-2xl">
            {resolvedClinicalEnabled ? cl.subtitleClinical : cl.subtitleResidential}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadComplianceData()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[var(--bg-card)] px-3 py-2 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-white/20 transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            {cl.refreshBtn}
          </button>

          {canManageRegulations && (
            <button
              type="button"
              onClick={() => {
                setCreateError(null);
                setIsCreateOpen(true);
              }}
              style={{ backgroundColor: 'var(--accent-primary)' }}
              className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold text-white hover:opacity-90 transition cursor-pointer shadow-sm"
            >
              <Plus className="h-3.5 w-3.5" />
              {cl.logUpdateBtn}
            </button>
          )}
        </div>
      </div>

      {/* Calm Telemetry Strip */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-4">
          <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
            <span>{cl.kpiActionRequired}</span>
            <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
              {summary?.action_required_count ?? 0}
            </span>
            <span className="text-[11px] text-[var(--text-muted)]">
              / {summary?.total_rules ?? 0} {cl.kpiTotalRulesSuffix}
            </span>
          </div>
        </div>

        <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-4">
          <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
            <span>{cl.kpiUpcoming30d}</span>
            <CalendarClock className="h-3.5 w-3.5 text-indigo-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
              {summary?.upcoming_count ?? 0}
            </span>
            <span className="text-[11px] text-[var(--text-muted)]">{cl.kpiWithin30Days}</span>
          </div>
        </div>

        <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-4">
          <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
            <span>{cl.kpiAttested}</span>
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold tabular-nums text-emerald-400">
              {summary?.attested_count ?? 0}
            </span>
            <span className="text-[11px] text-[var(--text-muted)]">{cl.kpiHashChained}</span>
          </div>
        </div>

        <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-4">
          <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
            <span>{cl.kpiJurisdictions}</span>
            <Globe2 className="h-3.5 w-3.5 text-sky-400" />
          </div>
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {summary && summary.jurisdictions.length > 0 ? (
              summary.jurisdictions.map((code) => (
                <span
                  key={code}
                  className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono text-[10.5px] font-medium text-[var(--text-primary)]"
                >
                  {code}
                </span>
              ))
            ) : (
              <span className="text-xs text-[var(--text-muted)]">—</span>
            )}
          </div>
        </div>
      </div>

      {/* Clean Filter Bar */}
      <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Jurisdiction Pills */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10.5px] font-medium uppercase tracking-wider text-[var(--text-muted)] mr-1">
              {cl.filterJurisdiction}
            </span>
            <button
              type="button"
              onClick={() => setJurisdictionFilter('ALL')}
              className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition cursor-pointer border ${
                jurisdictionFilter === 'ALL'
                  ? 'border-indigo-400/50 bg-indigo-500/20 text-indigo-200'
                  : 'border-white/10 bg-white/[0.02] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {cl.filterAll}
            </button>
            {availableJurisdictions.map((code) => (
              <button
                key={code}
                type="button"
                onClick={() => setJurisdictionFilter(code)}
                className={`rounded-lg px-2.5 py-1 font-mono text-[11px] font-medium transition cursor-pointer border ${
                  jurisdictionFilter === code
                    ? 'border-indigo-400/50 bg-indigo-500/20 text-indigo-200'
                    : 'border-white/10 bg-white/[0.02] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {code}
              </button>
            ))}
          </div>

          {/* Search Input */}
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder={cl.searchPlaceholder}
              className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] pl-8 pr-3 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>
        </div>

        {/* Status Pills */}
        <div className="flex flex-wrap items-center gap-1.5 border-t border-white/[0.06] pt-3">
          <span className="text-[10.5px] font-medium uppercase tracking-wider text-[var(--text-muted)] mr-1">
            {cl.filterStatus}
          </span>
          {(
            [
              { id: 'ALL', label: cl.filterAll },
              { id: 'action_required', label: cl.statusActionRequired },
              { id: 'upcoming', label: cl.statusUpcoming },
              { id: 'in_review', label: cl.statusInReview },
              { id: 'attested', label: cl.statusAttested },
            ] as const
          ).map((pill) => (
            <button
              key={pill.id}
              type="button"
              onClick={() => setStatusFilter(pill.id)}
              className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition cursor-pointer border ${
                statusFilter === pill.id
                  ? 'border-indigo-400/50 bg-indigo-500/20 text-indigo-200'
                  : 'border-white/10 bg-white/[0.02] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {pill.label}
            </button>
          ))}
        </div>
      </div>

      {/* Calm Error Banner */}
      {errorMsg && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200 flex items-center justify-between gap-3">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => void loadComplianceData()}
            className="text-[11px] font-semibold underline hover:text-white cursor-pointer"
          >
            {cl.retryBtn}
          </button>
        </div>
      )}

      {/* Quiet Regulation List */}
      <div className="space-y-2.5">
        {loading ? (
          <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-8 text-center text-xs text-[var(--text-muted)]">
            {cl.loadingText}
          </div>
        ) : regulations.length === 0 ? (
          <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-10 text-center space-y-2">
            <Scale className="mx-auto h-6 w-6 text-[var(--text-muted)] opacity-60" />
            <p className="text-sm font-medium text-[var(--text-primary)]">{cl.emptyTitle}</p>
            <p className="text-xs text-[var(--text-secondary)] max-w-md mx-auto">
              {cl.emptySubtitle}
            </p>
          </div>
        ) : (
          regulations.map((item) => {
            const isSelected = item.id === selectedId;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => openDrawer(item)}
                className={`group w-full rounded-2xl border p-4 text-left transition cursor-pointer ${
                  isSelected
                    ? 'border-indigo-400/60 bg-indigo-500/[0.07]'
                    : 'border-white/10 bg-[var(--bg-card)] hover:border-white/20 hover:bg-white/[0.02]'
                }`}
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-md border border-indigo-400/30 bg-indigo-500/15 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-indigo-200">
                        {item.jurisdiction_code}
                      </span>
                      <span className="font-mono text-[11px] text-[var(--text-muted)]">
                        {item.agency_code} · {item.citation_number}
                      </span>
                      <span className="inline-flex items-center gap-1.5 text-[10.5px] text-[var(--text-secondary)]">
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${severityDotClass(item.severity)}`}
                        />
                        {severityLabel(item.severity)}
                      </span>
                    </div>

                    <h3 className="text-sm font-medium text-[var(--text-primary)] group-hover:text-white transition truncate">
                      {item.title}
                    </h3>

                    <p className="text-xs text-[var(--text-secondary)] line-clamp-1">
                      {item.summary}
                    </p>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2.5 sm:justify-end">
                    <div className="text-right">
                      <div className="text-[11px] font-medium tabular-nums text-[var(--text-primary)]">
                        {formatDateShort(item.effective_date)}
                      </div>
                      <div className="text-[10.5px] tabular-nums text-[var(--text-muted)]">
                        {countdownLabel(item.days_until_effective)}
                      </div>
                    </div>

                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10.5px] font-medium ${statusBadgeClasses(
                        item.status
                      )}`}
                    >
                      {statusLabel(item.status)}
                    </span>

                    {item.attestations.length > 0 && (
                      <span
                        title={cl.attestationHistoryTitle}
                        className="inline-flex items-center gap-1 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium tabular-nums text-emerald-300"
                      >
                        <FileCheck2 className="h-3 w-3" />
                        {item.attestations.length}
                      </span>
                    )}

                    <ChevronRight className="h-4 w-4 text-[var(--text-muted)] group-hover:text-[var(--text-primary)] transition" />
                  </div>
                </div>
              </button>
            );
          })
        )}
      </div>

      {/* Slide-Over Detail & Attestation Drawer (Portaled) */}
      {selectedRegulation &&
        typeof document !== 'undefined' &&
        createPortal(
          <div className="fixed inset-0 z-[100] flex justify-end bg-black/60 backdrop-blur-sm">
            <div
              className="fixed inset-0"
              aria-hidden="true"
              onClick={() => setSelectedId(null)}
            />
            <aside
              role="dialog"
              aria-modal="true"
              className="relative z-10 flex h-full w-full max-w-xl flex-col border-l border-white/10 bg-[var(--bg-input)] text-[var(--text-primary)] shadow-2xl"
            >
              {/* Drawer Header */}
              <div className="flex items-start justify-between gap-4 border-b border-white/10 px-6 py-5">
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-md border border-indigo-400/30 bg-indigo-500/15 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-indigo-200">
                      {selectedRegulation.jurisdiction_code}
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)]">
                      {selectedRegulation.jurisdiction_name}
                    </span>
                    <span className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[10px] text-[var(--text-secondary)]">
                      {scopeLabel(selectedRegulation.domain_scope)}
                    </span>
                  </div>
                  <h3 className="text-base font-semibold leading-snug text-white">
                    {selectedRegulation.title}
                  </h3>
                  <p className="font-mono text-[11px] text-[var(--text-muted)]">
                    {selectedRegulation.agency_code} · {selectedRegulation.citation_number}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => setSelectedId(null)}
                  className="rounded-lg border border-white/10 bg-white/[0.03] p-1.5 text-[var(--text-secondary)] hover:text-white transition cursor-pointer"
                  aria-label="Close"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Drawer Scroll Body */}
              <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
                {drawerError && (
                  <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
                    {drawerError}
                  </div>
                )}

                {/* Dates & Status Row */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
                    <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                      {cl.publishedDateLabel}
                    </div>
                    <div className="mt-1 text-xs font-medium tabular-nums text-[var(--text-primary)]">
                      {formatDateShort(selectedRegulation.published_date)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
                    <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                      {cl.effectiveDateLabel}
                    </div>
                    <div className="mt-1 text-xs font-medium tabular-nums text-[var(--text-primary)]">
                      {formatDateShort(selectedRegulation.effective_date)}
                    </div>
                    <div className="text-[10px] tabular-nums text-indigo-300">
                      {countdownLabel(selectedRegulation.days_until_effective)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
                    <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                      {cl.attestationDueLabel}
                    </div>
                    <div className="mt-1 text-xs font-medium tabular-nums text-[var(--text-primary)]">
                      {formatDateShort(selectedRegulation.attestation_due_date)}
                    </div>
                  </div>
                </div>

                {/* Inline Status Selector & Severity */}
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/[0.02] p-3.5">
                  <div className="flex items-center gap-2 text-xs">
                    <span
                      className={`h-2 w-2 rounded-full ${severityDotClass(
                        selectedRegulation.severity
                      )}`}
                    />
                    <span className="text-[var(--text-muted)]">{cl.severityLabel}:</span>
                    <span className="font-medium text-[var(--text-primary)]">
                      {severityLabel(selectedRegulation.severity)}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <label
                      htmlFor="reg-inline-status"
                      className="text-[11px] text-[var(--text-muted)]"
                    >
                      {cl.statusLabel}
                    </label>
                    {canManageRegulations ? (
                      <select
                        id="reg-inline-status"
                        value={selectedRegulation.status}
                        disabled={updatingStatus}
                        onChange={(e) => void handleStatusChange(e.target.value as RegulatoryStatus)}
                        className="rounded-lg border border-white/15 bg-[var(--bg-input)] px-2.5 py-1 text-xs font-medium text-white focus:border-indigo-400 focus:outline-none cursor-pointer disabled:opacity-50"
                      >
                        <option value="action_required">{cl.statusActionRequired}</option>
                        <option value="upcoming">{cl.statusUpcoming}</option>
                        <option value="in_review">{cl.statusInReview}</option>
                        <option value="attested">{cl.statusAttested}</option>
                        <option value="archived">{cl.statusArchived}</option>
                      </select>
                    ) : (
                      <span
                        className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${statusBadgeClasses(
                          selectedRegulation.status
                        )}`}
                      >
                        {statusLabel(selectedRegulation.status)}
                      </span>
                    )}
                  </div>
                </div>

                {/* Summary */}
                <section className="space-y-1.5">
                  <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    {cl.summaryLabel}
                  </h4>
                  <p className="text-xs leading-relaxed text-[var(--text-primary)]">
                    {selectedRegulation.summary}
                  </p>
                </section>

                {/* Operational Impact */}
                <section className="space-y-1.5">
                  <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    {cl.operationalImpactLabel}
                  </h4>
                  <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                    {selectedRegulation.operational_impact}
                  </div>
                </section>

                {/* Source Link */}
                {selectedRegulation.source_url && (
                  <div>
                    <a
                      href={selectedRegulation.source_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-300 hover:text-indigo-200 underline underline-offset-4"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      {cl.viewSourceLink}
                    </a>
                  </div>
                )}

                {/* Attestation Confirmation Banner or Sign-Off Form */}
                {canManageRegulations && (() => {
                  const isAttested = selectedRegulation.status === 'attested';
                  const latestAtt = selectedRegulation.attestations[0] ?? null;
                  const showForm = !isAttested || showAdditionalAttestForm;

                  return (
                    <div className="space-y-3">
                      {isAttested && (
                        <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/[0.07] p-4 space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                              <h4 className="text-xs font-semibold text-emerald-200">
                                {cl.signedOffBannerTitle}
                              </h4>
                            </div>
                            <button
                              type="button"
                              onClick={() => setShowAdditionalAttestForm((v) => !v)}
                              className="text-[11px] font-medium text-emerald-300 hover:text-emerald-200 underline underline-offset-4 cursor-pointer"
                            >
                              {showAdditionalAttestForm
                                ? cl.hideAdditionalAttestationBtn
                                : cl.recordAdditionalAttestationBtn}
                            </button>
                          </div>

                          {latestAtt ? (
                            <div className="text-xs text-emerald-100/85 space-y-1">
                              <p>
                                <span className="text-emerald-300/80">{cl.signedOffBannerLatest}:</span>{' '}
                                <span className="font-medium text-white">
                                  {latestAtt.attested_by_name}
                                </span>{' '}
                                <span className="font-mono text-[10.5px] text-emerald-300/90">
                                  ({latestAtt.attested_by_role})
                                </span>{' '}
                                ·{' '}
                                <span className="tabular-nums text-[11px] text-emerald-200/80">
                                  {formatTimestamp(latestAtt.attested_at)}
                                </span>
                              </p>
                              {latestAtt.policy_reference && (
                                <p className="font-mono text-[11px] text-emerald-300">
                                  {cl.policyRefPrefix}: {latestAtt.policy_reference}
                                </p>
                              )}
                            </div>
                          ) : (
                            <p className="text-[11px] text-emerald-200/80">
                              {cl.auditLedgerChainNotice}
                            </p>
                          )}
                        </div>
                      )}

                      {showForm && (
                        <form
                          onSubmit={(e) => void handleAttestSubmit(e)}
                          className="rounded-2xl border border-emerald-500/25 bg-emerald-500/[0.05] p-4 space-y-3.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <h4 className="text-xs font-semibold text-emerald-200 flex items-center gap-1.5">
                              <ShieldCheck className="h-4 w-4 text-emerald-400" />
                              {cl.attestSectionTitle}
                            </h4>
                            <span className="font-mono text-[10px] text-emerald-300/80">
                              {actorDisplayName}
                            </span>
                          </div>

                          <div className="space-y-2.5">
                            <div>
                              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                                {cl.policyReferenceLabel}
                              </label>
                              <input
                                type="text"
                                value={policyRef}
                                onChange={(e) => setPolicyRef(e.target.value)}
                                placeholder={cl.policyReferencePlaceholder}
                                className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-white placeholder:text-[var(--text-muted)] focus:border-emerald-400 focus:outline-none"
                              />
                            </div>

                            <div>
                              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                                {cl.attestNotesLabel}
                              </label>
                              <textarea
                                rows={2}
                                value={attestNotes}
                                onChange={(e) => setAttestNotes(e.target.value)}
                                placeholder={cl.attestNotesPlaceholder}
                                className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-white placeholder:text-[var(--text-muted)] focus:border-emerald-400 focus:outline-none resize-none"
                              />
                            </div>
                          </div>

                          <p className="text-[10.5px] leading-relaxed text-emerald-200/75">
                            {cl.auditLedgerChainNotice}
                          </p>

                          <button
                            type="submit"
                            disabled={attesting}
                            className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 transition cursor-pointer disabled:opacity-50"
                          >
                            <FileCheck2 className="h-3.5 w-3.5" />
                            {attesting ? cl.attestingBtn : cl.attestSignOffBtn}
                          </button>
                        </form>
                      )}
                    </div>
                  );
                })()}

                {/* Chronological Attestation History */}
                <section className="space-y-2.5">
                  <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)] flex items-center gap-1.5">
                    <Clock className="h-3.5 w-3.5" />
                    {cl.attestationHistoryTitle} ({selectedRegulation.attestations.length})
                  </h4>

                  {selectedRegulation.attestations.length === 0 ? (
                    <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4 text-xs text-[var(--text-muted)]">
                      {cl.noAttestationsYet}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {selectedRegulation.attestations.map((att) => (
                        <div
                          key={att.id}
                          className="rounded-xl border border-white/10 bg-white/[0.02] p-3.5 space-y-1.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-medium text-white">
                                {att.attested_by_name}
                              </span>
                              <span className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                                {att.attested_by_role}
                              </span>
                            </div>
                            <span className="text-[10.5px] tabular-nums text-[var(--text-muted)]">
                              {formatTimestamp(att.attested_at)}
                            </span>
                          </div>

                          {att.policy_reference && (
                            <div className="font-mono text-[11px] text-emerald-300">
                              {cl.policyRefPrefix}: {att.policy_reference}
                            </div>
                          )}

                          {att.notes && (
                            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                              {att.notes}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            </aside>
          </div>,
          document.body
        )}

      {/* Portaled + Log Regulatory Update Modal */}
      {isCreateOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
            <div
              className="fixed inset-0"
              aria-hidden="true"
              onClick={() => setIsCreateOpen(false)}
            />
            <div
              role="dialog"
              aria-modal="true"
              className="relative z-10 w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-white/10 bg-[var(--bg-input)] p-6 text-[var(--text-primary)] shadow-2xl space-y-5"
            >
              <div className="flex items-start justify-between gap-4 border-b border-white/10 pb-4">
                <div>
                  <h3 className="text-base font-semibold text-white flex items-center gap-2">
                    <Scale className="h-4 w-4 text-indigo-400" />
                    {cl.createModalTitle}
                  </h3>
                  <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                    {cl.createModalSubtitle}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setIsCreateOpen(false)}
                  className="rounded-lg border border-white/10 bg-white/[0.03] p-1.5 text-[var(--text-secondary)] hover:text-white cursor-pointer"
                  aria-label="Close"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {createError && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
                  {createError}
                </div>
              )}

              <form onSubmit={(e) => void handleCreateSubmit(e)} className="space-y-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                      {cl.fieldJurisdictionCode}
                    </label>
                    <input
                      type="text"
                      required
                      value={formState.jurisdiction_code}
                      onChange={(e) => {
                        const code = e.target.value.toUpperCase().slice(0, 16);
                        setFormState((prev) => ({
                          ...prev,
                          jurisdiction_code: code,
                          jurisdiction_name: JURISDICTION_NAMES[code] ?? prev.jurisdiction_name,
                        }));
                      }}
                      placeholder="ID, CA, WA, FEDERAL"
                      className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-white focus:border-indigo-400 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                      {cl.fieldJurisdictionName}
                    </label>
                    <input
                      type="text"
                      required
                      value={formState.jurisdiction_name}
                      onChange={(e) =>
                        setFormState((prev) => ({ ...prev, jurisdiction_name: e.target.value }))
                      }
                      placeholder="Idaho"
                      className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                      {cl.fieldDomainScope}
                    </label>
                    <select
                      value={formState.domain_scope}
                      onChange={(e) =>
                        setFormState((prev) => ({
                          ...prev,
                          domain_scope: e.target.value as RegulatoryDomainScope,
                        }))
                      }
                      className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
                    >
                      {resolvedClinicalEnabled && (
                        <option value="clinical">{cl.scopeClinical}</option>
                      )}
                      <option value="residential">{cl.scopeResidential}</option>
                      <option value="all">{cl.scopeAll}</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                      {cl.fieldAgencyCode}
                    </label>
                    <input
                      type="text"
                      required
                      value={formState.agency_code}
                      onChange={(e) =>
                        setFormState((prev) => ({ ...prev, agency_code: e.target.value }))
                      }
                      placeholder="IDAPA 16.03.22 / CMS-3442-F"
                      className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                      {cl.fieldCitationNumber}
                    </label>
                    <input
                      type="text"
                      required
                      value={formState.citation_number}
                      onChange={(e) =>
                        setFormState((prev) => ({ ...prev, citation_number: e.target.value }))
                      }
                      placeholder="16.03.22.400.05"
                      className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-white focus:border-indigo-400 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                    {cl.fieldTitle}
                  </label>
                  <input
                    type="text"
                    required
                    value={formState.title}
                    onChange={(e) => setFormState((prev) => ({ ...prev, title: e.target.value }))}
                    placeholder={cl.fieldTitlePlaceholder}
                    className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
                  />
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                      {cl.severityLabel}
                    </label>
                    <select
                      value={formState.severity}
                      onChange={(e) =>
                        setFormState((prev) => ({
                          ...prev,
                          severity: e.target.value as RegulatorySeverity,
                        }))
                      }
                      className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
                    >
                      <option value="critical">{cl.severityCritical}</option>
                      <option value="high">{cl.severityHigh}</option>
                      <option value="standard">{cl.severityStandard}</option>
                      <option value="informational">{cl.severityInformational}</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                      {cl.statusLabel}
                    </label>
                    <select
                      value={formState.status}
                      onChange={(e) =>
                        setFormState((prev) => ({
                          ...prev,
                          status: e.target.value as RegulatoryStatus,
                        }))
                      }
                      className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
                    >
                      <option value="action_required">{cl.statusActionRequired}</option>
                      <option value="upcoming">{cl.statusUpcoming}</option>
                      <option value="in_review">{cl.statusInReview}</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                      {cl.publishedDateLabel}
                    </label>
                    <input
                      type="date"
                      required
                      value={formState.published_date}
                      onChange={(e) =>
                        setFormState((prev) => ({ ...prev, published_date: e.target.value }))
                      }
                      className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs tabular-nums text-white focus:border-indigo-400 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                      {cl.effectiveDateLabel}
                    </label>
                    <input
                      type="date"
                      required
                      value={formState.effective_date}
                      onChange={(e) =>
                        setFormState((prev) => ({ ...prev, effective_date: e.target.value }))
                      }
                      className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs tabular-nums text-white focus:border-indigo-400 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                      {cl.attestationDueLabel}
                    </label>
                    <input
                      type="date"
                      value={formState.attestation_due_date ?? ''}
                      onChange={(e) =>
                        setFormState((prev) => ({
                          ...prev,
                          attestation_due_date: e.target.value || null,
                        }))
                      }
                      className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs tabular-nums text-white focus:border-indigo-400 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                    {cl.summaryLabel}
                  </label>
                  <textarea
                    rows={2}
                    required
                    value={formState.summary}
                    onChange={(e) => setFormState((prev) => ({ ...prev, summary: e.target.value }))}
                    placeholder={cl.fieldSummaryPlaceholder}
                    className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none resize-none"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                    {cl.operationalImpactLabel}
                  </label>
                  <textarea
                    rows={2}
                    required
                    value={formState.operational_impact}
                    onChange={(e) =>
                      setFormState((prev) => ({ ...prev, operational_impact: e.target.value }))
                    }
                    placeholder={cl.fieldImpactPlaceholder}
                    className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none resize-none"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                    {cl.fieldSourceUrl}
                  </label>
                  <input
                    type="url"
                    value={formState.source_url ?? ''}
                    onChange={(e) =>
                      setFormState((prev) => ({ ...prev, source_url: e.target.value }))
                    }
                    placeholder="https://adminrules.idaho.gov/..."
                    className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
                  />
                </div>

                <div className="flex items-center justify-end gap-2.5 border-t border-white/10 pt-4">
                  <button
                    type="button"
                    onClick={() => setIsCreateOpen(false)}
                    className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:text-white cursor-pointer"
                  >
                    {cl.cancelBtn}
                  </button>
                  <button
                    type="submit"
                    disabled={creating}
                    style={{ backgroundColor: 'var(--accent-primary)' }}
                    className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white hover:opacity-90 transition cursor-pointer disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {creating ? cl.savingBtn : cl.saveUpdateBtn}
                  </button>
                </div>
              </form>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
