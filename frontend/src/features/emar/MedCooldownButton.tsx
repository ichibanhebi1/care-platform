import React, { useEffect, useMemo, useState } from 'react';
import { Clock, Lock, ShieldAlert, X } from 'lucide-react';

export interface MedCooldownButtonProps {
  label?: string;
  cooldownActive?: boolean;
  nextEligibleAt?: string | null;
  cooldownTotalSeconds?: number;
  cooldownRemainingSeconds?: number;
  lastGivenAt?: string | null;
  lastGivenBy?: string | null;
  dosesGiven24h?: number;
  maxDosesPer24h?: number | null;
  cooldownReason?: string | null;
  callerRole?: string;
  disabled?: boolean;
  className?: string;
  onAdminister: () => void;
  onEarlyOverride?: (reason: string) => void;
}

const HARD_BLOCKED_OVERRIDE_ROLES = new Set(['med_aide', 'qma', 'caregiver']);
const LICENSED_OVERRIDE_ROLES = new Set([
  'rn',
  'lpn',
  'director_nursing',
  'don',
  'np',
  'pa',
  'md',
  'do',
  'rph',
  'org_admin',
  'platform_super_admin',
  'super_admin',
]);

function formatCooldownTimer(remainingSec: number): string {
  const safe = Math.max(0, Math.ceil(remainingSec));
  if (safe >= 3600) {
    const h = Math.floor(safe / 3600);
    const m = Math.ceil((safe % 3600) / 60);
    return `${h}h ${m}m`;
  }
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatClockHHMM(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

export const MedCooldownButton: React.FC<MedCooldownButtonProps> = ({
  label = 'Administer',
  cooldownActive = false,
  nextEligibleAt,
  cooldownTotalSeconds = 0,
  cooldownRemainingSeconds = 0,
  lastGivenAt,
  lastGivenBy,
  dosesGiven24h = 0,
  maxDosesPer24h,
  cooldownReason,
  callerRole = '',
  disabled = false,
  className = '',
  onAdminister,
  onEarlyOverride,
}) => {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [justUnlocked, setJustUnlocked] = useState(false);
  const [overrideModalOpen, setOverrideModalOpen] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');

  const targetMs = useMemo(() => {
    if (!nextEligibleAt) return null;
    const ms = new Date(nextEligibleAt).getTime();
    return Number.isNaN(ms) ? null : ms;
  }, [nextEligibleAt]);

  const remainingSec = useMemo(() => {
    if (!cooldownActive) return 0;
    if (targetMs !== null) {
      return Math.max(0, Math.ceil((targetMs - nowMs) / 1000));
    }
    return Math.max(0, cooldownRemainingSeconds);
  }, [cooldownActive, targetMs, nowMs, cooldownRemainingSeconds]);

  const isCurrentlyCooling = cooldownActive && remainingSec > 0;

  useEffect(() => {
    if (!cooldownActive || targetMs === null) return;
    if (targetMs <= Date.now()) return;
    const timer = window.setInterval(() => {
      const curr = Date.now();
      setNowMs(curr);
      if (curr >= targetMs) {
        window.clearInterval(timer);
        setJustUnlocked(true);
        window.setTimeout(() => setJustUnlocked(false), 1800);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownActive, targetMs]);

  const totalSec = Math.max(1, cooldownTotalSeconds || remainingSec || 1);
  const ratio = Math.min(1, Math.max(0, remainingSec / totalSec));
  const sweepDeg = Math.round(ratio * 360);

  const roleLower = callerRole.trim().toLowerCase();
  const canOverride =
    Boolean(onEarlyOverride) &&
    !HARD_BLOCKED_OVERRIDE_ROLES.has(roleLower) &&
    (LICENSED_OVERRIDE_ROLES.has(roleLower) || !roleLower);

  const tooltipText = isCurrentlyCooling
    ? `Last given ${formatClockHHMM(lastGivenAt)}${lastGivenBy ? ` by ${lastGivenBy}` : ''} · Eligible at ${formatClockHHMM(nextEligibleAt)} · ${
        cooldownReason === 'max_24h_reached' ? '24h dose cap reached' : 'Min interval active'
      }`
    : undefined;

  return (
    <div className="inline-flex items-center gap-1.5">
      {/* 24h charge pips when max_doses_per_24h is configured */}
      {typeof maxDosesPer24h === 'number' && maxDosesPer24h > 0 && (
        <span
          title={`${dosesGiven24h} of ${maxDosesPer24h} doses given in rolling 24h`}
          className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums ${
            dosesGiven24h >= maxDosesPer24h
              ? 'border-amber-400/40 bg-amber-500/15 text-amber-200'
              : 'border-white/10 bg-white/[0.04] text-slate-300'
          }`}
        >
          {dosesGiven24h}/{maxDosesPer24h} in 24h
        </span>
      )}

      {/* Primary Action Tile with MMORPG Radial Clock-Wipe Cooldown Sweep */}
      <div className="relative inline-block" title={tooltipText}>
        <button
          type="button"
          disabled={disabled || isCurrentlyCooling}
          onClick={() => {
            if (!isCurrentlyCooling) onAdminister();
          }}
          className={`relative overflow-hidden rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
            isCurrentlyCooling
              ? 'bg-slate-800/90 text-slate-200 border border-amber-400/35 cursor-not-allowed'
              : justUnlocked
                ? 'bg-emerald-500 text-white ring-2 ring-emerald-300/80 shadow-lg shadow-emerald-500/30 cursor-pointer'
                : 'bg-emerald-600 text-white hover:bg-emerald-500 cursor-pointer'
          } ${className}`}
        >
          <span className={isCurrentlyCooling ? 'opacity-30' : ''}>{label}</span>

          {isCurrentlyCooling && (
            <>
              {/* Translucent radial clock-wipe sweep converging clockwise to 12 o'clock */}
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-0"
                style={{
                  background: `conic-gradient(from 0deg, rgba(2, 6, 23, 0.78) 0deg ${sweepDeg}deg, rgba(2, 6, 23, 0.18) ${sweepDeg}deg 360deg)`,
                }}
              />
              {/* Crisp live countdown centered over the tile */}
              <span className="pointer-events-none absolute inset-0 flex items-center justify-center gap-1 font-mono text-[11px] font-bold text-amber-200 drop-shadow">
                <Clock className="h-3 w-3 shrink-0 text-amber-300" />
                <span className="tabular-nums">{formatCooldownTimer(remainingSec)}</span>
              </span>
            </>
          )}
        </button>
      </div>

      {/* Licensed Nurse Secondary Early Override Action (hidden/locked for Med Aides & QMAs) */}
      {isCurrentlyCooling && canOverride && (
        <button
          type="button"
          onClick={() => setOverrideModalOpen(true)}
          className="inline-flex items-center gap-1 rounded-lg border border-amber-400/35 bg-amber-500/12 px-2 py-1 text-[10.5px] font-semibold text-amber-200 hover:bg-amber-500/20 cursor-pointer"
          title="Licensed nurse early cooldown override (requires clinical reason)"
        >
          <ShieldAlert className="h-3 w-3" />
          Early Override
        </button>
      )}

      {isCurrentlyCooling && !canOverride && HARD_BLOCKED_OVERRIDE_ROLES.has(roleLower) && (
        <span
          className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[10px] text-slate-400"
          title="Med Aides / QMAs cannot override active medication cooldowns. Escalate to RN/LPN/DON."
        >
          <Lock className="h-2.5 w-2.5" />
          Locked
        </span>
      )}

      {/* Early Override Reason Modal */}
      {overrideModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onClick={() => setOverrideModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-amber-400/30 bg-[var(--bg-card)] p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="flex items-center gap-1.5 text-sm font-semibold text-amber-200">
                  <ShieldAlert className="h-4 w-4 text-amber-300" />
                  Early Cooldown Override (Licensed Nurse)
                </h3>
                <p className="mt-0.5 text-xs text-slate-400">
                  {tooltipText || 'Active medication cooldown in effect.'} Document the clinical
                  justification or prescriber order to proceed.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOverrideModalOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                Clinical Reason / Prescriber Note (Required)
              </label>
              <textarea
                rows={3}
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                placeholder="e.g., Breakthrough pain; Dr. Patel approved early dose at 14:15"
                className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] p-3 text-xs text-slate-100 placeholder-slate-500 focus:border-amber-400 focus:outline-none"
              />
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setOverrideModalOpen(false)}
                className="rounded-xl border border-white/10 px-3.5 py-1.5 text-xs text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!overrideReason.trim()}
                onClick={() => {
                  const clean = overrideReason.trim();
                  if (!clean) return;
                  setOverrideModalOpen(false);
                  setOverrideReason('');
                  onEarlyOverride?.(clean);
                }}
                className="rounded-xl bg-amber-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-40 cursor-pointer"
              >
                Proceed with Override
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
