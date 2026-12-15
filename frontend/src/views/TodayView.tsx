import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Clock,
  CreditCard,
  FileHeart,
  Sparkles,
  Watch,
} from 'lucide-react';
import { StatusChipBadge } from '../components/StatusChipBadge';
import { useSymphony } from '../context/SymphonyContext';
import { CARE_LEVEL_PRESETS } from '../data/residents';
import { ResidentialOperationsHome } from '../features/census/ResidentialOperationsHome';
import { formatClinicalTime, localizeMedName } from '../i18n';
import type { Resident, TriageItem } from '../types';

export const TodayView: React.FC = () => {
  const {
    activeStaff,
    activeRole,
    careLevel,
    scopedResidents,
    triageItems,
    openResidentChart,
    openStagingItem,
    setActiveWorkspace,
    featureFlags,
    activeCommunity,
    activeFloorStationId,
    activeStateRulebook,
    isActivePropertyClinical,
    locale,
    use24hClock,
    t,
  } = useSymphony();

  // Strict Global Mode Adaptation: render calm Residential Operations Overview when clinical_enabled === false
  if (!isActivePropertyClinical) {
    return <ResidentialOperationsHome />;
  }

  const [wingFilter, setWingFilter] = useState<'all' | 'preset'>('all');
  const preset = CARE_LEVEL_PRESETS[careLevel];

  const activeTriage = useMemo(
    () =>
      triageItems.filter((item) => {
        if (item.resolved) return false;
        if (item.category === 'billing-acuity' && !featureFlags.ENABLE_BILLING) return false;
        if (
          (item.category === 'vitals-hold' || item.category === 'kno2-ccd' || item.category === 'wearable') &&
          !featureFlags.ENABLE_EHR
        )
          return false;
        return true;
      }),
    [triageItems, featureFlags.ENABLE_BILLING, featureFlags.ENABLE_EHR]
  );

  const visibleResidents = useMemo(() => {
    if (wingFilter === 'preset') {
      return scopedResidents.filter(
        (r) => r.careLevel === careLevel || r.acuityOverride === careLevel
      );
    }
    return scopedResidents;
  }, [scopedResidents, wingFilter, careLevel]);

  const activeStationObj = activeCommunity.floorStations.find(
    (fs) => fs.id === activeFloorStationId
  );

  const groupedMedPass = useMemo(() => {
    const dueNow: Resident[] = [];
    const upcoming: Resident[] = [];
    const completed: Resident[] = [];

    visibleResidents.forEach((r) => {
      const hasDue = r.medications.some((m) => m.status === 'due-now');
      const hasUpcoming = r.medications.some((m) => m.status === 'upcoming');
      if (hasDue) dueNow.push(r);
      else if (hasUpcoming) upcoming.push(r);
      else completed.push(r);
    });

    return { dueNow, upcoming, completed };
  }, [visibleResidents]);

  const handleTriageClick = (item: TriageItem) => {
    if (item.linkedStagingId) {
      openResidentChart(item.residentId, item.category === 'wearable' ? 'vitals' : 'emar');
      openStagingItem(item.linkedStagingId);
      return;
    }
    if (
      item.linkedWorkspace === 'billing' &&
      activeRole.permissions.workspaces.billing &&
      featureFlags.ENABLE_BILLING
    ) {
      setActiveWorkspace('billing');
      return;
    }
    openResidentChart(item.residentId, 'emar');
  };

  const triageIcon = (cat: TriageItem['category']) => {
    switch (cat) {
      case 'ai-staging':
        return <Sparkles className="h-4 w-4 text-[var(--accent-warm)]" />;
      case 'vitals-hold':
        return <AlertCircle className="h-4 w-4 text-[var(--accent-danger)]" />;
      case 'kno2-ccd':
        return <FileHeart className="h-4 w-4 text-[var(--accent-primary)]" />;
      case 'wearable':
        return <Watch className="h-4 w-4 text-[var(--accent-danger)]" />;
      case 'billing-acuity':
        return <CreditCard className="h-4 w-4 text-[var(--accent-primary)]" />;
    }
  };

  const renderResidentCard = (r: Resident) => {
    const dueMeds = r.medications.filter((m) => m.status === 'due-now');
    const upcomingMeds = r.medications.filter((m) => m.status === 'upcoming');
    const doneMeds = r.medications.filter((m) => m.status === 'completed' || m.status === 'held');
    const sbpLow = r.medications.some(
      (m) =>
        m.status === 'due-now' &&
        m.holdRule?.type === 'sbp-min' &&
        r.vitals.systolic < m.holdRule.threshold
    );

    const cardPadding =
      preset.density === 'high-acuity'
        ? 'p-3.5'
        : preset.density === 'relaxed'
          ? 'p-5'
          : 'p-4';

    return (
      <div
        key={r.id}
        onClick={() => openResidentChart(r.id, 'emar')}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openResidentChart(r.id, 'emar');
          }
        }}
        style={
          sbpLow
            ? { borderColor: 'color-mix(in srgb, var(--accent-danger) 55%, var(--border-subtle))' }
            : undefined
        }
        className={`group rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] text-left transition-all hover:border-[var(--accent-primary)] cursor-pointer ${cardPadding}`}
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs font-semibold text-[var(--accent-primary)]">
                {r.id}
              </span>
              <span className="rounded bg-[var(--bg-subtle)] border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
                {r.room}
              </span>
              <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-primary)]">
                {r.careLevel}
                {r.acuityOverride ? ` → ${r.acuityOverride}` : ''}
              </span>
            </div>
            <h4 className="mt-1 text-sm font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent-primary)] transition-colors">
              {r.displayName.replace(`Resident ${r.id} `, '')}
            </h4>
            <p className="text-[11.5px] text-[var(--text-secondary)]">{r.primaryDiagnosis}</p>
          </div>

          <div
            style={
              sbpLow
                ? {
                    backgroundColor: 'var(--accent-danger-soft)',
                    color: 'var(--accent-danger)',
                  }
                : undefined
            }
            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-right tabular-nums text-[var(--text-primary)]"
          >
            <div className="text-xs font-semibold">
              {r.vitals.systolic}/{r.vitals.diastolic}
            </div>
            <div className="text-[10px] opacity-75">
              HR {r.vitals.heartRate} · {r.vitals.spo2}%
            </div>
          </div>
        </div>

        {r.chips.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {r.chips.map((chip, idx) => (
              <StatusChipBadge key={`${chip.kind}-${idx}`} chip={chip} compact />
            ))}
          </div>
        )}

        {preset.level === 'SNF' && (
          <div className="mt-2.5 flex items-center justify-between rounded-lg bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)] tabular-nums border border-[var(--border-subtle)]">
            <span>
              Q4H Temp {r.vitals.tempF}°F · RR {r.vitals.respiratoryRate}
            </span>
            <span>Code: {r.codeStatus}</span>
          </div>
        )}

        <div className="mt-3 flex items-center justify-between border-t border-[var(--border-subtle)] pt-2.5 text-xs">
          <div className="flex items-center gap-2 text-[var(--text-secondary)] tabular-nums">
            {dueMeds.length > 0 ? (
              <span className="font-medium text-[var(--text-primary)]">
                {localizeMedName(dueMeds[0].name, locale)} {dueMeds[0].dosage}
                {dueMeds.length > 1 ? ` +${dueMeds.length - 1}` : ''}
              </span>
            ) : upcomingMeds.length > 0 ? (
              <span>
                Next: {localizeMedName(upcomingMeds[0].name, locale)} (
                {formatClinicalTime(upcomingMeds[0].scheduledTime, locale, use24hClock)})
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-[var(--accent-success)] font-medium">
                <CheckCircle2 className="h-3.5 w-3.5" />
                {doneMeds.length} pass items completed
              </span>
            )}
          </div>
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent-primary)] opacity-85 group-hover:opacity-100">
            {t.today.chartBtn}
            <ArrowRight className="h-3 w-3" />
          </span>
        </div>
      </div>
    );
  };

  return (
    <div className="mx-auto max-w-7xl space-y-6 p-5 sm:p-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="inline-flex flex-wrap items-center gap-2 text-[11px] font-semibold uppercase tracking-widest text-[var(--text-secondary)]">
            <span
              style={{ backgroundColor: 'var(--accent-success)' }}
              className="h-1.5 w-1.5 rounded-full"
            />
            {t.today.hubEyebrow} · {activeCommunity.name} ({activeCommunity.stateCode}) ·{' '}
            {activeStationObj
              ? activeStationObj.floor
              : activeStaff.floorStationIds.length > 0
                ? activeStaff.wingAssignment
                : 'All Floors'}
            <span className="rounded bg-[var(--bg-subtle)] border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--accent-primary)]">
              {activeStateRulebook.ruleVersion}
            </span>
          </div>
          <h1 className="mt-1 font-serif text-3xl text-[var(--text-primary)] tracking-tight">
            {t.today.greeting}, {activeStaff.name.split(',')[0]}.
          </h1>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            Active preset:{' '}
            <span className="font-medium text-[var(--text-primary)]">{preset.wingName}</span> —{' '}
            {preset.clinicalFocusNote}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 tabular-nums">
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3.5 py-2">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              {t.today.needsYourEyes}
            </div>
            <div className="mt-0.5 text-lg font-semibold text-[var(--accent-warm)]">
              {activeTriage.length}
            </div>
          </div>
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3.5 py-2">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              {t.today.dueNow}
            </div>
            <div className="mt-0.5 text-lg font-semibold text-[var(--accent-primary)]">
              {groupedMedPass.dueNow.length}
            </div>
          </div>
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3.5 py-2">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Active Role
            </div>
            <div className="mt-0.5 text-sm font-semibold text-[var(--text-primary)]">
              {activeRole.shortCode}
            </div>
          </div>
        </div>
      </div>

      {/* Section 1: Needs Your Eyes */}
      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5">
        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              {t.today.needsYourEyes}
            </h2>
            <span
              style={{
                backgroundColor: 'var(--accent-warm-soft)',
                color: 'var(--accent-warm)',
              }}
              className="rounded-full border border-[var(--border-subtle)] px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums"
            >
              {activeTriage.length} {t.today.activeLabel}
            </span>
          </div>
          <span className="text-[11px] text-[var(--text-secondary)]">
            AI staging, vitals holds, Kno2 CCD transitions, HealthKit telemetry &amp; billing acuity
          </span>
        </div>

        {activeTriage.length === 0 ? (
          <div
            style={{
              backgroundColor: 'var(--accent-success-soft)',
              color: 'var(--accent-success)',
            }}
            className="flex items-center gap-3 rounded-xl border border-[var(--border-subtle)] p-4 text-xs"
          >
            <CheckCircle2 className="h-5 w-5 shrink-0" />
            <div>
              <div className="font-semibold">Shift queue clear — harmonious state achieved.</div>
              <div className="opacity-85">
                All staged AI orders, vitals holds, and transition alerts have been triaged.
              </div>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
            {activeTriage.map((item) => {
              const bgStyle =
                item.severity === 'critical'
                  ? { backgroundColor: 'var(--accent-danger-soft)' }
                  : item.severity === 'review'
                    ? { backgroundColor: 'var(--accent-warm-soft)' }
                    : { backgroundColor: 'var(--bg-subtle)' };

              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleTriageClick(item)}
                  style={bgStyle}
                  className="flex items-start justify-between gap-3 rounded-xl border border-[var(--border-subtle)] p-3.5 text-left transition hover:border-[var(--accent-primary)] cursor-pointer"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)]">
                      {triageIcon(item.category)}
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[var(--text-primary)]">
                        {item.title}
                      </div>
                      <p className="mt-0.5 text-[11.5px] text-[var(--text-secondary)] leading-snug">
                        {item.subtitle}
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-[10.5px] text-[var(--text-muted)]">
                        <span className="rounded bg-[var(--bg-card)] px-1.5 py-0.5 font-mono border border-[var(--border-subtle)] text-[var(--text-secondary)]">
                          {item.sourceBadge}
                        </span>
                        <span className="tabular-nums">{item.timestamp}</span>
                      </div>
                    </div>
                  </div>
                  <span className="shrink-0 self-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-primary)]">
                    Review
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Section 2: Active Resident Med-Pass Cards */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-[var(--accent-primary)]" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              {t.today.medPassTitle}
            </h2>
            <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
              ({visibleResidents.length} synthetic charts)
            </span>
          </div>

          <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setWingFilter('all')}
              style={
                wingFilter === 'all'
                  ? { backgroundColor: 'var(--accent-primary)', color: '#FFFFFF' }
                  : undefined
              }
              className={`rounded-md px-3 py-1 font-medium transition cursor-pointer ${
                wingFilter === 'all'
                  ? ''
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Scoped Roster ({scopedResidents.length})
            </button>
            <button
              type="button"
              onClick={() => setWingFilter('preset')}
              style={
                wingFilter === 'preset'
                  ? { backgroundColor: 'var(--accent-primary)', color: '#FFFFFF' }
                  : undefined
              }
              className={`rounded-md px-3 py-1 font-medium transition cursor-pointer ${
                wingFilter === 'preset'
                  ? ''
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {careLevel} Preset Only
            </button>
          </div>
        </div>

        <div className="space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
            <span
              style={{ backgroundColor: 'var(--accent-primary)' }}
              className="h-2 w-2 rounded-full"
            />
            <span>{t.today.dueNow}</span>
            <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
              ({groupedMedPass.dueNow.length})
            </span>
          </div>
          {groupedMedPass.dueNow.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-card)]/60 p-4 text-xs text-[var(--text-secondary)]">
              No residents currently in Due Now for this filter.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
              {groupedMedPass.dueNow.map(renderResidentCard)}
            </div>
          )}
        </div>

        {groupedMedPass.upcoming.length > 0 && (
          <div className="space-y-2.5 pt-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)]">
              <Clock className="h-3.5 w-3.5 text-[var(--accent-warm)]" />
              <span>{t.today.upcoming}</span>
              <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                ({groupedMedPass.upcoming.length})
              </span>
            </div>
            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
              {groupedMedPass.upcoming.map(renderResidentCard)}
            </div>
          </div>
        )}

        {groupedMedPass.completed.length > 0 && (
          <div className="space-y-2.5 pt-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--accent-success)]">
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>{t.today.completed}</span>
              <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                ({groupedMedPass.completed.length})
              </span>
            </div>
            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
              {groupedMedPass.completed.map(renderResidentCard)}
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
