import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LazyMotion, MotionConfig, domMax } from 'motion/react';
import '../../src/index.css';
import { AccessContext } from '../../src/lib/access';
import { defaults } from '../../src/lib/accessPolicy';
import { WorkspaceHeaderProvider } from '../../src/lib/workspaceHeader';
import FeedbackProvider from '../../src/components/ui/FeedbackProvider';
import WorkspaceShell from '../../src/components/WorkspaceShell';
import type { WorkspaceNavItem } from '../../src/components/BottomNav';
import { AnimatedTabView } from '../../src/components/ui/MotionPrimitives';
import ClubStudioPanel from '../../src/components/admin/ClubStudioPanel';
import BadgeStudioPanel from '../../src/components/admin/BadgeStudioPanel';
import ModerationQueuePanel from '../../src/components/admin/ModerationQueuePanel';
import { OrganizersPanel, RunnersPanel } from '../../src/components/AdminDashboard';
import BibStudioPanel from '../../src/components/BibStudioPanel';
import FrameStudioPanel from '../../src/components/admin/FrameStudioPanel';
import RaceFramesCard from '../../src/components/frames/RaceFramesCard';
import EventCourseRunnerPanel from '../../src/components/routes/EventCourseRunnerPanel';
import { PILOT_CEBU_RACE } from '../../src/lib/routes/routeStore';
import type { FrameTemplate } from '../../src/lib/frames/frameStore';
import HighlightsStudioPanel from '../../src/components/HighlightsStudioPanel';
import RaceSetupPanel from '../../src/components/RaceSetupPanel';
import RunnerClubsPanel from '../../src/components/runner/RunnerClubsPanel';
import RunnerBadgesPanel from '../../src/components/runner/RunnerBadgesPanel';
import RunnerLeaderboardPanel from '../../src/components/runner/RunnerLeaderboardPanel';
import PublicRunnerProfileDialog from '../../src/components/runner/PublicRunnerProfileDialog';
import type { Race, UserProfile } from '../../src/types';
import type { HighlightRunnerSources } from '../../src/lib/highlights';
import type { ContentReportRecord } from '../../src/lib/social/types';
import {
  E2E_BADGES_KEY,
  E2E_USERS_KEY,
  claimDevBadgesFixture,
  readDevEligibleBadgeIdsFixture,
  readDevProgressionFixture,
  readDevSessionJson,
  readDevUserBadgesFixture,
  seedDevBadgesFixture,
  writeDevSessionJson,
  writeDevUserBadgesFixture,
} from '../../src/lib/badges/e2eFixtures';
import {
  E2E_CLUBS_KEY,
  E2E_CLUB_MEMBERS_KEY,
  E2E_CLUB_REQUESTS_KEY,
  E2E_CONTENT_REPORTS_KEY,
  buildDevStarterClubs,
  saveDevClubFixture,
} from '../../src/lib/clubs/e2eFixtures';
import {
  Award,
  Building2,
  Flag,
  Frame,
  Medal,
  Moon,
  Printer,
  ShieldAlert,
  Sparkles,
  Sun,
  UserCog,
  Users,
} from 'lucide-react';

type StudioView =
  | 'clubs'
  | 'badges'
  | 'moderation'
  | 'organizers'
  | 'runners'
  | 'bibstudio'
  | 'frames'
  | 'highlights'
  | 'race'
  | 'runner-clubs'
  | 'runner-badges'
  | 'runner-profile'
  | 'runner-course-frames'
  | 'rankings';

const VALID_VIEWS: readonly StudioView[] = [
  'clubs',
  'badges',
  'moderation',
  'organizers',
  'runners',
  'bibstudio',
  'frames',
  'highlights',
  'race',
  'runner-clubs',
  'runner-badges',
  'runner-profile',
  'runner-course-frames',
  'rankings',
];

