import React from 'react';
import { LyricWisp } from './LyricWisp';
import type { LyricAmbientState, LyricVisualMode } from '../types';

interface Props {
  mode?: LyricVisualMode;
  state?: LyricAmbientState;
  size?: number;
  className?: string;
}

export const LyricAvatar: React.FC<Props> = ({
  mode = 'wisp',
  state = 'calm',
  size = 48,
  className,
}) => {
  return (
    <div
      className={`relative shrink-0 inline-flex ${className ?? ''}`}
      style={{ width: size, height: size }}
      aria-label="Lyric"
    >
      {/* Core wisp body — face and eyes 100% unobstructed.
          Visual distinction comes from activity/urgency color-coding only. */}
      <LyricWisp mode={mode} state={state} size={size} />
    </div>
  );
};

LyricAvatar.displayName = 'LyricAvatar';
