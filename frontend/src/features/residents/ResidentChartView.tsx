import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ClipboardCheck,
  FileText,
  Flag,
  HeartPulse,
  Pill,
  Plus,
  ShieldCheck,
  Stethoscope,
  User,
} from 'lucide-react';
import { useSymphony } from '../../context/SymphonyContext';
import { formatClinicalDate, formatClinicalTime } from '../../i18n';
import { OrderCardFooterTabs } from '../emar/OrderCardFooterTabs';
import { ResidentPulseAndRadar } from './ResidentPulseAndRadar';
import {
  AdministerMedModal,
  ModalErrorBoundary,
} from '../emar/EmarModals';
import type { EmarOrderType, MarBoardOrder } from '../../api';
import type { MedicationOrder } from '../../types';

type ChartTabId = 'overview' | 'medications' | 'vitals' | 'assessments' | 'notes';

const CHART_TABS: Array<{ id: ChartTabId; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'overview', label: 'Overview (Face Sheet)', icon: User },
  { id: 'medications', label: 'Medications (eMAR)', icon: Pill },
  { id: 'vitals', label: 'Vitals & PRN Follow-Ups', icon: HeartPulse },
  { id: 'assessments', label: 'Assessments & Care Plan', icon: ClipboardCheck },
  { id: 'notes', label: 'Notes & Documents', icon: FileText },
];

