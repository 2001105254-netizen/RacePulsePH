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
import { AnimatedTabView, ViewLoadingSkeleton } from '../../src/components/ui/MotionPrimitives';
import TopPulseLoadingBar from '../../src/components/ui/TopPulseLoadingBar';
import { TimingConsoleForRace } from '../../src/components/TimingConsole';
import { DashboardScheduleCalendar } from '../../src/components/DashboardScheduleCalendar';
import type { ChipRead, Race, RunnerProfile, UserProfile } from '../../src/types';
import { CalendarDays, Flag, LayoutGrid, LogOut, Moon, Sun, Timer, Tv } from 'lucide-react';

type TimingMode = 'record' | 'mobile-checkin' | 'assign' | 'roster' | 'payments' | 'rankings' | 'rollcall' | 'zone-test';

const VALID_MODES: TimingMode[] = [
  'record',
  'mobile-checkin',
  'assign',
  'roster',
  'payments',
  'rankings',
  'rollcall',
  'zone-test',
];

const params = new URLSearchParams(window.location.search);
const initialTheme = params.get('theme') === 'light' ? 'light' : 'dark';
const requestedView = params.get('view');
const requestedMode = params.get('mode') as TimingMode | null;
const initialMode: TimingMode = requestedMode && VALID_MODES.includes(requestedMode) ? requestedMode : 'record';
const isLiveMode = params.get('live') === '1';
const isTestRaceFixture = params.get('testRace') === '1';
const demoSkeleton = params.get('demoSkeleton') === '1';
const demoProgressRaw = params.get('demoProgress');
const demoProgress = demoProgressRaw !== null && Number.isFinite(Number(demoProgressRaw))
  ? Number(demoProgressRaw)
  : null;

const syntheticProfile: UserProfile = {
  uid: 'fixture-superadmin',
  email: 'admin@example.test',
  displayName: 'Patrick Josh Añedez',
  nickname: 'Patrick',
  role: 'superadmin',
  approved: true,
  createdAt: '2026-10-01T00:00:00Z',
};

const syntheticRace: Race = {
  id: 'race-sumilao-2026',
  name: 'DABEST SUMILAO TRAIL RUN 2026',
  date: '2026-11-30',
  createdBy: 'fixture-superadmin',
  createdAt: '2026-09-01T00:00:00Z',
  gunStartTime: '2026-11-29T22:00:00.000Z',
  waveStartTimes: {
    '5K Solo': '2026-11-29T22:00:00.000Z',
  },
  completedAt: '2026-11-30T08:00:00.000Z',
  finishReviewWindowMs: 0,
  penaltyAffectsCutoff: false,
  gearPenalties: {
    '5-104': {
      penaltySeconds: 1800,
      penaltyLabel: 'Without Mandatory Gear',
      missingGearNote: 'Headlamp',
      checkpointId: 'cp-finish',
      flaggedAt: '2026-11-29T22:38:20.000Z',
    },
  },
  manualPaymentEnabled: true,
  distances: [
    { id: 'd-5k', km: 5, label: '5K', price: 750, cutoffMinutes: 90 },
    { id: 'd-10k', km: 10, label: '10K', price: 950, cutoffMinutes: 150 },
    { id: 'd-21k', km: 21, label: '21K', price: 1450, cutoffMinutes: 270 },
  ],
  entryCategories: ['solo', 'duo'],
  inclusions: ['Singlet', 'Timing Chip', 'Finisher Medal'],
  checkpoints: [
    { id: 'cp-checkin', label: 'Check-In', order: 0, type: 'checkin' },
    { id: 'cp-start', label: 'Start', order: 1, type: 'start' },
    { id: 'cp-cutoff', label: 'CUT OFF', order: 2, type: 'intermediate', cutoffMinutes: 180 },
    { id: 'cp-finish', label: 'Finish', order: 3, type: 'finish' },
  ],
  ageCategories: [
    { id: 'm-open', label: 'Male 18-29', gender: 'male', minAge: 18, maxAge: 29 },
    { id: 'm-30', label: 'Male 30-39', gender: 'male', minAge: 30, maxAge: 39 },
    { id: 'f-open', label: 'Female 18-29', gender: 'female', minAge: 18, maxAge: 29 },
    { id: 'f-30', label: 'Female 30-39', gender: 'female', minAge: 30, maxAge: 39 },
  ],
};

