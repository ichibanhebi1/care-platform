import React from 'react';
import { AlertTriangle, Clock, Footprints, PauseOctagon } from 'lucide-react';
import { useSymphony } from '../context/SymphonyContext';
import type { StatusChip } from '../types';

interface Props {
  chip: StatusChip;
  compact?: boolean;
}

export const StatusChipBadge: React.FC<Props> = ({ chip, compact = false }) => {
  const { t } = useSymphony();

  const styles: Record<
    StatusChip['kind'],
    {
      bgVar: string;
      textVar: string;
      icon: React.ReactNode;
      shapeClass: string;
    }
  > = {
    allergy: {
      bgVar: 'var(--accent-danger-soft)',
      textVar: 'var(--accent-danger)',
      icon: <AlertTriangle className="h-3 w-3 shrink-0" strokeWidth={2} />,
      shapeClass: 'rounded-[4px]',
    },
    'vitals-hold': {
      bgVar: 'var(--accent-danger-soft)',
      textVar: 'var(--accent-danger)',
      icon: <PauseOctagon className="h-3 w-3 shrink-0" strokeWidth={2} />,
      shapeClass: 'rounded-sm',
    },
    'fall-risk': {
      bgVar: 'var(--accent-warm-soft)',
      textVar: 'var(--accent-warm)',
      icon: <Footprints className="h-3 w-3 shrink-0" strokeWidth={2} />,
      shapeClass: 'rounded-md',
    },
    'prn-timer': {
      bgVar: 'var(--accent-primary-soft)',
      textVar: 'var(--accent-primary)',
      icon: <Clock className="h-3 w-3 shrink-0" strokeWidth={2} />,
      shapeClass: 'rounded-full',
    },
  };

  const cfg = styles[chip.kind];

  return (
    <span
      title={chip.detail}
      style={{
        backgroundColor: cfg.bgVar,
        color: cfg.textVar,
        borderColor: `color-mix(in srgb, ${cfg.textVar} 34%, transparent)`,
      }}
      className={`inline-flex items-center gap-1 border font-medium tracking-tight transition-colors ${cfg.shapeClass} ${
        compact ? 'px-1.5 py-0.5 text-[11px]' : 'px-2 py-0.5 text-xs'
      }`}
    >
      {cfg.icon}
      <span>{t.chips[chip.kind]}</span>
    </span>
  );
};