const raceLinkedTestFrame: FrameTemplate = {
  id: 'race_frame_cebu_21k',
  name: 'Cebu Highlands 21K Frame',
  imageUrl: '/frames/asturias-trail-quest.jpg',
  storagePath: null,
  width: 1024,
  height: 1024,
  window: null,
  raceId: PILOT_CEBU_RACE.id,
  visibility: 'runners',
  archived: false,
  knockout: { threshold: 40, feather: 24 },
  builtIn: false,
  createdBy: 'e2e-superadmin',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

const params = new URLSearchParams(window.location.search);
const requestedView = params.get('view') as StudioView | null;
const initialView: StudioView =
  requestedView && VALID_VIEWS.includes(requestedView) ? requestedView : 'clubs';
const initialTheme = params.get('theme') === 'light' ? 'light' : 'dark';

const superAdminProfile: UserProfile = {
  uid: 'e2e-superadmin',
  email: 'admin@racepulse.ph',
  displayName: 'Patrick Josh Anedez',
  nickname: 'Patrick',
  role: 'superadmin',
  approved: true,
  createdAt: '2026-10-01T00:00:00.000Z',
};

const runnerProfile: UserProfile = {
  uid: 'e2e-runner-m5',
  email: 'runner@racepulse.ph',
  displayName: 'Ka-RacePulse Runner',
  nickname: 'Ka-RP',
  username: 'karp_runner',
  role: 'runner',
  approved: true,
  createdAt: '2026-10-05T00:00:00.000Z',
};

const syntheticUsers: UserProfile[] = [
  superAdminProfile,
  {
    uid: 'e2e-org-bukidnon',
    email: 'organizer@bukidnontrail.ph',
    displayName: 'Marco Villanueva',
    nickname: 'Marco',
    username: 'marco_rd',
    role: 'organizer',
    approved: true,
    createdAt: '2026-10-12T08:00:00.000Z',
  },
  {
    uid: 'e2e-org-pending',
    email: 'pending@mindanaorun.ph',
    displayName: 'Clarisse Santos',
    nickname: 'Clarisse',
    username: 'clarisse_rd',
    role: 'organizer',
    approved: false,
    createdAt: '2026-11-28T06:00:00.000Z',
  },
  runnerProfile,
  {
    uid: 'e2e-runner-friend',
    email: 'bianca@racepulse.ph',
    displayName: 'Bianca Reyes',
    nickname: 'Bianca',
    username: 'bianca_runs',
    role: 'runner',
    approved: true,
    createdAt: '2026-10-18T05:30:00.000Z',
  },
];

const syntheticRace: Race = {
  id: 'race-sumilao-2026',
  name: 'DABEST SUMILAO TRAIL RUN 2026',
  date: '2026-11-30',
  createdBy: 'e2e-superadmin',
  createdAt: '2026-09-01T00:00:00.000Z',
  gunStartTime: '2026-11-29T22:00:00.000Z',
  registrationOpen: true,
  manualPaymentEnabled: true,
  distances: [
    { id: 'd-5k', km: 5, label: '5K', price: 750 },
    { id: 'd-10k', km: 10, label: '10K', price: 950 },
    { id: 'd-21k', km: 21, label: '21K', price: 1450 },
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

const syntheticRunnerSources: HighlightRunnerSources = {
  runners: [
    {
      uid: 'e2e-runner-m5',
      raceId: syntheticRace.id,
      fullName: 'Ka-RacePulse Runner',
      bibNumber: '21-101',
      shirtSize: 'M',
      distance: '21K',
      entryCategory: 'solo',
      gender: 'male',
      age: 28,
      paymentStatus: 'paid',
      createdAt: '2026-11-01T08:00:00.000Z',
    },
  ],
  liveResultsByRace: {},
  chipReads: [],
  userPhotosByUid: {},
  userAccounts: [],
};

const syntheticRegCounts: Record<string, number> = {
  'e2e-runner-m5': 3,
  'e2e-runner-friend': 2,
};

function seedFixtureSessionStorage() {
  if (readDevSessionJson(E2E_USERS_KEY) === null) {
    writeDevSessionJson(E2E_USERS_KEY, syntheticUsers);
  }
  if (readDevSessionJson(E2E_CLUBS_KEY) === null) {
    const starterClubs = buildDevStarterClubs();
    const withLoudClear = saveDevClubFixture(
      starterClubs,
      {
        clubId: 'loud_clear',
        name: 'Loud & Clear',
        description: 'Malaybalay and Bukidnon road and trail running club.',
        city: 'Malaybalay City',
        scheduleSummary: 'Tue, Thu, Sat 05:30 AM PHT',
        joinPolicy: 'open',
        verified: true,
        memberLimit: '',
        captainUids: [runnerProfile.uid],
        linkedBadgeIds: [],
        featuredRouteIds: [],
        linkedRaceIds: [syntheticRace.id],
        primaryColor: '#DC2626',
        accentColor: '#F59E0B',
        logoUrl: '',
        logoStoragePath: '',
        coverUrl: '',
        coverStoragePath: '',
        modules: {
          chat: true,
          leaderboard: true,
          events: true,
          badges: true,
          routeLibrary: true,
          announcements: true,
          memberSpotlight: true,
          customTheme: false,
        },
        billingTier: 'community',
        subscriptionStatus: 'active',
        billingProvider: 'admin_manual',
        paymongoCustomerId: '',
        paymongoSubscriptionId: '',
        status: 'active',
      },
      superAdminProfile.uid,
    );
    writeDevSessionJson(E2E_CLUBS_KEY, withLoudClear.clubs);
  }
  if (readDevSessionJson(E2E_CLUB_REQUESTS_KEY) === null) {
    writeDevSessionJson(E2E_CLUB_REQUESTS_KEY, []);
  }
  if (readDevSessionJson(E2E_CLUB_MEMBERS_KEY) === null) {
    writeDevSessionJson(E2E_CLUB_MEMBERS_KEY, []);
  }
  if (readDevSessionJson(E2E_BADGES_KEY) === null) {
    const seeded = seedDevBadgesFixture([], superAdminProfile.uid);
    writeDevSessionJson(E2E_BADGES_KEY, seeded.catalog);
  }
  if (readDevSessionJson<ContentReportRecord>(E2E_CONTENT_REPORTS_KEY) === null) {
    writeDevSessionJson<ContentReportRecord>(E2E_CONTENT_REPORTS_KEY, [
      {
        reportId: 'rep-e2e-1',
        targetType: 'post',
        targetId: 'post-e2e-1',
        targetUid: 'e2e-runner-m5',
        reporterUid: 'e2e-runner-friend',
        reason: 'spam',
        details: 'Duplicate promotional link posted twice in the club feed.',
        status: 'open',
        createdAt: '2026-12-01T09:15:00.000Z',
        updatedAt: '2026-12-01T09:15:00.000Z',
      },
    ]);
  }
}

seedFixtureSessionStorage();

function AdminStudiosFixtureShell() {
  const [dark, setDark] = useState(initialTheme === 'dark');
  const [view, setView] = useState<StudioView>(initialView);
  const [clubSearch, setClubSearch] = useState('');
  const [profileOpen, setProfileOpen] = useState(initialView === 'runner-profile');
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true,
  );

  useEffect(() => {
    const onResize = () => setIsDesktop(window.innerWidth >= 1024);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);

  const isRunnerView =
    view === 'runner-clubs' ||
    view === 'runner-badges' ||
    view === 'runner-profile' ||
    view === 'runner-course-frames' ||
    view === 'rankings';
  const activeProfile = isRunnerView ? runnerProfile : superAdminProfile;

  const [runnerUserBadges, setRunnerUserBadges] = useState(() => readDevUserBadgesFixture());
  const [runnerEligibleIds, setRunnerEligibleIds] = useState(() => readDevEligibleBadgeIdsFixture());
  const [runnerProgression, setRunnerProgression] = useState(() =>
    readDevProgressionFixture(runnerProfile.uid),
  );
  const [claimingBadgeId, setClaimingBadgeId] = useState<string | null>(null);
  const [claimingAllBadges, setClaimingAllBadges] = useState(false);

  const navItems: WorkspaceNavItem[] = [
    { key: 'race', icon: <Flag className="w-4 h-4" />, label: 'Race Setup', shortLabel: 'Setup', active: view === 'race', onClick: () => setView('race') },
    { key: 'bibstudio', icon: <Printer className="w-4 h-4" />, label: 'Bib Studio', shortLabel: 'Bibs', active: view === 'bibstudio', onClick: () => setView('bibstudio') },
    { key: 'frames', icon: <Frame className="w-4 h-4" />, label: 'Frame Studio', shortLabel: 'Frames', active: view === 'frames', onClick: () => setView('frames') },
    { key: 'highlights', icon: <Sparkles className="w-4 h-4" />, label: 'Highlights Studio', shortLabel: 'Highlights', active: view === 'highlights', onClick: () => setView('highlights') },
    { key: 'badges', icon: <Medal className="w-4 h-4" />, label: 'Badge Studio', shortLabel: 'Badges', active: view === 'badges', onClick: () => setView('badges') },
    { key: 'clubs', icon: <Building2 className="w-4 h-4" />, label: 'Club Studio', shortLabel: 'Clubs', active: view === 'clubs', onClick: () => setView('clubs') },
    { key: 'moderation', icon: <ShieldAlert className="w-4 h-4" />, label: 'Moderation Queue', shortLabel: 'Moderation', active: view === 'moderation', onClick: () => setView('moderation') },
    { key: 'organizers', icon: <UserCog className="w-4 h-4" />, label: 'Organizers', shortLabel: 'Organizers', active: view === 'organizers', onClick: () => setView('organizers') },
    { key: 'runners', icon: <Users className="w-4 h-4" />, label: 'Runners', shortLabel: 'Runners', active: view === 'runners', onClick: () => setView('runners') },
    { key: 'runner-clubs', icon: <Award className="w-4 h-4" />, label: 'Runner Clubs', shortLabel: 'Clubs', active: view === 'runner-clubs' || view === 'runner-profile', onClick: () => setView('runner-clubs') },
    { key: 'runner-badges', icon: <Medal className="w-4 h-4" />, label: 'Trophy Case', shortLabel: 'Trophies', active: view === 'runner-badges', onClick: () => setView('runner-badges') },
    { key: 'runner-course-frames', icon: <Frame className="w-4 h-4" />, label: 'Course & Frames', shortLabel: 'Course', active: view === 'runner-course-frames', onClick: () => setView('runner-course-frames') },
    { key: 'rankings', icon: <Award className="w-4 h-4" />, label: 'Rankings', shortLabel: 'Rankings', active: view === 'rankings', onClick: () => setView('rankings') },
  ];

  const badgeCatalog =
    readDevSessionJson<ReturnType<typeof seedDevBadgesFixture>['catalog'][number]>(E2E_BADGES_KEY) ??
    seedDevBadgesFixture([], superAdminProfile.uid).catalog;

  return (
    <div id="app_root" className="min-h-svh min-h-dvh bg-[var(--surface-page)] text-[var(--text-primary)] flex flex-col">
      <header className="relative z-40 brand-nav shrink-0">
        <div className="w-full pl-[max(0.75rem,var(--rp-safe-left))] pr-[max(0.75rem,var(--rp-safe-right))] sm:px-4 xl:px-6 min-h-[56px] lg:min-h-[64px] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-9 h-9 rounded-[10px] border border-white/15 flex items-center justify-center p-1 shrink-0">
              <img src="/assets/racepulse-mark-192.png" alt="RacePulsePH" width={28} height={28} className="w-full h-full object-contain" />
            </div>
            <span className="font-display font-semibold text-sm tracking-tight uppercase text-white">
              RacePulse<span className="text-red-500">PH</span>
            </span>
          </div>
          <button
            type="button"
            onClick={() => setDark((d) => !d)}
            aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
            className="w-[44px] h-[44px] shrink-0 rounded-xl border border-white/15 bg-white/10 text-white/90 flex items-center justify-center"
          >
            {dark ? <Sun className="w-5 h-5" aria-hidden="true" /> : <Moon className="w-5 h-5" aria-hidden="true" />}
          </button>
        </div>
      </header>

      <div className="relative flex-grow flex flex-col overflow-x-clip">
        <WorkspaceShell
          spaceTitle={isRunnerView ? 'Runner Space' : 'Super Admin Console'}
          navLabel={isRunnerView ? 'Runner navigation' : 'Operations navigation'}
          items={navItems}
          profile={activeProfile}
          workspaceSwitch={{
            current: isRunnerView ? 'personal' : 'operations',
            available: ['operations', 'personal', 'socials'],
            onSelect: () => {},
          }}
          maxWidthClass="max-w-[1800px]"
          mobileBreakpoint="md600"
          bottomNavVariant="docked"
        >
          <AnimatedTabView
            tabKey={view}
            className="flex-1 min-h-0 flex flex-col"
            contentClassName="flex-1 min-h-0 overflow-y-auto overscroll-y-contain rp-runner-scroll p-3 sm:p-5 lg:p-6"
          >
            {view === 'clubs' && <ClubStudioPanel profile={superAdminProfile} />}
            {view === 'badges' && <BadgeStudioPanel profile={superAdminProfile} />}
            {view === 'moderation' && <ModerationQueuePanel profile={superAdminProfile} />}
            {view === 'organizers' && (
              <OrganizersPanel canManageAccounts currentUserId={superAdminProfile.uid} fixtureUsers={syntheticUsers} />
            )}
            {view === 'runners' && (
              <RunnersPanel
                canManageAccounts
                currentUserId={superAdminProfile.uid}
                fixtureUsers={syntheticUsers}
                fixtureRegistrationCounts={syntheticRegCounts}
              />
            )}
            {view === 'bibstudio' && <BibStudioPanel draftUid={superAdminProfile.uid} />}
            {view === 'frames' && <FrameStudioPanel profile={superAdminProfile} />}
            {view === 'highlights' && (
              <HighlightsStudioPanel
                profile={superAdminProfile}
                initialRaces={[syntheticRace]}
                initialRunnerSources={syntheticRunnerSources}
              />
            )}
            {view === 'race' && (
              <RaceSetupPanel
                uid={superAdminProfile.uid}
                canSeeAllRaces
                canDeleteRaces
                fixtureRaces={[syntheticRace]}
              />
            )}
            {(view === 'runner-clubs' || view === 'runner-profile') && (
              <>
                <RunnerClubsPanel
                  uid={runnerProfile.uid}
                  profile={runnerProfile}
                  searchQuery={clubSearch}
                  onSearchQueryChange={setClubSearch}
                  races={[syntheticRace]}
                  publishedRoutes={[]}
                  badgeCatalog={badgeCatalog}
                  isDesktop={isDesktop}
                  isSplitPane={isDesktop}
                />
                {view === 'runner-profile' && profileOpen && (
                  <PublicRunnerProfileDialog
                    targetUid="e2e-runner-friend"
                    viewerUid={runnerProfile.uid}
                    onClose={() => setProfileOpen(false)}
                  />
                )}
              </>
            )}
            {view === 'runner-badges' && (
              <div className="max-w-5xl mx-auto">
                <RunnerBadgesPanel
                  badges={badgeCatalog}
                  badgesLoaded
                  badgesError={null}
                  userBadges={runnerUserBadges}
                  userBadgesLoaded
                  athleteProgression={runnerProgression}
                  eligibleBadgeIds={runnerEligibleIds}
                  claimingBadgeId={claimingBadgeId}
                  claimingAllBadges={claimingAllBadges}
                  onClaimBadge={async (badgeId) => {
                    setClaimingBadgeId(badgeId);
                    try {
                      const outcome = claimDevBadgesFixture(
                        badgeCatalog,
                        [badgeId],
                        runnerProfile.uid,
                        runnerUserBadges,
                      );
                      writeDevUserBadgesFixture(outcome.nextAwards);
                      setRunnerUserBadges(outcome.nextAwards);
                      setRunnerEligibleIds(outcome.remainingEligibleIds);
                      setRunnerProgression(outcome.progression);
                    } finally {
                      setClaimingBadgeId(null);
                    }
                  }}
                  onClaimAllBadges={async () => {
                    setClaimingAllBadges(true);
                    try {
                      const outcome = claimDevBadgesFixture(
                        badgeCatalog,
                        runnerEligibleIds,
                        runnerProfile.uid,
                        runnerUserBadges,
                      );
                      writeDevUserBadgesFixture(outcome.nextAwards);
                      setRunnerUserBadges(outcome.nextAwards);
                      setRunnerEligibleIds(outcome.remainingEligibleIds);
                      setRunnerProgression(outcome.progression);
                    } finally {
                      setClaimingAllBadges(false);
                    }
                  }}
                />
              </div>
            )}
            {view === 'runner-course-frames' && (
              <div className="max-w-5xl mx-auto space-y-4">
                <EventCourseRunnerPanel race={PILOT_CEBU_RACE} preferredDistance="21K" />
                <RaceFramesCard
                  race={PILOT_CEBU_RACE}
                  uid={runnerProfile.uid}
                  defaultCaption="21K Finisher · 2:14:32"
                  framesOverride={[raceLinkedTestFrame]}
                />
              </div>
            )}
            {view === 'rankings' && (
              <div className="max-w-5xl mx-auto">
                <RunnerLeaderboardPanel
                  uid={runnerProfile.uid}
                  profile={runnerProfile}
                  onOpenRecord={() => {}}
                />
              </div>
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
              <AdminStudiosFixtureShell />
            </WorkspaceHeaderProvider>
          </AccessContext.Provider>
        </FeedbackProvider>
      </MotionConfig>
    </LazyMotion>
  </React.StrictMode>,
);
