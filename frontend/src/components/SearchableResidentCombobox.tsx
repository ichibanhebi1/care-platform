import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Search, X } from 'lucide-react';

export interface SearchableResidentOption {
  id: string;
  label: string;
  sublabel?: string;
  searchText: string;
}

interface SearchableResidentComboboxProps {
  options: SearchableResidentOption[];
  value: string;
  onChange: (value: string) => void;
  allLabel?: string;
  placeholder?: string;
  className?: string;
}

export const SearchableResidentCombobox: React.FC<SearchableResidentComboboxProps> = ({
  options,
  value,
  onChange,
  allLabel = 'All Residents',
  placeholder = 'Search name, MRN, or room…',
  className = '',
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const selected = useMemo(
    () => options.find((o) => o.id === value) ?? null,
    [options, value]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options.slice(0, 60);
    return options.filter((o) => o.searchText.toLowerCase().includes(q)).slice(0, 60);
  }, [options, query]);

  return (
    <div ref={ref} className={`relative ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full min-w-[200px] items-center justify-between gap-2 rounded-lg border border-white/10 bg-[#121826] px-2.5 py-1.5 text-left text-xs text-white hover:border-indigo-400/50 cursor-pointer"
      >
        <span className="truncate">
          {selected ? `${selected.label}${selected.sublabel ? ` (${selected.sublabel})` : ''}` : allLabel}
        </span>
        <div className="flex items-center gap-1 shrink-0">
          {value && allLabel && (
            <span
              role="button"
              tabIndex={0}
              onClick={(e) => {
                e.stopPropagation();
                onChange('');
                setQuery('');
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.stopPropagation();
                  onChange('');
                  setQuery('');
                }
              }}
              className="rounded p-0.5 text-slate-400 hover:text-white"
              aria-label="Clear resident filter"
            >
              <X className="h-3 w-3" />
            </span>
          )}
          <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
        </div>
      </button>

      {open && (
        <div className="absolute left-0 top-full z-40 mt-1 w-72 rounded-xl border border-white/15 bg-[#0F1522] p-1.5 shadow-2xl">
          <div className="relative mb-1.5">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={placeholder}
              className="w-full rounded-lg border border-white/10 bg-[#151D2E] pl-8 pr-2.5 py-1.5 text-xs text-white placeholder-slate-500 focus:border-indigo-400 focus:outline-none"
            />
          </div>
          <div className="max-h-60 overflow-y-auto space-y-0.5 text-xs">
            {allLabel && (
              <button
                type="button"
                onClick={() => {
                  onChange('');
                  setQuery('');
                  setOpen(false);
                }}
                className={`w-full rounded-lg px-2.5 py-1.5 text-left cursor-pointer ${
                  !value ? 'bg-indigo-500/20 text-indigo-200 font-semibold' : 'text-slate-300 hover:bg-white/5'
                }`}
              >
                {allLabel}
              </button>
            )}
            {filtered.length === 0 ? (
              <div className="px-2.5 py-3 text-center text-[11px] text-slate-500">
                No matching residents
              </div>
            ) : (
              filtered.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  onClick={() => {
                    onChange(o.id);
                    setQuery('');
                    setOpen(false);
                  }}
                  className={`w-full rounded-lg px-2.5 py-1.5 text-left cursor-pointer ${
                    value === o.id
                      ? 'bg-indigo-500/20 text-indigo-100 font-semibold'
                      : 'text-slate-200 hover:bg-white/5'
                  }`}
                >
                  <div className="truncate">{o.label}</div>
                  {o.sublabel && (
                    <div className="font-mono text-[10px] text-slate-400 truncate">{o.sublabel}</div>
                  )}
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};
