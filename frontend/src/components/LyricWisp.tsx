import React from 'react';
import type { LyricAmbientState } from '../types';

interface Props {
  mode?: 'wisp' | 'glyph';
  state?: LyricAmbientState;
  size?: number;
}

/** Role-agnostic Lyric wisp. Visual state driven purely by activity + urgency. */
export const LyricWisp: React.FC<Props> = ({
  mode = 'wisp',
  state = 'calm',
  size = 24,
}) => {
  // Activity/urgency palettes — changes the wisp's own colors/glow only
  const palettes: Record<
    LyricAmbientState,
    { core: string; mid: string; outer: string; tail: string; glow: string }
  > = {
    // Relaxing / Idle: cool cyan / indigo, soft ambient pulse
    calm: {
      core: '#F0FDF4',
      mid: '#A5B4FC',
      outer: '#10B981',
      tail: '#6EE7B7',
      glow: '#10B981',
    },
    // Thinking: violet / indigo, rhythmic breathing shimmer
    thinking: {
      core: '#E0E7FF',
      mid: '#818CF8',
      outer: '#6366F1',
      tail: '#C7D2FE',
      glow: '#6366F1',
    },
    // Working: blue / teal, slightly brisker float
    working: {
      core: '#F0FDFA',
      mid: '#67E8F9',
      outer: '#0891B2',
      tail: '#22D3EE',
      glow: '#0891B2',
    },
    // Alert / Energized: amber (attention) / coral-red (urgent), lively bounce
    alert: {
      core: '#FEF3C7',
      mid: '#FCD34D',
      outer: '#F59E0B',
      tail: '#FDE68A',
      glow: '#F59E0B',
    },
    urgent: {
      core: '#FEF2F2',
      mid: '#FCA5A5',
      outer: '#EF4444',
      tail: '#FCA5A5',
      glow: '#EF4444',
    },
    fallback: {
      core: '#FEF3C7',
      mid: '#FCD34D',
      outer: '#F59E0B',
      tail: '#FDE68A',
      glow: '#F59E0B',
    },
    hold: {
      core: '#FFF1F2',
      mid: '#FB7185',
      outer: '#F43F5E',
      tail: '#FDA4AF',
      glow: '#F43F5E',
    },
    insight: {
      core: '#FFFBEB',
      mid: '#FCD34D',
      outer: '#F59E0B',
      tail: '#FDE68A',
      glow: '#F59E0B',
    },
  };

  const palette = palettes[state] ?? palettes.calm;

  // Animation class by activity level
  const animClass =
    state === 'urgent' || state === 'hold'
      ? 'animate-lyric-alert'
      : state === 'thinking' || state === 'insight'
        ? 'animate-lyric-thinking'
        : state === 'working'
          ? 'animate-lyric-working'
          : 'animate-lyric-calm';

  if (mode === 'glyph') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 32 32"
        fill="none"
        className={`shrink-0 ${animClass}`}
        aria-hidden="true"
      >
        <circle
          cx="16"
          cy="16"
          r="11"
          stroke={palette.outer}
          strokeWidth="2.2"
          strokeDasharray="56 14"
          strokeLinecap="round"
        />
        <path
          d="M12.5 18.5C13.5 14 17.5 12 19.5 14C21.5 16 17.5 21 14 21"
          stroke={palette.mid}
          strokeWidth="2"
          strokeLinecap="round"
        />
        <circle cx="19" cy="11.5" r="2" fill={palette.outer} />
      </svg>
    );
  }

  const gradId = `lyric-glow-${state}-${size}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      fill="none"
      className={`shrink-0 ${animClass}`}
      aria-hidden="true"
    >
      <defs>
        <radialGradient id={gradId} cx="45%" cy="38%" r="60%">
          <stop offset="0%" stopColor={palette.core} />
          <stop offset="62%" stopColor={palette.mid} />
          <stop offset="100%" stopColor={palette.outer} />
        </radialGradient>

        {/* Ambient glow behind the wisp body (urgency color-coded) */}
        <radialGradient id={`wisp-glow-${size}`} cx="50%" cy="30%" r="70%">
          <stop offset="0%" stopColor={palette.glow} stopOpacity="0.35" />
          <stop offset="100%" stopColor={palette.glow} stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* Urgency glow circle behind the body */}
      <circle cx="20" cy="12" r="14" fill={`url(#wisp-glow-${size})`} />

      {/* Soft lantern aura halo */}
      <circle cx="20" cy="19" r="16" fill={palette.outer} opacity="0.18" />

      {/* Musical treble-wave drifting tail */}
      <path
        d="M21 27C23.5 31 28.5 31.5 31 28.5C32.5 26.8 31.8 24.4 29.8 24.4C28 24.4 27.6 26.5 29.2 27.2"
        stroke={palette.tail}
        strokeWidth="2.1"
        strokeLinecap="round"
      />
      <path
        d="M15 26.5C13.2 30.8 10 32.5 7.5 30.8"
        stroke={palette.tail}
        strokeWidth="1.6"
        strokeLinecap="round"
        opacity="0.75"
      />

      {/* Ghibli forest wisp luminous body */}
      <path
        d="M20 7C13.5 7 9.5 12.2 10.2 18.8C10.8 24.2 15.2 27.5 20.2 27.2C25.5 26.9 29.6 23 29.8 17.5C30 11.8 25.8 7 20 7Z"
        fill={`url(#${gradId})`}
      />

      {/* Gentle spirit eyes + sparkle */}
      <ellipse cx="16.4" cy="17.2" rx="1.55" ry="2.05" fill="#0F172A" />
      <ellipse cx="23.2" cy="17.2" rx="1.55" ry="2.05" fill="#0F172A" />
      <circle cx="15.9" cy="16.4" r="0.55" fill="#FFFFFF" />
      <circle cx="22.7" cy="16.4" r="0.55" fill="#FFFFFF" />

      {/* Tiny warm blush cheeks */}
      <ellipse cx="13.5" cy="19.6" rx="1.3" ry="0.75" fill={palette.outer} opacity="0.38" />
      <ellipse cx="26.1" cy="19.6" rx="1.3" ry="0.75" fill={palette.outer} opacity="0.38" />

      {/* Tiny musical note sparkle above */}
      <circle cx="29.5" cy="9.5" r="1.5" fill={palette.core} opacity="0.9" />
      <path d="M31 9.5V5.5L33.5 6.4" stroke={palette.core} strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  );
};
