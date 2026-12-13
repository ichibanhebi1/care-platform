import React from 'react';
import { AiDrawer } from './components/AiDrawer';
import { CommandPalette } from './components/CommandPalette';
import { LeftRail } from './components/LeftRail';
import { LoginSanctuary } from './components/LoginSanctuary';
import { TicketModal } from './components/TicketModal';
import { ToastStack } from './components/ToastStack';
import { TopWhisperBar } from './components/TopWhisperBar';
import { SymphonyProvider, useSymphony } from './context/SymphonyContext';
import { AdminRolesView } from './views/AdminRolesView';
import { EhrWorkspace } from './views/EhrWorkspace';
import {
  BillingView,
  CensusView,
  PropertyView,
} from './views/ModulePreviews';
import { PharmacyWorkspace } from './views/pharmacy/PharmacyWorkspace';
import { TodayView } from './views/TodayView';

const SymphonyShell: React.FC = () => {
  const { isAuthenticated, activeWorkspace } = useSymphony();

  if (!isAuthenticated) {
    return (
      <>
        <LoginSanctuary />
        <ToastStack />
      </>
    );
  }

  const renderCenterStage = () => {
    switch (activeWorkspace) {
      case 'today':
        return <TodayView />;
      case 'census':
        return <CensusView />;
      case 'ehr':
        return <EhrWorkspace />;
      case 'pharmacy':
        return <PharmacyWorkspace />;
      case 'property':
        return <PropertyView />;
      case 'billing':
        return <BillingView />;
      case 'admin':
        return <AdminRolesView />;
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
      <ToastStack />
    </div>
  );
};

export const App: React.FC = () => {
  return (
    <SymphonyProvider>
      <SymphonyShell />
    </SymphonyProvider>
  );
};

export default App;
