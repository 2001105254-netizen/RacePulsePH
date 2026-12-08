import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LazyMotion, MotionConfig, domMax } from 'motion/react';
import '../../src/index.css';
import { AccessContext } from '../../src/lib/access';
import { defaults } from '../../src/lib/accessPolicy';
import { WorkspaceHeaderProvider } from '../../src/lib/workspaceHeader';
import FeedbackProvider from '../../src/components/ui/FeedbackProvider';
import RaceSetupPanel from '../../src/components/RaceSetupPanel';
import RunnerEventsPanel from '../../src/components/runner/RunnerEventsPanel';
import { PaymentListPanel } from '../../src/components/timing/PaymentListPanel';
import type { Race, RunnerProfile } from '../../src/types';

const params = new URLSearchParams(window.location.search);
const view = params.get('view') || 'race';
const paymentMode = params.get('mode') || 'manual';

const fixtureRace: Race = {
  id: 'race-sumilao-2026',
  name: 'DABEST SUMILAO TRAIL RUN 2026',
  date: '2026-12-30',
  createdBy: 'e2e-superadmin',
  createdAt: '2026-09-01T00:00:00.000Z',
  registrationOpen: true,
  onlinePaymentEnabled: paymentMode === 'online',
  paymentFeeMode: 'absorbed',
  manualPaymentEnabled: paymentMode !== 'online',
  manualPaymentInstructions: 'Pay via GCash to JUAN DELA CRUZ (0917 555 0101) and put your full name + distance.',
  distances: [
    { id: 'd-5k', km: 5, label: '5K', price: 750, hasCoupons: true },
    { id: 'd-10k', km: 10, label: '10K', price: 950 },
    { id: 'd-21k', km: 21, label: '21K', price: 1450, hasCoupons: true },
  ],
  entryCategories: ['solo', 'duo'],
  inclusions: ['Singlet', 'Timing Chip', 'Finisher Medal'],
  checkpoints: [
    { id: 'cp-checkin', label: 'Check-In', order: 0, type: 'checkin' },
    { id: 'cp-start', label: 'Start', order: 1, type: 'start' },
    { id: 'cp-finish', label: 'Finish', order: 2, type: 'finish' },
  ],
  ageCategories: [
    { id: 'm-open', label: 'Male 18-29', gender: 'male', minAge: 18, maxAge: 29 },
    { id: 'f-open', label: 'Female 18-29', gender: 'female', minAge: 18, maxAge: 29 },
  ],
};

const fixturePaymentRunners: RunnerProfile[] = [
  {
    uid: 'u-coupon-manual',
    raceId: fixtureRace.id,
    fullName: 'JUAN DELA CRUZ',
    bibNumber: '21-001',
    distance: '21K',
    entryCategory: 'solo',
    gender: 'male',
    age: 29,
    paymentStatus: 'pending',
    paymentMethod: 'manual',
    paymentAmount: 1150,
    amountCentavos: 115000,
    originalAmount: 1450,
    originalAmountCentavos: 145000,
    discountAmount: 300,
    discountCentavos: 30000,
    couponCode: 'EARLY21K',
    paymentReference: 'GCASH-88219402',
    createdAt: '2026-12-08T10:00:00.000Z',
  },
  {
    uid: 'u-coupon-comp',
    raceId: fixtureRace.id,
    fullName: 'MARIA CLARA SANTOS',
    bibNumber: '21-002',
    distance: '21K',
    entryCategory: 'solo',
    gender: 'female',
    age: 26,
    paymentStatus: 'paid',
    paymentMethod: 'coupon',
    paymentId: 'coupon_1796724000000_ab12cd',
    paymentAmount: 0,
    amountCentavos: 0,
    originalAmount: 1450,
    originalAmountCentavos: 145000,
    discountAmount: 1450,
    discountCentavos: 145000,
    couponCode: 'PACERFREE',
    paymentPaidAt: '2026-12-08T10:15:00.000Z',
    createdAt: '2026-12-08T10:15:00.000Z',
  },
];

function CouponsAuditShell() {
  const [isDesktop, setIsDesktop] = useState(() => window.innerWidth >= 1024);

  useEffect(() => {
    const theme = params.get('theme') === 'light' ? 'light' : 'dark';
    document.documentElement.classList.toggle('dark', theme === 'dark');
    const onResize = () => setIsDesktop(window.innerWidth >= 1024);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  return (
    <main className="min-h-screen bg-[var(--surface-page)] text-[var(--text-primary)] p-4 sm:p-6">
      {view === 'race' && (
        <RaceSetupPanel
          uid="e2e-superadmin"
          canSeeAllRaces
          canDeleteRaces
          fixtureRaces={[fixtureRace]}
        />
      )}
      {view === 'runner-payment' && (
        <RunnerEventsPanel
          uid="e2e-runner-m5"
          accountName={{ firstName: 'KA-RACEPULSE', lastName: 'RUNNER', displayName: 'Ka-RacePulse Runner' }}
          runnerProfiles={[]}
          registeredRaceIds={new Set()}
          requestedRaceId={fixtureRace.id}
          requestedRaceAction="register"
          races={[fixtureRace]}
          racesLoaded
          racesError={null}
          isDesktop={isDesktop}
          isSplitPane={isDesktop}
          isCompact={!isDesktop}
          searchQuery=""
          onSearchQueryChange={() => {}}
          statusFilter="all"
          onStatusFilterChange={() => {}}
          onBrowseAllRaces={() => {}}
          onSaved={() => {}}
        />
      )}
      {view === 'payment-list' && (
        <div className="max-w-5xl mx-auto">
          <PaymentListPanel race={fixtureRace} runnerProfiles={fixturePaymentRunners} />
        </div>
      )}
    </main>
  );
}

const accessValue = {
  can: () => true,
  inScope: () => true,
  authority: true,
  ready: true,
  suspended: false,
  state: { status: 'active' as const, permissions: defaults('superadmin'), scope: 'all' as const },
  version: 'fixture',
};

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <LazyMotion features={domMax}>
      <MotionConfig reducedMotion="user">
        <FeedbackProvider>
          <AccessContext.Provider value={accessValue}>
            <WorkspaceHeaderProvider>
              <CouponsAuditShell />
            </WorkspaceHeaderProvider>
          </AccessContext.Provider>
        </FeedbackProvider>
      </MotionConfig>
    </LazyMotion>
  </React.StrictMode>,
);
