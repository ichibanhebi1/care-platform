import React, { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  Clock,
  Copy,
  ListChecks,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import {
  copyClinicalPolicyToFacilities,
  createClinicalOrderTemplate,
  createCustomDropdown,
  deactivateClinicalOrderTemplate,
  deactivateCustomDropdown,
  fetchClinicalOrderTemplates,
  fetchClinicalPassPolicy,
  fetchCustomDropdowns,
  formatFriendlyApiError,
  resetFacilityPolicyToCorp,
  saveClinicalPassPolicy,
  type ClinicalOrderTemplateRead,
  type ClinicalPassPolicyRead,
  type CustomDropdownListType,
  type CustomDropdownOptionRead,
  type LibrarySourceMode,
  type OrderTemplateCategory,
  type OrderTimingMode,
  type PassTimeBucket,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { useLiveAuth } from '../../features/auth/LiveAuthContext';

const LIST_TYPE_TABS: Array<{ id: CustomDropdownListType; label: string }> = [
  { id: 'hold_reason', label: 'Hold Reasons' },
  { id: 'prn_indication', label: 'PRN Indications' },
  { id: 'refusal_reason', label: 'Refusal Reasons' },
  { id: 'late_reason', label: 'Late Reasons' },
  { id: 'waste_reason', label: 'Waste Reasons' },
  { id: 'route', label: 'Routes' },
  { id: 'administration_site', label: 'Sites' },
];

const CORP_WRITE_ROLES = new Set([
  'corp_admin',
  'org_admin',
  'super_admin',
  'platform_super_admin',
  'platform_impl',
]);

function timingBadge(mode: OrderTimingMode, before?: number | null, after?: number | null) {
  if (mode === 'liberal') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-200">
        Liberal ±{after ?? before ?? 120}m
      </span>
    );
  }
  if (mode === 'strict_time_critical') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-rose-400/40 bg-rose-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-rose-200">
        Time-Critical ±{after ?? before ?? 30}m
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-slate-400/25 bg-white/[0.05] px-2 py-0.5 font-mono text-[10px] text-slate-300">
      Standard
    </span>
  );
}

