// frontend/src/features/crm/CrmWorkspace.tsx
// Symphony (care-platform) — CRM & Move-In Pipeline workspace (Track 3).
//
// Mounted at App.tsx `case 'crm'`. Reads/writes /api/v1/crm via crmClient and
// renders entirely with semantic CSS variables (var(--*)) so it stays crisp in
// both Twilight Sanctuary Dark and Washi Zen Studio Light.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Bed,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  Copy,
  FileText,
  LayoutGrid,
  List,
  Mail,
  Phone,
  Plus,
  RefreshCw,
  Search,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  createProspect,
  createReferralSource,
  fetchPipelineSummary,
  fetchProspectDetail,
  fetchProspects,
  fetchReferralSources,
  formatFriendlyApiError,
  type PipelineSummaryOut,
  type ProspectDetailOut,
  type ProspectOut,
  type ReferralSourceOut,
} from '../../api';
import { useSymphony, type ToastMessage } from '../../context/SymphonyContext';
import { ProspectDetailDrawer } from './ProspectDetailDrawer';

type View = 'pipeline' | 'referrals';

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to legacy execCommand copy for non-HTTPS dev origins
    }
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const copied = document.execCommand('copy');
    document.body.removeChild(textarea);
    return copied;
  } catch {
    return false;
  }
}

const CARE_LEVELS: Array<{ value: string; label: string }> = [
  { value: 'IL', label: 'Independent Living' },
  { value: 'AL', label: 'Assisted Living' },
  { value: 'MC', label: 'Memory Care' },
  { value: 'SNF', label: 'Skilled Nursing' },
  { value: 'respite', label: 'Respite' },
];

const PRIORITIES: Array<{ value: string; label: string }> = [
  { value: 'hot', label: 'Hot' },
  { value: 'warm', label: 'Warm' },
  { value: 'cold', label: 'Cold' },
];

const STAGE_COLUMNS: Array<{ id: string; label: string; icon: React.FC<{ className?: string }> }> = [
  { id: 'inquiry', label: 'Inquiry', icon: Mail },
  { id: 'contacted', label: 'Contacted', icon: Phone },
  { id: 'tour_scheduled', label: 'Tour Scheduled', icon: Calendar },
  { id: 'toured', label: 'Toured', icon: Clock },
  { id: 'application', label: 'Application', icon: FileText },
  { id: 'deposit_hold', label: 'Deposit Hold', icon: Building2 },
  { id: 'move_in_ready', label: 'Move-In Ready', icon: Bed },
  { id: 'moved_in', label: 'Moved In', icon: CheckCircle2 },
  { id: 'lost', label: 'Lost', icon: Users },
];

const STAGE_COLOR: Record<string, string> = {
  inquiry: 'var(--text-muted)',
  contacted: 'var(--accent-primary)',
  tour_scheduled: 'var(--accent-warm)',
  toured: 'var(--accent-primary)',
  application: 'var(--accent-primary)',
  deposit_hold: 'var(--accent-warm)',
  move_in_ready: 'var(--accent-success)',
  moved_in: 'var(--accent-success)',
  lost: 'var(--accent-danger)',
};

// UUID guard: facility_id must never be sent as a non-UUID slug / empty string.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const formatDate = (value: string | null) =>
  value == null ? '—' : new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