const syntheticRunners: RunnerProfile[] = Array.from({ length: 36 }, (_, idx) => {
  const distances = ['5K', '10K', '21K'] as const;
  const dist = distances[idx % distances.length];
  const bibPrefix = dist.replace('K', '');
  const bibNumber = `${bibPrefix}-${String(idx + 101).padStart(3, '0')}`;
  const isLongName = idx % 5 === 0;
  const isFreeSlot = idx === 2 || idx === 7;
  const fullName = isFreeSlot
    ? (idx === 2 ? 'JUAN DELA CRUZ' : 'MARIA SANTOS')
    : isLongName
      ? `CHRISTOPHER ALEXANDER MONTENEGRO-VILLANUEVA ${idx + 1}`
      : `MARIA CLARA DELOS SANTOS ${idx + 1}`;
  const hasChip = idx % 3 !== 0;
  const chipId = hasChip ? `E28068940000401A7B3C${String(1000 + idx)}` : undefined;
  const isPaid = idx % 2 === 0;
  return {
    uid: `runner-${idx + 1}`,
    raceId: syntheticRace.id,
    fullName,
    bibNumber,
    chipId,
    isFreeSlot: isFreeSlot || undefined,
    kitClaimedAt: idx % 4 === 0 ? '2026-11-29T10:00:00.000Z' : undefined,
    shirtSize: idx % 2 === 0 ? 'M' : 'L',
    distance: dist,
    entryCategory: 'solo',
    gender: idx % 2 === 0 ? 'male' : 'female',
    age: 22 + (idx % 16),
    paymentStatus: isPaid ? 'paid' : 'pending',
    paymentMethod: 'manual',
    paymentAmount: dist === '5K' ? 750 : dist === '10K' ? 950 : 1450,
    paymentReference: `GCASH-${88492000 + idx}`,
    paymentPaidAt: isPaid ? '2026-11-28T12:00:00.000Z' : undefined,
    startsAfterBib: idx === 4 ? '5-101' : undefined,
    emergencyContactName: idx === 2 || idx === 28 ? 'Maria Dela Cruz' : undefined,
    emergencyContactPhone: idx === 2 || idx === 28 ? '0917-555-0142' : undefined,
    medicalNotes: idx === 2 || idx === 28 ? 'Asthma Inhaler' : undefined,
    termsAcceptedAt: idx % 2 === 0 ? '2026-11-20T08:00:00.000Z' : undefined,
    teamName: idx === 28 ? 'Bukidnon Trail Club' : undefined,
    createdAt: `2026-11-${String(1 + (idx % 20)).padStart(2, '0')}T08:00:00.000Z`,
  };
});

const syntheticChipReads: ChipRead[] = syntheticRunners.slice(0, 20).flatMap((runner, idx) => {
  const reads: ChipRead[] = [
    {
      id: `read-ci-${runner.bibNumber}`,
      raceId: syntheticRace.id,
      bibNumber: runner.bibNumber,
      chipId: runner.chipId,
      checkpointId: 'cp-checkin',
      timestamp: `2026-11-29T21:${String(10 + idx).padStart(2, '0')}:00.0000000Z`,
      source: 'manual',
      recordedBy: 'fixture-superadmin',
      createdAt: `2026-11-29T21:${String(10 + idx).padStart(2, '0')}:00.000Z`,
    },
  ];
  // Leave some runners without a start scan to trigger Flagged anomaly labels
  if (idx % 4 !== 0) {
    reads.push({
      id: `read-st-${runner.bibNumber}`,
      raceId: syntheticRace.id,
      bibNumber: runner.bibNumber,
      chipId: runner.chipId,
      checkpointId: 'cp-start',
      timestamp: `2026-11-29T22:00:${String(10 + idx).padStart(2, '0')}.0000000Z`,
      source: 'rfid-bridge',
      recordedBy: 'system',
      createdAt: `2026-11-29T22:00:${String(10 + idx).padStart(2, '0')}.000Z`,
    });
  }
  if (idx < 14) {
    reads.push({
      id: `read-co-${runner.bibNumber}`,
      raceId: syntheticRace.id,
      bibNumber: runner.bibNumber,
      chipId: runner.chipId,
      checkpointId: 'cp-cutoff',
      timestamp: `2026-11-29T22:${String(20 + idx).padStart(2, '0')}:00.0000000Z`,
      source: 'rfid-bridge',
      recordedBy: 'system',
      createdAt: `2026-11-29T22:${String(20 + idx).padStart(2, '0')}.000Z`,
    });
  }
  if (idx < 16) {
    reads.push({
      id: `read-fn-${runner.bibNumber}`,
      raceId: syntheticRace.id,
      bibNumber: runner.bibNumber,
      chipId: runner.chipId,
      checkpointId: 'cp-finish',
      timestamp: `2026-11-29T22:${String(35 + idx).padStart(2, '0')}:12.1234500Z`,
      source: 'rfid-bridge',
      recordedBy: 'system',
      createdAt: `2026-11-29T22:${String(35 + idx).padStart(2, '0')}:12.123Z`,
    });
  }
  return reads;
});

