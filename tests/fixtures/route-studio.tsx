import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import '../../src/index.css';
import RouteStudioPanel from '../../src/components/routes/RouteStudioPanel';
import WorkspaceShell from '../../src/components/WorkspaceShell';
import type { WorkspaceNavItem } from '../../src/components/BottomNav';
import AccountPrivacyModal from '../../src/components/AccountPrivacyModal';
import FeedbackProvider from '../../src/components/ui/FeedbackProvider';
import { AccessContext } from '../../src/lib/access';
import { DEMO_BAGUIO_RACE, ensureDemoCoursesSeeded } from '../../src/lib/routes/routeStore';
import { useWorkspaceHeader, WorkspaceHeaderProvider } from '../../src/lib/workspaceHeader';
import type { WorkspaceMode } from '../../src/lib/workspaceModes';
import type { UserProfile } from '../../src/types';
import {
  CalendarDays,
  Flag,
  LayoutGrid,
  MapPinned,
  Moon,
  Sun,
  Timer,
  Tv,
} from 'lucide-react';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') === 'light' ? 'light' : 'dark';
const emptyRaces = params.get('emptyRaces') === '1';
const seedDemo = params.get('seedDemo') === '1';
const embedded = params.get('embedded') === '1';
document.documentElement.classList.toggle('dark', theme === 'dark');

if (seedDemo && !emptyRaces) {
  void ensureDemoCoursesSeeded(true);
}

const fixtureProfile: UserProfile = {
  uid: 'demo-organizer',
  email: 'director@racepulseph.test',
  displayName: 'Patrick Josh Anedez',
  nickname: 'Patrick',
  role: 'admin',
  approved: true,
  createdAt: '2026-10-01T00:00:00Z',
};

const accessValue = {
  can: () => true,
  inScope: () => true,
  authority: false,
  ready: true,
  suspended: false,
  state: { status: 'active', scope: 'all', raceIds: [], overrides: {} },
  version: 'fixture-v1',
};

