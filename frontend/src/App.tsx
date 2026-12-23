import React, { useEffect } from 'react';
import { AiDrawer } from './components/AiDrawer';
import { CommandPalette } from './components/CommandPalette';
import { LeftRail } from './components/LeftRail';
import { LoginSanctuary } from './components/LoginSanctuary';
import { TicketModal } from './components/TicketModal';
import { ToastStack } from './components/ToastStack';
import { TopWhisperBar } from './components/TopWhisperBar';
import { SymphonyProvider, useSymphony } from './context/SymphonyContext';
import { LiveAuthProvider, useLiveAuth } from './features/auth/LiveAuthContext';
import { LiveAuthSignInModal } from './features/auth/LiveAuthSignInCard';
import { ShiftLockOverlay } from './features/auth/ShiftLockOverlay';
import { CensusWorkspace } from './features/census/CensusWorkspace';
import { CrmWorkspace } from './features/crm/CrmWorkspace';
import { EmarWorkspace } from './features/emar/EmarWorkspace';
import { ResidentChartView } from './features/residents/ResidentChartView';
import { PlatformConsoleView } from './features/platform/PlatformConsoleView';
import { AdminRolesView } from './views/AdminRolesView';
import { UserSettingsTab } from './views/admin/AdminSubTabsPanels';
import {
  BillingView,
  PropertyView,
} from './views/ModulePreviews';
import { PharmacyWorkspace } from './views/pharmacy/PharmacyWorkspace';
import { TodayView } from './views/TodayView';
import { VitalsReportsView } from './views/VitalsReportsView';