const liveRace: Race = {
  ...(isLiveMode ? { ...syntheticRace, completedAt: undefined } : syntheticRace),
  ...(isTestRaceFixture ? { isTestRace: true, testRunnerUid: 'runner-1', name: 'Test Run For Checkpoint Feature' } : {}),
};
const liveRunners: RunnerProfile[] = isLiveMode
  ? syntheticRunners.map((runner, idx) => (idx === 18 ? { ...runner, startsAfterBib: '5-101' } : runner))
  : syntheticRunners;
const liveChipReads: ChipRead[] = isLiveMode
  ? [
      ...syntheticChipReads.filter((read) => read.bibNumber !== '5-119' || read.checkpointId === 'cp-checkin'),
      ...[21, 24, 27, 22, 25].map((idx) => {
        const runner = liveRunners[idx];
        return {
          id: `read-ci-live-${runner.bibNumber}`,
          raceId: syntheticRace.id,
          bibNumber: runner.bibNumber,
          chipId: runner.chipId,
          checkpointId: 'cp-checkin',
          timestamp: `2026-11-29T21:${String(30 + idx).padStart(2, '0')}:00.0000000Z`,
          source: 'manual' as const,
          recordedBy: 'fixture-superadmin',
          createdAt: `2026-11-29T21:${String(30 + idx).padStart(2, '0')}:00.000Z`,
        };
      }),
    ]
  : syntheticChipReads;

