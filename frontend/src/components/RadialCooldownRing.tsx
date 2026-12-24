import React, { useEffect, useMemo, useState } from 'react';

export interface RadialCooldownRingProps {
  /** ISO timestamp when the active window expires */
  expiresAt: string | null | undefined;
  /** Total window duration in seconds (used to compute remaining percentage) */
  totalSeconds?: number;
  /** Outer diameter in pixels */
  size?: number;
  /** Stroke thickness in pixels */
  strokeWidth?: number;
  /** Optional external clock (ms) to synchronize multiple rings */
  nowMs?: number;
  /** Show compact center dot */
  showLabel?: boolean;
  className?: string;
}

export function formatGrantCountdown(remainingSec: number): string {
  const safe = Math.max(0, Math.floor(remainingSec));
  if (safe === 0) return 'Expired';
  if (safe >= 86400) {
    const d = Math.floor(safe / 86400);
    const h = Math.floor((safe % 86400) / 3600);
    const m = Math.floor((safe % 3600) / 60);
    return `${d}d ${h}h ${m}m`;
  }
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Reusable MMORPG-style radial clock-wipe cooldown ring (mirrors MedCooldownButton).
 * Drains smoothly in real time:
 *   - emerald (>50% remaining)
 *   - amber   (15%–50% remaining)
 *   - red     (<15% remaining)
 */
export const RadialCooldownRing: React.FC<RadialCooldownRingProps> = ({
  expiresAt,
  totalSeconds,
  size = 28,
  strokeWidth = 3,
  nowMs: externalNowMs,
  showLabel = false,
  className = '',
}) => {
  const [internalNowMs, setInternalNowMs] = useState(() => Date.now());
  const nowMs = externalNowMs ?? internalNowMs;

  const targetMs = useMemo(() => {
    if (!expiresAt) return null;
    const ms = new Date(expiresAt).getTime();
    return Number.isNaN(ms) ? null : ms;
  }, [expiresAt]);

  useEffect(() => {
    if (externalNowMs !== undefined || targetMs === null) return;
    if (targetMs <= Date.now()) return;
    const timer = window.setInterval(() => {
      const curr = Date.now();
      setInternalNowMs(curr);
      if (curr >= targetMs) {
        window.clearInterval(timer);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [externalNowMs, targetMs]);

  const remainingSec = useMemo(() => {
    if (targetMs === null) return 0;
    return Math.max(0, Math.floor((targetMs - nowMs) / 1000));
  }, [targetMs, nowMs]);

  const safeTotal = Math.max(1, totalSeconds ?? Math.max(remainingSec, 3600));
  const ratio = Math.min(1, Math.max(0, remainingSec / safeTotal));
  const pct = ratio * 100;

  const strokeColor =
    remainingSec === 0
      ? '#64748b'
      : pct > 50
        ? '#10b981' // emerald
        : pct >= 15
          ? '#f59e0b' // amber
          : '#ef4444'; // red

  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - ratio);

  return (
    <span
      className={`relative inline-flex shrink-0 items-center justify-center ${className}`}
      style={{ width: size, height: size }}
      title={remainingSec > 0 ? `${Math.round(pct)}% remaining · ${formatGrantCountdown(remainingSec)}` : 'Expired'}
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className="-rotate-90"
        aria-hidden="true"
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={strokeWidth}
          className="text-white/10"
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={strokeColor}
          strokeWidth={strokeWidth}
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          strokeLinecap="round"
          style={{ transition: 'stroke-dashoffset 0.8s linear, stroke 0.3s ease' }}
        />
      </svg>
      {showLabel ? (
        <span
          className="absolute font-mono font-bold tabular-nums"
          style={{ fontSize: Math.max(7, Math.round(size * 0.28)), color: strokeColor }}
        >
          {Math.round(pct)}
        </span>
      ) : (
        <span
          className="absolute h-1.5 w-1.5 rounded-full"
          style={{ backgroundColor: strokeColor }}
        />
      )}
    </span>
  );
};
