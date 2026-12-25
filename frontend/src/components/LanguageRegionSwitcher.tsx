import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Clock, Globe } from 'lucide-react';
import { useSymphony } from '../context/SymphonyContext';
import { LOCALE_LIST } from '../i18n';

interface Props {
  variant?: 'sanctuary' | 'themed';
}

export const LanguageRegionSwitcher: React.FC<Props> = ({ variant = 'themed' }) => {
  const { locale, setLocale, use24hClock, setUse24hClock, t } = useSymphony();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onOutside);
    return () => window.removeEventListener('mousedown', onOutside);
  }, []);

  const isSanctuary = variant === 'sanctuary';

  return (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition cursor-pointer ${
          isSanctuary
            ? 'border-white/15 bg-white/5 text-stone-200 hover:bg-white/10'
            : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:border-[var(--border-strong)]'
        }`}
        title="Language & Clinical Region"
      >
        <Globe
          className={`h-3.5 w-3.5 shrink-0 ${
            isSanctuary ? 'text-amber-300' : 'text-[var(--accent-primary)]'
          }`}
        />
        <span className="font-mono font-semibold">{t.shortLabel}</span>
        <ChevronDown className="h-3 w-3 opacity-65" />
      </button>

      {open && (
        <div
          className={`absolute right-0 z-50 mt-2 w-72 rounded-xl border p-2 shadow-2xl ${
            isSanctuary
              ? 'border-[var(--border-subtle)] bg-[var(--bg-elevated)]/98 text-[var(--text-primary)] backdrop-blur-xl'
              : 'border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-primary)]'
          }`}
        >
          <div
            className={`px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider ${
              isSanctuary ? 'text-stone-400' : 'text-[var(--text-muted)]'
            }`}
          >
            Language &amp; Clinical Standards
          </div>

          <div className="space-y-1">
            {LOCALE_LIST.map((loc) => {
              const selected = loc.code === locale;
              return (
                <button
                  key={loc.code}
                  type="button"
                  onClick={() => {
                    setLocale(loc.code);
                    if (!loc.allow12hToggle) setOpen(false);
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition cursor-pointer ${
                    selected
                      ? isSanctuary
                        ? 'bg-indigo-500/25 text-white border border-indigo-400/40'
                        : 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-semibold'
                      : isSanctuary
                        ? 'text-stone-200 hover:bg-white/5'
                        : 'text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
                  }`}
                >
                  <div>
                    <div className="font-semibold leading-tight">{loc.label}</div>
                    <div
                      className={`text-[10px] ${
                        isSanctuary ? 'text-stone-400' : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      {loc.regionLabel}
                    </div>
                  </div>
                  {selected && <Check className="h-3.5 w-3.5 shrink-0" />}
                </button>
              );
            })}
          </div>

          {t.allow12hToggle && (
            <div
              className={`mt-2 flex items-center justify-between border-t pt-2 px-2 ${
                isSanctuary ? 'border-white/10' : 'border-[var(--border-subtle)]'
              }`}
            >
              <span
                className={`inline-flex items-center gap-1.5 text-[11px] ${
                  isSanctuary ? 'text-stone-300' : 'text-[var(--text-secondary)]'
                }`}
              >
                <Clock className="h-3.5 w-3.5" />
                US Time Format
              </span>
              <div
                className={`inline-flex rounded-md p-0.5 text-[10.5px] font-mono ${
                  isSanctuary ? 'bg-black/30' : 'bg-[var(--bg-subtle)]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setUse24hClock(false)}
                  className={`rounded px-2 py-0.5 cursor-pointer ${
                    !use24hClock
                      ? 'bg-indigo-600 text-white font-semibold'
                      : isSanctuary
                        ? 'text-stone-400'
                        : 'text-[var(--text-secondary)]'
                  }`}
                >
                  12h
                </button>
                <button
                  type="button"
                  onClick={() => setUse24hClock(true)}
                  className={`rounded px-2 py-0.5 cursor-pointer ${
                    use24hClock
                      ? 'bg-indigo-600 text-white font-semibold'
                      : isSanctuary
                        ? 'text-stone-400'
                        : 'text-[var(--text-secondary)]'
                  }`}
                >
                  24h
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