export const CrmWorkspace: React.FC = () => {
  const { getApiClientContext, activeProperty, activePropertyId, assignedProperties, pushToast, t } = useSymphony();
  const [view, setView] = useState<View>('pipeline');
  const [listView, setListView] = useState(false);
  const [prospects, setProspects] = useState<ProspectOut[]>([]);
  const [referralSources, setReferralSources] = useState<ReferralSourceOut[]>([]);
  const [summary, setSummary] = useState<PipelineSummaryOut | null>(null);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [stageFilter, setStageFilter] = useState<string>('');
  const [priorityFilter, setPriorityFilter] = useState<string>('');
  const [careLevelFilter, setCareLevelFilter] = useState<string>('');
  const [newInquiryOpen, setNewInquiryOpen] = useState(false);
  const [newReferralOpen, setNewReferralOpen] = useState(false);
  const [drawerProspect, setDrawerProspect] = useState<ProspectDetailOut | null>(null);

  const load = useCallback(async () => {
    const ctx = getApiClientContext();
    if (!ctx.authToken) return;
    setLoading(true);
    try {
      const [summaryRes, prospectsRes, referralRes] = await Promise.all([
        fetchPipelineSummary(ctx),
        fetchProspects({ limit: 200 }, ctx),
        fetchReferralSources({ is_active: true, limit: 200 }, ctx),
      ]);
      setSummary(summaryRes);
      setProspects(prospectsRes);
      setReferralSources(referralRes);
    } catch (err) {
      pushToast({
        title: 'Unable to load CRM pipeline',
        detail: formatFriendlyApiError(err),
        tone: 'coral',
      });
    } finally {
      setLoading(false);
    }
  }, [getApiClientContext, pushToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const refresh = useCallback(() => {
    void load();
  }, [load]);

  const handleOpenDrawer = useCallback(
    async (p: ProspectOut) => {
      try {
        const d = await fetchProspectDetail(String(p.id), getApiClientContext());
        setDrawerProspect(d);
      } catch (err) {
        pushToast({ title: 'Unable to load prospect', detail: formatFriendlyApiError(err), tone: 'coral' });
      }
    },
    [getApiClientContext, pushToast]
  );

  const filteredProspects = useMemo(() => {
    return prospects.filter((p) => {
      const matchesSearch =
        !search ||
        `${p.first_name} ${p.last_name} ${p.preferred_name ?? ''} ${p.phone ?? ''} ${p.email ?? ''}`
          .toLowerCase()
          .includes(search.toLowerCase());
      const matchesStage = !stageFilter || p.stage === stageFilter;
      const matchesPriority = !priorityFilter || p.priority === priorityFilter;
      const matchesCare = !careLevelFilter || p.care_level_interest === careLevelFilter;
      return matchesSearch && matchesStage && matchesPriority && matchesCare;
    });
  }, [prospects, search, stageFilter, priorityFilter, careLevelFilter]);

  const handleNewInquirySubmit = useCallback(
    async (form: Record<string, string>) => {
      const ctx = getApiClientContext();
      // Resolve facility_id from the active property, falling back to the first
      // real facility UUID so inquiries can always be created even when the
      // active property is 'all' or the user is a platform_super_admin.
      let facilityId: string | null = null;
      if (activePropertyId && activePropertyId !== 'all' && UUID_RE.test(activePropertyId)) {
        facilityId = activePropertyId;
      } else if (activeProperty?.id && UUID_RE.test(activeProperty.id)) {
        facilityId = activeProperty.id;
      } else {
        const firstFacility = assignedProperties.find((p) => UUID_RE.test(p.id));
        if (firstFacility) facilityId = firstFacility.id;
      }
      if (!facilityId) {
        pushToast({
          title: 'Unable to create inquiry',
          detail: 'No active facility context — cannot resolve a valid facility.',
          tone: 'coral',
        });
        return;
      }
      const referralSource =
        form.referral_source_id && referralSources.some((r) => r.id === form.referral_source_id)
          ? form.referral_source_id
          : null;
      try {
        await createProspect(
          {
            facility_id: facilityId,
            first_name: form.first_name,
            last_name: form.last_name,
            preferred_name: form.preferred_name || undefined,
            phone: form.phone || undefined,
            email: form.email || undefined,
            care_level_interest: form.care_level_interest,
            stage: form.stage || 'inquiry',
            priority: form.priority || 'warm',
            target_move_in_date: form.target_move_in_date || null,
            monthly_budget_cents: form.monthly_budget_cents === '' ? null : Number(form.monthly_budget_cents),
            referral_source_id: referralSource,
            intake_summary_json: {},
          },
          ctx
        );
        setNewInquiryOpen(false);
        await refresh();
        pushToast({ title: 'Inquiry created', detail: 'New prospect added to the pipeline.', tone: 'matcha' });
      } catch (err) {
        pushToast({
          title: 'Unable to create inquiry',
          detail: formatFriendlyApiError(err),
          tone: 'coral',
        });
      }
    },
    [getApiClientContext, refresh, pushToast, referralSources]
  );

  const handleNewReferralSubmit = useCallback(
    async (form: Record<string, string>) => {
      const ctx = getApiClientContext();
      try {
        await createReferralSource(
          {
            name: form.name,
            source_type: form.source_type,
            contact_name: form.contact_name || undefined,
            contact_phone: form.contact_phone || undefined,
            contact_email: form.contact_email || undefined,
            commission_notes: form.commission_notes || undefined,
            is_active: true,
          },
          ctx
        );
        setNewReferralOpen(false);
        await refresh();
        pushToast({ title: 'Referral partner added', detail: 'New referral source is available for inquiries.', tone: 'matcha' });
      } catch (err) {
        pushToast({
          title: 'Unable to add referral partner',
          detail: formatFriendlyApiError(err),
          tone: 'coral',
        });
      }
    },
    [getApiClientContext, refresh, pushToast]
  );

  return (
    <div className="flex flex-col h-full w-full min-w-0 bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-5 py-4">
        <div className="flex items-center gap-3">
          <Building2 className="h-5 w-5 shrink-0 text-[var(--accent-primary)]" />
          <div>
            <h2 className="text-sm font-semibold">{t.nav.crm}</h2>
            <p className="text-xs text-[var(--text-muted)]">CRM & Move-In Pipeline · Active Facility</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={loading}
          className="inline-flex items-center gap-2 shrink-0 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--accent-primary-soft)] cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 shrink-0 ${loading ? 'animate-spin' : ''}`} />
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </header>

      {/* KPI Strip */}
      <div className="flex shrink-0 gap-3 px-5 py-3 overflow-x-auto">
        <KpiCard title="Total Prospects" value={summary?.total_prospects ?? '--'} subtitle="All stages" icon={Users} accent="var(--accent-primary)" />
        <KpiCard title="Active Unit Holds" value={summary?.active_unit_holds ?? '--'} subtitle="Soft & deposit holds" icon={Building2} accent="var(--accent-warm)" />
        <KpiCard title="Upcoming Tours" value={summary?.upcoming_scheduled_tours ?? '--'} subtitle="Scheduled this pipeline" icon={Calendar} accent="var(--accent-primary)" />
        <KpiCard title="Move-In Ready" value={summary?.move_in_ready_count ?? '--'} subtitle="Checklist complete" icon={Bed} accent="var(--accent-success)" />
        <KpiCard
          title="Conversion Rate"
          value={summary?.conversion_rate_percent != null ? `${summary.conversion_rate_percent.toFixed(0)}%` : '--'}
          subtitle="Converted / total"
          icon={CheckCircle2}
          accent="var(--accent-success)"
        />
      </div>

      <div className="flex-1 min-w-0 overflow-hidden flex flex-col">
        {/* Sub-navigation */}
        <div className="flex shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-5 py-3">
          <div className="flex items-center gap-1 px-1">
            <ViewTab id="pipeline" active={view === 'pipeline'} onClick={() => setView('pipeline')} label="Pipeline Board" icon={LayoutGrid} />
            <ViewTab id="referrals" active={view === 'referrals'} onClick={() => setView('referrals')} label="Referral Sources" icon={UserPlus} />
          </div>
          <div className="ml-4 flex items-center gap-3 min-w-0">
            <div className="relative shrink-0 min-w-[200px]">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 shrink-0 text-[var(--text-muted)]" />
              <input
                type="text"
                placeholder="Search prospects…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full min-w-[200px] rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-1.5 pl-8 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>
            <select
              value={stageFilter}
              onChange={(e) => setStageFilter(e.target.value)}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none cursor-pointer"
            >
              <option value="">All Stages</option>
              {STAGE_COLUMNS.map((col) => (
                <option key={col.id} value={col.id}>{col.label}</option>
              ))}
            </select>
            <select
              value={priorityFilter}
              onChange={(e) => setPriorityFilter(e.target.value)}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none cursor-pointer"
            >
              <option value="">All Priorities</option>
              {PRIORITIES.map((p) => (
                <option key={p.value} value={p.value}>{p.label}</option>
              ))}
            </select>
            <select
              value={careLevelFilter}
              onChange={(e) => setCareLevelFilter(e.target.value)}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none cursor-pointer"
            >
              <option value="">All Care Levels</option>
              {CARE_LEVELS.map((c) => (
                <option key={c.value} value={c.value}>{c.label}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setListView((v) => !v)}
              className="inline-flex items-center gap-2 shrink-0 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--accent-primary-soft)] cursor-pointer"
            >
              {listView ? <LayoutGrid className="h-3.5 w-3.5" /> : <List className="h-3.5 w-3.5" />}
              {listView ? 'Board View' : 'List View'}
            </button>
            <button
              type="button"
              onClick={() => setNewInquiryOpen(true)}
              data-solid-cta
              className="inline-flex items-center gap-2 shrink-0 rounded-lg border border-[var(--accent-primary)] bg-[var(--accent-primary)] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[var(--accent-primary-hover)] cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" /> New Inquiry
            </button>
          </div>
        </div>

        {/* Center stage */}
        <div className="flex-1 min-w-0 overflow-x-auto overflow-y-hidden p-4">
          {listView ? (
            <ProspectList prospects={filteredProspects} onOpenDrawer={handleOpenDrawer} pushToast={pushToast} />
          ) : (
            <PipelineBoard prospects={filteredProspects} onOpenDrawer={handleOpenDrawer} pushToast={pushToast} />
          )}
        </div>
      </div>

      {newInquiryOpen && (
        <NewInquiryModal open={newInquiryOpen} onClose={() => setNewInquiryOpen(false)} onSubmit={handleNewInquirySubmit} referralSources={referralSources} />
      )}
      {newReferralOpen && (
        <NewReferralModal open={newReferralOpen} onClose={() => setNewReferralOpen(false)} onSubmit={handleNewReferralSubmit} />
      )}
      {drawerProspect && (
        <ProspectDetailDrawer prospect={drawerProspect} onClose={() => setDrawerProspect(null)} onRefresh={refresh} />
      )}
    </div>
  );
};

// ============================================================================
// Sub-components
// ============================================================================

type KpiCardProps = {
  title: string;
  value: string | number;
  subtitle: string;
  icon: React.FC<{ className?: string }>;
  accent: string;
};

function KpiCard({ title, value, subtitle, icon: Icon, accent }: KpiCardProps) {
  return (
    <div className="shrink-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 text-[var(--text-primary)] shadow-sm">
      <div className="flex items-center gap-2 mb-2">
        <span style={{ color: accent }}><Icon className="h-4 w-4 shrink-0" /></span>
        <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">{title}</h3>
      </div>
      <div className="text-2xl font-bold tabular-nums">{value}</div>
      <p className="text-xs text-[var(--text-muted)]">{subtitle}</p>
    </div>
  );
}

type ViewTabProps = { id: View; active: boolean; onClick: () => void; label: string; icon: React.FC<{ className?: string }> };

function ViewTab({ active, onClick, label, icon: Icon }: ViewTabProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-lg px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
        active
          ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
          : 'text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
      }`}
    >
      <Icon className={`h-3.5 w-3.5 shrink-0 ${active ? '' : 'opacity-70'}`} />
      {label}
    </button>
  );
}

type StageChipProps = { stage: string };

function StageChip({ stage }: StageChipProps) {
  const color = STAGE_COLOR[stage] ?? 'var(--text-muted)';
  const label = stage.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  return (
    <span
      className="inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-[9.5px] font-semibold"
      style={{ borderColor: color, color }}
    >
      {label}
    </span>
  );
}

type PriorityChipProps = { priority: string };

function PriorityChip({ priority }: PriorityChipProps) {
  const color = priority === 'hot' ? 'var(--accent-danger)' : priority === 'warm' ? 'var(--accent-warm)' : 'var(--accent-success)';
  return (
    <span
      className="inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-[9.5px] font-semibold"
      style={{ borderColor: color, color }}
    >
      {priority.charAt(0).toUpperCase() + priority.slice(1)}
    </span>
  );
}

type ProspectCardProps = {
  prospect: ProspectOut;
  onOpenDrawer: (p: ProspectOut) => void;
  pushToast: (toast: Omit<ToastMessage, 'id'>) => void;
};

function ProspectCard({ prospect, onOpenDrawer, pushToast }: ProspectCardProps) {
  return (
    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5 text-[var(--text-primary)]">
      <div className="flex items-start justify-between gap-2 mb-2">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <h4 className="text-sm font-semibold truncate">{prospect.first_name} {prospect.last_name}</h4>
            {prospect.preferred_name && (
              <span className="text-xs font-medium text-[var(--text-muted)]">“{prospect.preferred_name}”</span>
            )}
          </div>
          <p className="text-xs text-[var(--text-muted)] truncate">
            {prospect.care_level_interest} · {prospect.phone ?? 'No phone'}
          </p>
        </div>
        <StageChip stage={prospect.stage} />
      </div>
      <div className="flex flex-wrap gap-1.5 mb-3">
        <PriorityChip priority={prospect.priority} />
        {prospect.target_move_in_date && (
          <span className="flex items-center gap-1 text-xs text-[var(--text-muted)]">
            <Calendar className="h-3 w-3 shrink-0" /> {formatDate(prospect.target_move_in_date)}
          </span>
        )}
      </div>
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => onOpenDrawer(prospect)}
          className="flex flex-1 items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--accent-primary-soft)] cursor-pointer"
        >
          <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          Open
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            const contactInfo = `${prospect.first_name} ${prospect.last_name} · ${prospect.phone ?? '—'} · ${prospect.email ?? '—'}`;
            void copyTextToClipboard(contactInfo).then((copied) => {
              if (copied) {
                pushToast({
                  title: 'Prospect contact info copied',
                  detail: `${prospect.first_name} ${prospect.last_name}`,
                  tone: 'indigo',
                });
              } else {
                pushToast({
                  title: 'Copy unavailable',
                  detail: 'Clipboard access was blocked by this browser.',
                  tone: 'amber',
                });
              }
            });
          }}
          title="Copy prospect contact info"
          className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-1 text-[var(--text-muted)] hover:border-[var(--accent-primary)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <Copy className="h-3 w-3" />
        </button>
      </div>
    </div>
  );
}

type ProspectListProps = {
  prospects: ProspectOut[];
  onOpenDrawer: (p: ProspectOut) => void;
  pushToast: (toast: Omit<ToastMessage, 'id'>) => void;
};

function ProspectList({ prospects, onOpenDrawer, pushToast }: ProspectListProps) {
  if (prospects.length === 0) {
    return <EmptyState message="No prospects match the current filters." icon={Users} />;
  }
  return (
    <div className="space-y-2">
      {prospects.map((p) => (
        <ProspectCard key={p.id} prospect={p} onOpenDrawer={onOpenDrawer} pushToast={pushToast} />
      ))}
    </div>
  );
}

type PipelineBoardProps = {
  prospects: ProspectOut[];
  onOpenDrawer: (p: ProspectOut) => void;
  pushToast: (toast: Omit<ToastMessage, 'id'>) => void;
};

function PipelineBoard({ prospects, onOpenDrawer, pushToast }: PipelineBoardProps) {
  const byStage = useMemo(() => {
    const map: Record<string, ProspectOut[]> = {};
    for (const p of prospects) {
      (map[p.stage] ??= []).push(p);
    }
    return map;
  }, [prospects]);

  if (prospects.length === 0) {
    return <EmptyState message="No prospects in the pipeline yet." icon={Users} />;
  }

  return (
    <div className="flex gap-3 overflow-x-auto">
      {STAGE_COLUMNS.map((col) => {
        const cards = byStage[col.id] ?? [];
        return (
          <div
            key={col.id}
            className="shrink-0 w-[320px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] flex flex-col overflow-hidden"
          >
            <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2">
              <div className="flex items-center gap-2">
                <col.icon className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                <span className="text-xs font-semibold text-[var(--text-primary)]">{col.label}</span>
              </div>
              <span className="text-xs font-bold text-[var(--text-muted)]">{cards.length}</span>
            </div>
            <div className="flex-1 min-h-[200px] overflow-y-auto p-2 space-y-2">
              {cards.length === 0 && (
                <div className="flex h-full items-center justify-center rounded-lg border border-dashed border-[var(--border-subtle)] bg-[var(--bg-card)]/50 p-2 text-[var(--text-muted)] text-[10px]">
                  Empty — create an inquiry
                </div>
              )}
              {cards.map((p) => (
                <ProspectCard key={p.id} prospect={p} onOpenDrawer={onOpenDrawer} pushToast={pushToast} />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

type EmptyStateProps = { message: string; icon: React.FC<{ className?: string }> };

function EmptyState({ message, icon: Icon }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center h-full p-8 rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-card)]/50 text-center">
      <Icon className="h-8 w-8 shrink-0 mb-2 text-[var(--text-muted)]" />
      <p className="text-xs text-[var(--text-muted)]">{message}</p>
    </div>
  );
}

type NewInquiryModalProps = {
  open: boolean;
  onClose: () => void;
  onSubmit: (form: Record<string, string>) => void | Promise<void>;
  referralSources: ReferralSourceOut[];
};

function NewInquiryModal({ open, onClose, onSubmit, referralSources }: NewInquiryModalProps) {
  const [form, setForm] = useState<Record<string, string>>({
    first_name: '',
    last_name: '',
    preferred_name: '',
    phone: '',
    email: '',
    care_level_interest: 'AL',
    stage: 'inquiry',
    priority: 'warm',
    target_move_in_date: '',
    monthly_budget_cents: '',
    referral_source_id: '',
  });
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await onSubmit(form);
      setForm({
        first_name: '',
        last_name: '',
        preferred_name: '',
        phone: '',
        email: '',
        care_level_interest: 'AL',
        stage: 'inquiry',
        priority: 'warm',
        target_move_in_date: '',
        monthly_budget_cents: '',
        referral_source_id: '',
      });
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div
        className="relative flex w-full max-w-lg flex-col rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-primary)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-4">
          <h3 className="text-sm font-semibold">+ New Inquiry</h3>
          <button type="button" onClick={onClose} className="rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>
        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <Field label="First Name" required>
              <input
                name="first_name"
                value={form.first_name}
                onChange={(e) => setForm({ ...form, first_name: e.target.value })}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                required
              />
            </Field>
            <Field label="Last Name" required>
              <input
                name="last_name"
                value={form.last_name}
                onChange={(e) => setForm({ ...form, last_name: e.target.value })}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                required
              />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Preferred Name">
              <input
                name="preferred_name"
                value={form.preferred_name}
                onChange={(e) => setForm({ ...form, preferred_name: e.target.value })}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </Field>
            <Field label="Phone">
              <input
                name="phone"
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Email">
              <input
                name="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </Field>
            <Field label="Care Level">
              <select
                name="care_level_interest"
                value={form.care_level_interest}
                onChange={(e) => setForm({ ...form, care_level_interest: e.target.value })}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              >
                {CARE_LEVELS.map((c) => (
                  <option key={c.value} value={c.value}>{c.label}</option>
                ))}
              </select>
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Stage">
              <select
                name="stage"
                value={form.stage}
                onChange={(e) => setForm({ ...form, stage: e.target.value })}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              >
                {STAGE_COLUMNS.map((c) => (
                  <option key={c.id} value={c.id}>{c.label}</option>
                ))}
              </select>
            </Field>
            <Field label="Priority">
              <select
                name="priority"
                value={form.priority}
                onChange={(e) => setForm({ ...form, priority: e.target.value })}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              >
                {PRIORITIES.map((p) => (
                  <option key={p.value} value={p.value}>{p.label}</option>
                ))}
              </select>
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Target Move-In Date">
              <input
                name="target_move_in_date"
                type="date"
                value={form.target_move_in_date}
                onChange={(e) => setForm({ ...form, target_move_in_date: e.target.value })}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </Field>
            <Field label="Monthly Budget">
              <input
                name="monthly_budget_cents"
                type="number"
                value={form.monthly_budget_cents}
                onChange={(e) => setForm({ ...form, monthly_budget_cents: e.target.value })}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </Field>
          </div>
          <Field label="Referral Source (optional)">
            <select
              name="referral_source_id"
              value={form.referral_source_id}
              onChange={(e) => setForm({ ...form, referral_source_id: e.target.value })}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            >
              <option value="">None</option>
              {referralSources.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-4 py-2 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--accent-primary-soft)] disabled:opacity-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || !form.first_name || !form.last_name}
              className="rounded-lg border border-[var(--accent-primary)] bg-[var(--accent-primary)] px-4 py-2 text-sm font-semibold text-white hover:bg-[var(--accent-primary-hover)] disabled:opacity-50 cursor-pointer"
            >
              {submitting ? 'Creating…' : 'Create Inquiry'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

type NewReferralModalProps = {
  open: boolean;
  onClose: () => void;
  onSubmit: (form: Record<string, string>) => void | Promise<void>;
};

function NewReferralModal({ open, onClose, onSubmit }: NewReferralModalProps) {
  const [form, setForm] = useState<Record<string, string>>({
    name: '',
    source_type: 'hospital_discharge',
    contact_name: '',
    contact_phone: '',
    contact_email: '',
    commission_notes: '',
  });
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await onSubmit(form);
      setForm({ name: '', source_type: 'hospital_discharge', contact_name: '', contact_phone: '', contact_email: '', commission_notes: '' });
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  const SOURCE_TYPES = [
    { value: 'hospital_discharge', label: 'Hospital Discharge Planner' },
    { value: 'placement_agency', label: 'Placement Agency' },
    { value: 'family_referral', label: 'Family Referral' },
    { value: 'physician', label: 'Physician' },
    { value: 'digital_web', label: 'Digital / Web' },
    { value: 'community_event', label: 'Community Event' },
    { value: 'other', label: 'Other' },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div
        className="relative flex w-full max-w-lg flex-col rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-primary)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-4">
          <h3 className="text-sm font-semibold">+ Add Referral Partner</h3>
          <button type="button" onClick={onClose} className="rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>
        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <Field label="Partner Name" required>
            <input
              name="name"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              required
            />
          </Field>
          <Field label="Source Type">
            <select
              name="source_type"
              value={form.source_type}
              onChange={(e) => setForm({ ...form, source_type: e.target.value })}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            >
              {SOURCE_TYPES.map((s) => (
                <option key={s.value} value={s.value}>{s.label}</option>
              ))}
            </select>
          </Field>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Contact Name">
              <input
                name="contact_name"
                value={form.contact_name}
                onChange={(e) => setForm({ ...form, contact_name: e.target.value })}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </Field>
            <Field label="Contact Phone">
              <input
                name="contact_phone"
                value={form.contact_phone}
                onChange={(e) => setForm({ ...form, contact_phone: e.target.value })}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </Field>
          </div>
          <Field label="Contact Email">
            <input
              name="contact_email"
              value={form.contact_email}
              onChange={(e) => setForm({ ...form, contact_email: e.target.value })}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </Field>
          <Field label="Commission Notes">
            <textarea
              name="commission_notes"
              value={form.commission_notes}
              onChange={(e) => setForm({ ...form, commission_notes: e.target.value })}
              rows={2}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-4 py-2 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--accent-primary-soft)] disabled:opacity-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || !form.name}
              className="rounded-lg border border-[var(--accent-primary)] bg-[var(--accent-primary)] px-4 py-2 text-sm font-semibold text-white hover:bg-[var(--accent-primary-hover)] disabled:opacity-50 cursor-pointer"
            >
              {submitting ? 'Creating…' : 'Add Referral Partner'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

type FieldProps = { label: string; required?: boolean; children: React.ReactNode };

function Field({ label, required, children }: FieldProps) {
  return (
    <div className="flex flex-col gap-1">
      <label className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
        {label}{required ? ' *' : ''}
      </label>
      {children}
    </div>
  );
}
