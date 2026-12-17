import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  BedDouble,
  ClipboardCheck,
  CreditCard,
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
import type { CareLevel, WorkspaceId } from '../types';

interface PaletteAction {
  id: string;
  group: 'Residents' | 'Workspaces' | 'Quick Actions' | 'Care Levels';
  title: string;
  subtitle: string;
  icon: React.ReactNode;
  run: () => void;
}

export const CommandPalette: React.FC = () => {
  const {
    isCommandPaletteOpen,
    setCommandPaletteOpen,
    residents,
    openResidentChart,
    setActiveWorkspace,
    openAdminTab,
    activeRole,
    featureFlags,
    isActivePropertyClinical,
    openTicketModal,
    setAiDrawerOpen,
    setCareLevel,
    signOut,
    t,
  } = useSymphony();
  const { isLiveAuthenticated, lockTerminal, logout: logoutLive, setSignInModalOpen } =
    useLiveAuth();

  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isCommandPaletteOpen) {
      setQuery('');
      setSelectedIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [isCommandPaletteOpen]);

  const allActions = useMemo<PaletteAction[]>(() => {
    const items: PaletteAction[] = [];

    residents.forEach((r) => {
      items.push({
        id: `res-${r.id}`,
        group: 'Residents',
        title: `${r.displayName}`,
        subtitle: `${r.room} · ${r.careLevel} · ${r.primaryDiagnosis}`,
        icon: <Activity className="h-4 w-4 text-[var(--accent-primary)]" />,
        run: () => openResidentChart(r.id, 'emar'),
      });
    });

    const wsDefs: Array<{
      id: WorkspaceId;
      label: string;
      desc: string;
      icon: React.ReactNode;
      allowed: boolean;
    }> = [
      { id: 'today', label: `${t.nav.today} — ${t.emarHub.todayNavSub}`, desc: 'Live Shift Action Desk & Due Med Pass', icon: <Sun className="h-4 w-4 text-[var(--accent-warm)]" />, allowed: true },
      { id: 'census', label: `${isActivePropertyClinical ? t.emarHub.residentsNavLabel : t.platformHud.unitsTenantsNav} — ${isActivePropertyClinical ? t.emarHub.residentsNavSub : t.platformHud.unitsTenantsSub}`, desc: 'Unit board, roster, admissions & turns', icon: <BedDouble className="h-4 w-4 text-[var(--text-secondary)]" />, allowed: activeRole.permissions.workspaces.census },
      { id: 'ehr', label: `${t.emarHub.ehrAssessmentsNavLabel} — ${t.emarHub.ehrAssessmentsNavSub}`, desc: 'Assessments, Care Plans, Vitals & Progress Notes', icon: <Activity className="h-4 w-4 text-[var(--accent-primary)]" />, allowed: isActivePropertyClinical && featureFlags.ENABLE_EHR && activeRole.permissions.workspaces.ehr },
      { id: 'emar', label: `${t.emarHub.navLabel} — ${t.emarHub.navSub}`, desc: 'Receive Meds, Active Orders & MAR History Grid', icon: <ClipboardCheck className="h-4 w-4 text-indigo-400" />, allowed: isActivePropertyClinical && featureFlags.ENABLE_EMAR && Boolean(activeRole.permissions.workspaces.emar ?? activeRole.permissions.workspaces.ehr) },
      { id: 'pharmacy', label: `${t.emarHub.pharmacyVaultNavLabel} — ${t.emarHub.pharmacyVaultNavSub}`, desc: 'Stock, cycle-fill, narcotics counts & HL7/NCPDP feeds', icon: <Pill className="h-4 w-4 text-purple-400" />, allowed: isActivePropertyClinical && featureFlags.ENABLE_PHARMACY && activeRole.permissions.workspaces.pharmacy },
      { id: 'property', label: `${isActivePropertyClinical ? t.emarHub.maintenanceTicketsNavLabel : t.platformHud.maintenanceTurnsNav} — ${isActivePropertyClinical ? t.emarHub.operationsNavSub : t.platformHud.maintenanceTurnsSub}`, desc: 'Work orders, maintenance & make-ready turns', icon: <Wrench className="h-4 w-4 text-[var(--accent-warm)]" />, allowed: featureFlags.ENABLE_PROPERTY && activeRole.permissions.workspaces.property },
      { id: 'billing', label: `${t.nav.billing} — ${t.nav.billingSub}`, desc: 'SOX ledger & monthly resident billing', icon: <CreditCard className="h-4 w-4 text-[var(--accent-primary)]" />, allowed: featureFlags.ENABLE_BILLING && activeRole.permissions.workspaces.billing },
      { id: 'admin', label: `${t.nav.admin} — ${t.nav.adminSub}`, desc: 'Staff, RBAC Matrix, AI Theme Studio & BYOAI', icon: <Shield className="h-4 w-4 text-[var(--accent-success)]" />, allowed: activeRole.permissions.canManageUsers || activeRole.permissions.canManageRoles },
    ];

    wsDefs
      .filter((w) => w.allowed)
      .forEach((w) => {
        items.push({
          id: `ws-${w.id}`,
          group: 'Workspaces',
          title: w.label,
          subtitle: w.desc,
          icon: w.icon,
          run: () => setActiveWorkspace(w.id),
        });
      });

    if (featureFlags.ENABLE_TICKETING) {
      items.push({
        id: 'act-ticket',
        group: 'Quick Actions',
        title: 'Create Universal Cross-Module Ticket',
        subtitle: 'Route maintenance, pharmacy, or clinical issue',
        icon: <Plus className="h-4 w-4 text-[var(--accent-primary)]" />,
        run: () => openTicketModal({ defaultModule: 'property' }),
      });
    }
    items.push({
      id: 'act-lyric',
      group: 'Quick Actions',
      title: 'Open Lyric Companion Drawer',
      subtitle: 'Context on Screen, AI staging sign-off, and PQC reports',
      icon: <Sparkles className="h-4 w-4 text-[var(--accent-warm)]" />,
      run: () => setAiDrawerOpen(true),
    });
    if (activeRole.permissions.canManageRoles || activeRole.permissions.canManageUsers) {
      items.push({
        id: 'act-theme-studio',
        group: 'Quick Actions',
        title: 'Open Appearance & AI Theme Studio',
        subtitle: 'Switch presets or synthesize a custom theme from natural language',
        icon: <Palette className="h-4 w-4 text-[var(--accent-primary)]" />,
        run: () => openAdminTab('appearance'),
      });
      items.push({
        id: 'act-byoai',
        group: 'Quick Actions',
        title: 'Open BYOAI Providers & Privacy Airlock',
        subtitle: 'Manage Gemini, Claude, OpenAI, Grok, NIM, Ollama & PHI tokenization',
        icon: <Shield className="h-4 w-4 text-[var(--accent-success)]" />,
        run: () => openAdminTab('byoai'),
      });
    }
    items.push({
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
    items.push({
      id: 'act-signout',
      group: 'Quick Actions',
      title: 'Sign Out to Staff Gateway',
      subtitle: 'End current session completely',
      icon: <LogOut className="h-4 w-4 text-[var(--text-secondary)]" />,
      run: () => {
        void logoutLive().finally(() => signOut());
      },
    });

    (['IL', 'AL', 'MC', 'SNF'] as CareLevel[]).forEach((lvl) => {
      items.push({
        id: `lvl-${lvl}`,
        group: 'Care Levels',
        title: `Switch Facility View → ${lvl} Preset`,
        subtitle: `Adapt HUD density & wing highlights for ${lvl}`,
        icon: <BedDouble className="h-4 w-4 text-[var(--accent-success)]" />,
        run: () => setCareLevel(lvl),
      });
    });

    return items;
  }, [
    activeRole,
    featureFlags,
    isLiveAuthenticated,
    lockTerminal,
    logoutLive,
    openAdminTab,
    openResidentChart,
    openTicketModal,
    residents,
    setActiveWorkspace,
    setAiDrawerOpen,
    setCareLevel,
    setSignInModalOpen,
    signOut,
    t,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allActions;
    return allActions.filter(
      (a) =>
        a.title.toLowerCase().includes(q) ||
        a.subtitle.toLowerCase().includes(q) ||
        a.group.toLowerCase().includes(q)
    );
  }, [allActions, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  if (!isCommandPaletteOpen) return null;

  const execute = (action: PaletteAction) => {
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
                setSelectedIndex((i) => Math.min(filtered.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIndex((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter' && filtered[selectedIndex]) {
                e.preventDefault();
                execute(filtered[selectedIndex]);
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
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-xs text-[var(--text-muted)]">
              No synthetic residents or actions matching &ldquo;{query}&rdquo;.
            </div>
          ) : (
            filtered.map((item, idx) => (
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
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] border border-[var(--border-subtle)]">
                    {item.group}
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                </div>
              </button>
            ))
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 py-2 text-[11px] text-[var(--text-muted)]">
          <span>↑↓ Navigate · Enter to open · Alt+L Lock · Esc Close</span>
          <span className="font-mono text-[10px]">Symphony Command Palette</span>
        </div>
      </div>
    </div>
  );
};
