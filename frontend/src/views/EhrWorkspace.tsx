import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Clock,
  FileText,
  Flag,
  HeartPulse,
  History,
  Lock,
  PauseOctagon,
  Pill,
  Plus,
  RefreshCw,
  Scale,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Stethoscope,
  Watch,
  X,
} from 'lucide-react';
import { SymphonyApiError } from '../api';
import { OrderHistoryDrawer } from '../components/OrderHistoryDrawer';
import { StatusChipBadge } from '../components/StatusChipBadge';
import { useSymphony } from '../context/SymphonyContext';
import { PHARMACY_TRANSPORTS } from '../data/corporate';
import { formatClinicalDate, formatClinicalTime, localizeMedName } from '../i18n';
import type {
  ClinicalNoteBlock,
  ControlledSchedule,
  EhrSubTab,
  MedicationOrder,
} from '../types';

export const EhrWorkspace: React.FC = () => {
  const {
    scopedResidents,
    selectedResidentId,
    setSelectedResidentId,
    activeEhrTab,
    setActiveEhrTab,
    activeRole,
    activeStaff,
    staffAccounts,
    roles,
    featureFlags,
    activeCommunity,
    activeStateRulebook,
    administerMedication,
    holdMedication,
    submitControlledOverride,
    requestMedicationRefill,
    recordVitals,
    completePrnFollowUp,
    addClinicalNote,
    openTicketModal,
    setAiDrawerOpen,
    pushToast,
    locale,
    use24hClock,
    t,
  } = useSymphony();

  const resident = useMemo(
    () => scopedResidents.find((r) => r.id === selectedResidentId) ?? scopedResidents[0],
    [scopedResidents, selectedResidentId]
  );

  const [vitalsModalOpen, setVitalsModalOpen] = useState(false);
  const [bpSys, setBpSys] = useState(String(resident.vitals.systolic));
  const [bpDia, setBpDia] = useState(String(resident.vitals.diastolic));
  const [hrVal, setHrVal] = useState(String(resident.vitals.heartRate));
  const [spo2Val, setSpo2Val] = useState(String(resident.vitals.spo2));

  const [holdModalMed, setHoldModalMed] = useState<MedicationOrder | null>(null);
  const [holdReason, setHoldReason] = useState(
    'Systolic BP below ordered hold parameter (<100 mmHg)'
  );

  const [cosignMed, setCosignMed] = useState<MedicationOrder | null>(null);
  const [witnessId, setWitnessId] = useState('');

  const [overrideMed, setOverrideMed] = useState<MedicationOrder | null>(null);
  const [overrideClass, setOverrideClass] = useState<ControlledSchedule | 'Non-Controlled'>('C-V');
  const [overrideReasonCode, setOverrideReasonCode] = useState(
    'State Board of Pharmacy emergency schedule update ahead of rulebook sync'
  );
  const [overrideRationale, setOverrideRationale] = useState('');
  const [overrideWitnessId, setOverrideWitnessId] = useState('');
  const [overrideWitnessPin, setOverrideWitnessPin] = useState('');
  const [overrideExpiresAt, setOverrideExpiresAt] = useState('');
  const [overrideSubmitting, setOverrideSubmitting] = useState(false);
  const [overrideError, setOverrideError] = useState<{ status: number; detail: string } | null>(
    null
  );
  const [historyOrder, setHistoryOrder] = useState<MedicationOrder | null>(null);

  const [prnModalOpen, setPrnModalOpen] = useState(false);
  const [prnOutcome, setPrnOutcome] = useState(
    'Resident reports comfort improved (pain 2/10); resting calmly without adverse effects.'
  );

  const [noteType, setNoteType] = useState<ClinicalNoteBlock['type']>('soap');
  const [noteTitle, setNoteTitle] = useState('');
  const [noteBody, setNoteBody] = useState('');

  useEffect(() => {
    setBpSys(String(resident.vitals.systolic));
    setBpDia(String(resident.vitals.diastolic));
    setHrVal(String(resident.vitals.heartRate));
    setSpo2Val(String(resident.vitals.spo2));
  }, [resident]);

  // Active same-facility licensed clinical witnesses (SOX SoD: witness_id !== activeStaff.id)
  const eligibleWitnesses = useMemo(() => {
    return staffAccounts.filter((s) => {
      if (s.id === activeStaff.id) return false;
      if (s.assignedCommunityId !== activeCommunity.id) return false;
      const r = roles.find((role) => role.id === s.roleId);
      return Boolean(r?.isLicensedClinician && r?.permissions.canCosignControlled);
    });
  }, [staffAccounts, activeStaff.id, activeCommunity.id, roles]);

  useEffect(() => {
    if (eligibleWitnesses.length > 0 && !witnessId) {
      setWitnessId(eligibleWitnesses[0].id);
    }
    if (eligibleWitnesses.length > 0 && !overrideWitnessId) {
      setOverrideWitnessId(eligibleWitnesses[0].id);
    }
  }, [eligibleWitnesses, witnessId, overrideWitnessId]);

  const activeTransportMeta = PHARMACY_TRANSPORTS[activeCommunity.pharmacyRouting.transport];

  const handleSignPassQuick = () => {
    if (!activeRole.permissions.canAdministerMeds) {
      pushToast({
        title: 'Med administration restricted',
        detail: `${activeRole.name} has read-only eMAR access.`,
        tone: 'amber',
      });
      return;
    }
    const nextDue = resident.medications.find((m) => m.status === 'due-now');
    if (!nextDue) {
      pushToast({
        title: 'All due medications complete',
        detail: `${resident.id} has no remaining Due Now orders.`,
        tone: 'matcha',
      });
      return;
    }
    handleAdministerClick(nextDue);
  };

  const handleAdministerClick = (med: MedicationOrder) => {
    if (!activeRole.permissions.canAdministerMeds) {
      pushToast({
        title: 'Permission Required (meds.administer)',
        detail: `Current role (${activeRole.name}) cannot administer medications.`,
        tone: 'amber',
      });
      return;
    }
    if (med.holdRule?.type === 'sbp-min' && resident.vitals.systolic < med.holdRule.threshold) {
      setHoldModalMed(med);
      setHoldReason(
        `Systolic BP ${resident.vitals.systolic}/${resident.vitals.diastolic} mmHg violates ${med.holdRule.label}`
      );
      return;
    }
    if (med.isControlled) {
      setCosignMed(med);
      return;
    }
    administerMedication(resident.id, med.id);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F1') {
        e.preventDefault();
        handleSignPassQuick();
      } else if (e.key === 'F2') {
        e.preventDefault();
        setVitalsModalOpen(true);
      } else if (e.key === 'F3') {
        e.preventDefault();
        setPrnModalOpen(true);
      } else if (e.key === 'F4') {
        e.preventDefault();
        const dueMed =
          resident.medications.find((m) => m.status === 'due-now') ?? resident.medications[0];
        openTicketModal({
          defaultModule: 'pharmacy',
          linkedResidentId: resident.id,
          linkedRoom: resident.room,
          linkedMedName: dueMed?.name,
          prefillTitle: dueMed
            ? `Pharmacy review: ${dueMed.name} (${resident.id})`
            : `Pharmacy inquiry (${resident.id})`,
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const allSubTabs: Array<{ id: EhrSubTab; label: string; icon: React.ReactNode; visible: boolean }> =
    [
      {
        id: 'emar',
        label: t.ehr.tabEmar,
        icon: <Pill className="h-3.5 w-3.5" />,
        visible: featureFlags.ENABLE_EMAR && activeRole.permissions.ehrTabs.emar,
      },
      {
        id: 'care-plan',
        label: t.ehr.tabCarePlan,
        icon: <ClipboardList className="h-3.5 w-3.5" />,
        visible: activeRole.permissions.ehrTabs['care-plan'],
      },
      {
        id: 'assessments',
        label: t.ehr.tabAssessments,
        icon: <Stethoscope className="h-3.5 w-3.5" />,
        visible: activeRole.permissions.ehrTabs.assessments,
      },
      {
        id: 'vitals',
        label: t.ehr.tabVitals,
        icon: <HeartPulse className="h-3.5 w-3.5" />,
        visible: activeRole.permissions.ehrTabs.vitals,
      },
      {
        id: 'notes',
        label: t.ehr.tabNotes,
        icon: <FileText className="h-3.5 w-3.5" />,
        visible: activeRole.permissions.ehrTabs.notes,
      },
    ];
  const subTabs = allSubTabs.filter((tab) => tab.visible);

  const prnMed = resident.medications.find((m) => m.isPrn) ?? resident.medications[0];

  return (
    <div className="flex h-full flex-col">
      <div className="flex-1 overflow-y-auto pb-24">
        <div className="mx-auto max-w-6xl space-y-5 p-5 sm:p-6">
          {/* Resident Switcher Strip (Floor & Nursing Station Scoped) */}
          <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
            <div className="flex items-center gap-1.5 overflow-x-auto">
              {scopedResidents.map((r) => {
                const active = r.id === resident.id;
                const hasHold = r.chips.some((c) => c.kind === 'vitals-hold');
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setSelectedResidentId(r.id)}
                    style={
                      active
                        ? {
                            backgroundColor: 'var(--accent-primary)',
                            borderColor: 'var(--accent-primary)',
                            color: '#FFFFFF',
                          }
                        : undefined
                    }
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs transition cursor-pointer ${
                      active
                        ? 'font-semibold shadow-xs'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-primary)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <span className="font-mono text-[11px]">{r.id}</span>
                    <span className="opacity-50">·</span>
                    <span>{r.room}</span>
                    {hasHold && (
                      <span
                        style={{
                          backgroundColor: active ? '#FDE68A' : 'var(--accent-danger)',
                        }}
                        className="h-1.5 w-1.5 rounded-full"
                      />
                    )}
                  </button>
                );
              })}
            </div>
            <div className="flex items-center gap-1.5 text-[10.5px] font-mono">
              <span className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2 py-1 text-[var(--text-secondary)]">
                EHR › {activeEhrTab.toUpperCase()}
              </span>
              <span
                style={{
                  backgroundColor: 'var(--accent-primary-soft)',
                  color: 'var(--accent-primary)',
                }}
                className="rounded-md border border-[var(--border-subtle)] px-2 py-1 font-semibold"
                title={activeStateRulebook.controlledSubstanceRules.shiftCountPolicy}
              >
                {activeStateRulebook.stateCode} · {activeStateRulebook.ruleVersion}
              </span>
            </div>
          </div>

          {/* Resident Chart Header Card */}
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="font-serif text-2xl sm:text-3xl text-[var(--text-primary)] leading-none">
                    {resident.displayName}
                  </h1>
                  <span className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-xs text-[var(--text-secondary)]">
                    {resident.room} · {resident.floor} · {resident.nursingStation}
                  </span>
                  <span
                    style={{
                      backgroundColor: 'var(--accent-primary-soft)',
                      color: 'var(--accent-primary)',
                    }}
                    className="rounded-md border border-[var(--border-subtle)] px-2 py-0.5 text-xs font-semibold"
                  >
                    {resident.careLevel}
                    {resident.acuityOverride ? ` (Acuity Override: ${resident.acuityOverride})` : ''}
                  </span>
                </div>
                <p className="mt-1.5 text-xs text-[var(--text-secondary)]">
                  Age <span className="tabular-nums font-medium">{resident.age}</span> ·{' '}
                  {resident.primaryDiagnosis} · Attending: {resident.attendingProvider} ·{' '}
                  <span className="font-medium text-[var(--text-primary)]">
                    {resident.codeStatus}
                  </span>
                </p>

                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  {resident.chips.map((c, idx) => (
                    <StatusChipBadge key={`${c.kind}-${idx}`} chip={c} />
                  ))}
                  {resident.allergies.length > 0 && (
                    <span className="text-[11px] text-[var(--text-secondary)] ml-1">
                      {t.chips.allergy}:{' '}
                      <strong className="text-[var(--accent-danger)]">
                        {resident.allergies.join(', ')}
                      </strong>
                    </span>
                  )}
                </div>
              </div>

              {/* Latest Vitals Summary */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-4 py-2.5 tabular-nums">
                <div className="flex items-center justify-between gap-4 text-[10.5px] text-[var(--text-secondary)]">
                  <span>{t.ehr.latestVitals}</span>
                  <span>{formatClinicalTime(resident.vitals.recordedAt, locale, use24hClock)}</span>
                </div>
                <div className="mt-1 flex items-baseline gap-3">
                  <div>
                    <span
                      style={{
                        color:
                          resident.vitals.systolic < 100
                            ? 'var(--accent-danger)'
                            : 'var(--text-primary)',
                      }}
                      className="text-lg font-bold"
                    >
                      {resident.vitals.systolic}/{resident.vitals.diastolic}
                    </span>
                    <span className="ml-1 text-[10.5px] text-[var(--text-muted)]">
                      mmHg ({t.ehr.bpLabel})
                    </span>
                  </div>
                  <div className="text-xs text-[var(--text-primary)]">
                    HR <strong>{resident.vitals.heartRate}</strong>
                  </div>
                  <div className="text-xs text-[var(--text-primary)]">
                    SpO₂ <strong>{resident.vitals.spo2}%</strong>
                  </div>
                </div>
              </div>
            </div>

            {/* Unified Sub-Tabs */}
            <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
              <div className="flex flex-wrap gap-1">
                {subTabs.map((tab) => {
                  const isActive = activeEhrTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setActiveEhrTab(tab.id)}
                      style={
                        isActive
                          ? { backgroundColor: 'var(--accent-primary)', color: '#FFFFFF' }
                          : undefined
                      }
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                        isActive
                          ? 'shadow-xs'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {tab.icon}
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => setAiDrawerOpen(true)}
                style={{
                  backgroundColor: 'var(--accent-warm-soft)',
                  color: 'var(--accent-warm)',
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium hover:border-[var(--accent-warm)] cursor-pointer"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Lyric Context &amp; Staging
              </button>
            </div>
          </div>

          {/* SUB-TAB: eMAR */}
          {activeEhrTab === 'emar' && (
            <div className="space-y-3">
              {resident.medications.map((med) => {
                const isBpBlocked =
                  med.status === 'due-now' &&
                  med.holdRule?.type === 'sbp-min' &&
                  resident.vitals.systolic < med.holdRule.threshold;

                const localizedName = localizeMedName(med.name, locale);
                const stateDeviation = activeStateRulebook.controlledSubstanceRules.stateDeviations.find(
                  (d) => med.name.toLowerCase().includes(d.drugName.toLowerCase())
                );
                const effectiveControlled =
                  med.controlledOverride
                    ? med.controlledOverride.classification !== 'Non-Controlled'
                    : Boolean(med.isControlled || stateDeviation?.stateSchedule.includes('C-'));

                return (
                  <div
                    key={med.id}
                    style={
                      isBpBlocked
                        ? {
                            borderColor: 'color-mix(in srgb, var(--accent-danger) 55%, var(--border-subtle))',
                            backgroundColor: 'var(--bg-card)',
                          }
                        : undefined
                    }
                    className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 transition"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-[var(--text-secondary)] tabular-nums">
                            {formatClinicalTime(med.scheduledTime, locale, use24hClock)}
                          </span>
                          <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                            {localizedName}{' '}
                            <span className="font-normal text-[var(--text-secondary)]">
                              · {med.dosage}
                            </span>
                          </h3>
                          <span className="rounded bg-[var(--bg-subtle)] border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
                            {med.route}
                          </span>
                          {effectiveControlled && (
                            <span
                              style={{
                                backgroundColor: 'var(--accent-primary-soft)',
                                color: 'var(--accent-primary)',
                              }}
                              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums"
                            >
                              <Lock className="h-3 w-3" />
                              {med.controlledSchedule ?? 'C-V'} ({activeStateRulebook.stateCode}) ·{' '}
                              {med.controlledCount ?? 30} tabs
                            </span>
                          )}
                          {med.controlledOverride && (
                            <span
                              style={{
                                backgroundColor: 'var(--accent-warm-soft)',
                                color: 'var(--accent-warm)',
                              }}
                              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2 py-0.5 font-mono text-[10px] font-semibold"
                              title={med.controlledOverride.reason}
                            >
                              <Scale className="h-3 w-3" />
                              Override: {med.controlledOverride.classification} in{' '}
                              {med.controlledOverride.stateCode}
                            </span>
                          )}
                          {!med.controlledOverride && stateDeviation && (
                            <span
                              style={{
                                backgroundColor: 'var(--accent-warm-soft)',
                                color: 'var(--accent-warm)',
                              }}
                              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2 py-0.5 text-[10px] font-semibold"
                              title={stateDeviation.note}
                            >
                              {activeStateRulebook.stateCode} Rule: {stateDeviation.stateSchedule}
                            </span>
                          )}
                          {med.refillReceipt && (
                            <span
                              style={{
                                backgroundColor: 'var(--accent-success-soft)',
                                color: 'var(--accent-success)',
                              }}
                              className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] px-2 py-0.5 font-mono text-[10px] font-semibold"
                            >
                              <RefreshCw className="h-2.5 w-2.5" />
                              Refill {med.refillReceipt.id} · {med.refillReceipt.transportLabel}
                            </span>
                          )}
                          {med.isPrn && (
                            <span
                              style={{
                                backgroundColor: 'var(--accent-warm-soft)',
                                color: 'var(--accent-warm)',
                              }}
                              className="rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[10.5px] font-semibold"
                            >
                              {t.ehr.prnLabel}
                              {med.prnFollowUpDueMinutes
                                ? ` · ${med.prnFollowUpDueMinutes}m`
                                : ''}
                            </span>
                          )}
                        </div>

                        <div className="text-xs text-[var(--text-secondary)]">{med.frequency}</div>

                        {/* Secondary eMAR Governance & Pharmacy Refill Actions */}
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => requestMedicationRefill(resident.id, med.id)}
                            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-1 text-[10.5px] font-medium text-[var(--text-primary)] transition hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)] cursor-pointer"
                            title={`Dispatch refill via ${activeTransportMeta.label}`}
                          >
                            <RefreshCw className="h-3 w-3" />
                            Request Refill ({activeTransportMeta.label.split(' ')[0]})
                          </button>

                          {activeRole.isLicensedClinician && (
                            <button
                              type="button"
                              onClick={() => {
                                setOverrideMed(med);
                                setOverrideClass(
                                  med.isControlled ? 'Non-Controlled' : 'C-V'
                                );
                                setOverrideRationale('');
                                setOverrideWitnessPin('');
                                setOverrideExpiresAt('');
                                setOverrideError(null);
                              }}
                              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-1 text-[10.5px] font-medium text-[var(--accent-warm)] transition hover:border-[var(--accent-warm)] cursor-pointer"
                            >
                              <Scale className="h-3 w-3" />
                              Override Controlled Status
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => setHistoryOrder(med)}
                            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-1 text-[10.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)] cursor-pointer"
                            title="View surveyor-ready order change history (HL7, NCPDP & clinical edits)"
                          >
                            <History className="h-3 w-3" />
                            Order Change History
                          </button>
                        </div>

                        {med.holdRule && (
                          <div
                            style={{
                              backgroundColor: isBpBlocked
                                ? 'var(--accent-danger-soft)'
                                : 'var(--accent-success-soft)',
                              color: isBpBlocked
                                ? 'var(--accent-danger)'
                                : 'var(--accent-success)',
                            }}
                            className="mt-2 inline-flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-xs font-medium"
                          >
                            {isBpBlocked ? (
                              <PauseOctagon className="h-4 w-4 shrink-0" />
                            ) : (
                              <ShieldCheck className="h-4 w-4 shrink-0" />
                            )}
                            <span className="tabular-nums">
                              {med.holdRule.label} — Current {t.ehr.bpLabel}:{' '}
                              <strong>{resident.vitals.systolic} mmHg</strong>{' '}
                              {isBpBlocked ? '(HOLD GUARD TRIGGERED)' : '(Cleared)'}
                            </span>
                          </div>
                        )}

                        {med.lastActionNote && (
                          <p className="text-[11.5px] text-[var(--text-muted)] italic">
                            {med.lastActionNote}
                          </p>
                        )}
                      </div>

                      <div className="flex items-center gap-2 self-center">
                        {med.status === 'completed' ? (
                          <div className="flex flex-col items-end text-right">
                            <span
                              style={{
                                backgroundColor: 'var(--accent-success-soft)',
                                color: 'var(--accent-success)',
                              }}
                              className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] px-3 py-1 text-xs font-semibold tabular-nums"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              Given ·{' '}
                              {med.administeredAt
                                ? formatClinicalTime(med.administeredAt, locale, use24hClock)
                                : ''}
                            </span>
                            <span className="mt-1 text-[10.5px] text-[var(--text-muted)]">
                              {med.administeredBy}
                              {med.cosignedBy ? ` · Co-sign: ${med.cosignedBy}` : ''}
                            </span>
                          </div>
                        ) : med.status === 'held' ? (
                          <span
                            style={{
                              backgroundColor: 'var(--accent-danger-soft)',
                              color: 'var(--accent-danger)',
                            }}
                            className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] px-3 py-1 text-xs font-semibold tabular-nums"
                          >
                            <PauseOctagon className="h-3.5 w-3.5" />
                            Clinical Hold ·{' '}
                            {med.administeredAt
                              ? formatClinicalTime(med.administeredAt, locale, use24hClock)
                              : ''}
                          </span>
                        ) : (
                          <>
                            {isBpBlocked && (
                              <button
                                type="button"
                                onClick={() => setVitalsModalOpen(true)}
                                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] cursor-pointer"
                              >
                                {t.ehr.recheckBpBtn}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleAdministerClick(med)}
                              style={{
                                backgroundColor: isBpBlocked
                                  ? 'var(--accent-danger)'
                                  : med.isControlled
                                    ? 'var(--accent-primary)'
                                    : 'var(--accent-success)',
                              }}
                              className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold text-white transition hover:opacity-90 cursor-pointer"
                            >
                              {isBpBlocked ? (
                                <>
                                  <ShieldAlert className="h-3.5 w-3.5" />
                                  {t.ehr.holdReviewBtn}
                                </>
                              ) : med.isControlled ? (
                                <>
                                  <Lock className="h-3.5 w-3.5" />
                                  {t.ehr.cosignBtn}
                                </>
                              ) : (
                                <>
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  {t.ehr.administerBtn}
                                </>
                              )}
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* SUB-TAB: Care Plan */}
          {activeEhrTab === 'care-plan' && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {resident.carePlan.map((goal) => (
                <div
                  key={goal.id}
                  className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wider text-[var(--accent-primary)]">
                      {goal.domain}
                    </span>
                    <span
                      style={{
                        backgroundColor:
                          goal.status === 'On Track'
                            ? 'var(--accent-success-soft)'
                            : goal.status === 'Acuity Escalated'
                              ? 'var(--accent-primary-soft)'
                              : 'var(--accent-warm-soft)',
                        color:
                          goal.status === 'On Track'
                            ? 'var(--accent-success)'
                            : goal.status === 'Acuity Escalated'
                              ? 'var(--accent-primary)'
                              : 'var(--accent-warm)',
                      }}
                      className="rounded-full border border-[var(--border-subtle)] px-2.5 py-0.5 text-[11px] font-semibold"
                    >
                      {goal.status}
                    </span>
                  </div>
                  <p className="text-sm font-medium text-[var(--text-primary)]">{goal.goal}</p>
                  <ul className="space-y-1.5 text-xs text-[var(--text-secondary)] list-disc pl-4">
                    {goal.interventions.map((inv, idx) => (
                      <li key={idx}>{inv}</li>
                    ))}
                  </ul>
                  <div className="border-t border-[var(--border-subtle)] pt-2.5 text-[11px] text-[var(--text-muted)] tabular-nums">
                    Last reviewed {formatClinicalDate(goal.lastReviewed, locale)}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* SUB-TAB: Assessments */}
          {activeEhrTab === 'assessments' && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {resident.assessments.map((asm) => (
                <div
                  key={asm.id}
                  className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-2.5"
                >
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-[var(--text-primary)]">{asm.name}</h3>
                    <span
                      style={{
                        backgroundColor:
                          asm.riskTier === 'High'
                            ? 'var(--accent-danger-soft)'
                            : asm.riskTier === 'Moderate'
                              ? 'var(--accent-warm-soft)'
                              : 'var(--accent-success-soft)',
                        color:
                          asm.riskTier === 'High'
                            ? 'var(--accent-danger)'
                            : asm.riskTier === 'Moderate'
                              ? 'var(--accent-warm)'
                              : 'var(--accent-success)',
                      }}
                      className="rounded-md border border-[var(--border-subtle)] px-2 py-0.5 text-xs font-semibold tabular-nums"
                    >
                      {asm.score} · {asm.riskTier}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--text-secondary)]">{asm.summary}</p>
                  <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-2.5 text-[11px] text-[var(--text-muted)] tabular-nums">
                    <span>Assessor: {asm.assessor}</span>
                    <span>{formatClinicalDate(asm.completedAt, locale)}</span>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* SUB-TAB: Vitals */}
          {activeEhrTab === 'vitals' && (
            <div className="space-y-4">
              {resident.vitals.wearableFlag && (
                <div
                  style={{ backgroundColor: 'var(--accent-danger-soft)' }}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] p-4"
                >
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--accent-danger)]">
                      <Watch className="h-5 w-5" />
                    </div>
                    <div>
                      <div className="text-xs font-semibold text-[var(--accent-danger)]">
                        {resident.vitals.wearableFlag.source} · Staged Telemetry Alert
                      </div>
                      <div className="text-xs text-[var(--text-primary)] mt-0.5">
                        {resident.vitals.wearableFlag.alert} (Peak{' '}
                        <span className="tabular-nums font-semibold">
                          {resident.vitals.wearableFlag.bpmPeak} bpm
                        </span>{' '}
                        at{' '}
                        {formatClinicalTime(
                          resident.vitals.wearableFlag.timestamp,
                          locale,
                          use24hClock
                        )}
                        )
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAiDrawerOpen(true)}
                    style={{ backgroundColor: 'var(--accent-danger)' }}
                    className="rounded-lg px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
                  >
                    Inspect in Lyric Staging
                  </button>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6 tabular-nums">
                {[
                  {
                    label: t.ehr.bpLabel,
                    val: `${resident.vitals.systolic}/${resident.vitals.diastolic}`,
                    unit: 'mmHg',
                    alert: resident.vitals.systolic < 100,
                  },
                  {
                    label: 'Heart Rate',
                    val: String(resident.vitals.heartRate),
                    unit: 'bpm',
                    alert: resident.vitals.heartRate > 100,
                  },
                  {
                    label: 'SpO₂',
                    val: `${resident.vitals.spo2}%`,
                    unit: 'Room Air',
                    alert: resident.vitals.spo2 < 93,
                  },
                  { label: 'Temperature', val: `${resident.vitals.tempF}°F`, unit: 'Oral', alert: false },
                  {
                    label: 'Resp. Rate',
                    val: String(resident.vitals.respiratoryRate),
                    unit: 'br/min',
                    alert: false,
                  },
                  { label: 'Weight', val: String(resident.vitals.weightLbs), unit: 'lbs', alert: false },
                ].map((tile) => (
                  <div
                    key={tile.label}
                    style={
                      tile.alert ? { backgroundColor: 'var(--accent-danger-soft)' } : undefined
                    }
                    className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4"
                  >
                    <div className="text-[11px] text-[var(--text-secondary)]">{tile.label}</div>
                    <div
                      style={{
                        color: tile.alert ? 'var(--accent-danger)' : 'var(--text-primary)',
                      }}
                      className="mt-1 text-xl font-bold"
                    >
                      {tile.val}
                    </div>
                    <div className="text-[10.5px] text-[var(--text-muted)]">{tile.unit}</div>
                  </div>
                ))}
              </div>

              <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3 text-xs">
                <span className="text-[var(--text-secondary)]">
                  Last captured at{' '}
                  <strong className="text-[var(--text-primary)] tabular-nums">
                    {formatClinicalTime(resident.vitals.recordedAt, locale, use24hClock)}
                  </strong>{' '}
                  by {resident.vitals.recordedBy}
                </span>
                <button
                  type="button"
                  onClick={() => setVitalsModalOpen(true)}
                  style={{ backgroundColor: 'var(--accent-primary)' }}
                  className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t.ehr.f2RecordVitals} [F2]
                </button>
              </div>
            </div>
          )}

          {/* SUB-TAB: Block Notes */}
          {activeEhrTab === 'notes' && (
            <div className="space-y-4">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!noteTitle.trim() || !noteBody.trim()) return;
                  addClinicalNote(resident.id, {
                    type: noteType,
                    title: noteTitle.trim(),
                    content: noteBody.trim(),
                  });
                  setNoteTitle('');
                  setNoteBody('');
                }}
                className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    {(['soap', 'handoff', 'incident', 'physician'] as const).map((nt) => (
                      <button
                        key={nt}
                        type="button"
                        onClick={() => setNoteType(nt)}
                        style={
                          noteType === nt
                            ? { backgroundColor: 'var(--accent-primary)', color: '#FFFFFF' }
                            : undefined
                        }
                        className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide transition cursor-pointer ${
                          noteType === nt
                            ? ''
                            : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                        }`}
                      >
                        {nt}
                      </button>
                    ))}
                  </div>
                  <span className="font-mono text-[10px] text-[var(--text-muted)]">
                    Append-only SHA-256 chain block
                  </span>
                </div>
                <input
                  type="text"
                  value={noteTitle}
                  onChange={(e) => setNoteTitle(e.target.value)}
                  placeholder="Block note heading (e.g., Seated BP re-check & hydration response)..."
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                />
                <textarea
                  rows={2}
                  value={noteBody}
                  onChange={(e) => setNoteBody(e.target.value)}
                  placeholder="Write structured clinical narrative (zero real PHI)..."
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                />
                <div className="flex justify-end">
                  <button
                    type="submit"
                    style={{ backgroundColor: 'var(--accent-primary)' }}
                    className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
                  >
                    <FileText className="h-3.5 w-3.5" />
                    Sign &amp; Append Note Block
                  </button>
                </div>
              </form>

              <div className="space-y-3">
                {resident.notes.map((n) => {
                  const [datePart, timePart] = n.timestamp.split(' ');
                  return (
                    <article
                      key={n.id}
                      className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span
                            style={{
                              backgroundColor: 'var(--accent-primary-soft)',
                              color: 'var(--accent-primary)',
                            }}
                            className="rounded border border-[var(--border-subtle)] px-2 py-0.5 font-mono text-[10px] font-semibold uppercase"
                          >
                            {n.type}
                          </span>
                          <h4 className="text-xs font-semibold text-[var(--text-primary)]">
                            {n.title}
                          </h4>
                        </div>
                        <span className="font-mono text-[10.5px] text-[var(--text-muted)] tabular-nums">
                          {datePart ? formatClinicalDate(datePart, locale) : ''}{' '}
                          {timePart ? formatClinicalTime(timePart, locale, use24hClock) : ''}
                        </span>
                      </div>
                      <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                        {n.content}
                      </p>
                      <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-2 text-[10.5px] text-[var(--text-muted)]">
                        <span>
                          Signed by <strong className="text-[var(--text-primary)]">{n.author}</strong>{' '}
                          ({n.authorRole})
                        </span>
                        <span className="font-mono">{n.signedHash}</span>
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Fixed Role-Adaptive Bottom Action Bar (F1-F4) */}
      <div className="sticky bottom-0 z-10 border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)]/95 px-5 py-2.5 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
            <Activity className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
            <span className="font-semibold text-[var(--text-primary)]">{resident.id}</span>
            <span>·</span>
            <span>Role HUD: {activeRole.name}</span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeRole.permissions.canAdministerMeds ? (
              <button
                type="button"
                onClick={handleSignPassQuick}
                style={{ backgroundColor: 'var(--accent-primary)' }}
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:opacity-90 cursor-pointer"
              >
                <span className="rounded bg-white/20 px-1 py-0.2 font-mono text-[10px]">F1</span>
                {t.ehr.f1SignPass}
              </button>
            ) : (
              <span className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)]">
                Read-Only eMAR ({activeRole.shortCode})
              </span>
            )}

            <button
              type="button"
              onClick={() => setVitalsModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent-primary)] cursor-pointer"
            >
              <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] px-1 py-0.2 font-mono text-[10px] text-[var(--text-muted)]">
                F2
              </span>
              {t.ehr.f2RecordVitals}
            </button>

            <button
              type="button"
              onClick={() => setPrnModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent-primary)] cursor-pointer"
            >
              <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] px-1 py-0.2 font-mono text-[10px] text-[var(--text-muted)]">
                F3
              </span>
              <Clock className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
              {t.ehr.f3PrnFollowUp}
            </button>

            <button
              type="button"
              onClick={() => {
                const dueMed =
                  resident.medications.find((m) => m.status === 'due-now') ??
                  resident.medications[0];
                if (featureFlags.ENABLE_PHARMACY) {
                  openTicketModal({
                    defaultModule: 'pharmacy',
                    linkedResidentId: resident.id,
                    linkedRoom: resident.room,
                    linkedMedName: dueMed?.name,
                    prefillTitle: dueMed
                      ? `Pharmacy clarification: ${dueMed.name} (${resident.id})`
                      : `Pharmacy request (${resident.id})`,
                  });
                } else if (dueMed) {
                  requestMedicationRefill(resident.id, dueMed.id);
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent-warm)] cursor-pointer"
            >
              <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] px-1 py-0.2 font-mono text-[10px] text-[var(--text-muted)]">
                F4
              </span>
              <Flag className="h-3.5 w-3.5 text-[var(--accent-warm)]" />
              {featureFlags.ENABLE_PHARMACY ? t.ehr.f4FlagPharmacy : 'Send Refill'}
            </button>
          </div>
        </div>
      </div>

      {/* Modal: Live Systolic BP Hold Guard */}
      {holdModalMed && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
          onClick={() => setHoldModalMed(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-[var(--accent-danger)]/50 bg-[var(--bg-card)] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5 text-[var(--accent-danger)]">
                <AlertTriangle className="h-5 w-5 shrink-0" />
                <h3 className="text-sm font-semibold">Clinical Systolic BP Hold Guard</h3>
              </div>
              <button
                type="button"
                onClick={() => setHoldModalMed(null)}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-2.5 text-xs text-[var(--text-secondary)] leading-relaxed">
              <strong className="text-[var(--text-primary)]">{holdModalMed.name}</strong> (
              {holdModalMed.dosage}) carries parameter <strong>{holdModalMed.holdRule?.label}</strong>.
              Resident <span className="font-mono">{resident.id}</span> latest BP is{' '}
              <strong className="text-[var(--accent-danger)] tabular-nums">
                {resident.vitals.systolic}/{resident.vitals.diastolic} mmHg
              </strong>
              .
            </p>

            <div className="mt-3">
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Hold Documentation Reason
              </label>
              <textarea
                rows={2}
                value={holdReason}
                onChange={(e) => setHoldReason(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-danger)] focus:outline-none"
              />
            </div>

            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setHoldModalMed(null);
                  setVitalsModalOpen(true);
                }}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] cursor-pointer"
              >
                {t.ehr.recheckBpBtn} [F2]
              </button>
              <button
                type="button"
                onClick={() => {
                  holdMedication(resident.id, holdModalMed.id, holdReason);
                  setHoldModalMed(null);
                }}
                style={{ backgroundColor: 'var(--accent-danger)' }}
                className="rounded-lg px-4 py-2 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
              >
                Confirm Clinical Hold
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Controlled Substance Witness Co-Sign */}
      {cosignMed && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
          onClick={() => setCosignMed(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-[var(--accent-primary)]">
                <Lock className="h-4 w-4" />
                <h3 className="text-sm font-semibold">{t.ehr.controlledLabel} Co-Sign</h3>
              </div>
              <button
                type="button"
                onClick={() => setCosignMed(null)}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div
              style={{ backgroundColor: 'var(--accent-primary-soft)' }}
              className="mt-3 rounded-xl border border-[var(--border-subtle)] p-3 text-xs space-y-1 tabular-nums"
            >
              <div className="font-semibold text-[var(--text-primary)]">
                {cosignMed.name} · {cosignMed.dosage}
              </div>
              <div className="text-[var(--text-secondary)]">
                Current blister count: <strong>{cosignMed.controlledCount}</strong> → After pull:{' '}
                <strong>{Math.max(0, (cosignMed.controlledCount ?? 1) - 1)}</strong>
              </div>
              <div className="font-mono text-[10.5px] text-[var(--accent-primary)]">
                SOX Segregation of Duties enforced: actor_id != approver_id
              </div>
            </div>

            <div className="mt-3">
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Licensed Witness Co-Signer
              </label>
              <select
                value={witnessId}
                onChange={(e) => setWitnessId(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
              >
                {eligibleWitnesses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.id})
                  </option>
                ))}
              </select>
            </div>

            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCosignMed(null)}
                className="rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-xs text-[var(--text-secondary)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const witness = eligibleWitnesses.find((w) => w.id === witnessId);
                  administerMedication(resident.id, cosignMed.id, {
                    witnessStaffName: witness?.name ?? 'Marcus Okafor, LPN',
                  });
                  setCosignMed(null);
                }}
                style={{ backgroundColor: 'var(--accent-primary)' }}
                className="rounded-lg px-4 py-2 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
              >
                Verify Count &amp; Co-Sign
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Record Vitals [F2] */}
      {vitalsModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
          onClick={() => setVitalsModalOpen(false)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              recordVitals(resident.id, {
                systolic: Number(bpSys) || resident.vitals.systolic,
                diastolic: Number(bpDia) || resident.vitals.diastolic,
                heartRate: Number(hrVal) || resident.vitals.heartRate,
                spo2: Number(spo2Val) || resident.vitals.spo2,
              });
              setVitalsModalOpen(false);
            }}
            className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  {t.ehr.f2RecordVitals} · {resident.id}
                </h3>
                <p className="text-[11px] text-[var(--text-secondary)]">
                  Tip: Setting SBP ≥ 100 clears active Metoprolol hold guard live.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setVitalsModalOpen(false)}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 tabular-nums">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  Systolic {t.ehr.bpLabel} (mmHg)
                </label>
                <input
                  type="number"
                  value={bpSys}
                  onChange={(e) => setBpSys(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-sm font-mono text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  Diastolic {t.ehr.bpLabel} (mmHg)
                </label>
                <input
                  type="number"
                  value={bpDia}
                  onChange={(e) => setBpDia(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-sm font-mono text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  Heart Rate (bpm)
                </label>
                <input
                  type="number"
                  value={hrVal}
                  onChange={(e) => setHrVal(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-sm font-mono text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  SpO₂ (%)
                </label>
                <input
                  type="number"
                  value={spo2Val}
                  onChange={(e) => setSpo2Val(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-sm font-mono text-[var(--text-primary)]"
                />
              </div>
            </div>

            <div className="flex justify-between items-center pt-1">
              <button
                type="button"
                onClick={() => {
                  setBpSys('114');
                  setBpDia('68');
                }}
                className="text-[11px] font-medium text-[var(--accent-primary)] hover:underline cursor-pointer"
              >
                Quick fill 114/68 (Post-hydration)
              </button>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setVitalsModalOpen(false)}
                  className="rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-xs text-[var(--text-secondary)] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  style={{ backgroundColor: 'var(--accent-primary)' }}
                  className="rounded-lg px-4 py-2 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
                >
                  Save Vitals
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Dual-Witness Controlled-Schedule Override (POST /api/v1/emar/controlled-override) */}
      {overrideMed && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
          onClick={() => setOverrideMed(null)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={async (e) => {
              e.preventDefault();
              setOverrideError(null);

              const fullReason = overrideRationale.trim()
                ? `${overrideReasonCode} — ${overrideRationale.trim()}`
                : overrideReasonCode;

              if (!fullReason.trim()) {
                setOverrideError({
                  status: 422,
                  detail: 'Mandatory clinical_reason is required for controlled schedule overrides.',
                });
                return;
              }
              if (!overrideWitnessId || overrideWitnessId === activeStaff.id) {
                setOverrideError({
                  status: 403,
                  detail:
                    'Clinician cannot witness their own controlled schedule override (Segregation of Duties).',
                });
                return;
              }
              if (!overrideWitnessPin.trim()) {
                setOverrideError({
                  status: 401,
                  detail: 'Witness shift PIN (witness_pin) is required for cryptographic verification.',
                });
                return;
              }

              setOverrideSubmitting(true);
              try {
                await submitControlledOverride(resident.id, overrideMed.id, {
                  override_schedule: overrideClass,
                  clinical_reason: fullReason,
                  witness_id: overrideWitnessId,
                  witness_pin: overrideWitnessPin.trim(),
                  expires_at: overrideExpiresAt
                    ? new Date(overrideExpiresAt).toISOString()
                    : null,
                });
                setOverrideMed(null);
              } catch (err) {
                if (err instanceof SymphonyApiError) {
                  setOverrideError({ status: err.status, detail: err.detail });
                } else {
                  setOverrideError({
                    status: 500,
                    detail: err instanceof Error ? err.message : 'Controlled override failed.',
                  });
                }
              } finally {
                setOverrideSubmitting(false);
              }
            }}
            className="w-full max-w-lg rounded-2xl border border-[var(--accent-warm)]/50 bg-[var(--bg-card)] p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2 text-[var(--accent-warm)]">
                  <Scale className="h-4 w-4" />
                  <h3 className="text-sm font-semibold">
                    Dual-Witness Controlled-Schedule Override ({activeStateRulebook.stateCode})
                  </h3>
                </div>
                <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                  <strong>{overrideMed.name}</strong> · RxCUI{' '}
                  <code className="font-mono text-[var(--accent-primary)]">
                    {overrideMed.rxcui ?? overrideMed.id}
                  </code>{' '}
                  · Current:{' '}
                  <code className="font-mono">
                    {overrideMed.controlledSchedule ?? 'Legend'}
                  </code>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOverrideMed(null)}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Structured Inline Alert for 401 / 403 / 404 / 409 API Responses */}
            {overrideError && (
              <div
                style={{
                  backgroundColor: 'var(--accent-danger-soft)',
                  color: 'var(--accent-danger)',
                  borderColor: 'color-mix(in srgb, var(--accent-danger) 45%, transparent)',
                }}
                role="alert"
                className="rounded-xl border px-3.5 py-2.5 text-xs flex items-start gap-2.5"
              >
                <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
                <div>
                  <div className="font-mono text-[10.5px] font-bold uppercase">
                    HTTP {overrideError.status} ·{' '}
                    {overrideError.status === 401
                      ? 'Invalid Witness Shift PIN'
                      : overrideError.status === 403
                        ? 'SOX Segregation of Duties / RBAC Denied'
                        : overrideError.status === 404
                          ? 'Formulary Mismatch'
                          : overrideError.status === 409
                            ? 'Duplicate Active Override'
                            : 'Validation Error'}
                  </div>
                  <div className="mt-0.5 leading-snug">{overrideError.detail}</div>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  override_schedule ({activeStateRulebook.stateName})
                </label>
                <select
                  required
                  value={overrideClass}
                  onChange={(e) =>
                    setOverrideClass(e.target.value as ControlledSchedule | 'Non-Controlled')
                  }
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)]"
                >
                  <option value="C-II">Controlled — Schedule II (C-II)</option>
                  <option value="C-III">Controlled — Schedule III (C-III)</option>
                  <option value="C-IV">Controlled — Schedule IV (C-IV)</option>
                  <option value="C-V">Controlled — Schedule V (C-V)</option>
                  <option value="Non-Controlled">
                    Non-Controlled in {activeStateRulebook.stateName}
                  </option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  Same-Facility Clinical Witness (SoD)
                </label>
                <select
                  required
                  value={overrideWitnessId}
                  onChange={(e) => {
                    setOverrideWitnessId(e.target.value);
                    setOverrideError(null);
                  }}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                >
                  {eligibleWitnesses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name} ({w.id})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label
                    htmlFor="override-witness-pin"
                    className="block text-xs font-medium text-[var(--text-secondary)]"
                  >
                    Witness Shift PIN (witness_pin)
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      const w = eligibleWitnesses.find((s) => s.id === overrideWitnessId);
                      setOverrideWitnessPin(w?.pinCode ?? '123456');
                      setOverrideError(null);
                    }}
                    className="font-mono text-[10px] text-[var(--accent-warm)] hover:underline cursor-pointer"
                  >
                    Fill demo PIN
                  </button>
                </div>
                <input
                  id="override-witness-pin"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  required
                  maxLength={8}
                  value={overrideWitnessPin}
                  onChange={(e) => {
                    setOverrideWitnessPin(e.target.value);
                    setOverrideError(null);
                  }}
                  placeholder="••••••"
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs tracking-[0.25em] text-[var(--text-primary)] focus:border-[var(--accent-warm)] focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="override-expires-at"
                  className="block text-xs font-medium text-[var(--text-secondary)] mb-1"
                >
                  expires_at (Optional)
                </label>
                <input
                  id="override-expires-at"
                  type="datetime-local"
                  value={overrideExpiresAt}
                  onChange={(e) => setOverrideExpiresAt(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Mandatory clinical_reason
              </label>
              <select
                value={overrideReasonCode}
                onChange={(e) => setOverrideReasonCode(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
              >
                <option value="State Board of Pharmacy emergency schedule update ahead of rulebook sync">
                  State Board of Pharmacy emergency schedule update ahead of rulebook sync
                </option>
                <option value="State PDMP / Gabapentin LTC narcotic shift-count mandate">
                  State PDMP / Gabapentin LTC narcotic shift-count mandate
                </option>
                <option value="Facility Medical Director diversion-prevention elevation">
                  Facility Medical Director diversion-prevention elevation
                </option>
                <option value="Confirmed non-controlled status per State Pharmacy Consultant">
                  Confirmed non-controlled status per State Pharmacy Consultant
                </option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Clinical Rationale Details (Optional)
              </label>
              <textarea
                rows={2}
                value={overrideRationale}
                onChange={(e) => setOverrideRationale(e.target.value)}
                placeholder="Reference state circular, pharmacy consultant directive, or clinical justification..."
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
              />
            </div>

            <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-3">
              <span className="font-mono text-[10px] text-[var(--text-muted)]">
                POST /api/v1/emar/controlled-override · SoD Active
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setOverrideMed(null)}
                  className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-secondary)] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={overrideSubmitting}
                  style={{ backgroundColor: 'var(--accent-warm)' }}
                  className="rounded-lg px-4 py-1.5 text-xs font-semibold text-slate-950 hover:opacity-90 disabled:opacity-60 cursor-pointer"
                >
                  {overrideSubmitting ? 'Verifying Witness PIN...' : 'Verify PIN & Sign Override'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Modal: PRN Follow-Up [F3] */}
      {prnModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
          onClick={() => setPrnModalOpen(false)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              if (prnMed) {
                completePrnFollowUp(resident.id, prnMed.id, prnOutcome);
              }
              setPrnModalOpen(false);
            }}
            className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 shadow-2xl space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                {t.ehr.f3PrnFollowUp} · {resident.id}
              </h3>
              <button
                type="button"
                onClick={() => setPrnModalOpen(false)}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-[var(--text-secondary)]">
              Document response for{' '}
              <strong className="text-[var(--text-primary)]">
                {prnMed ? localizeMedName(prnMed.name, locale) : ''}
              </strong>{' '}
              and clear active PRN timer.
            </p>
            <textarea
              rows={3}
              value={prnOutcome}
              onChange={(e) => setPrnOutcome(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPrnModalOpen(false)}
                className="rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-xs text-[var(--text-secondary)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                style={{ backgroundColor: 'var(--accent-success)' }}
                className="rounded-lg px-4 py-2 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
              >
                Sign PRN Follow-Up
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Surveyor-Ready Unified Order Change History Drawer */}
      <OrderHistoryDrawer
        order={historyOrder}
        residentId={resident.id}
        onClose={() => setHistoryOrder(null)}
      />
    </div>
  );
};