export const ResidentChartView: React.FC = () => {
  const {
    scopedResidents,
    selectedResidentId,
    setSelectedResidentId,
    activeEhrTab,
    setActiveWorkspace,
    recordVitals,
    addClinicalNote,
    openTicketModal,
    locale,
    use24hClock,
    pushToast,
    activeStaff,
  } = useSymphony();

  const initialTab: ChartTabId =
    activeEhrTab === 'emar'
      ? 'medications'
      : activeEhrTab === 'vitals'
        ? 'vitals'
        : activeEhrTab === 'notes'
          ? 'notes'
          : activeEhrTab === 'care-plan'
            ? 'assessments'
            : 'overview';

  const [tab, setTab] = useState<ChartTabId>(initialTab);
  const [quickOpen, setQuickOpen] = useState(false);
  const [viewOrder, setViewOrder] = useState<MedicationOrder | null>(null);
  const [viewOpen, setViewOpen] = useState(false);
  const [adminOrder, setAdminOrder] = useState<MarBoardOrder | null>(null);
  const [adminOpen, setAdminOpen] = useState(false);

  const resident = useMemo(
    () => scopedResidents.find((r) => r.id === selectedResidentId) ?? scopedResidents[0],
    [scopedResidents, selectedResidentId]
  );

  // Vitals inline composer state
  const [bpSys, setBpSys] = useState('');
  const [bpDia, setBpDia] = useState('');
  const [hr, setHr] = useState('');
  const [spo2, setSpo2] = useState('');
  const [showVitalsForm, setShowVitalsForm] = useState(false);

  // Clinical Note composer state
  const [noteTitle, setNoteTitle] = useState('');
  const [noteBody, setNoteBody] = useState('');
  const [showNoteForm, setShowNoteForm] = useState(false);

  if (!resident) {
    return (
      <div className="mx-auto max-w-4xl p-8">
        <button
          type="button"
          onClick={() => setActiveWorkspace('census')}
          className="mb-4 inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Residents
        </button>
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-8 text-center text-sm text-[var(--text-secondary)]">
          No resident selected. Choose a resident from Census, Today, or Search.
        </div>
      </div>
    );
  }

  const initials = (resident.displayName || resident.id)
    .split(/\s+/)
    .slice(0, 2)
    .map((s) => s[0]?.toUpperCase() ?? '')
    .join('');

  const handleSaveVitals = (e: React.FormEvent) => {
    e.preventDefault();
    recordVitals(resident.id, {
      systolic: Number(bpSys) || resident.vitals.systolic,
      diastolic: Number(bpDia) || resident.vitals.diastolic,
      heartRate: Number(hr) || resident.vitals.heartRate,
      spo2: Number(spo2) || resident.vitals.spo2,
    });
    setBpSys('');
    setBpDia('');
    setHr('');
    setSpo2('');
    setShowVitalsForm(false);
    pushToast({
      title: 'Vitals Recorded',
      detail: `${resident.displayName} · Saved to resident vital history`,
      tone: 'matcha',
    });
  };

  const handleAddNote = (e: React.FormEvent) => {
    e.preventDefault();
    if (!noteBody.trim()) return;
    addClinicalNote(resident.id, {
      type: 'soap',
      title: noteTitle.trim() || 'Clinical Progress Note',
      content: noteBody.trim(),
    });
    setNoteTitle('');
    setNoteBody('');
    setShowNoteForm(false);
    pushToast({
      title: 'Clinical Note Saved',
      detail: `${resident.displayName} · Added to Notes & Documents`,
      tone: 'matcha',
    });
  };

  return (
    <div className="h-full overflow-y-auto bg-[var(--bg-canvas)]">
      <div className="mx-auto max-w-6xl space-y-5 p-5 sm:p-6">
        {/* Top Breadcrumb + Scalable Resident Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setActiveWorkspace('census')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:border-[var(--accent-primary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back
            </button>
            <select
              value={resident.id}
              onChange={(e) => setSelectedResidentId(e.target.value)}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] max-w-xs"
              aria-label="Switch resident"
            >
              {scopedResidents.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.displayName} · {r.room} ({r.id})
                </option>
              ))}
            </select>
          </div>

          <div className="relative">
            <button
              type="button"
              onClick={() => setQuickOpen((o) => !o)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)] cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
              Quick Action
              <ChevronDown className="h-3.5 w-3.5 opacity-70" />
            </button>
            {quickOpen && (
              <div className="absolute right-0 top-full z-30 mt-1.5 w-48 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-1 shadow-xl text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setTab('vitals');
                    setShowVitalsForm(true);
                    setQuickOpen(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                >
                  <HeartPulse className="h-3.5 w-3.5 text-rose-400" />
                  Record Vitals
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTab('notes');
                    setShowNoteForm(true);
                    setQuickOpen(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                >
                  <FileText className="h-3.5 w-3.5 text-indigo-400" />
                  Log Clinical Note
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setQuickOpen(false);
                    openTicketModal({
                      defaultModule: 'pharmacy',
                      linkedResidentId: resident.id,
                      linkedRoom: resident.room,
                      prefillTitle: `Pharmacy request: ${resident.displayName} (${resident.id})`,
                    });
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                >
                  <Flag className="h-3.5 w-3.5 text-amber-400" />
                  Flag Pharmacy
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Pinned Calm Clinical Identity Header */}
        <header className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-4 min-w-0">
              <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-[var(--accent-primary-soft)] font-serif text-xl font-semibold text-[var(--accent-primary)]">
                {initials || 'R'}
              </div>
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="font-serif text-2xl text-[var(--text-primary)] truncate">
                    {resident.displayName}
                  </h1>
                  <span className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
                    {resident.id}
                  </span>
                  <span className="rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-300">
                    {resident.room} · {resident.careLevel}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--text-secondary)]">
                  <span>Age {resident.age}</span>
                  <span>·</span>
                  <span>Code Status: <strong className="text-[var(--text-primary)]">{resident.codeStatus}</strong></span>
                  <span>·</span>
                  <span>{resident.nursingStation}</span>
                </div>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {resident.allergies && resident.allergies.length > 0 ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-rose-400/40 bg-rose-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-rose-200">
                      <AlertTriangle className="h-3 w-3" />
                      Allergies: {resident.allergies.join(', ')}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] text-emerald-200">
                      <ShieldCheck className="h-3 w-3" />
                      NKDA (No Known Drug Allergies)
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Latest Vitals Snapshot */}
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-xs">
              <div className="px-2">
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">BP</div>
                <div className="font-mono font-semibold text-[var(--text-primary)]">
                  {resident.vitals.systolic}/{resident.vitals.diastolic}
                </div>
              </div>
              <div className="h-6 w-px bg-[var(--border-subtle)]" />
              <div className="px-2">
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">HR</div>
                <div className="font-mono font-semibold text-[var(--text-primary)]">
                  {resident.vitals.heartRate} bpm
                </div>
              </div>
              <div className="h-6 w-px bg-[var(--border-subtle)]" />
              <div className="px-2">
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">SpO₂</div>
                <div className="font-mono font-semibold text-[var(--text-primary)]">
                  {resident.vitals.spo2}%
                </div>
              </div>
            </div>
          </div>

          {/* 5 Clean Clinical-Workflow Tabs */}
          <div className="flex flex-wrap gap-1.5 border-t border-[var(--border-subtle)] pt-3">
            {CHART_TABS.map((tItem) => {
              const Icon = tItem.icon;
              const active = tab === tItem.id;
              return (
                <button
                  key={tItem.id}
                  type="button"
                  onClick={() => setTab(tItem.id)}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                    active
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                      : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {tItem.label}
                </button>
              );
            })}
          </div>
        </header>

        {/* TAB 1: Overview (Face Sheet) */}
        {tab === 'overview' && (
          <div className="space-y-4">
            <ResidentPulseAndRadar residentId={resident.id} />
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
              <h2 className="text-sm font-semibold text-[var(--text-primary)] flex items-center gap-2">
                <User className="h-4 w-4 text-[var(--accent-primary)]" />
                Identity, Care Level &amp; Advance Directives
              </h2>
              <dl className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <dt className="text-[var(--text-muted)]">Legal Name</dt>
                  <dd className="font-medium text-[var(--text-primary)]">{resident.displayName}</dd>
                </div>
                <div>
                  <dt className="text-[var(--text-muted)]">MRN / Chart ID</dt>
                  <dd className="font-mono text-[var(--text-primary)]">{resident.id}</dd>
                </div>
                <div>
                  <dt className="text-[var(--text-muted)]">Room / Unit</dt>
                  <dd className="font-medium text-[var(--text-primary)]">{resident.room}</dd>
                </div>
                <div>
                  <dt className="text-[var(--text-muted)]">Care Level</dt>
                  <dd className="font-medium text-[var(--text-primary)]">{resident.careLevel}</dd>
                </div>
                <div>
                  <dt className="text-[var(--text-muted)]">Code Status</dt>
                  <dd className="font-medium text-[var(--text-primary)]">{resident.codeStatus}</dd>
                </div>
                <div>
                  <dt className="text-[var(--text-muted)]">Primary Physician</dt>
                  <dd className="font-medium text-[var(--text-primary)]">
                    <Stethoscope className="inline h-3 w-3 mr-1 text-[var(--text-muted)]" />
                    {resident.attendingProvider || 'On file'}
                  </dd>
                </div>
              </dl>
            </section>

            <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
              <h2 className="text-sm font-semibold text-[var(--text-primary)] flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-emerald-400" />
                Contacts &amp; Decision-Makers
              </h2>
              <div className="space-y-2.5 text-xs">
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3">
                  <div className="text-[10.5px] font-semibold uppercase tracking-wider text-indigo-300">
                    Health Care Proxy / POA
                  </div>
                  <div className="mt-0.5 text-[var(--text-secondary)]">
                    On file in Admissions Binder — verify legal authority before non-emergent decisions.
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3">
                  <div className="text-[10.5px] font-semibold uppercase tracking-wider text-amber-300">
                    Legal Guardian
                  </div>
                  <div className="mt-0.5 text-[var(--text-secondary)]">None recorded</div>
                </div>
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3">
                  <div className="text-[10.5px] font-semibold uppercase tracking-wider text-emerald-300">
                    Emergency Contacts
                  </div>
                  <div className="mt-0.5 text-[var(--text-secondary)]">
                    Primary contact listed on admission face sheet (restricted billing/SSN fields hidden on floor view).
                  </div>
                </div>
              </div>
            </section>
          </div>
          </div>
        )}

        {/* TAB 2: Medications (eMAR) */}
        {tab === 'medications' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                Active Medications ({resident.medications.length})
              </h2>
              <button
                type="button"
                onClick={() => setActiveWorkspace('emar')}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-primary)] hover:border-[var(--accent-primary)] cursor-pointer"
              >
                Open Full eMAR &amp; Monthly MAR →
              </button>
            </div>
            {resident.medications.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-card)] p-8 text-center text-xs text-[var(--text-muted)]">
                No active medication orders recorded for {resident.displayName}.
              </div>
            ) : (
              resident.medications.map((med) => (
                <div
                  key={med.id}
                  className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-[var(--text-primary)]">
                        {med.name} <span className="font-mono text-xs text-[var(--text-secondary)]">{med.dosage}</span>
                      </div>
                      <div className="text-xs text-[var(--text-secondary)]">
                        {med.route} · {med.frequency}
                        {med.isPrn ? ' · PRN' : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const bo: MarBoardOrder = {
                          order_id: med.id,
                          resident_id: resident.id,
                          medication_name: med.name,
                          strength: med.dosage,
                          dosage: med.dosage,
                          route: med.route,
                          frequency: med.frequency,
                          order_type: (med.isPrn ? 'prn' : 'scheduled') as EmarOrderType,
                          schedules: med.scheduledTime ? [med.scheduledTime] : [],
                          is_controlled: med.isControlled ?? false,
                          status: med.status,
                          rx_number: med.rxcui ?? null,
                          parts: [],
                        };
                        setAdminOrder(bo);
                        setViewOrder(med);
                        setViewOpen(true);
                      }}
                      className="rounded-xl px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)] cursor-pointer"
                    >
                      View Full Order
                    </button>
                  </div>
                  <OrderCardFooterTabs orderId={med.id} />
                </div>
              ))
            )}
          </div>
        )}

        {/* Full Order dialog (in-chart, no workspace switch) */}
        {viewOpen && viewOrder && (
          <ModalErrorBoundary onClose={() => setViewOpen(false)} title="Unable to open order details">
            <div
              className="fixed inset-0 z-[140] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
              onClick={() => setViewOpen(false)}
            >
              <div
                className="w-full max-w-2xl max-h-[90vh] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-6 text-[var(--text-primary)] shadow-2xl overflow-y-auto"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between mb-4">
                  <h2 className="text-base font-semibold">Full Order Details</h2>
                  <button
                    type="button"
                    onClick={() => setViewOpen(false)}
                    className="rounded-lg px-2 py-1 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  >
                    Close
                  </button>
                </div>
                <div className="space-y-3 text-xs">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <div className="text-[var(--text-muted)]">Medication</div>
                      <div className="font-semibold">{viewOrder.name}</div>
                    </div>
                    <div>
                      <div className="text-[var(--text-muted)]">Strength / Dosage</div>
                      <div className="font-mono">{viewOrder.dosage}</div>
                    </div>
                    <div>
                      <div className="text-[var(--text-muted)]">Route</div>
                      <div>{viewOrder.route}</div>
                    </div>
                    <div>
                      <div className="text-[var(--text-muted)]">Frequency</div>
                      <div>{viewOrder.frequency}</div>
                    </div>
                    <div>
                      <div className="text-[var(--text-muted)]">Schedule</div>
                      <div className="font-mono">{viewOrder.scheduledTime ?? '—'}</div>
                    </div>
                    <div>
                      <div className="text-[var(--text-muted)]">Status</div>
                      <div className="font-semibold capitalize">{viewOrder.status}</div>
                    </div>
                    <div>
                      <div className="text-[var(--text-muted)]">Rx / NDC</div>
                      <div className="font-mono">{viewOrder.rxcui ?? '—'}</div>
                    </div>
                    <div>
                      <div className="text-[var(--text-muted)]">Prescriber</div>
                      <div>{resident.attendingProvider ?? '—'}</div>
                    </div>
                  </div>
                  {viewOrder.holdRule && (
                    <div className="rounded-lg border border-amber-400/30 bg-amber-500/10 p-3">
                      <div className="text-[10px] font-semibold text-amber-300 uppercase tracking-wider mb-1">
                        Vitals Hold Rule
                      </div>
                      <div className="text-[var(--text-secondary)]">{viewOrder.holdRule.label}</div>
                    </div>
                  )}
                  <div className="pt-3 border-t border-[var(--border-subtle)]">
                    <div className="text-[var(--text-muted)] text-[10px] uppercase tracking-wider mb-2">
                      Administration History &amp; Technical
                    </div>
                    <OrderCardFooterTabs orderId={viewOrder.id} />
                  </div>
                  <div className="pt-4 flex justify-end">
                    <button
                      type="button"
                      onClick={() => {
                        const bo: MarBoardOrder = {
                          order_id: viewOrder.id,
                          resident_id: resident.id,
                          medication_name: viewOrder.name,
                          strength: viewOrder.dosage,
                          dosage: viewOrder.dosage,
                          route: viewOrder.route,
                          frequency: viewOrder.frequency,
                          order_type: (viewOrder.isPrn ? 'prn' : 'scheduled') as EmarOrderType,
                          schedules: viewOrder.scheduledTime
                            ? [viewOrder.scheduledTime]
                            : [],
                          is_controlled: viewOrder.isControlled ?? false,
                          status: viewOrder.status,
                          rx_number: viewOrder.rxcui ?? null,
                          parts: [],
                        };
                        setAdminOrder(bo);
                        setViewOpen(false);
                        setAdminOpen(true);
                      }}
                      className="rounded-xl px-3 py-1.5 text-xs font-semibold text-white bg-[var(--accent-primary)] hover:opacity-90 cursor-pointer"
                    >
                      Administer / Pass Med
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </ModalErrorBoundary>
        )}

        {/* Administer / Pass Med modal (in-chart portal) */}
        {adminOpen && adminOrder && (
          <ModalErrorBoundary onClose={() => setAdminOpen(false)} title="Unable to open Pass Med modal">
            <AdministerMedModal
              order={adminOrder}
              part={undefined}
              totalParts={1}
              residentName={resident.displayName}
              actorId={activeStaff.id}
              actorName={activeStaff.name}
              onClose={() => setAdminOpen(false)}
              onRecorded={() => {
                setAdminOpen(false);
                pushToast({
                  title: 'Dose Recorded',
                  detail: `${resident.displayName} · administration logged`,
                  tone: 'matcha',
                });
              }}
            />
          </ModalErrorBoundary>
        )}

        {/* TAB 3: Vitals & PRN Follow-Ups */}
        {tab === 'vitals' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[var(--text-primary)] flex items-center gap-2">
                <Activity className="h-4 w-4 text-[var(--accent-primary)]" />
                Vitals &amp; PRN Follow-Ups
              </h2>
              <button
                type="button"
                onClick={() => setShowVitalsForm((v) => !v)}
                style={{ backgroundColor: 'var(--accent-primary)' }}
                className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                Record Vitals
              </button>
            </div>

            {showVitalsForm && (
              <form
                onSubmit={handleSaveVitals}
                className="rounded-2xl border border-[var(--accent-primary)]/40 bg-[var(--bg-card)] p-4 grid grid-cols-2 gap-3 sm:grid-cols-5"
              >
                <input type="number" placeholder="BP Sys" value={bpSys} onChange={(e) => setBpSys(e.target.value)} className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]" />
                <input type="number" placeholder="BP Dia" value={bpDia} onChange={(e) => setBpDia(e.target.value)} className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]" />
                <input type="number" placeholder="HR (bpm)" value={hr} onChange={(e) => setHr(e.target.value)} className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]" />
                <input type="number" placeholder="SpO₂ (%)" value={spo2} onChange={(e) => setSpo2(e.target.value)} className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]" />
                <button type="submit" style={{ backgroundColor: 'var(--accent-primary)' }} className="rounded-lg px-3 py-2 text-xs font-semibold text-white cursor-pointer">
                  Save Vitals
                </button>
              </form>
            )}

            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 grid grid-cols-2 gap-4 sm:grid-cols-4 text-xs">
              <div>
                <div className="text-[var(--text-muted)]">Blood Pressure</div>
                <div className="mt-1 font-mono text-lg font-semibold text-[var(--text-primary)]">
                  {resident.vitals.systolic}/{resident.vitals.diastolic}
                </div>
              </div>
              <div>
                <div className="text-[var(--text-muted)]">Heart Rate</div>
                <div className="mt-1 font-mono text-lg font-semibold text-[var(--text-primary)]">
                  {resident.vitals.heartRate} bpm
                </div>
              </div>
              <div>
                <div className="text-[var(--text-muted)]">Oxygen Saturation</div>
                <div className="mt-1 font-mono text-lg font-semibold text-[var(--text-primary)]">
                  {resident.vitals.spo2}%
                </div>
              </div>
              <div>
                <div className="text-[var(--text-muted)]">Temperature</div>
                <div className="mt-1 font-mono text-lg font-semibold text-[var(--text-primary)]">
                  {resident.vitals.tempF ?? '98.4'} °F
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 4: Assessments & Care Plan */}
        {tab === 'assessments' && (
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-8 text-center space-y-2">
            <ClipboardCheck className="mx-auto h-7 w-7 text-[var(--text-muted)]" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Assessments &amp; Care Plan · {resident.displayName}
            </h2>
            <p className="text-xs text-[var(--text-secondary)]">
              No completed Morse Fall, Katz ADL, or Care Plan goals recorded for this resident yet.
            </p>
          </div>
        )}

        {/* TAB 5: Notes & Documents */}
        {tab === 'notes' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                Notes &amp; Documents ({resident.notes.length})
              </h2>
              <button
                type="button"
                onClick={() => setShowNoteForm((v) => !v)}
                style={{ backgroundColor: 'var(--accent-primary)' }}
                className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Note
              </button>
            </div>

            {showNoteForm && (
              <form
                onSubmit={handleAddNote}
                className="rounded-2xl border border-[var(--accent-primary)]/40 bg-[var(--bg-card)] p-4 space-y-3"
              >
                <input
                  type="text"
                  value={noteTitle}
                  onChange={(e) => setNoteTitle(e.target.value)}
                  placeholder="Note title (e.g., Evening Shift Progress Note)"
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                />
                <textarea
                  rows={3}
                  required
                  value={noteBody}
                  onChange={(e) => setNoteBody(e.target.value)}
                  placeholder="Enter objective clinical observation or shift handoff note…"
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowNoteForm(false)}
                    className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-secondary)] cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    style={{ backgroundColor: 'var(--accent-primary)' }}
                    className="rounded-lg px-4 py-1.5 text-xs font-semibold text-white cursor-pointer"
                  >
                    Save Note
                  </button>
                </div>
              </form>
            )}

            {resident.notes.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-card)] p-8 text-center text-xs text-[var(--text-muted)]">
                No clinical notes recorded for {resident.displayName} yet.
              </div>
            ) : (
              resident.notes.map((n) => (
                <article
                  key={n.id}
                  className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-[var(--text-primary)]">{n.title}</div>
                    <div className="font-mono text-[10.5px] text-[var(--text-muted)]">
                      {formatClinicalDate(n.timestamp, locale)} · {formatClinicalTime(n.timestamp, locale, use24hClock)}
                    </div>
                  </div>
                  <div className="text-xs text-[var(--text-secondary)] whitespace-pre-wrap">
                    {n.content}
                  </div>
                </article>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
};