export const ClinicalLibrariesTab: React.FC = () => {
  const {
    activeProperty,
    activeFacilityId,
    isActiveOrgCorporation,
    getApiClientContext,
    pushToast,
  } = useSymphony();
  const { profile, facilityId: liveFacilityId, isPlatformStaff } = useLiveAuth();

  const effectiveFacilityId = activeProperty?.id ?? activeFacilityId ?? liveFacilityId ?? null;
  const roleLower = (profile?.platform_role || profile?.active_role || '').toLowerCase();
  const canWriteCorp = isPlatformStaff || CORP_WRITE_ROLES.has(roleLower);

  const [panel, setPanel] = useState<'templates' | 'dropdowns' | 'policy'>('templates');
  const [listType, setListType] = useState<CustomDropdownListType>('hold_reason');

  const [templates, setTemplates] = useState<ClinicalOrderTemplateRead[]>([]);
  const [dropdowns, setDropdowns] = useState<CustomDropdownOptionRead[]>([]);
  const [policy, setPolicy] = useState<ClinicalPassPolicyRead | null>(null);
  const [polSourceMode, setPolSourceMode] = useState<LibrarySourceMode>('both');
  const [polBuckets, setPolBuckets] = useState<PassTimeBucket[]>([
    { id: 'am', label: 'AM', start: '06:00', end: '10:59' },
    { id: 'midday', label: 'Midday', start: '11:00', end: '15:59' },
    { id: 'pm', label: 'PM', start: '16:00', end: '20:59' },
    { id: 'hs', label: 'HS', start: '21:00', end: '05:59' },
  ]);
  const [polStdBefore, setPolStdBefore] = useState('60');
  const [polStdAfter, setPolStdAfter] = useState('60');
  const [polLibBefore, setPolLibBefore] = useState('120');
  const [polLibAfter, setPolLibAfter] = useState('120');
  const [polTcBefore, setPolTcBefore] = useState('30');
  const [polTcAfter, setPolTcAfter] = useState('30');
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Add Template state
  const [showAddTemplate, setShowAddTemplate] = useState(false);
  const [tplScope, setTplScope] = useState<'corporate' | 'facility'>(
    effectiveFacilityId ? 'facility' : 'corporate'
  );
  const [tplName, setTplName] = useState('');
  const [tplCategory, setTplCategory] = useState<OrderTemplateCategory>('medication');
  const [tplMedName, setTplMedName] = useState('');
  const [tplStrength, setTplStrength] = useState('');
  const [tplDose, setTplDose] = useState('');
  const [tplRoute, setTplRoute] = useState('PO');
  const [tplFreq, setTplFreq] = useState('QD');
  const [tplTiming, setTplTiming] = useState<OrderTimingMode>('standard');
  const [tplWinBefore, setTplWinBefore] = useState('120');
  const [tplWinAfter, setTplWinAfter] = useState('120');
  const [tplPrnInd, setTplPrnInd] = useState('');
  const [tplPrnMax, setTplPrnMax] = useState('');
  const [tplInst, setTplInst] = useState('');
  const [savingTpl, setSavingTpl] = useState(false);

  // Add Dropdown state
  const [optScope, setOptScope] = useState<'corporate' | 'facility'>(
    effectiveFacilityId ? 'facility' : 'corporate'
  );
  const [optLabel, setOptLabel] = useState('');
  const [optSort, setOptSort] = useState('100');
  const [optRequiresNote, setOptRequiresNote] = useState(false);
  const [savingOpt, setSavingOpt] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const ctx = getApiClientContext();
      const [tplRes, ddRes, polRes] = await Promise.all([
        fetchClinicalOrderTemplates({ facility_id: effectiveFacilityId }, ctx),
        fetchCustomDropdowns({ list_type: listType, facility_id: effectiveFacilityId }, ctx),
        fetchClinicalPassPolicy(effectiveFacilityId, ctx).catch(() => null),
      ]);
      setTemplates(tplRes.data);
      setDropdowns(ddRes.data);
      if (polRes?.data) {
        const p = polRes.data;
        setPolicy(p);
        setPolSourceMode(p.library_source_mode);
        if (p.pass_time_buckets?.length) setPolBuckets(p.pass_time_buckets);
        setPolStdBefore(String(p.timing_windows?.standard?.before_min ?? 60));
        setPolStdAfter(String(p.timing_windows?.standard?.after_min ?? 60));
        setPolLibBefore(String(p.timing_windows?.liberal?.before_min ?? 120));
        setPolLibAfter(String(p.timing_windows?.liberal?.after_min ?? 120));
        setPolTcBefore(String(p.timing_windows?.strict_time_critical?.before_min ?? 30));
        setPolTcAfter(String(p.timing_windows?.strict_time_critical?.after_min ?? 30));
      }
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to load clinical libraries.'));
    } finally {
      setLoading(false);
    }
  }, [effectiveFacilityId, getApiClientContext, listType]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreateTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tplName.trim() || !tplMedName.trim()) return;
    setSavingTpl(true);
    try {
      await createClinicalOrderTemplate(
        {
          scope: canWriteCorp ? tplScope : 'facility',
          facility_id: (canWriteCorp ? tplScope : 'facility') === 'facility' ? effectiveFacilityId : null,
          template_name: tplName.trim(),
          category: tplCategory,
          medication_name: tplMedName.trim(),
          strength: tplStrength.trim() || null,
          dose: tplDose.trim() || null,
          route: tplRoute.trim() || null,
          frequency: tplFreq.trim() || null,
          timing_mode: tplTiming,
          liberal_window_before_min:
            tplTiming === 'standard' ? null : Number(tplWinBefore) || (tplTiming === 'liberal' ? 120 : 30),
          liberal_window_after_min:
            tplTiming === 'standard' ? null : Number(tplWinAfter) || (tplTiming === 'liberal' ? 120 : 30),
          default_prn_indication: tplPrnInd.trim() || null,
          default_prn_max_frequency: tplPrnMax.trim() || null,
          instructions: tplInst.trim() || null,
        },
        getApiClientContext()
      );
      pushToast({
        title: 'Order Template Created',
        detail: `${tplName.trim()} is now available in eMAR Order Entry.`,
        tone: 'matcha',
      });
      setTplName('');
      setTplMedName('');
      setTplStrength('');
      setTplDose('');
      setTplPrnInd('');
      setTplPrnMax('');
      setTplInst('');
      setShowAddTemplate(false);
      await load();
    } catch (err) {
      pushToast({ title: 'Unable to save template', detail: formatFriendlyApiError(err), tone: 'coral' });
    } finally {
      setSavingTpl(false);
    }
  };

  const handleCreateDropdown = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!optLabel.trim()) return;
    setSavingOpt(true);
    try {
      await createCustomDropdown(
        {
          scope: canWriteCorp ? optScope : 'facility',
          facility_id: (canWriteCorp ? optScope : 'facility') === 'facility' ? effectiveFacilityId : null,
          list_type: listType,
          label: optLabel.trim(),
          sort_order: Number(optSort) || 100,
          requires_note: optRequiresNote,
        },
        getApiClientContext()
      );
      pushToast({
        title: 'Dropdown Option Added',
        detail: `"${optLabel.trim()}" added to ${LIST_TYPE_TABS.find((t) => t.id === listType)?.label}.`,
        tone: 'matcha',
      });
      setOptLabel('');
      setOptRequiresNote(false);
      await load();
    } catch (err) {
      pushToast({ title: 'Unable to add option', detail: formatFriendlyApiError(err), tone: 'coral' });
    } finally {
      setSavingOpt(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-[var(--accent-primary)]" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Clinical Order Libraries, Custom Dropdowns &amp; Liberal Timing
            </h2>
          </div>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            Standardize corporate-inheritable medication order templates, liberal (±120m) or time-critical (±30m) pass windows, and clinical picklists.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)] cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Sub-panel Switcher */}
      <div className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-1 text-xs gap-1">
        <button
          type="button"
          onClick={() => setPanel('templates')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold cursor-pointer ${
            panel === 'templates'
              ? 'bg-[var(--accent-primary)] text-white'
              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          <Clock className="h-3.5 w-3.5" />
          Order Templates ({templates.length})
        </button>
        <button
          type="button"
          onClick={() => setPanel('dropdowns')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold cursor-pointer ${
            panel === 'dropdowns'
              ? 'bg-[var(--accent-primary)] text-white'
              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          <ListChecks className="h-3.5 w-3.5" />
          Custom Dropdowns ({dropdowns.length})
        </button>
        <button
          type="button"
          onClick={() => setPanel('policy')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold cursor-pointer ${
            panel === 'policy'
              ? 'bg-[var(--accent-primary)] text-white'
              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
          Pass Times, Windows &amp; Source
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* PANEL 1: ORDER TEMPLATES */}
      {panel === 'templates' && (
        <div className="space-y-4">
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setShowAddTemplate((v) => !v)}
              style={{ backgroundColor: 'var(--accent-primary)' }}
              className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              New Order Template
            </button>
          </div>

          {showAddTemplate && (
            <form
              onSubmit={(e) => void handleCreateTemplate(e)}
              className="rounded-2xl border border-[var(--accent-primary)]/40 bg-[var(--bg-card)] p-4 space-y-3"
            >
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {canWriteCorp && isActiveOrgCorporation && (
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">Scope</label>
                    <select
                      value={tplScope}
                      onChange={(e) => setTplScope(e.target.value as 'corporate' | 'facility')}
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                    >
                      <option value="corporate">Corporate-Wide (Inherited)</option>
                      {effectiveFacilityId && <option value="facility">This Community Only</option>}
                    </select>
                  </div>
                )}
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">Template Name</label>
                  <input
                    type="text"
                    required
                    value={tplName}
                    onChange={(e) => setTplName(e.target.value)}
                    placeholder="e.g., Vitamin D3 2000 IU Liberal"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">Category</label>
                  <select
                    value={tplCategory}
                    onChange={(e) => setTplCategory(e.target.value as OrderTemplateCategory)}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  >
                    <option value="medication">Scheduled Medication</option>
                    <option value="prn">PRN Order</option>
                    <option value="supplement">Supplement / Vitamin</option>
                    <option value="treatment">Treatment / Topical</option>
                    <option value="sliding_scale">Sliding Scale</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">Medication Name</label>
                  <input
                    type="text"
                    required
                    value={tplMedName}
                    onChange={(e) => setTplMedName(e.target.value)}
                    placeholder="Acetaminophen"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">Strength / Dose</label>
                  <div className="grid grid-cols-2 gap-1.5">
                    <input
                      type="text"
                      value={tplStrength}
                      onChange={(e) => setTplStrength(e.target.value)}
                      placeholder="500 mg"
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-2 text-xs text-[var(--text-primary)]"
                    />
                    <input
                      type="text"
                      value={tplDose}
                      onChange={(e) => setTplDose(e.target.value)}
                      placeholder="1 tab"
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-2 text-xs text-[var(--text-primary)]"
                    />
                  </div>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">Route / Frequency</label>
                  <div className="grid grid-cols-2 gap-1.5">
                    <input
                      type="text"
                      value={tplRoute}
                      onChange={(e) => setTplRoute(e.target.value)}
                      placeholder="PO"
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-2 text-xs text-[var(--text-primary)]"
                    />
                    <input
                      type="text"
                      value={tplFreq}
                      onChange={(e) => setTplFreq(e.target.value)}
                      placeholder="QD / q6h PRN"
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-2 text-xs text-[var(--text-primary)]"
                    />
                  </div>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">Timing Mode</label>
                  <select
                    value={tplTiming}
                    onChange={(e) => {
                      const next = e.target.value as OrderTimingMode;
                      setTplTiming(next);
                      if (next === 'liberal') {
                        setTplWinBefore('120');
                        setTplWinAfter('120');
                      } else if (next === 'strict_time_critical') {
                        setTplWinBefore('30');
                        setTplWinAfter('30');
                      }
                    }}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  >
                    <option value="standard">Standard (Facility Grace Window)</option>
                    <option value="liberal">Liberal (±120m Routine / Supplement)</option>
                    <option value="strict_time_critical">Strict Time-Critical (±30m)</option>
                  </select>
                </div>
                {tplTiming !== 'standard' && (
                  <div className="grid grid-cols-2 gap-1.5">
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">Before (min)</label>
                      <input
                        type="number"
                        value={tplWinBefore}
                        onChange={(e) => setTplWinBefore(e.target.value)}
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-2 text-xs text-[var(--text-primary)]"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">After (min)</label>
                      <input
                        type="number"
                        value={tplWinAfter}
                        onChange={(e) => setTplWinAfter(e.target.value)}
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-2 text-xs text-[var(--text-primary)]"
                      />
                    </div>
                  </div>
                )}
                {tplCategory === 'prn' && (
                  <>
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">Default PRN Reason</label>
                      <input
                        type="text"
                        value={tplPrnInd}
                        onChange={(e) => setTplPrnInd(e.target.value)}
                        placeholder="Pain (1-5/10) or fever"
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">Default PRN Max Freq</label>
                      <input
                        type="text"
                        value={tplPrnMax}
                        onChange={(e) => setTplPrnMax(e.target.value)}
                        placeholder="Max 3000 mg/24h (q6h)"
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                      />
                    </div>
                  </>
                )}
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">Clinical Instructions</label>
                <input
                  type="text"
                  value={tplInst}
                  onChange={(e) => setTplInst(e.target.value)}
                  placeholder="Administration instructions or vital hold guidance"
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddTemplate(false)}
                  className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-secondary)] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingTpl}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
                >
                  {savingTpl && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Save Template
                </button>
              </div>
            </form>
          )}

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {templates.map((tpl) => (
              <div
                key={tpl.id}
                className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 flex items-start justify-between gap-3"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-semibold text-[var(--text-primary)]">
                      {tpl.template_name}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 font-mono text-[9.5px] font-semibold uppercase ${
                        tpl.scope === 'corporate'
                          ? 'bg-indigo-500/15 text-indigo-300'
                          : 'bg-emerald-500/15 text-emerald-300'
                      }`}
                    >
                      {tpl.scope === 'corporate' ? 'CORP' : 'FACILITY'}
                    </span>
                    {timingBadge(tpl.timing_mode, tpl.liberal_window_before_min, tpl.liberal_window_after_min)}
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)]">
                    {tpl.medication_name} {tpl.strength ?? ''} · {tpl.dose ?? ''} · {tpl.route ?? ''} ·{' '}
                    <span className="font-mono">{tpl.frequency ?? ''}</span>
                  </div>
                  {tpl.default_prn_indication && (
                    <div className="text-[10.5px] text-amber-300/90">
                      PRN: {tpl.default_prn_indication}
                      {tpl.default_prn_max_frequency ? ` · ${tpl.default_prn_max_frequency}` : ''}
                    </div>
                  )}
                  {tpl.instructions && (
                    <div className="text-[10.5px] text-[var(--text-muted)] line-clamp-2">
                      {tpl.instructions}
                    </div>
                  )}
                </div>
                {(tpl.scope === 'facility' || canWriteCorp) && (
                  <button
                    type="button"
                    onClick={() =>
                      void deactivateClinicalOrderTemplate(tpl.id, getApiClientContext())
                        .then(() => load())
                        .catch((err) =>
                          pushToast({ title: 'Unable to deactivate', detail: formatFriendlyApiError(err), tone: 'coral' })
                        )
                    }
                    className="rounded-lg border border-[var(--border-subtle)] p-1.5 text-[var(--text-muted)] hover:border-rose-400/50 hover:text-rose-400 cursor-pointer shrink-0"
                    title="Deactivate Template"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* PANEL 2: CUSTOM DROPDOWNS */}
      {panel === 'dropdowns' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-1.5">
            {LIST_TYPE_TABS.map((lt) => (
              <button
                key={lt.id}
                type="button"
                onClick={() => setListType(lt.id)}
                className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                  listType === lt.id
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--text-primary)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-secondary)]'
                }`}
              >
                {lt.label}
              </button>
            ))}
          </div>

          <form
            onSubmit={(e) => void handleCreateDropdown(e)}
            className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 flex flex-wrap items-end gap-3"
          >
            {canWriteCorp && isActiveOrgCorporation && (
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">Scope</label>
                <select
                  value={optScope}
                  onChange={(e) => setOptScope(e.target.value as 'corporate' | 'facility')}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                >
                  <option value="corporate">Corporate</option>
                  {effectiveFacilityId && <option value="facility">Facility</option>}
                </select>
              </div>
            )}
            <div className="flex-1 min-w-[200px]">
              <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">Option Label</label>
              <input
                type="text"
                required
                value={optLabel}
                onChange={(e) => setOptLabel(e.target.value)}
                placeholder="e.g., Resident at physical therapy"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
              />
            </div>
            <div className="w-20">
              <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">Order</label>
              <input
                type="number"
                value={optSort}
                onChange={(e) => setOptSort(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-2 text-xs text-[var(--text-primary)]"
              />
            </div>
            <label className="inline-flex items-center gap-1.5 pb-2 text-xs text-[var(--text-primary)] cursor-pointer">
              <input
                type="checkbox"
                checked={optRequiresNote}
                onChange={(e) => setOptRequiresNote(e.target.checked)}
                className="accent-[var(--accent-primary)]"
              />
              Require note
            </label>
            <button
              type="submit"
              disabled={savingOpt || !optLabel.trim()}
              style={{ backgroundColor: 'var(--accent-primary)' }}
              className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Option
            </button>
          </form>

          <div className="divide-y divide-[var(--border-subtle)] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)]">
            {dropdowns.length === 0 ? (
              <div className="p-6 text-center text-xs text-[var(--text-muted)]">
                No custom options configured for this list yet.
              </div>
            ) : (
              dropdowns.map((opt) => (
                <div key={opt.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[10px] text-[var(--text-muted)]">#{opt.sort_order}</span>
                    <span className="font-medium text-[var(--text-primary)]">{opt.label}</span>
                    <span
                      className={`rounded-full px-2 py-0.5 font-mono text-[9.5px] font-semibold uppercase ${
                        opt.scope === 'corporate'
                          ? 'bg-indigo-500/15 text-indigo-300'
                          : 'bg-emerald-500/15 text-emerald-300'
                      }`}
                    >
                      {opt.scope === 'corporate' ? 'CORP' : 'FACILITY'}
                    </span>
                    {opt.requires_note && (
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[9.5px] text-amber-300">
                        Note Required
                      </span>
                    )}
                  </div>
                  {(opt.scope === 'facility' || canWriteCorp) && (
                    <button
                      type="button"
                      onClick={() =>
                        void deactivateCustomDropdown(opt.id, getApiClientContext())
                          .then(() => load())
                          .catch((err) =>
                            pushToast({ title: 'Unable to deactivate', detail: formatFriendlyApiError(err), tone: 'coral' })
                          )
                      }
                      className="rounded-lg border border-[var(--border-subtle)] p-1 text-[var(--text-muted)] hover:border-rose-400/50 hover:text-rose-400 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* PANEL 3: PASS TIMES, TIMING WINDOWS & LIBRARY SOURCE POLICY */}
      {panel === 'policy' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setSavingPolicy(true);
            const scope: 'corporate' | 'facility' = effectiveFacilityId ? 'facility' : 'corporate';
            void saveClinicalPassPolicy(
              {
                scope,
                facility_id: scope === 'facility' ? effectiveFacilityId : null,
                library_source_mode: polSourceMode,
                pass_time_buckets: polBuckets,
                timing_windows: {
                  standard: {
                    before_min: Math.max(5, Number(polStdBefore) || 60),
                    after_min: Math.max(5, Number(polStdAfter) || 60),
                  },
                  liberal: {
                    before_min: Math.max(5, Number(polLibBefore) || 120),
                    after_min: Math.max(5, Number(polLibAfter) || 120),
                  },
                  strict_time_critical: {
                    before_min: Math.max(5, Number(polTcBefore) || 30),
                    after_min: Math.max(5, Number(polTcAfter) || 30),
                  },
                },
              },
              getApiClientContext()
            )
              .then(() => {
                pushToast({
                  title: 'Clinical Pass Policy Saved',
                  detail: 'Library source mode, pass time buckets, and timing windows updated.',
                  tone: 'matcha',
                });
                return load();
              })
              .catch((err) =>
                pushToast({
                  title: 'Unable to save policy',
                  detail: formatFriendlyApiError(err),
                  tone: 'coral',
                })
              )
              .finally(() => setSavingPolicy(false));
          }}
          className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                Pass Times, Timing Windows &amp; Library Source
              </h3>
              <p className="text-xs text-[var(--text-secondary)]">
                Configure whether templates &amp; dropdowns pull from Corporate, Facility, or Both, customize AM/Midday/PM/HS labels and clock bounds, and tune Standard / Liberal / Time-Critical grace minutes.
              </p>
            </div>
            <span
              className={`rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-semibold ${
                effectiveFacilityId && policy?.source !== 'facility_override'
                  ? 'border-indigo-400/35 bg-indigo-500/15 text-indigo-200'
                  : 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
              }`}
            >
              {effectiveFacilityId
                ? policy?.source === 'facility_override'
                  ? 'Custom Facility Override'
                  : 'Inheriting Corporate Defaults'
                : 'Corporate Default Policy'}
            </span>
          </div>

          <div className="space-y-1.5">
            <label className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Template &amp; Dropdown Source Mode
            </label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {(
                [
                  { id: 'both', label: 'Corporate + Facility (Both)', desc: 'Merge inherited Corp & local options' },
                  { id: 'corp_only', label: 'Corporate Only', desc: 'Enforce standardized Corp library' },
                  { id: 'facility_only', label: 'Facility Only', desc: 'Show only local community items' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setPolSourceMode(m.id)}
                  className={`rounded-xl border p-3 text-left transition cursor-pointer ${
                    polSourceMode === m.id
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]'
                  }`}
                >
                  <div className="text-xs font-semibold text-[var(--text-primary)]">{m.label}</div>
                  <div className="text-[10.5px] text-[var(--text-muted)]">{m.desc}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <label className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Pass Time Buckets (Labels &amp; Clock Boundaries)
            </label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {polBuckets.map((b, idx) => (
                <div
                  key={b.id}
                  className="flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2.5"
                >
                  <input
                    type="text"
                    value={b.label}
                    onChange={(e) =>
                      setPolBuckets((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x))
                      )
                    }
                    className="w-28 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-1 text-xs font-semibold text-[var(--text-primary)]"
                  />
                  <input
                    type="text"
                    value={b.start}
                    onChange={(e) =>
                      setPolBuckets((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, start: e.target.value } : x))
                      )
                    }
                    className="w-20 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-1 font-mono text-xs text-[var(--text-primary)]"
                  />
                  <span className="text-xs text-[var(--text-muted)]">→</span>
                  <input
                    type="text"
                    value={b.end}
                    onChange={(e) =>
                      setPolBuckets((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, end: e.target.value } : x))
                      )
                    }
                    className="w-20 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-1 font-mono text-xs text-[var(--text-primary)]"
                  />
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <label className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Timing Mode Grace Windows (Before / After Minutes)
            </label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3 space-y-2">
                <div className="text-xs font-semibold text-[var(--text-primary)]">Standard</div>
                <div className="grid grid-cols-2 gap-2">
                  <input type="number" value={polStdBefore} onChange={(e) => setPolStdBefore(e.target.value)} className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-1 font-mono text-xs text-[var(--text-primary)]" placeholder="Before" />
                  <input type="number" value={polStdAfter} onChange={(e) => setPolStdAfter(e.target.value)} className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-1 font-mono text-xs text-[var(--text-primary)]" placeholder="After" />
                </div>
              </div>
              <div className="rounded-xl border border-emerald-400/30 bg-emerald-500/[0.06] p-3 space-y-2">
                <div className="text-xs font-semibold text-emerald-200">Liberal (±120m default)</div>
                <div className="grid grid-cols-2 gap-2">
                  <input type="number" value={polLibBefore} onChange={(e) => setPolLibBefore(e.target.value)} className="rounded-lg border border-emerald-400/25 bg-[var(--bg-input)] px-2 py-1 font-mono text-xs text-[var(--text-primary)]" placeholder="Before" />
                  <input type="number" value={polLibAfter} onChange={(e) => setPolLibAfter(e.target.value)} className="rounded-lg border border-emerald-400/25 bg-[var(--bg-input)] px-2 py-1 font-mono text-xs text-[var(--text-primary)]" placeholder="After" />
                </div>
              </div>
              <div className="rounded-xl border border-rose-400/30 bg-rose-500/[0.06] p-3 space-y-2">
                <div className="text-xs font-semibold text-rose-200">Time-Critical (±30m default)</div>
                <div className="grid grid-cols-2 gap-2">
                  <input type="number" value={polTcBefore} onChange={(e) => setPolTcBefore(e.target.value)} className="rounded-lg border border-rose-400/25 bg-[var(--bg-input)] px-2 py-1 font-mono text-xs text-[var(--text-primary)]" placeholder="Before" />
                  <input type="number" value={polTcAfter} onChange={(e) => setPolTcAfter(e.target.value)} className="rounded-lg border border-rose-400/25 bg-[var(--bg-input)] px-2 py-1 font-mono text-xs text-[var(--text-primary)]" placeholder="After" />
                </div>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
            <div className="flex flex-wrap items-center gap-2">
              {canWriteCorp && isActiveOrgCorporation && !effectiveFacilityId && (
                <button
                  type="button"
                  onClick={() =>
                    void copyClinicalPolicyToFacilities(getApiClientContext())
                      .then((r) =>
                        pushToast({
                          title: 'Copied Policy to All Communities',
                          detail: `${r.data.reset_overrides_count} community override(s) reset to Corporate Defaults.`,
                          tone: 'matcha',
                        })
                      )
                      .catch((err) =>
                        pushToast({ title: 'Copy failed', detail: formatFriendlyApiError(err), tone: 'coral' })
                      )
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-400/35 bg-indigo-500/15 px-3 py-1.5 text-xs font-semibold text-indigo-200 hover:bg-indigo-500/25 cursor-pointer"
                >
                  <Copy className="h-3.5 w-3.5" />
                  Copy Policy to All Communities
                </button>
              )}
              {effectiveFacilityId && isActiveOrgCorporation && (
                <button
                  type="button"
                  onClick={() =>
                    void resetFacilityPolicyToCorp(effectiveFacilityId, getApiClientContext())
                      .then(() => {
                        pushToast({
                          title: 'Reverted to Corporate Defaults',
                          detail: 'Facility now inherits the Corporate clinical pass policy.',
                          tone: 'amber',
                        });
                        return load();
                      })
                      .catch((err) =>
                        pushToast({ title: 'Reset failed', detail: formatFriendlyApiError(err), tone: 'coral' })
                      )
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/35 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/20 cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Use Corporate Defaults
                </button>
              )}
            </div>
            <button
              type="submit"
              disabled={savingPolicy}
              style={{ backgroundColor: 'var(--accent-primary)' }}
              className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {savingPolicy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Save Pass Policy
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