function TimingFixtureShell() {
  const [dark, setDark] = useState(initialTheme === 'dark');
  const [fixtureRunners, setFixtureRunners] = useState<RunnerProfile[]>(liveRunners);
  const [fixtureReads, setFixtureReads] = useState<ChipRead[]>(liveChipReads);
  const modeNonce = 1;
  const headerCtx = useWorkspaceHeader();

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);

  const navItems: WorkspaceNavItem[] = [
    { key: 'events', icon: <CalendarDays className="w-4 h-4" />, label: 'My Events', shortLabel: 'Events', active: false, onClick: () => {} },
    { key: 'timing', icon: <Timer className="w-4 h-4" />, label: 'Timing', shortLabel: 'Timing', active: true, onClick: () => {} },
    { key: 'hub', icon: <Tv className="w-4 h-4" />, label: 'Live Hub', shortLabel: 'Live Hub', active: false, onClick: () => {} },
    { key: 'race', icon: <Flag className="w-4 h-4" />, label: 'Race Setup', shortLabel: 'Setup', active: false, onClick: () => {} },
    { key: 'more', icon: <LayoutGrid className="w-4 h-4" />, label: 'More modules', shortLabel: 'More', active: false, onClick: () => {} },
  ];

  const desktopLocked = Boolean(headerCtx?.desktopLocked);
  const splitViewportLocked = Boolean(headerCtx?.splitViewportLocked);

  return (
    <div
      id="app_root"
      className={`min-h-svh min-h-dvh bg-[var(--surface-page)] text-[var(--text-primary)] flex flex-col ${
        desktopLocked ? 'lg:h-svh lg:h-dvh lg:overflow-hidden' : ''
      } ${splitViewportLocked ? 'h-svh h-dvh overflow-hidden' : ''}`}
    >
      <TopPulseLoadingBar overridePercent={demoProgress} />
      <header className="relative z-40 brand-nav shrink-0">
        <div className="w-full pl-[max(0.75rem,var(--rp-safe-left))] pr-[max(0.75rem,var(--rp-safe-right))] sm:px-4 xl:px-6 min-h-[48px] py-[2px] min-[600px]:min-h-[56px] min-[600px]:py-1 lg:min-h-[64px] lg:py-[8px] landing-header-row min-w-0 flex items-center justify-between gap-[8px] sm:gap-[12px]">
          <div className="flex items-center gap-[8px] min-w-0 flex-1">
            <div className="flex items-center justify-center gap-[8px] min-w-[44px] shrink-0 min-h-[44px] rounded-xl p-[4px]">
              <div className="w-[36px] h-[36px] rounded-[10px] border border-white/15 bg-transparent flex items-center justify-center p-[4px] shrink-0">
                <img src="/assets/racepulse-mark-192.png" alt="RacePulsePH" width={28} height={28} className="w-full h-full object-contain" />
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
          <div className="flex items-center justify-end gap-[8px] min-w-0 shrink-0">
            <div
              ref={(el) => headerCtx?.setRightSlotEl(el)}
              id="workspace_header_right_slot"
              className="flex items-center gap-1 lg:gap-[8px] min-w-0 overflow-x-auto racepulse-horizontal-scroll"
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

      <div className={`relative flex-grow flex flex-col overflow-x-clip ${desktopLocked ? 'lg:min-h-0 lg:overflow-hidden' : ''} ${splitViewportLocked ? 'min-h-0 overflow-hidden' : ''}`}>
        <WorkspaceShell
          spaceTitle="Super Admin Console"
          navLabel="Operations navigation"
          items={navItems}
          profile={syntheticProfile}
          workspaceSwitch={{
            current: 'operations',
            available: ['operations', 'personal', 'socials'],
            onSelect: () => {},
          }}
          maxWidthClass="max-w-[1800px]"
          desktopLocked
          splitLocked
          mobileBreakpoint="md600"
          bottomNavVariant="docked"
          compactGutters
        >
          <AnimatedTabView
            tabKey="timing"
            className="flex-1 min-h-0 flex flex-col"
            contentClassName="flex-1 min-h-0 overflow-y-auto overscroll-y-contain rp-runner-scroll lg:flex lg:flex-col lg:overflow-hidden"
          >
            <div className="lg:hidden mx-3 sm:mx-4 mt-2 glass-panel hero-glow flex flex-col min-[460px]:flex-row min-[460px]:items-center justify-between gap-2 px-3 py-2">
              <div className="min-w-0">
                <span className="text-xs tracking-wider font-semibold text-red-700 dark:text-red-400 uppercase block truncate">
                  Super Admin Console
                </span>
                <h1 className="heading-float font-semibold tracking-tight font-display text-[var(--text-primary)] truncate text-sm">
                  {syntheticProfile.displayName}
                </h1>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  className="min-h-11 shrink-0 text-xs text-[var(--text-primary)] border border-[var(--border-default)] font-semibold px-3 py-2 rounded-[20px] transition flex items-center gap-2 uppercase tracking-wider"
                >
                  <span>Profile</span>
                </button>
                <button
                  type="button"
                  className="min-h-11 shrink-0 text-xs text-[var(--text-secondary)] border border-[var(--border-default)] font-semibold px-3 py-2 rounded-[20px] transition flex items-center gap-2 uppercase tracking-wider"
                >
                  <LogOut className="w-3.5 h-3.5" aria-hidden="true" /> Sign Out
                </button>
              </div>
            </div>

            {demoSkeleton ? (
              <ViewLoadingSkeleton label="Loading race timing" compact />
            ) : requestedView === 'calendar' ? (
              <DashboardScheduleCalendar
                races={[
                  liveRace,
                  { ...liveRace, id: 'race-cebu-2026', name: 'CEBU COASTAL HALF MARATHON', date: '2026-11-15', completedAt: undefined },
                  { ...liveRace, id: 'race-davao-2026', name: 'DAVAO HIGHLANDS 50K', date: '2026-11-22', completedAt: undefined },
                ]}
                runnerCountByRaceId={{ 'race-sumilao-2026': 36, 'race-cebu-2026': 412, 'race-davao-2026': 185 }}
                onOpenTiming={() => {}}
                onOpenSetup={() => {}}
                onOpenLiveHub={() => {}}
              />
            ) : (
              <TimingConsoleForRace
                race={liveRace}
                races={[liveRace]}
                onSelectRace={() => {}}
                uid={syntheticProfile.uid}
                initialMode={initialMode}
                initialModeNonce={modeNonce}
                fixtureRunners={fixtureRunners}
                fixtureChipReads={fixtureReads}
                onFixtureRunnersChange={setFixtureRunners}
                onFixtureChipReadsChange={isLiveMode ? setFixtureReads : undefined}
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
              <TimingFixtureShell />
            </WorkspaceHeaderProvider>
          </AccessContext.Provider>
        </FeedbackProvider>
      </MotionConfig>
    </LazyMotion>
  </React.StrictMode>,
);
