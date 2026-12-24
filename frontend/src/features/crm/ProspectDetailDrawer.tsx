// frontend/src/features/crm/ProspectDetailDrawer.tsx
// Symphony (care-platform) — Prospect Detail slide-over drawer (Track 3).
//
// Four tabs: Overview & Activity Timeline · Unit Hold · Move-In Checklist &
// Convert · Pair with Lyric (crm_move_in). All writes go through crmClient.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Bed,
  Calendar,
  CheckCircle2,
  Copy,
  FileText,
  LayoutList,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  User,
  X,
} from 'lucide-react';
import {
  convertProspectToResident,
  fetchWings,
  formatFriendlyApiError,
  logProspectActivity,
  fetchProspectDetail,
  placeUnitHold,
  releaseUnitHold,
  scheduleProspectTour,
  startOrGetCrmPairingSession,
  updateChecklistItem,
  updateProspect,
  type BedRead,
  type ChecklistItemOut,
  type ChecklistStatus,
  type ConvertOut,
  type PairingSessionStartOut,
  type ProspectDetailOut,
  SymphonyApiError,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { PairWithLyricBar } from '../../components/PairWithLyricBar';
import { LyricErrorBoundary } from '../../features/emar/LyricErrorBoundary';

type Tab = 'overview' | 'hold' | 'checklist' | 'pairing';

const TABS: Array<{ id: Tab; label: string; icon: React.FC<{ className?: string }> }> = [
  { id: 'overview', label: 'Overview & Activity', icon: FileText },
  { id: 'hold', label: 'Unit Hold', icon: Bed },
  { id: 'checklist', label: 'Move-In Checklist', icon: LayoutList },
  { id: 'pairing', label: 'Pair with Lyric', icon: Sparkles },
];

// Local display catalog for the seeded move-in checklist. The backend seeds six
// items (financial | clinical | legal | operations) but ChecklistItemOut only
// carries item_id / status / ready_for_conversion, so category + label are
// maintained here and merged with backend status by position.
const CHECKLIST_CATALOG = [
  { key: 'financial-application', category: 'financial', label: 'Application & Deposit' },
  { key: 'financial-fees', category: 'financial', label: 'Move-In Fees & First Month' },
  { key: 'clinical-assessment', category: 'clinical', label: 'Care Needs Assessment' },
  { key: 'legal-agreement', category: 'legal', label: 'Residency Agreement' },
  { key: 'legal-consent', category: 'legal', label: 'ID & Consent Forms' },
  { key: 'operations-room', category: 'operations', label: 'Room & Bed Assignment' },
  { key: 'operations-orientation', category: 'operations', label: 'Move-In Orientation' },
].slice(0, 6);

const CATEGORY_LABEL: Record<string, string> = {
  financial: 'Financial',
  clinical: 'Clinical',
  legal: 'Legal',
  operations: 'Operations',
};

const CATEGORY_COLOR: Record<string, string> = {
  financial: 'var(--accent-primary)',
  clinical: 'var(--accent-warm)',
  legal: 'var(--accent-primary)',
  operations: 'var(--accent-success)',
};

const STATUS_COLOR: Record<string, string> = {
  pending: 'var(--text-muted)',
  'in_progress': 'var(--accent-primary)',
  completed: 'var(--accent-success)',
  waived: 'var(--accent-warm)',
};


const bedLabel = (b: BedRead | null | undefined): string | null => {
  if (!b) return null;
  return b.bed_label ? `${b.room_number}-${b.bed_label}` : b.room_number;
};

const activityLabel = (type: string) => type.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

export const ProspectDetailDrawer: React.FC<{
  prospect: ProspectDetailOut;
  onClose: () => void;
  onRefresh: () => void;
}> = ({ prospect, onClose, onRefresh }) => {
  const { getApiClientContext, pushToast, openResidentChart } = useSymphony();
  const ctx = useMemo(() => getApiClientContext(), [getApiClientContext]);

  const [tab, setTab] = useState<Tab>('overview');
  const [detail, setDetail] = useState<ProspectDetailOut | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(true);

  // Overview tab state
  const [tourScheduledAt, setTourScheduledAt] = useState('');
  const [tourNotes, setTourNotes] = useState('');
  const [activityType, setActivityType] = useState<'call' | 'email' | 'note'>('call');
  const [activityTitle, setActivityTitle] = useState('');
  const [activityNotes, setActivityNotes] = useState('');

  // Unit Hold tab state
  const [placeHoldBed, setPlaceHoldBed] = useState<string>('');
  const [placeHoldType, setPlaceHoldType] = useState<'soft' | 'deposit_hard'>('soft');
  const [placeHoldDeposit, setPlaceHoldDeposit] = useState('0');
  const [placeHoldExpires, setPlaceHoldExpires] = useState('');

  // Live facility beds for the Unit Hold picker (fetched for prospect.facility_id)
  const [availableBeds, setAvailableBeds] = useState<BedRead[]>([]);
  const [bedsLoading, setBedsLoading] = useState(false);
  const [bedsError, setBedsError] = useState<string | null>(null);

  // Checklist tab state
  const [overrideIncomplete, setOverrideIncomplete] = useState(false);
  const [convertBedId, setConvertBedId] = useState<string | null>(null);
  const [checklistNotes, setChecklistNotes] = useState('');
  const [checklistDocRef, setChecklistDocRef] = useState('');

  // Pairing tab state
  const [pairingSession, setPairingSession] = useState<PairingSessionStartOut | null>(null);
  const [startingPairing, setStartingPairing] = useState(false);

  // Async outcomes
  const [converted, setConverted] = useState<ConvertOut | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const hold = detail?.active_hold ?? null;
  const checklist = detail?.checklist ?? [];
  const activities = detail?.activities ?? [];

  const intakeCanvas = prospect.intake_summary_json ?? {};

  const readyCount = checklist.filter((i) => i.status === 'completed' || i.status === 'waived').length;
  const totalCount = Math.max(checklist.length, CHECKLIST_CATALOG.length);
  const readinessPct = totalCount > 0 ? Math.round((readyCount / totalCount) * 100) : 0;
  const allRequiredComplete = checklist.every((i) => i.status === 'completed' || i.status === 'waived');
  const canConvert = allRequiredComplete || overrideIncomplete;

  const fetchDetail = useCallback(async () => {
    setLoadingDetail(true);
    setErrors({});
    try {
      const d = await fetchProspectDetail(String(prospect.id), ctx);
      setDetail(d);
    } catch (err) {
      pushToast({ title: 'Unable to load prospect', detail: formatFriendlyApiError(err), tone: 'coral' });
    } finally {
      setLoadingDetail(false);
    }
  }, [ctx, pushToast, prospect.id]);

  const fetchBeds = useCallback(async () => {
    const facilityId = prospect.facility_id;
    if (!facilityId) {
      setAvailableBeds([]);
      setBedsLoading(false);
      setBedsError(null);
      return;
    }
    setBedsLoading(true);
    setBedsError(null);
    try {
      const wingsRes = await fetchWings(facilityId, ctx);
      const wings = wingsRes.data ?? [];
      const beds = wings.flatMap((w) => w.beds ?? []).filter(
        (b) => b.status === 'available' && b.turn_status === 'ready'
      );
      setAvailableBeds(beds);
    } catch (err) {
      setBedsError(formatFriendlyApiError(err, 'Unable to load available beds.'));
      setAvailableBeds([]);
    } finally {
      setBedsLoading(false);
    }
  }, [ctx, prospect.facility_id]);

  useEffect(() => {
    void fetchBeds();
  }, [fetchBeds]);

  useEffect(() => {
    void fetchDetail();
  }, [fetchDetail]);

  const refresh = useCallback(() => {
    void fetchDetail();
    void fetchBeds();
    void onRefresh();
  }, [fetchDetail, fetchBeds, onRefresh]);

  const defaultConvertBed = useMemo(() => {
    if (hold?.bed_id) return hold.bed_id;
    return availableBeds[0]?.id ?? null;
  }, [hold, availableBeds]);

  useEffect(() => {
    if (!convertBedId) setConvertBedId(defaultConvertBed);
  }, [convertBedId, defaultConvertBed]);

  // ===== Overview =====
  const handleScheduleTour = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrors({});
    try {
      await scheduleProspectTour(
        String(prospect.id),
        { scheduled_at: tourScheduledAt, notes: tourNotes || undefined },
        ctx
      );
      setTourScheduledAt('');
      setTourNotes('');
      await refresh();
      pushToast({ title: 'Tour scheduled', detail: 'Prospect tour added to the activity timeline.', tone: 'matcha' });
    } catch (err) {
      setErrors({ tour: formatFriendlyApiError(err) });
    }
  };

  const handleLogActivity = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrors({});
    try {
      await logProspectActivity(
        String(prospect.id),
        { activity_type: activityType, title: activityTitle, notes: activityNotes || undefined },
        ctx
      );
      setActivityTitle('');
      setActivityNotes('');
      await refresh();
      pushToast({ title: 'Activity logged', detail: `${activityLabel(activityType)} recorded.`, tone: 'matcha' });
    } catch (err) {
      setErrors({ activity: formatFriendlyApiError(err) });
    }
  };

  // ===== Unit Hold =====
  const handlePlaceHold = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrors({});
    try {
      await placeUnitHold(
        String(prospect.id),
        {
          bed_id: placeHoldBed,
          hold_type: placeHoldType,
          deposit_amount_cents: Number(placeHoldDeposit || '0'),
          expires_at: placeHoldExpires || undefined,
        },
        ctx
      );
      setPlaceHoldBed('');
      setPlaceHoldDeposit('0');
      setPlaceHoldExpires('');
      await refresh();
      pushToast({ title: 'Unit hold placed', detail: 'Hold recorded against the selected unit/bed.', tone: 'matcha' });
    } catch (err) {
      const friendly = formatFriendlyApiError(err);
      if (err instanceof SymphonyApiError && err.status === 409) {
        setErrors({ hold: 'This unit is already held by another prospect (HTTP 409). Choose a different available unit.' });
      } else {
        setErrors({ hold: friendly });
      }
    }
  };

  const handleReleaseHold = async () => {
    if (!hold) return;
    setErrors({});
    try {
      await releaseUnitHold(hold.id, ctx);
      await refresh();
      pushToast({ title: 'Unit hold released', detail: 'The unit is back in the available pool.', tone: 'matcha' });
    } catch (err) {
      setErrors({ hold: formatFriendlyApiError(err) });
    }
  };

  // ===== Checklist =====
  const handleChecklistChange = async (itemId: string, status: ChecklistStatus) => {
    setErrors({});
    try {
      await updateChecklistItem(String(prospect.id), itemId, { status, notes: checklistNotes || undefined, document_ref: checklistDocRef || undefined }, ctx);
      setChecklistNotes('');
      setChecklistDocRef('');
      await refresh();
      pushToast({ title: 'Checklist updated', detail: 'Move-in readiness recalculated.', tone: 'matcha' });
    } catch (err) {
      setErrors({ checklist: formatFriendlyApiError(err) });
    }
  };

  const handleConvert = async () => {
    setErrors({});
    try {
      const result: ConvertOut = await convertProspectToResident(
        String(prospect.id),
        {
          bed_id: convertBedId || undefined,
          override_incomplete_checklist: overrideIncomplete,
          resident_overrides: undefined,
        },
        ctx
      );
      setConverted(result);
      await refresh();
      pushToast({
        title: 'Converted to Resident',
        detail: `New resident ${result.mrn} created and assigned to bed ${result.bed_id}.`,
        tone: 'matcha',
      });
    } catch (err) {
      setErrors({ convert: formatFriendlyApiError(err) });
    }
  };

  // ===== Pairing =====
  const handleStartPairing = async () => {
    setErrors({});
    setStartingPairing(true);
    try {
      const session = await startOrGetCrmPairingSession(String(prospect.id), ctx);
      setPairingSession(session);
      pushToast({ title: 'CRM pairing session registered', detail: 'Shared canvas ready for co-editing.', tone: 'matcha' });
    } catch (err) {
      setErrors({ pairing: formatFriendlyApiError(err) });
    } finally {
      setStartingPairing(false);
    }
  };

  const handleApplyField = useCallback(
    (field: string, value: unknown) => {
      const next = { ...intakeCanvas, [field]: value };
      void updateProspect(String(prospect.id), { intake_summary_json: next }, ctx).catch((err) => {
        setErrors((prev) => ({ ...prev, pairing: formatFriendlyApiError(err) }));
      });
    },
    [ctx, prospect.id, intakeCanvas]
  );

  const pairedEntityId = detail?.pairing_session ? String(detail.pairing_session.entity_id ?? prospect.id) : String(prospect.id);

  if (loadingDetail && !detail) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-sm"
      onClick={onClose}
    >
      <aside
        className="flex h-full w-full max-w-2xl flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-primary)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-muted)]">
              <User className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-semibold truncate">{prospect.first_name} {prospect.last_name}</h3>
              {prospect.preferred_name && (
                <p className="text-xs text-[var(--text-muted)] truncate">“{prospect.preferred_name}”</p>
              )}
              <p className="text-xs text-[var(--text-muted)] truncate">{prospect.stage} · {prospect.priority}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-5">
          {converted && (
            <div className="rounded-xl border border-[var(--accent-success)] bg-[var(--accent-success-soft)] p-4 mb-4">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="h-5 w-5 shrink-0 mt-0.5 text-[var(--accent-success)]" />
                <div>
                  <h4 className="text-sm font-semibold text-[var(--accent-success)]">Converted to Resident</h4>
                  <p className="text-xs text-[var(--text-muted)] mt-0.5">
                    MRN <span className="font-mono">{converted.mrn}</span> · Resident ID{' '}
                    <span className="font-mono">{converted.resident_id}</span> · Bed{' '}
                    <span className="font-mono">{converted.bed_id}</span>
                  </p>
                </div>
              </div>
              <div className="mt-3 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => openResidentChart(converted.resident_id, 'emar')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--accent-success)] bg-[var(--accent-success-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-success)] hover:bg-[var(--accent-success)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <ArrowRight className="h-3.5 w-3.5" />
                  Open Resident Chart
                </button>
                <button
                  type="button"
                  onClick={() => setConverted(null)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-muted)] hover:bg-[var(--accent-primary-soft)] cursor-pointer"
                >
                  Close Banner
                </button>
              </div>
            </div>
          )}

          {/* Tabs */}
          <div className="flex shrink-0 gap-1 mb-4 border-b border-[var(--border-subtle)] pb-2">
            {TABS.map((tItem) => (
              <button
                key={tItem.id}
                type="button"
                onClick={() => setTab(tItem.id)}
                className={`flex items-center gap-1.5 shrink-0 border-b-2 px-3 py-2 text-xs font-medium transition ${
                  tab === tItem.id
                    ? 'border-[var(--accent-primary)] text-[var(--accent-primary)]'
                    : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:border-[var(--border-subtle)]'
                }`}
              >
                <tItem.icon className="h-3.5 w-3.5" /> {tItem.label}
              </button>
            ))}
          </div>

          {/* ===== Overview & Activity Timeline ===== */}
          {tab === 'overview' && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <OverviewField label="Full Name" value={`${prospect.first_name} ${prospect.last_name}`} />
                {prospect.preferred_name && <OverviewField label="Preferred Name" value={prospect.preferred_name} />}
                <OverviewField label="Phone" value={prospect.phone ?? '—'} />
                <OverviewField label="Email" value={prospect.email ?? '—'} />
                <OverviewField label="Primary Contact" value={prospect.primary_contact_name ?? '—'} />
                <OverviewField label="Relation" value={prospect.primary_contact_relation ?? '—'} />
                <OverviewField label="Contact Phone" value={prospect.primary_contact_phone ?? '—'} />
                <OverviewField label="Care Level Interest" value={prospect.care_level_interest} />
                <OverviewField label="Stage" value={prospect.stage} />
                <OverviewField label="Priority" value={prospect.priority} />
              </div>

              <div className="bg-[var(--bg-subtle)] rounded-xl border border-[var(--border-subtle)] p-4">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-3">Schedule Tour</h4>
                <form onSubmit={handleScheduleTour} className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                  <div className="col-span-2 sm:col-span-2">
                    <label className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-1">Scheduled At</label>
                    <input
                      type="datetime-local"
                      value={tourScheduledAt}
                      onChange={(e) => setTourScheduledAt(e.target.value)}
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                      required
                    />
                  </div>
                  <div className="col-span-1 sm:col-span-1">
                    <label className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-1">Notes</label>
                    <input
                      value={tourNotes}
                      onChange={(e) => setTourNotes(e.target.value)}
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={!tourScheduledAt}
                    className="col-span-1 sm:col-span-auto inline-flex items-center gap-2 rounded-lg border border-[var(--accent-primary)] bg-[var(--accent-primary)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--accent-primary-hover)] disabled:opacity-50 cursor-pointer"
                  >
                    <Calendar className="h-3.5 w-3.5" /> Schedule
                  </button>
                </form>
                {errors.tour && (
                  <div className="mt-2 flex items-start gap-2 rounded-lg border border-[var(--accent-danger)] bg-[var(--accent-danger-soft)] px-3 py-2">
                    <AlertCircleInline className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[var(--accent-danger)]" />
                    <span className="text-[10px] text-[var(--accent-danger)]">{errors.tour}</span>
                  </div>
                )}
              </div>

              <div className="bg-[var(--bg-subtle)] rounded-xl border border-[var(--border-subtle)] p-4">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-3">Log Activity</h4>
                <form onSubmit={handleLogActivity} className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
                  <div className="col-span-1 sm:col-span-1">
                    <label className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-1">Type</label>
                    <select
                      value={activityType}
                      onChange={(e) => setActivityType(e.target.value as 'call' | 'email' | 'note')}
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none cursor-pointer"
                    >
                      <option value="call">Call</option>
                      <option value="email">Email</option>
                      <option value="note">Note</option>
                    </select>
                  </div>
                  <div className="col-span-2 sm:col-span-2">
                    <label className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-1">Title</label>
                    <input
                      value={activityTitle}
                      onChange={(e) => setActivityTitle(e.target.value)}
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                      required
                    />
                  </div>
                  <div className="col-span-1 sm:col-span-1">
                    <label className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-1">Notes</label>
                    <input
                      value={activityNotes}
                      onChange={(e) => setActivityNotes(e.target.value)}
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={!activityTitle}
                    className="col-span-1 sm:col-span-auto inline-flex items-center gap-2 rounded-lg border border-[var(--accent-primary)] bg-[var(--accent-primary)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--accent-primary-hover)] disabled:opacity-50 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" /> Log
                  </button>
                </form>
                {errors.activity && (
                  <div className="mt-2 flex items-start gap-2 rounded-lg border border-[var(--accent-danger)] bg-[var(--accent-danger-soft)] px-3 py-2">
                    <AlertCircleInline className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[var(--accent-danger)]" />
                    <span className="text-[10px] text-[var(--accent-danger)]">{errors.activity}</span>
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)]">
                <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">Activity Timeline</h4>
                  <button type="button" onClick={() => void refresh()} className="text-[10px] font-medium text-[var(--accent-primary)] hover:text-[var(--accent-primary-hover)] cursor-pointer">
                    <RefreshCw className="h-3 w-3 mr-1" /> Refresh
                  </button>
                </div>
                <div className="divide-y divide-[var(--border-subtle)]">
                  {activities.length === 0 ? (
                    <div className="px-4 py-6 text-center text-[var(--text-muted)] text-xs">No activities logged yet.</div>
                  ) : (
                    activities.slice().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).map((a) => (
                      <div key={a.id} className="px-4 py-3">
                        <div className="flex items-start gap-2">
                          <div className="flex items-center gap-1 text-[var(--text-muted)] text-[10px]">
                            <span className="font-mono">{new Date(a.created_at).toLocaleString()}</span>
                            <span>·</span>
                            <span>{activityLabel(a.activity_type)}</span>
                          </div>
                        </div>
                        <div className="mt-1 text-sm font-medium text-[var(--text-primary)]">{a.title}</div>
                        {a.notes && (
                          <p className="mt-0.5 text-xs text-[var(--text-muted)]">{a.notes}</p>
                        )}
                        {a.outcome && (
                          <p className="mt-0.5 text-xs font-medium text-[var(--accent-success)]">Outcome: {a.outcome}</p>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ===== Unit Hold ===== */}
          {tab === 'hold' && (
            <div className="space-y-5">
              {hold ? (
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-3">Active Unit Hold</h4>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-4">
                    <HoldField label="Unit / Bed" value={hold.bed_id} />
                    <HoldField label="Hold Type" value={hold.hold_type.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())} />
                    <HoldField label="Deposit" value={hold.deposit_amount_cents == null ? '—' : `$${(hold.deposit_amount_cents / 100).toLocaleString()}`} />
                    <HoldField label="Status" value={hold.status} />
                    <HoldField label="Expires" value={hold.expires_at ?? '—'} />
                    <HoldField label="Placed By" value={hold.placed_by_user_id ?? '—'} />
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={handleReleaseHold}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--accent-danger)] bg-[var(--accent-danger-soft)] px-3 py-2 text-xs font-semibold text-[var(--accent-danger)] hover:bg-[var(--accent-danger)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      <Copy className="h-3.5 w-3.5" /> Release Hold
                    </button>
                  </div>
                  {errors.hold && (
                    <div className="mt-3 flex items-start gap-2 rounded-lg border border-[var(--accent-danger)] bg-[var(--accent-danger-soft)] px-3 py-2">
                      <AlertCircleInline className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[var(--accent-danger)]" />
                      <span className="text-[10px] text-[var(--accent-danger)]">{errors.hold}</span>
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-3">Place a New Unit Hold</h4>
                  <p className="text-xs text-[var(--text-muted)] mb-4">Select an available unit/bed to place a hold for this prospect.</p>
                  {bedsError && (
                    <div className="mb-3 flex items-start gap-2 rounded-lg border border-[var(--accent-danger)] bg-[var(--accent-danger-soft)] px-3 py-2">
                      <AlertCircleInline className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[var(--accent-danger)]" />
                      <span className="text-[10px] text-[var(--accent-danger)]">{bedsError}</span>
                    </div>
                  )}
                  <form onSubmit={handlePlaceHold} className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                    <div className="col-span-1 sm:col-span-1">
                      <label className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-1">Available Unit</label>
                      <select
                        value={placeHoldBed}
                        onChange={(e) => setPlaceHoldBed(e.target.value)}
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none cursor-pointer"
                        required
                      >
                        <option value="">Select a unit</option>
                        {bedsLoading ? (
                          <option disabled>
                            Loading available units…
                          </option>
                        ) : availableBeds.length === 0 ? (
                          <option disabled>
                            No available units for this facility
                          </option>
                        ) : (
                          availableBeds.map((b) => {
                            const unitTitle = b.bed_label
                              ? `${b.room_number}-${b.bed_label}`
                              : b.room_number;
                            const rate = b.monthly_base_rate_cents
                              ? ` · $${(b.monthly_base_rate_cents / 100).toLocaleString(undefined, {
                                  maximumFractionDigits: 0,
                                })}/mo`
                              : '';
                            return (
                              <option key={b.id} value={b.id}>
                                {unitTitle} · {b.unit_type}{rate}
                              </option>
                            );
                          })
                        )}
                      </select>
                    </div>
                    <div className="col-span-1 sm:col-span-1">
                      <label className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-1">Hold Type</label>
                      <select
                        value={placeHoldType}
                        onChange={(e) => setPlaceHoldType(e.target.value as 'soft' | 'deposit_hard')}
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none cursor-pointer"
                      >
                        <option value="soft">Soft Hold</option>
                        <option value="deposit_hard">Deposit Hard Hold</option>
                      </select>
                    </div>
                    <div className="col-span-1 sm:col-span-1">
                      <label className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-1">Deposit (¢)</label>
                      <input
                        type="number"
                        value={placeHoldDeposit}
                        onChange={(e) => setPlaceHoldDeposit(e.target.value)}
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                      />
                    </div>
                    <div className="col-span-1 sm:col-span-1">
                      <label className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-1">Expires At</label>
                      <input
                        type="datetime-local"
                        value={placeHoldExpires}
                        onChange={(e) => setPlaceHoldExpires(e.target.value)}
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={!placeHoldBed}
                      className="col-span-1 sm:col-span-auto inline-flex items-center gap-2 rounded-lg border border-[var(--accent-primary)] bg-[var(--accent-primary)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--accent-primary-hover)] disabled:opacity-50 cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" /> Place Hold
                    </button>
                  </form>
                  {errors.hold && (
                    <div className="mt-3 flex items-start gap-2 rounded-lg border border-[var(--accent-danger)] bg-[var(--accent-danger-soft)] px-3 py-2">
                      <AlertCircleInline className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[var(--accent-danger)]" />
                      <span className="text-[10px] text-[var(--accent-danger)]">{errors.hold}</span>
                    </div>
                  )}
                  <p className="mt-3 text-[10px] text-[var(--text-muted)]">
                    Live beds fetched for this facility via the census beds API. HTTP 409 is surfaced when another
                    prospect already holds the selected unit.
                  </p>
                </div>
              )}
            </div>
          )}

          {/* ===== Move-In Checklist & Convert ===== */}
          {tab === 'checklist' && (
            <div className="space-y-5">
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">Move-In Readiness</h4>
                  <span className="text-xs font-bold text-[var(--text-primary)]">{readinessPct}% Complete</span>
                </div>
                <div className="w-full bg-[var(--bg-subtle)] rounded-full h-2 mb-3 overflow-hidden border border-[var(--border-subtle)]">
                  <div
                    className="h-full bg-[var(--accent-success)]"
                    style={{ width: `${readinessPct}%` }}
                  />
                </div>
                <div className="flex items-center gap-3 text-[10px] text-[var(--text-muted)]">
                  <span>{readyCount} of {totalCount} items ready</span>
                  <span>·</span>
                  <span>{checklist.filter((i) => i.ready_for_conversion).length} items flagged ready for conversion</span>
                </div>
              </div>

              <div className="space-y-3">
                {CHECKLIST_CATALOG.map((cat, i) => {
                  const backendItem: ChecklistItemOut | undefined = checklist[i];
                  const status = (backendItem?.status ?? 'pending') as ChecklistStatus;
                  const itemId = backendItem?.item_id ?? cat.key;
                  const color = STATUS_COLOR[status] ?? 'var(--text-muted)';
                  return (
                    <div
                      key={cat.key}
                      className={`rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5 ${
                        status === 'completed' ? 'border-[var(--accent-success)]/50 bg-[var(--accent-success-soft)]/30' : ''
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3 mb-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span
                              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border px-1.5 font-mono text-[10px] font-bold"
                              style={{ borderColor: color, color }}
                            >
                              {status.charAt(0).toUpperCase()}
                            </span>
                            <div>
                              <div className="text-sm font-medium text-[var(--text-primary)] truncate">{cat.label}</div>
                              <div className="flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
                                <span
                                  className="rounded-full border px-1.5 py-0 font-mono text-[9.5px]"
                                  style={{ borderColor: CATEGORY_COLOR[cat.category], color: CATEGORY_COLOR[cat.category] }}
                                >
                                  {CATEGORY_LABEL[cat.category]}
                                </span>
                                {backendItem?.ready_for_conversion && (
                                  <span className="text-[var(--accent-success)]">✓ ready</span>
                                )}
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={!backendItem}
                            onClick={() => void handleChecklistChange(itemId, 'completed')}
                            className="shrink-0 rounded-lg border border-[var(--accent-success)] bg-[var(--accent-success-soft)] px-2 py-1 text-[10px] font-semibold text-[var(--accent-success)] hover:bg-[var(--accent-success)] hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
                          >
                            Done
                          </button>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <select
                            value={status}
                            onChange={(e) => void handleChecklistChange(itemId, e.target.value as ChecklistStatus)}
                            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2 py-1 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none cursor-pointer"
                            disabled={!backendItem}
                          >
                            <option value="pending">Pending</option>
                            <option value="in_progress">In Progress</option>
                            <option value="completed">Completed</option>
                            <option value="waived">Waived</option>
                          </select>
                          {!backendItem && (
                            <span className="text-[9px] text-[var(--text-muted)]">seeding…</span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="bg-[var(--bg-subtle)] rounded-xl border border-[var(--border-subtle)] p-4">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-3">Convert to Resident</h4>
                <p className="text-xs text-[var(--text-muted)] mb-3">
                  One-click atomic conversion: creates the resident record, assigns the bed, releases the hold, and advances the stage to moved_in.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-3">
                  <div className="flex items-center gap-3 p-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)]">
                    <Bed className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                    <div>
                      <div className="text-xs font-medium text-[var(--text-primary)]">Bed / Unit</div>
                      <div className="text-xs text-[var(--text-muted)] font-mono">{hold?.bed_id ?? convertBedId ?? bedLabel(availableBeds[0]) ?? '—'}</div>
                    </div>
                  </div>
                  <label className="flex items-center gap-2 cursor-pointer p-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--accent-primary-soft)]">
                    <input
                      type="checkbox"
                      checked={overrideIncomplete}
                      onChange={() => setOverrideIncomplete((prev) => !prev)}
                      className="rounded border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--accent-primary)] focus:ring-[var(--accent-primary)] cursor-pointer"
                    />
                    <span className="text-xs text-[var(--text-primary)]">Admin Override — convert even if checklist is incomplete</span>
                  </label>
                </div>
                {errors.convert && (
                  <div className="mb-3 flex items-start gap-2 rounded-lg border border-[var(--accent-danger)] bg-[var(--accent-danger-soft)] px-3 py-2">
                    <AlertCircleInline className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[var(--accent-danger)]" />
                    <span className="text-[10px] text-[var(--accent-danger)]">{errors.convert}</span>
                  </div>
                )}
                <button
                  type="button"
                  disabled={!canConvert || converted !== null}
                  onClick={handleConvert}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-[var(--accent-success)] bg-[var(--accent-success)] px-4 py-2.5 text-sm font-semibold text-[var(--text-primary)] hover:bg-[var(--accent-success-hover)] disabled:opacity-50 cursor-pointer"
                >
                  <Save className="h-3.5 w-3.5" />
                  {converted !== null ? 'Converted' : canConvert ? 'Convert to Resident' : 'Complete checklist first (or enable Admin Override)'}
                </button>
              </div>
            </div>
          )}

          {/* ===== Pair with Lyric ===== */}
          {tab === 'pairing' && (
            <div className="space-y-5">
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-3">Shared Canvas — Intake Summary</h4>
                <p className="text-xs text-[var(--text-muted)] mb-3">
                  Co-edit the prospect&rsquo;s <span className="font-mono">intake_summary_json</span> (care needs, family notes, move-in preferences)
                  alongside Lyric. Human accepts, edits, or rejects each proposed field — nothing is applied silently.
                </p>
                {!pairingSession && !detail?.pairing_session && (
                  <button
                    type="button"
                    onClick={handleStartPairing}
                    disabled={startingPairing}
                    className="inline-flex items-center gap-2 rounded-lg border border-[var(--accent-primary)] bg-[var(--accent-primary)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--accent-primary-hover)] disabled:opacity-50 cursor-pointer"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {startingPairing ? 'Starting…' : 'Start Pair Session'}
                  </button>
                )}
                {pairingSession && (
                  <div className="flex items-center gap-2 mt-2 text-[10px] text-[var(--text-muted)]">
                    <CheckCircle2 className="h-3 w-3 shrink-0 text-[var(--accent-success)]" />
                    <span>Pairing session {String(pairing_session_id(pairingSession)).slice(0, 8)}… · v{pairingSession.version}</span>
                  </div>
                )}
                {detail?.pairing_session && !pairingSession && (
                  <div className="flex items-center gap-2 mt-2 text-[10px] text-[var(--text-muted)]">
                    <CheckCircle2 className="h-3 w-3 shrink-0 text-[var(--accent-success)]" />
                    <span>Existing pairing session · v{detail.pairing_session.version}</span>
                  </div>
                )}
                {errors.pairing && (
                  <div className="mt-2 flex items-start gap-2 rounded-lg border border-[var(--accent-danger)] bg-[var(--accent-danger-soft)] px-3 py-2">
                    <AlertCircleInline className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[var(--accent-danger)]" />
                    <span className="text-[10px] text-[var(--accent-danger)]">{errors.pairing}</span>
                  </div>
                )}
              </div>

              {pairingSession || detail?.pairing_session ? (
                <LyricErrorBoundary fallback={<div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-8 text-center text-[var(--text-muted)]">Unable to render Pair with Lyric for this prospect.</div>}>
                  <PairWithLyricBar
                    entityType="crm_move_in"
                    entityId={pairedEntityId}
                    canvasState={intakeCanvas}
                    fieldLabels={{
                      care_needs: 'Care Needs',
                      family_notes: 'Family Notes',
                      move_in_preferences: 'Move-In Preferences',
                      special_instructions: 'Special Instructions',
                    }}
                    onApplyField={handleApplyField}
                  />
                </LyricErrorBoundary>
              ) : null}
            </div>
          )}
        </div>

        <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-5 py-3">
          <button
            type="button"
            onClick={() => void refresh()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--accent-primary-soft)] cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
          <button
            type="button"
            onClick={onClose}
            className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--accent-primary-soft)] cursor-pointer"
          >
            <ArrowRight className="h-3.5 w-3.5" /> Close
          </button>
        </div>
      </aside>
    </div>
  );
};

function OverviewField({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3">
      <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">{label}</div>
      <div className="mt-1 text-sm text-[var(--text-primary)] break-words">{value}</div>
    </div>
  );
}

function HoldField({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3">
      <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">{label}</div>
      <div className="mt-1 text-sm font-medium text-[var(--text-primary)] break-words">{value}</div>
    </div>
  );
}

function AlertCircleInline({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
    >
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3" />
    </svg>
  );
}

function pairing_session_id(session: PairingSessionStartOut): string {
  return session.session_id;
}