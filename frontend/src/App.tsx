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
import { EmarWorkspace } from './features/emar/EmarWorkspace';
import { PlatformConsoleView } from './features/platform/PlatformConsoleView';
import { AdminRolesView } from './views/AdminRolesView';
import { EhrWorkspace } from './views/EhrWorkspace';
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
  } = useSymphony();
  const { isLiveAuthenticated, isLocked, profile, lockTerminal, setSignInModalOpen } =
    useLiveAuth();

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
        return <EhrWorkspace />;
      case 'emar':
        return <EmarWorkspace />;
      case 'pharmacy':
        return <PharmacyWorkspace />;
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
      {/* Zone 1: Always-On Top Whisper Bar */}
      <TopWhisperBar />

      {/* Main Workspace Frame: Zone 2 (Slim Left Rail) + Zone 3 (Center Stage + Slide-Out Right Lyric Drawer) */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <LeftRail />

        <main className="sanctuary-grain relative min-w-0 flex-1 overflow-y-auto">
          {renderCenterStage()}
        </main>

        <AiDrawer />
      </div>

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