const SymphonyShell: React.FC = () => {
  const {
    isAuthenticated,
    activeWorkspace,
    activePropertyId,
    syncLiveProfileToShell,
    setCommandPaletteOpen,
    setAiDrawerOpen,
    pushToast,
    previewUser,
    exitPreviewUser,
    personalProfileDrawerOpen,
    setPersonalProfileDrawerOpen,
    activeStaff,
  } = useSymphony();
  const { isLiveAuthenticated, isLocked, profile, lockTerminal, setSignInModalOpen } =
    useLiveAuth();

  useEffect(() => {
    if (!previewUser) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        exitPreviewUser();
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [previewUser, exitPreviewUser]);

  useEffect(() => {
    if (isLiveAuthenticated && profile && !isAuthenticated) {
      syncLiveProfileToShell(profile);
    }
  }, [isLiveAuthenticated, profile, isAuthenticated, syncLiveProfileToShell]);

  // Unified Ctrl+L global lock shortcut routed directly to LiveAuthContext.lockTerminal()
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        if (!isAuthenticated || isLocked) return;
        setCommandPaletteOpen(false);
        setAiDrawerOpen(false);
        if (isLiveAuthenticated) {
          void lockTerminal().catch((err) => {
            pushToast({
              title: 'Unable to lock terminal',
              detail: err instanceof Error ? err.message : 'Lock request failed.',
              tone: 'coral',
            });
          });
        } else {
          setSignInModalOpen(true);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isAuthenticated,
    isLiveAuthenticated,
    isLocked,
    lockTerminal,
    pushToast,
    setAiDrawerOpen,
    setCommandPaletteOpen,
    setSignInModalOpen,
  ]);

  if (!isAuthenticated) {
    return (
      <>
        <LoginSanctuary />
        <ShiftLockOverlay />
        <LiveAuthSignInModal />
        <ToastStack />
      </>
    );
  }

  const renderCenterStage = () => {
    switch (activeWorkspace) {
      case 'today':
        return <TodayView />;
      case 'census':
        return <CensusWorkspace />;
      case 'ehr':
        return <ResidentChartView />;
      case 'emar':
        return <EmarWorkspace />;
      case 'pharmacy':
        return <PharmacyWorkspace />;
      case 'crm':
        return <CrmWorkspace />;
      case 'property':
        return <PropertyView />;
      case 'billing':
        return <BillingView />;
      case 'admin':
      case 'audit':
        return <AdminRolesView />;
      case 'platform':
        return <PlatformConsoleView />;
      case 'vitals-reports':
        return <VitalsReportsView facilityId={activePropertyId || 'all'} />;
      default:
        return <TodayView />;
    }
  };

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)] transition-colors duration-200">
      {/* HIPAA-Safe Read-Only Preview Mode Banner */}
      {previewUser && (
        <div className="z-40 flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-400/40 bg-amber-500/15 px-4 py-1.5 text-xs text-amber-100">
          <div className="flex items-center gap-2 min-w-0">
            <span className="rounded bg-amber-500/30 px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase text-amber-200">
              Preview Mode
            </span>
            <span className="truncate">
              Previewing HUD as <strong>{previewUser.fullName}</strong> ({previewUser.role}) · Read-Only UI Simulation — Real identity:{' '}
              <span className="font-mono">{profile?.email ?? activeStaff.email}</span>
            </span>
          </div>
          <button
            type="button"
            onClick={exitPreviewUser}
            className="shrink-0 rounded-lg border border-amber-300/40 bg-amber-500/25 px-2.5 py-1 text-[11px] font-semibold text-amber-50 hover:bg-amber-500/40 cursor-pointer"
          >
            Exit Preview (Esc)
          </button>
        </div>
      )}

      {/* Zone 1: Always-On Top Whisper Bar */}
      <TopWhisperBar />

      {/* Main Workspace Frame: Zone 2 (Slim Left Rail) + Zone 3 (Center Stage + Slide-Out Right Lyric Drawer) */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <LeftRail />

        <main
          className="sanctuary-grain relative min-w-0 flex-1 overflow-y-auto"
          onSubmitCapture={(e) => {
            if (!previewUser) return;
            e.preventDefault();
            e.stopPropagation();
            pushToast({
              title: 'Read-Only Preview Mode',
              detail: 'Preview Mode is read-only — exit preview to perform actions as your own account.',
              tone: 'amber',
            });
          }}
          onClickCapture={(e) => {
            if (!previewUser) return;
            const targetEl = (e.target as HTMLElement | null)?.closest('button');
            if (!targetEl) return;
            const isSubmitBtn = targetEl.getAttribute('type') === 'submit';
            const label = (targetEl.textContent || '').trim().toLowerCase();
            const isWriteAction =
              isSubmitBtn ||
              /\b(save|create|provision|administer|give|hold|refuse|approve|decline|delete|deactivate|archive|claim|release|assign|update|submit|revert|sign)\b/.test(
                label
              );
            if (isWriteAction && !targetEl.hasAttribute('data-preview-allow')) {
              e.preventDefault();
              e.stopPropagation();
              pushToast({
                title: 'Read-Only Preview Mode',
                detail: 'Preview Mode is read-only — exit preview to perform actions as your own account.',
                tone: 'amber',
              });
            }
          }}
        >
          {renderCenterStage()}
        </main>

        <AiDrawer />
      </div>

      {/* Personal Profile & Preferences Slide-Over Drawer (Global Personal Account) */}
      {personalProfileDrawerOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs"
          onClick={() => setPersonalProfileDrawerOpen(false)}
        >
          <aside
            onClick={(e) => e.stopPropagation()}
            className="flex h-full w-full max-w-4xl flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-2xl"
          >
            <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-6 py-4">
              <div>
                <h2 className="text-base font-semibold text-[var(--text-primary)]">
                  My Profile &amp; Preferences
                </h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  Global Personal Account · Theme, Locale, Shift PIN, Password &amp; WebAuthn
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPersonalProfileDrawerOpen(false)}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                Close
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-6">
              <UserSettingsTab />
            </div>
          </aside>
        </div>
      )}

      {/* Global Overlays */}
      <CommandPalette />
      <TicketModal />
      <ShiftLockOverlay />
      <LiveAuthSignInModal />
      <ToastStack />
    </div>
  );
};

export const App: React.FC = () => {
  return (
    <LiveAuthProvider>
      <SymphonyProvider>
        <SymphonyShell />
      </SymphonyProvider>
    </LiveAuthProvider>
  );
};

export default App;