function EmbeddedRouteStudioHarness() {
  const [dark, setDark] = useState(theme === 'dark');
  const [space, setSpace] = useState<WorkspaceMode>('operations');
  const [showProfile, setShowProfile] = useState(false);
  const headerCtx = useWorkspaceHeader();
  const isDesktop = typeof window !== 'undefined' && window.innerWidth >= 1024;
  const avatarInitial = (fixtureProfile.nickname || fixtureProfile.displayName || 'R').charAt(0).toUpperCase();

  const toggleTheme = () => {
    setDark((prev) => {
      const next = !prev;
      document.documentElement.classList.toggle('dark', next);
      return next;
    });
  };

  const navItems: WorkspaceNavItem[] = [
    { key: 'events', icon: <CalendarDays className="w-4 h-4" />, label: 'Events', active: false, onClick: () => undefined },
    { key: 'timing', icon: <Timer className="w-4 h-4" />, label: 'Timing', active: false, onClick: () => undefined },
    { key: 'hub', icon: <Tv className="w-4 h-4" />, label: 'Live Hub', active: false, onClick: () => undefined },
    { key: 'race', icon: <Flag className="w-4 h-4" />, label: 'Setup', active: false, onClick: () => undefined },
    { key: 'routes', icon: <MapPinned className="w-4 h-4" />, label: 'Route Studio', shortLabel: 'More', active: true, onClick: () => undefined },
    { key: 'more', icon: <LayoutGrid className="w-4 h-4" />, label: 'More modules', shortLabel: 'More', active: true, onClick: () => undefined },
  ];

  const mobileNavItems = navItems.filter((item) => item.key !== 'routes');

  return (
    <div id="app_root" className="h-svh h-dvh overflow-hidden bg-[var(--surface-page)] text-[var(--text-primary)] flex flex-col">
      <header className="relative z-40 brand-nav shrink-0">
        <div className="w-full pl-[max(0.75rem,var(--rp-safe-left))] pr-[max(0.75rem,var(--rp-safe-right))] sm:px-4 xl:px-6 min-h-[48px] py-[2px] min-[600px]:min-h-[56px] min-[600px]:py-1 lg:min-h-[64px] lg:py-[8px] flex items-center justify-between gap-[8px] sm:gap-[12px] min-w-0">
          <div className="flex items-center gap-[8px] min-w-0 flex-1">
            <div className="w-[36px] h-[36px] rounded-[10px] border border-white/15 flex items-center justify-center p-[4px] shrink-0">
              <img src="/assets/racepulse-mark-192.png" alt="RacePulsePH" width={28} height={28} className="w-full h-full object-contain" />
            </div>
            <span className="hidden min-[560px]:inline font-display font-semibold text-sm tracking-tight uppercase text-white truncate">
              RacePulse<span className="text-red-500">PH</span>
            </span>
            <div ref={headerCtx?.setLeftSlotEl} id="workspace_header_left_slot" className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden" />
          </div>
          <div className="flex items-center justify-end gap-[8px] min-w-0 shrink-0">
            <div ref={headerCtx?.setRightSlotEl} id="workspace_header_right_slot" className="flex items-center gap-1 lg:gap-[8px] min-w-0" />
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Toggle color theme"
              className="w-[44px] h-[44px] rounded-xl border border-white/15 bg-white/10 text-white/90 flex items-center justify-center shrink-0"
            >
              {dark ? <Sun className="w-4 h-4" aria-hidden="true" /> : <Moon className="w-4 h-4" aria-hidden="true" />}
            </button>
          </div>
        </div>
      </header>

      <WorkspaceShell
        spaceTitle="Admin Console"
        navLabel="Operations navigation"
        items={mobileNavItems}
        desktopItems={navItems.slice(0, 5)}
        profile={fixtureProfile}
        workspaceSwitch={{ current: space, available: ['operations', 'personal', 'socials'], onSelect: setSpace }}
        maxWidthClass="max-w-none"
        desktopLocked
        splitLocked
        mobileBreakpoint="md600"
        bottomNavVariant="docked"
        compactGutters
        onOpenProfile={() => setShowProfile(true)}
      >
        {!isDesktop && headerCtx?.leftSlotEl
          ? createPortal(
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <span className="h-4 w-px bg-white/15 shrink-0" aria-hidden="true" />
                <span className="font-display font-semibold text-sm sm:text-base text-white truncate">Route Studio</span>
                <span className="hidden min-[440px]:inline text-xs font-medium text-zinc-300 truncate">Admin Console</span>
              </div>,
              headerCtx.leftSlotEl,
            )
          : null}
        {!isDesktop && headerCtx?.rightSlotEl
          ? createPortal(
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowProfile(true)}
                  aria-label="Open profile and account settings"
                  className="min-w-[44px] min-h-[44px] rounded-full inline-flex items-center justify-center hover:bg-white/10"
                >
                  <span className="w-8 h-8 rounded-full border border-white/25 bg-red-700 text-white text-xs font-semibold flex items-center justify-center">
                    {avatarInitial}
                  </span>
                </button>
              </div>,
              headerCtx.rightSlotEl,
            )
          : null}
        <RouteStudioPanel
          profile={fixtureProfile}
          theme={dark ? 'dark' : 'light'}
          racesOverride={emptyRaces ? [] : [DEMO_BAGUIO_RACE]}
          onNavigateUrl={(url) => {
            window.location.assign(url);
          }}
        />
      </WorkspaceShell>

      {showProfile && <AccountPrivacyModal profile={fixtureProfile} onClose={() => setShowProfile(false)} />}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <FeedbackProvider>
      <AccessContext.Provider value={accessValue}>
        {embedded ? (
          <WorkspaceHeaderProvider>
            <EmbeddedRouteStudioHarness />
          </WorkspaceHeaderProvider>
        ) : (
          <main
            id="main-content"
            className="min-h-screen bg-[var(--surface-page)] px-4 py-6 text-[var(--text-primary)] sm:px-6"
          >
            <div className="mx-auto max-w-[1440px]">
              <RouteStudioPanel
                profile={fixtureProfile}
                theme={theme}
                racesOverride={emptyRaces ? [] : [DEMO_BAGUIO_RACE]}
                onNavigateUrl={(url) => {
                  window.location.assign(url);
                }}
              />
            </div>
          </main>
        )}
      </AccessContext.Provider>
    </FeedbackProvider>
  </React.StrictMode>,
);
