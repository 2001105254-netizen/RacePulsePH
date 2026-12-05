import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LazyMotion, MotionConfig, domMax } from 'motion/react';
import '../../src/index.css';
import { AccessContext } from '../../src/lib/access';
import { defaults } from '../../src/lib/accessPolicy';
import { WorkspaceHeaderProvider, useWorkspaceHeader } from '../../src/lib/workspaceHeader';
import FeedbackProvider from '../../src/components/ui/FeedbackProvider';
import WorkspaceShell from '../../src/components/WorkspaceShell';
import type { WorkspaceNavItem } from '../../src/components/BottomNav';
import { AnimatedTabView } from '../../src/components/ui/MotionPrimitives';
import CustomerForm, { type EngravingRacePrefill } from '../../src/components/CustomerForm';
import OperatorDashboard from '../../src/components/OperatorDashboard';
import type { EngravingOrder, UserProfile } from '../../src/types';
import { Award, CalendarDays, Flag, Moon, Sun, Timer } from 'lucide-react';

type FixtureView = 'operator' | 'customer';

const params = new URLSearchParams(window.location.search);
const initialTheme = params.get('theme') === 'light' ? 'light' : 'dark';
const requestedView = params.get('view');
const initialView: FixtureView = requestedView === 'customer' ? 'customer' : 'operator';

const syntheticProfile: UserProfile = {
  uid: 'fixture-engraver',
  email: 'engraver@example.test',
  displayName: 'Patrick Josh Anedez',
  nickname: 'Patrick',
  role: 'superadmin',
  approved: true,
  createdAt: '2026-10-01T00:00:00Z',
};

const syntheticOrders: EngravingOrder[] = [
  {
    id: '1042',
    runnerName: 'JUAN DELA CRUZ',
    bibNumber: '1042',
    distance: '21KM',
    finishingTime: '01:48:10.45',
    status: 'inprogress',
    rank: '#12 Overall',
    customInscription: 'MANILA RUNNERS',
    createdAt: '2026-12-05T08:00:00Z',
    updatedAt: '2026-12-05T08:05:00Z',
    ownerUid: 'fixture-runner-1',
  },
  {
    id: 'A7K9M2P4',
    runnerName: 'MARIA SANTOS',
    bibNumber: '8842',
    distance: 'Marathon',
    finishingTime: '02:45:1012345',
    status: 'queued',
    rank: '3rd Age Group',
    customInscription: 'SUB 3 GOAL',
    createdAt: '2026-12-05T08:10:00Z',
    updatedAt: '2026-12-05T08:10:00Z',
    ownerUid: 'fixture-runner-2',
  },
  {
    id: '5-019',
    runnerName: 'ANA REYES',
    bibNumber: '5-019',
    distance: '10KM',
    finishingTime: '00:52:10.00',
    status: 'ready',
    createdAt: '2026-12-05T07:50:00Z',
    updatedAt: '2026-12-05T08:15:00Z',
    ownerUid: 'fixture-runner-3',
  },
];

const syntheticPrefills: EngravingRacePrefill[] = [
  {
    key: 'race-sumilao_2107',
    label: 'Dabest Sumilao Trail Run · Half Marathon · Bib #2107',
    runnerName: 'MARIA CLARA REYES',
    bibNumber: '2107',
    distance: 'Half Marathon',
    finishingTime: '01:48:1045678',
    rank: '#8 (Female #2)',
  },
];

