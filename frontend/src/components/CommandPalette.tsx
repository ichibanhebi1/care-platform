import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  ClipboardCheck,
  CreditCard,
  LayoutGrid,
  Lock,
  LogOut,
  Palette,
  Pill,
  Plus,
  Search,
  Shield,
  Sparkles,
  Sun,
  Wrench,
  X,
} from 'lucide-react';
import { useSymphony } from '../context/SymphonyContext';
import { useLiveAuth } from '../features/auth/LiveAuthContext';
import {
  fetchGlobalSearch,
  type SearchMedication,
  type SearchModule,
  type SearchPendingOrder,
  type SearchResident,
} from '../api';
import type { WorkspaceId } from '../types';

const DEBOUNCE_MS = 200;

interface PaletteItem {
  id: string;
  group: 'Residents' | 'Medications' | 'Unreviewed / Pending Orders' | 'Modules' | 'Quick Actions';
  title: string;
  subtitle: string;
  line3?: string; // third truncated line (e.g. medication instructions preview)
  badge?: string; // legacy single badge
  badgeCls?: string;
  badges?: Array<{ label: string; cls: string }>; // multiple chips (meds row)
  icon: React.ReactNode;
  run: () => void;
}

export const CommandPalette: React.FC = () => {
  const {
    isCommandPaletteOpen,
    setCommandPaletteOpen,
    setActiveWorkspace,
    setEmarActiveTab,
    setEmarsTargetResidentId,
    setEmarsSearchTerm,
    setEmarsScheduleOrderId,
    setEmarsPendingOrderId,
    setCensusTargetResidentId,
    activeRole,
    featureFlags,
    isActivePropertyClinical,
    openTicketModal,
    openAdminTab,
    setAiDrawerOpen,
    setCareLevel,
    signOut,
    getApiClientContext,
    t,
  } = useSymphony();
  const { isLiveAuthenticated, lockTerminal, logout: logoutLive, setSignInModalOpen } =
    useLiveAuth();

  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [results, setResults] = useState<{
    residents: SearchResident[];
    medications: SearchMedication[];
    pending_orders?: SearchPendingOrder[];
    modules: SearchModule[];
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isCommandPaletteOpen) {
      setQuery('');
      setDebounced('');
      setResults(null);
      setSelectedIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [isCommandPaletteOpen]);

  // Debounce the query before hitting the search endpoint (200 ms).
  useEffect(() => {
    const handle = window.setTimeout(() => setDebounced(query.trim()), DEBOUNCE_MS);
    return () => window.clearTimeout(handle);
  }, [query]);

  useEffect(() => {
    if (!debounced) {
      setResults(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const ctx = getApiClientContext();
    if (!ctx?.authToken) {
      setLoading(false);
      setResults(null);
      return;
    }
    fetchGlobalSearch(debounced, ctx)
      .then((r) => {
        if (cancelled) return;
        setResults({
          residents: r.data.residents,
          medications: r.data.medications,
          pending_orders: r.data.pending_orders ?? [],
          modules: r.data.modules,
        });
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setLoading(false);
        setResults(null);
      });
    return () => {
      cancelled = true;
    };
  }, [debounced, getApiClientContext]);

  const items = useMemo<PaletteItem[]>(() => {
    const build: PaletteItem[] = [];

    (results?.residents ?? []).forEach((r) => {
      const hasOccupiedRoom = Boolean(r.room);
      const statusLabel =
        !hasOccupiedRoom
          ? r.status && r.status !== 'active'
            ? r.status.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
            : 'Unassigned Unit'
          : null;
      const subtitle =
        [r.mrn, r.room, r.wing, !hasOccupiedRoom ? r.facility : null].filter(Boolean).join(' · ') ||
        'Resident';
      const badges: Array<{ label: string; cls: string }> = [];
      if (statusLabel) {
        badges.push({
          label: statusLabel,
          cls: 'border-amber-400/35 bg-amber-500/15 text-amber-200',
        });
      }
      if (r.mrn) {
        badges.push({
          label: r.mrn,
          cls: 'border-white/10 bg-white/[0.04] text-[var(--text-primary)]',
        });
      }
      build.push({
        id: `res-${r.id}`,
        group: 'Residents',
        title: r.preferred_name ? `"${r.preferred_name}" ${r.name}` : r.name,
        subtitle,
        badges: badges.length > 0 ? badges : undefined,
        badge: r.mrn ?? undefined,
        icon: <Activity className="h-4 w-4 text-[var(--accent-primary)]" />,
        run: () => {
          setCommandPaletteOpen(false);
          setActiveWorkspace('census');
          setCensusTargetResidentId(r.id);
        },
      });
    });

    (results?.medications ?? []).forEach((m) => {
      const controlled = Boolean(m.is_controlled && m.dea_schedule);
      const timePart = m.schedules?.length ? m.schedules.join(', ') : '';
      const dayPart = m.weekly_weekdays?.length
        ? m.weekly_weekdays.join(', ')
        : m.frequency ?? '';
      const scheduleStr = [dayPart, timePart].filter(Boolean).join(' · ');
      const subtitle = [
        m.resident_name ?? 'Resident',
        m.resident_mrn,
        scheduleStr,
      ]
        .filter(Boolean)
        .join(' · ');
      const line3 = m.instructions
        ? `${m.instructions.slice(0, 60)}${m.instructions.length > 60 ? '…' : ''}`
        : undefined;
      const badges: Array<{ label: string; cls: string }> = [];
      if (m.rx_number) {
        badges.push({
          label: `Rx ${m.rx_number}`,
          cls: 'border-indigo-400/30 bg-indigo-500/15 text-indigo-200',
        });
      }
      if (m.status) {
        badges.push({
          label: String(m.status).charAt(0).toUpperCase() + String(m.status).slice(1),
          cls: 'border-white/10 bg-white/[0.04] text-[var(--text-primary)]',
        });
      }
      if (controlled && m.dea_schedule) {
        badges.push({
          label: `DEA ${m.dea_schedule}`,
          cls: 'border-rose-500/30 bg-rose-500/15 text-rose-200',
        });
      }
      if (m.vitals_hold_rule) {
        badges.push({
          label: 'Hold Rule',
          cls: 'border-amber-500/30 bg-amber-500/15 text-amber-200',
        });
      }
      build.push({
        id: `med-${m.order_id}`,
        group: 'Medications',
        title: [
          m.medication_name,
          m.strength ? m.strength : '',
          m.route ? m.route : '',
        ]
          .filter(Boolean)
          .join(' '),
        subtitle,
        line3,
        badges: badges.length > 0 ? badges : undefined,
        badge: m.rx_number ? `Rx ${m.rx_number}` : undefined,
        badgeCls: controlled ? 'border-rose-500/35 bg-rose-500/15 text-rose-200' : undefined,
        icon: <Pill className="h-4 w-4 text-[var(--accent-primary)]" />,
        run: () => {
          setCommandPaletteOpen(false);
          setActiveWorkspace('emar');
          setEmarActiveTab('orders');
          if (m.resident_id) setEmarsTargetResidentId(m.resident_id);
          if (m.medication_name) setEmarsSearchTerm(m.medication_name);
          if (m.order_id) setEmarsScheduleOrderId(m.order_id);
        },
      });
    });

    (results?.pending_orders ?? []).forEach((p) => {
      const isUnmatched = p.raw_status === 'unmatched' || p.status === 'Unmatched';
      const controlled = Boolean(p.is_controlled && p.dea_schedule);
      const subtitle = [
        p.resident_name ?? 'Unmatched Resident',
        p.mrn,
        p.source_pharmacy,
      ]
        .filter(Boolean)
        .join(' · ');
      const line3 = p.instructions
        ? `${p.instructions.slice(0, 65)}${p.instructions.length > 65 ? '…' : ''}`
        : undefined;
      const badges: Array<{ label: string; cls: string }> = [
        {
          label: isUnmatched ? 'Unmatched' : 'Pending Review',
          cls: isUnmatched
            ? 'border-rose-500/35 bg-rose-500/15 text-rose-200'
            : 'border-amber-400/35 bg-amber-500/15 text-amber-200',
        },
      ];
      if (p.rx_number) {
        badges.push({
          label: `Rx ${p.rx_number}`,
          cls: 'border-indigo-400/30 bg-indigo-500/15 text-indigo-200',
        });
      }
      if (controlled && p.dea_schedule) {
        badges.push({
          label: `DEA ${p.dea_schedule}`,
          cls: 'border-rose-500/30 bg-rose-500/15 text-rose-200',
        });
      }
      build.push({
        id: `pending-${p.id}`,
        group: 'Unreviewed / Pending Orders',
        title: [p.medication_name, p.strength ?? '', p.route ?? ''].filter(Boolean).join(' '),
        subtitle,
        line3,
        badges,
        badge: p.rx_number ? `Rx ${p.rx_number}` : p.status,
        icon: <ClipboardCheck className="h-4 w-4 text-amber-400" />,
        run: () => {
          setCommandPaletteOpen(false);
          setActiveWorkspace('emar');
          setEmarActiveTab('receive-meds');
          setEmarsPendingOrderId(p.id);
        },
      });
    });

    const wsDefs: Array<{
      id: WorkspaceId;
      label: string;
      desc: string;
      icon: React.ReactNode;
      allowed: boolean;
    }> = [
      {
        id: 'today',
        label: `${t.nav.today} — ${t.emarHub.todayNavSub}`,
        desc: 'Live Shift Action Desk & Due Med Pass',
        icon: <Sun className="h-4 w-4 text-[var(--accent-warm)]" />,
        allowed: true,
      },
      {
        id: 'census',
        label: `${isActivePropertyClinical ? t.emarHub.residentsNavLabel : t.platformHud.unitsTenantsNav} — ${isActivePropertyClinical ? t.emarHub.residentsNavSub : t.platformHud.unitsTenantsSub}`,
        desc: 'Unit board, roster, admissions & turns',
        icon: <LayoutGrid className="h-4 w-4 text-[var(--text-secondary)]" />,
        allowed: activeRole.permissions.workspaces.census,
      },
      {
        id: 'ehr',
        label: `${t.emarHub.ehrAssessmentsNavLabel} — ${t.emarHub.ehrAssessmentsNavSub}`,
        desc: 'Assessments, Care Plans, Vitals & Progress Notes',
        icon: <Activity className="h-4 w-4 text-[var(--accent-primary)]" />,
        allowed: isActivePropertyClinical && featureFlags.ENABLE_EHR && activeRole.permissions.workspaces.ehr,
      },
      {
        id: 'emar',
        label: `${t.emarHub.navLabel} — ${t.emarHub.navSub}`,
        desc: 'Receive Meds, Active Orders & MAR History Grid',
        icon: <ClipboardCheck className="h-4 w-4 text-indigo-400" />,
        allowed: isActivePropertyClinical && featureFlags.ENABLE_EMAR && Boolean(activeRole.permissions.workspaces.emar ?? activeRole.permissions.workspaces.ehr),
      },
      {
        id: 'pharmacy',
        label: `${t.emarHub.pharmacyVaultNavLabel} — ${t.emarHub.pharmacyVaultNavSub}`,
        desc: 'Stock, cycle-fill, narcotics counts & HL7/NCPDP feeds',
        icon: <Pill className="h-4 w-4 text-purple-400" />,
        allowed: isActivePropertyClinical && featureFlags.ENABLE_PHARMACY && activeRole.permissions.workspaces.pharmacy,
      },
      {
        id: 'property',
        label: `${isActivePropertyClinical ? t.emarHub.maintenanceTicketsNavLabel : t.platformHud.maintenanceTurnsNav} — ${isActivePropertyClinical ? t.emarHub.operationsNavSub : t.platformHud.maintenanceTurnsSub}`,
        desc: 'Work orders, maintenance & make-ready turns',
        icon: <Wrench className="h-4 w-4 text-[var(--accent-warm)]" />,
        allowed: featureFlags.ENABLE_PROPERTY && activeRole.permissions.workspaces.property,
      },
      {
        id: 'billing',
        label: `${t.nav.billing} — ${t.nav.billingSub}`,
        desc: 'SOX ledger & monthly resident billing',
        icon: <CreditCard className="h-4 w-4 text-[var(--accent-primary)]" />,
        allowed: featureFlags.ENABLE_BILLING && activeRole.permissions.workspaces.billing,
      },
      {
        id: 'admin',
        label: `${t.nav.admin} — ${t.nav.adminSub}`,
        desc: 'Staff, RBAC Matrix, AI Theme Studio & BYOAI',
        icon: <Shield className="h-4 w-4 text-[var(--accent-success)]" />,
        allowed: activeRole.permissions.canManageUsers || activeRole.permissions.canManageRoles,
      },
    ];

    wsDefs.filter((w) => w.allowed).forEach((w) => {
      build.push({
        id: `ws-${w.id}`,
        group: 'Modules',
        title: w.label,
        subtitle: w.desc,
        icon: w.icon,
        run: () => {
          setCommandPaletteOpen(false);
          setActiveWorkspace(w.id);
          if (w.id === 'emar') setEmarActiveTab('orders');
        },
      });
    });

    if (featureFlags.ENABLE_TICKETING) {
      build.push({
        id: 'act-ticket',
        group: 'Quick Actions',
        title: 'Create Universal Cross-Module Ticket',
        subtitle: 'Route maintenance, pharmacy, or clinical issue',
        icon: <Plus className="h-4 w-4 text-[var(--accent-primary)]" />,
        run: () => openTicketModal({ defaultModule: 'property' }),
      });
    }
    build.push({
      id: 'act-lyric',
      group: 'Quick Actions',
      title: 'Open Lyric Companion Drawer',
      subtitle: 'Context on Screen, AI staging sign-off, and PQC reports',
      icon: <Sparkles className="h-4 w-4 text-[var(--accent-warm)]" />,
      run: () => setAiDrawerOpen(true),
    });
    if (activeRole.permissions.canManageRoles || activeRole.permissions.canManageUsers) {
      build.push({
        id: 'act-theme-studio',
        group: 'Quick Actions',
        title: 'Open Appearance & AI Theme Studio',
        subtitle: 'Switch presets or synthesize a custom theme from natural language',
        icon: <Palette className="h-4 w-4 text-[var(--accent-primary)]" />,
        run: () => openAdminTab('appearance'),
      });
      build.push({
        id: 'act-byoai',
        group: 'Quick Actions',
        title: 'Open BYOAI Providers & Privacy Airlock',
        subtitle: 'Manage Gemini, Claude, OpenAI, Grok, NIM, Ollama & PHI tokenization',
        icon: <Shield className="h-4 w-4 text-[var(--accent-success)]" />,
        run: () => openAdminTab('byoai'),
      });
    }
    build.push({
      id: 'act-lock',
      group: 'Quick Actions',
      title: 'Lock Terminal (Ctrl+L)',
      subtitle: 'Lock active terminal and open Live Active Shift Roster',
      icon: <Lock className="h-4 w-4 text-[var(--accent-warm)]" />,
      run: () => {
        if (isLiveAuthenticated) {
          void lockTerminal();
        } else {
          setSignInModalOpen(true);
        }
      },
    });
    build.push({
      id: 'act-signout',
      group: 'Quick Actions',
      title: 'Sign Out to Staff Gateway',
      subtitle: 'End current session completely',
      icon: <LogOut className="h-4 w-4 text-[var(--text-secondary)]" />,
      run: () => {
        void logoutLive().finally(() => signOut());
      },
    });

    return build;
  }, [
    activeRole,
    featureFlags,
    isLiveAuthenticated,
    lockTerminal,
    logoutLive,
    openAdminTab,
    openTicketModal,
    results,
    setActiveWorkspace,
    setEmarActiveTab,
    setEmarsSearchTerm,
    setEmarsScheduleOrderId,
    setEmarsPendingOrderId,
    setCensusTargetResidentId,
    setEmarsTargetResidentId,
    setAiDrawerOpen,
    openAdminTab,
    setCareLevel,
    setSignInModalOpen,
    signOut,
    t,
  ]);

  const ordered = useMemo<PaletteItem[]>(() => {
    const q = debounced.trim().toLowerCase();
    const list = items.filter(
      (a) =>
        !q ||
        a.group === 'Residents' ||
        a.group === 'Medications' ||
        a.group === 'Unreviewed / Pending Orders' ||
        a.title.toLowerCase().includes(q) ||
        a.subtitle.toLowerCase().includes(q) ||
        (a.line3 ?? '').toLowerCase().includes(q) ||
        a.group.toLowerCase().includes(q) ||
        (a.badge ?? '').toLowerCase().includes(q)
    );
    const groupOrder: Record<string, number> = {
      Residents: 0,
      Medications: 1,
      'Unreviewed / Pending Orders': 2,
      Modules: 3,
      'Quick Actions': 4,
    };
    return [...list].sort(
      (a, b) => groupOrder[a.group] - groupOrder[b.group] || a.title.localeCompare(b.title)
    );
  }, [items, debounced]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [debounced]);

  if (!isCommandPaletteOpen) return null;

  const execute = (action: PaletteItem) => {
    setCommandPaletteOpen(false);
    action.run();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/55 pt-[12vh] px-4 backdrop-blur-xs"
      onClick={() => setCommandPaletteOpen(false)}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-[var(--border-subtle)] px-4 py-3.5">
          <Search className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIndex((i) => Math.min(ordered.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIndex((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter' && ordered[selectedIndex]) {
                e.preventDefault();
                execute(ordered[selectedIndex]);
              } else if (e.key === 'Escape') {
                setCommandPaletteOpen(false);
              }
            }}
            placeholder={t.topBar.searchPlaceholder}
            className="flex-1 bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(false)}
            className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-96 overflow-y-auto p-2">
          {loading ? (
            <div className="py-10 text-center text-xs text-[var(--text-muted)]">Searching&hellip;</div>
          ) : ordered.length === 0 ? (
            <div className="py-10 text-center text-xs text-[var(--text-muted)]">
              No results matching &ldquo;{query}&rdquo;.
            </div>
          ) : (
            ordered.map((item: PaletteItem, idx: number) => {
              const showHeader = idx === 0 || ordered[idx - 1]?.group !== item.group;
              return (
                <>
                  {showHeader && (
                    <div className="mx-2 mb-1 mt-2 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      {item.group}
                    </div>
                  )}
                  <button
                    key={item.id}
                    type="button"
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => execute(item)}
                    className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left transition cursor-pointer ${
                      idx === selectedIndex
                        ? 'bg-[var(--accent-primary-soft)]'
                        : 'hover:bg-[var(--bg-subtle)]'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
                        {item.icon}
                      </div>
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                          {item.title}
                        </div>
                        <div className="text-[11px] text-[var(--text-secondary)] truncate">
                          {item.subtitle}
                        </div>
                        {item.line3 && (
                          <div className="text-[10px] text-[var(--text-muted)] truncate">
                            {item.line3}
                          </div>
                        )}
                      </div>
                      {item.badges ? (
                        <div className="flex gap-1 shrink-0">
                          {item.badges.map((b, bi) => (
                            <span
                              key={bi}
                              className={`rounded border px-1.5 py-0.5 text-[9px] font-semibold ${b.cls}`}
                            >
                              {b.label}
                            </span>
                          ))}
                        </div>
                      ) : item.badge ? (
                        <span className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                          item.badgeCls ??
                          'border-white/10 bg-white/[0.04] text-[var(--text-primary)]'
                        }`}>
                          {item.badge}
                        </span>
                      ) : null}
                    </div>
                    <ArrowRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  </button>
                </>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 py-2 text-[11px] text-[var(--text-muted)]">
          <span>↑↓ Navigate · Enter to open · Esc Close</span>
          <span className="font-mono text-[10px]">Symphony Command Palette</span>
        </div>
      </div>
    </div>
  );
};
