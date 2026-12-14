import React, { useEffect, useRef, useState } from 'react';
import {
  Building2,
  ChevronDown,
  Clock,
  Coffee,
  Command,
  Globe2,
  Layers,
  Lock,
  LogOut,
  Pause,
  Play,
  Plus,
  Search,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { useSymphony } from '../context/SymphonyContext';
import { CARE_LEVEL_PRESETS } from '../data/residents';
import { useLiveAuth } from '../features/auth/LiveAuthContext';
import { ShiftStatusPill } from '../features/auth/ShiftStatusPill';
import type { CareLevel } from '../types';
import { LanguageRegionSwitcher } from './LanguageRegionSwitcher';
import { LyricWisp } from './LyricWisp';

function formatShiftDuration(totalSeconds: number): string {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

const SHIFT_TASKS = [
  'Med Pass · Maple Wing',
  'Clinical Triage & Sign-Off',
  'Care Plan & Acuity Review',
  'Facility Rounds · Campus',
  'Acuity Billing Audit',
  'Executive Shift Review',
];

export const TopWhisperBar: React.FC = () => {
  const {
    careLevel,
    setCareLevel,
    featureFlags,
    setCommandPaletteOpen,
    isClockedIn,
    isOnBreak,
    shiftSeconds,
    shiftTask,
    setShiftTask,
    toggleClockIn,
    toggleBreak,
    openTicketModal,
    selectedResidentId,
    residents,
    activeWorkspace,
    isAiDrawerOpen,
    setAiDrawerOpen,
    stagingItems,
    activeStaff,
    activeRole,
    staffAccounts,
    roles,
    signInAsStaff,
    lockSession,
    signOut,
    auditLedger,
    lyricVisualMode,
    setLyricVisualMode,
    lyricAmbientState,
    portfolio,
    communities,
    activeCommunity,
    setActiveCommunityId,
    activeFloorStationId,
    setActiveFloorStationId,
    activeStateRulebook,
    openAdminTab,
    t,
  } = useSymphony();
  const { isLiveAuthenticated, lockTerminal, logout: logoutLive } = useLiveAuth();

  const [openMenu, setOpenMenu] = useState<'facility' | 'clock' | 'user' | 'security' | null>(null);
  const barRef = useRef<HTMLDivElement>(null);

  const isCorpUser = Boolean(
    activeStaff.isCorporateAdmin || activeRole.permissions.canManageCorporatePortfolio
  );
  const activeStation = activeCommunity.floorStations.find((fs) => fs.id === activeFloorStationId);

  useEffect(() => {
    const onClickOutside = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    window.addEventListener('mousedown', onClickOutside);
    return () => window.removeEventListener('mousedown', onClickOutside);
  }, []);

  const currentPreset = CARE_LEVEL_PRESETS[careLevel];
  const activeResident = residents.find((r) => r.id === selectedResidentId);
  const pendingStagingCount = stagingItems.filter(
    (s) => s.status === 'pending_clinical_review'
  ).length;

  const handleUniversalTicket = () => {
    const contextualResident =
      activeWorkspace === 'ehr' || activeWorkspace === 'today' ? activeResident : undefined;
    openTicketModal({
      defaultModule:
        activeWorkspace === 'pharmacy'
          ? 'pharmacy'
          : activeWorkspace === 'billing'
            ? 'billing'
            : 'property',
      linkedResidentId: contextualResident?.id,
      linkedRoom: contextualResident?.room,
      linkedMedName: contextualResident?.medications.find((m) => m.status === 'due-now')?.name,
    });
  };

  return (
    <header
      ref={barRef}
      className="relative z-30 flex h-14 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/95 px-3.5 backdrop-blur-md transition-colors"
    >
      {/* Left Cluster: Facility/Care-Level Switcher + Cmd+K Search */}
      <div className="flex items-center gap-1.5 min-w-0">
        {/* Facility / Corporate Portfolio / Floor / Care-Level Switcher */}
        <div className="relative min-w-0">
          <button
            type="button"
            onClick={() => setOpenMenu(openMenu === 'facility' ? null : 'facility')}
            className="flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-1.5 text-left transition hover:border-[var(--border-strong)] cursor-pointer"
          >
            {isCorpUser ? (
              <Globe2 className="h-4 w-4 text-[var(--accent-warm)] shrink-0" />
            ) : (
              <Building2 className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
            )}
            <div className="hidden xl:flex items-center gap-1.5 text-xs min-w-0 overflow-hidden">
              {isCorpUser && (
                <>
                  <span className="font-mono text-[10.5px] font-semibold text-[var(--accent-warm)] shrink-0">
                    Welltower
                  </span>
                  <span className="text-[var(--text-muted)] shrink-0">›</span>
                </>
              )}
              <span className="font-semibold text-[var(--text-primary)] truncate max-w-[170px] shrink-0">
                {activeCommunity.name} ({activeCommunity.stateCode})
              </span>
              <span className="text-[var(--text-muted)] shrink-0">—</span>
              <span className="font-medium text-[var(--accent-primary)] truncate max-w-[110px] shrink-0">
                {activeStation ? activeStation.floor : currentPreset.label}
              </span>
            </div>
            <span className="hidden md:inline xl:hidden text-xs font-semibold text-[var(--accent-primary)] truncate max-w-[150px] shrink-0">
              {activeCommunity.name.split(' ')[0]} ({activeCommunity.stateCode}) ·{' '}
              {activeStation ? activeStation.careLevelTag : careLevel}
            </span>
            <span className="md:hidden text-xs font-semibold text-[var(--accent-primary)]">
              {activeCommunity.stateCode} · {careLevel}
            </span>
            <ChevronDown className="h-3.5 w-3.5 text-[var(--text-secondary)] shrink-0" />
          </button>

          {openMenu === 'facility' && (
            <div className="absolute left-0 mt-2 w-96 max-h-[80vh] overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-2.5 shadow-2xl space-y-3">
              {/* Corporate Portfolio Community Switcher (Corporate Admin only) */}
              {isCorpUser && (
                <div className="space-y-1.5 border-b border-[var(--border-subtle)] pb-2.5">
                  <div className="flex items-center justify-between px-1.5">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--accent-warm)]">
                      {portfolio.name}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setOpenMenu(null);
                        openAdminTab('corporate');
                      }}
                      className="text-[10px] font-semibold text-[var(--accent-primary)] hover:underline cursor-pointer"
                    >
                      Corporate Templates →
                    </button>
                  </div>
                  <div className="space-y-1">
                    {communities.map((c) => {
                      const isCurr = c.id === activeCommunity.id;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => {
                            setActiveCommunityId(c.id);
                            setOpenMenu(null);
                          }}
                          className={`flex w-full items-center justify-between rounded-lg border px-2.5 py-2 text-left text-xs transition cursor-pointer ${
                            isCurr
                              ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                              : 'border-transparent hover:bg-[var(--bg-subtle)]'
                          }`}
                        >
                          <div>
                            <div className="font-semibold text-[var(--text-primary)]">
                              {c.name}{' '}
                              <span className="font-mono text-[10px] text-[var(--accent-warm)]">
                                ({c.stateCode})
                              </span>
                            </div>
                            <div className="text-[10.5px] text-[var(--text-secondary)]">
                              {c.city}, {c.stateCode} · {c.residentCount} residents · {c.careMixSummary}
                            </div>
                          </div>
                          {!c.modules.billingAcuity && (
                            <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--text-muted)]">
                              EHR/Rx
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Spatial Floor / Nursing Station Filter */}
              <div className="space-y-1.5 border-b border-[var(--border-subtle)] pb-2.5">
                <div className="flex items-center justify-between px-1.5">
                  <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    <Layers className="h-3 w-3" />
                    Floor / Nursing Station Scope
                  </span>
                  <span className="font-mono text-[10px] text-[var(--accent-success)]">
                    {activeStateRulebook.ruleVersion}
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setActiveFloorStationId('all');
                      setOpenMenu(null);
                    }}
                    className={`flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs cursor-pointer ${
                      activeFloorStationId === 'all'
                        ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-semibold'
                        : 'text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
                    }`}
                  >
                    <span>All Floors &amp; Nursing Stations</span>
                    <span className="font-mono text-[10px] opacity-75">
                      {activeStaff.floorStationIds.length > 0 ? 'Staff-Scoped' : 'Campus'}
                    </span>
                  </button>
                  {activeCommunity.floorStations.map((fs) => (
                    <button
                      key={fs.id}
                      type="button"
                      onClick={() => {
                        setActiveFloorStationId(fs.id);
                        setCareLevel(fs.careLevelTag);
                        setOpenMenu(null);
                      }}
                      className={`flex items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs cursor-pointer ${
                        activeFloorStationId === fs.id
                          ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-semibold'
                          : 'text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
                      }`}
                    >
                      <div>
                        <div>{fs.floor}</div>
                        <div className="text-[10px] text-[var(--text-muted)]">
                          {fs.building} › {fs.nursingStation}
                        </div>
                      </div>
                      <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[9.5px]">
                        {fs.careLevelTag}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Care-Level Presets */}
              <div>
                <div className="px-1.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Care-Level Preset · Live HUD Density
                </div>
                {(['IL', 'AL', 'MC', 'SNF'] as CareLevel[]).map((lvl) => {
                  const preset = CARE_LEVEL_PRESETS[lvl];
                  const isActive = lvl === careLevel;
                  return (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => {
                        setCareLevel(lvl);
                        setOpenMenu(null);
                      }}
                      className={`mt-1 flex w-full flex-col rounded-lg border p-2 text-left transition cursor-pointer ${
                        isActive
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                          : 'border-transparent hover:bg-[var(--bg-subtle)]'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-[var(--text-primary)]">
                          {preset.label}
                        </span>
                        <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)] tabular-nums">
                          {preset.wingName} · {preset.residentCount}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[10.5px] text-[var(--text-secondary)]">
                        {preset.clinicalFocusNote}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Cmd+K Command Palette Trigger */}
        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-1.5 text-xs text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] cursor-pointer"
          title="Open Command Palette (Cmd+K)"
        >
          <Search className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
          <span className="hidden 2xl:inline">{t.topBar.searchPlaceholder}</span>
          <span className="hidden sm:inline-flex items-center gap-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
            <Command className="h-2.5 w-2.5" />K
          </span>
        </button>
      </div>

      {/* Right Cluster: Time Clock, + Ticket, Lyric Companion, Security, i18n, Lock, User Badge */}
      <div className="flex shrink-0 items-center gap-1.5">
        {/* Ambient Shift Time Clock Pill */}
        {featureFlags.ENABLE_TIME_TRACKING && (
          <div className="relative">
            <button
              type="button"
              onClick={() => setOpenMenu(openMenu === 'clock' ? null : 'clock')}
              style={{
                backgroundColor: !isClockedIn
                  ? 'var(--bg-subtle)'
                  : isOnBreak
                    ? 'var(--accent-warm-soft)'
                    : 'var(--accent-success-soft)',
                color: !isClockedIn
                  ? 'var(--text-secondary)'
                  : isOnBreak
                    ? 'var(--accent-warm)'
                    : 'var(--accent-success)',
              }}
              className="flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border-subtle)] px-2.5 py-1 text-xs transition cursor-pointer"
            >
              <span
                style={{
                  backgroundColor: !isClockedIn
                    ? 'var(--text-muted)'
                    : isOnBreak
                      ? 'var(--accent-warm)'
                      : 'var(--accent-success)',
                }}
                className={`h-2 w-2 rounded-full ${isClockedIn && !isOnBreak ? 'animate-pulse' : ''}`}
              />
              <Clock className="h-3.5 w-3.5 shrink-0" />
              <span className="font-mono font-medium tabular-nums">
                {formatShiftDuration(shiftSeconds)}
              </span>
            </button>

            {openMenu === 'clock' && (
              <div className="absolute right-0 mt-2 w-72 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5 shadow-2xl">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    Ambient Shift Clock
                  </span>
                  <span className="font-mono text-xs font-semibold text-[var(--text-primary)] tabular-nums">
                    {formatShiftDuration(shiftSeconds)}
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-[var(--text-secondary)]">
                  mod_time_tracking · Active shift attribution
                </p>

                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    onClick={toggleClockIn}
                    style={{
                      backgroundColor: isClockedIn
                        ? 'var(--accent-danger-soft)'
                        : 'var(--accent-success)',
                      color: isClockedIn ? 'var(--accent-danger)' : '#FFFFFF',
                    }}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition cursor-pointer"
                  >
                    {isClockedIn ? (
                      <Pause className="h-3.5 w-3.5" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                    {isClockedIn ? 'Clock Out' : 'Clock In'}
                  </button>
                  <button
                    type="button"
                    disabled={!isClockedIn}
                    onClick={toggleBreak}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs font-medium text-[var(--text-primary)] transition hover:border-[var(--border-strong)] disabled:opacity-40 cursor-pointer"
                  >
                    <Coffee className="h-3.5 w-3.5 text-[var(--accent-warm)]" />
                    {isOnBreak ? 'End Break' : 'Take Break'}
                  </button>
                </div>

                <div className="mt-3 border-t border-[var(--border-subtle)] pt-2.5">
                  <label className="block text-[10.5px] font-medium text-[var(--text-secondary)] mb-1">
                    Task Attribution
                  </label>
                  <select
                    value={shiftTask}
                    onChange={(e) => setShiftTask(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                  >
                    {SHIFT_TASKS.map((task) => (
                      <option key={task} value={task}>
                        {task}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Universal + Ticket Button */}
        {featureFlags.ENABLE_TICKETING && (
          <button
            type="button"
            onClick={handleUniversalTicket}
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)] cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
            <span>{t.topBar.ticketBtn}</span>
          </button>
        )}

        {/* Lyric (Ghibli Wisp Companion) Drawer Toggle */}
        <button
          type="button"
          onClick={() => setAiDrawerOpen(!isAiDrawerOpen)}
          style={
            isAiDrawerOpen
              ? {
                  backgroundColor: 'var(--accent-primary)',
                  borderColor: 'var(--accent-primary)',
                  color: '#FFFFFF',
                }
              : undefined
          }
          className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1 text-xs font-semibold transition cursor-pointer ${
            isAiDrawerOpen
              ? 'shadow-sm'
              : 'border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-primary)] hover:border-[var(--accent-primary)]'
          }`}
          title={`Lyric Companion (${lyricAmbientState === 'hold' ? 'Active Clinical Hold' : lyricAmbientState === 'insight' ? 'Cross-Module Insight Ready' : 'Calm'})`}
        >
          <LyricWisp mode={lyricVisualMode} state={lyricAmbientState} size={20} />
          <span className="hidden sm:inline">{t.topBar.lyricLabel}</span>
          {pendingStagingCount > 0 && (
            <span
              style={
                !isAiDrawerOpen
                  ? {
                      backgroundColor:
                        lyricAmbientState === 'hold'
                          ? 'var(--accent-danger-soft)'
                          : 'var(--accent-warm-soft)',
                      color:
                        lyricAmbientState === 'hold'
                          ? 'var(--accent-danger)'
                          : 'var(--accent-warm)',
                    }
                  : undefined
              }
              className={`rounded-full px-1.5 py-0.2 font-mono text-[10px] font-bold tabular-nums ${
                isAiDrawerOpen ? 'bg-white/20 text-white' : ''
              }`}
            >
              {pendingStagingCount}
            </span>
          )}
        </button>

        {/* Compact Security Status Badge */}
        <div className="relative hidden xl:block">
          <button
            type="button"
            onClick={() => setOpenMenu(openMenu === 'security' ? null : 'security')}
            style={{
              backgroundColor: 'var(--accent-success-soft)',
              color: 'var(--accent-success)',
            }}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 font-mono text-[10.5px] font-medium transition hover:border-[var(--accent-success)] cursor-pointer"
            title="Post-Quantum Transport & Audit Chain Status"
          >
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
            <span>TLS 1.3 X25519MLKEM768 · WebAuthn</span>
          </button>

          {openMenu === 'security' && (
            <div className="absolute right-0 mt-2 w-88 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 shadow-2xl">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[var(--text-primary)]">
                  core_crypto &amp; Zero-Trust Session
                </span>
                <span
                  style={{
                    backgroundColor: 'var(--accent-success-soft)',
                    color: 'var(--accent-success)',
                  }}
                  className="rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold"
                >
                  VERIFIED
                </span>
              </div>
              <div className="mt-3 space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2.5 font-mono text-[10.5px] text-[var(--text-primary)]">
                <div className="flex justify-between">
                  <span className="text-[var(--text-muted)]">Transport:</span>
                  <span>TLS 1.3 X25519MLKEM768</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--text-muted)]">Data at Rest:</span>
                  <span>AES-256-GCM + RLS</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--text-muted)]">Dual Proofs:</span>
                  <span>ECDSA P-384 + ML-DSA-65</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--text-muted)]">app.actor_id:</span>
                  <span>{activeStaff.id}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--text-muted)]">app.actor_role:</span>
                  <span>{activeRole.shortCode}</span>
                </div>
              </div>

              <div className="mt-3">
                <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-1.5">
                  Latest core_audit.ledger Entries
                </div>
                <div className="max-h-36 space-y-1.5 overflow-y-auto">
                  {auditLedger.slice(0, 4).map((entry) => (
                    <div
                      key={entry.id}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[11px]"
                    >
                      <div className="flex items-center justify-between font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                        <span className="font-semibold text-[var(--accent-primary)]">
                          {entry.eventType}
                        </span>
                        <span>{entry.timestamp}</span>
                      </div>
                      <p className="mt-0.5 text-[var(--text-primary)] leading-snug">
                        {entry.summary}
                      </p>
                      <div className="mt-0.5 font-mono text-[9.5px] text-[var(--text-muted)]">
                        {entry.selfHash} {entry.pqcSigned ? '· ML-DSA-65' : ''}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Live HUD Shift Controls Pill (Step 7C) */}
        <ShiftStatusPill />

        {/* Language & Regional Clinical Switcher */}
        <LanguageRegionSwitcher variant="themed" />

        {/* Med-Cart Lock Screen Button (Alt+L) + Sign Out */}
        <button
          type="button"
          onClick={() => {
            if (isLiveAuthenticated) {
              void lockTerminal().catch(() => lockSession());
            } else {
              lockSession();
            }
          }}
          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs font-semibold text-[var(--accent-warm)] transition hover:border-[var(--accent-warm)] cursor-pointer"
          title="Lock Med-Cart Screen (Alt+L) — Preserves your active resident chart & shift timer"
        >
          <Lock className="h-3.5 w-3.5 shrink-0" />
          <span className="hidden md:inline">{t.topBar.lockBtn}</span>
          <span className="hidden 2xl:inline rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] px-1 font-mono text-[9.5px] text-[var(--text-muted)]">
            Alt+L
          </span>
        </button>

        {/* Active User / Role Badge + Companion Style Toggle + Sign Out */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setOpenMenu(openMenu === 'user' ? null : 'user')}
            className="flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2 py-1 text-left transition hover:border-[var(--border-strong)] cursor-pointer"
          >
            <div
              className="flex h-7 w-7 items-center justify-center rounded-md text-[11px] font-bold text-white shrink-0"
              style={{ backgroundColor: activeRole.accentColor }}
            >
              {activeStaff.avatarInitials}
            </div>
            <div className="hidden lg:block leading-tight">
              <div className="text-xs font-semibold text-[var(--text-primary)] max-w-[115px] truncate">
                {activeStaff.name}
              </div>
              <div className="text-[10.5px] text-[var(--text-secondary)] truncate max-w-[115px]">
                {activeRole.name}
              </div>
            </div>
            <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
          </button>

          {openMenu === 'user' && (
            <div className="absolute right-0 mt-2 w-76 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3 shadow-2xl">
              <div className="rounded-lg bg-[var(--bg-subtle)] p-2.5 border border-[var(--border-subtle)]">
                <div className="text-xs font-semibold text-[var(--text-primary)]">
                  {activeStaff.name}
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  {activeStaff.credential}
                </div>
                <div className="mt-1.5 flex items-center gap-1.5 font-mono text-[10px] text-[var(--text-muted)]">
                  <span className="rounded bg-[var(--bg-card)] px-1.5 py-0.5 border border-[var(--border-subtle)] text-[var(--text-primary)]">
                    {activeRole.shortCode}
                  </span>
                  <span>·</span>
                  <span>{activeStaff.wingAssignment}</span>
                </div>
              </div>

              {/* Lyric Companion Visual Style Toggle */}
              <div className="mt-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-2.5">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-1.5">
                  {t.topBar.companionStyleLabel}
                </div>
                <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setLyricVisualMode('wisp')}
                    className={`flex items-center justify-center gap-1.5 rounded-lg border py-1.5 font-medium transition cursor-pointer ${
                      lyricVisualMode === 'wisp'
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                        : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'
                    }`}
                  >
                    <LyricWisp mode="wisp" state={lyricAmbientState} size={16} />
                    <span className="truncate">Lyric Wisp</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setLyricVisualMode('glyph')}
                    className={`flex items-center justify-center gap-1.5 rounded-lg border py-1.5 font-medium transition cursor-pointer ${
                      lyricVisualMode === 'glyph'
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                        : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'
                    }`}
                  >
                    <LyricWisp mode="glyph" state={lyricAmbientState} size={16} />
                    <span className="truncate">Zen Glyph</span>
                  </button>
                </div>
              </div>

              <div className="mt-2.5 px-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Quick Live Role Switcher
              </div>
              <div className="mt-1 max-h-44 space-y-1 overflow-y-auto">
                {staffAccounts.map((s) => {
                  const r = roles.find((role) => role.id === s.roleId) ?? roles[0];
                  const isCurrent = s.id === activeStaff.id;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => {
                        signInAsStaff(s.id, 'Quick Role Switch');
                        setOpenMenu(null);
                      }}
                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition cursor-pointer ${
                        isCurrent
                          ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-semibold'
                          : 'text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="truncate">{s.name}</div>
                        <div className="text-[10.5px] text-[var(--text-secondary)] truncate">
                          {r.name}
                        </div>
                      </div>
                      {isCurrent ? (
                        <UserCheck className="h-3.5 w-3.5 text-[var(--accent-primary)] shrink-0" />
                      ) : (
                        <span className="font-mono text-[10px] text-[var(--text-muted)]">
                          {r.shortCode}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="mt-2.5 grid grid-cols-2 gap-1.5 border-t border-[var(--border-subtle)] pt-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    if (isLiveAuthenticated) {
                      void lockTerminal().catch(() => lockSession());
                    } else {
                      lockSession();
                    }
                  }}
                  className="flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-2 text-xs font-semibold text-[var(--accent-warm)] transition hover:border-[var(--accent-warm)] cursor-pointer"
                >
                  <Lock className="h-3.5 w-3.5" />
                  {t.topBar.lockBtn} (Alt+L)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    void logoutLive().finally(() => signOut());
                  }}
                  className="flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-2 text-xs font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent-danger)] hover:text-[var(--accent-danger)] cursor-pointer"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  {t.topBar.signOutBtn}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