function EngravingFixtureShell() {
  const [dark, setDark] = useState(initialTheme === 'dark');
  const [view, setView] = useState<FixtureView>(initialView);
  const headerCtx = useWorkspaceHeader();

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);

  const navItems: WorkspaceNavItem[] = [
    {
      key: 'operator',
      icon: <Award className="w-4 h-4" />,
      label: 'Engraving Ops',
      shortLabel: 'Operator',
      active: view === 'operator',
      onClick: () => setView('operator'),
    },
    {
      key: 'customer',
      icon: <Flag className="w-4 h-4" />,
      label: 'Runner Booth',
      shortLabel: 'Booth',
      active: view === 'customer',
      onClick: () => setView('customer'),
    },
    {
      key: 'events',
      icon: <CalendarDays className="w-4 h-4" />,
      label: 'Events',
      shortLabel: 'Events',
      active: false,
      onClick: () => {},
    },
    {
      key: 'timing',
      icon: <Timer className="w-4 h-4" />,
      label: 'Timing',
      shortLabel: 'Timing',
      active: false,
      onClick: () => {},
    },
  ];

  const desktopLocked = Boolean(headerCtx?.desktopLocked);

  return (
    <div
      id="app_root"
      className={`min-h-svh min-h-dvh bg-[var(--surface-page)] text-[var(--text-primary)] flex flex-col ${
        desktopLocked ? 'lg:h-svh lg:h-dvh lg:overflow-hidden' : ''
      }`}
    >
      <header className="relative z-40 brand-nav shrink-0">
        <div className="w-full px-3 sm:px-4 xl:px-6 min-h-[48px] py-1 lg:min-h-[64px] lg:py-2 landing-header-row min-w-0 flex items-center justify-between gap-2 sm:gap-3">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <div className="flex items-center justify-center gap-2 min-w-[44px] shrink-0 min-h-[44px] rounded-xl p-1">
              <div className="w-[36px] h-[36px] rounded-[10px] border border-white/15 bg-transparent flex items-center justify-center p-1 shrink-0">
                <img
                  src="/assets/racepulse-mark-192.png"
                  alt="RacePulsePH"
                  width={28}
                  height={28}
                  className="w-full h-full object-contain"
                />
              </div>
              <span className="hidden min-[560px]:inline font-display font-semibold text-sm tracking-tight uppercase text-white">
                RacePulse<span className="text-red-500">PH</span>
              </span>
            </div>
            <div
              ref={(el) => headerCtx?.setLeftSlotEl(el)}
              id="workspace_header_left_slot"
              className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden"
            />
          </div>
          <div className="flex items-center justify-end gap-2 min-w-0 shrink-0">
            <div
              ref={(el) => headerCtx?.setRightSlotEl(el)}
              id="workspace_header_right_slot"
              className="flex items-center gap-1 lg:gap-2 min-w-0 overflow-x-auto racepulse-horizontal-scroll"
            />
            <button
              type="button"
              onClick={() => setDark((d) => !d)}
              aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
              className="w-[44px] h-[44px] shrink-0 rounded-xl border border-white/15 bg-white/10 text-white/90 flex items-center justify-center"
            >
              {dark ? <Sun className="w-5 h-5" aria-hidden="true" /> : <Moon className="w-5 h-5" aria-hidden="true" />}
            </button>
          </div>
        </div>
      </header>

      <div className={`relative flex-grow flex flex-col overflow-x-clip ${desktopLocked ? 'lg:min-h-0 lg:overflow-hidden' : ''}`}>
        <WorkspaceShell
          spaceTitle={view === 'operator' ? 'Engraving Operations' : 'Runner Booth'}
          navLabel="Engraving fixture navigation"
          items={navItems}
          profile={syntheticProfile}
          workspaceSwitch={{
            current: view === 'operator' ? 'operations' : 'personal',
            available: ['operations', 'personal'],
            onSelect: (mode) => setView(mode === 'operations' ? 'operator' : 'customer'),
          }}
          maxWidthClass="max-w-[1800px]"
          desktopLocked={view === 'operator'}
          mobileBreakpoint="md600"
          bottomNavVariant="docked"
          compactGutters
        >
          <AnimatedTabView
            tabKey={view}
            className="flex-1 min-h-0 flex flex-col"
            contentClassName="flex-1 min-h-0 overflow-y-auto overscroll-y-contain rp-runner-scroll lg:flex lg:flex-col"
          >
            {view === 'operator' ? (
              <OperatorDashboard fixtureOrders={syntheticOrders} />
            ) : (
              <CustomerForm
                onBackToRoleSelection={() => setView('operator')}
                backLabel="<- Exit Terminal"
                ownerUid={syntheticProfile.uid}
                racePrefills={syntheticPrefills}
                fixtureOrders={syntheticOrders}
              />
            )}
          </AnimatedTabView>
        </WorkspaceShell>
      </div>
    </div>
  );
}

const accessValue = {
  can: () => true,
  inScope: () => true,
  authority: true,
  ready: true,
  suspended: false,
  state: { status: 'active', permissions: defaults('superadmin'), scope: 'all' },
  version: 'fixture',
};

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <LazyMotion features={domMax}>
      <MotionConfig reducedMotion="user">
        <FeedbackProvider>
          <AccessContext.Provider value={accessValue}>
            <WorkspaceHeaderProvider>
              <EngravingFixtureShell />
            </WorkspaceHeaderProvider>
          </AccessContext.Provider>
        </FeedbackProvider>
      </MotionConfig>
    </LazyMotion>
  </React.StrictMode>,
);
