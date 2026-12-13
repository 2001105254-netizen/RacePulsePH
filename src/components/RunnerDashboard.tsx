import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react';
import './runner/runner-portal.css';
import { createPortal } from 'react-dom';
import { doc, setDoc, updateDoc, writeBatch } from 'firebase/firestore';
import {
  ArrowLeft,
  Award,
  BellRing,
  ClipboardList,
  Compass,
  Eye,
  Flag,
  Home,
  Inbox,
  Map as MapIcon,
  RefreshCw,
  Search,
  Trash2,
  Trophy,
  User,
  UserCheck,
  Users2,
  X,
} from 'lucide-react';
import { db } from '../firebase';
import { useAccess } from '../lib/access';
import {
  acknowledgeSeenBadges,
  claimBadges,
  createDefaultAthleteProgression,
  normalizeAthleteProgression,
} from '../lib/badges/client';
import { selectNextToastBadge } from '../lib/badges/progression';
import type { AthleteProgression, BadgeDefinition, UserBadgeAward } from '../lib/badges/types';
import {
  hasCompletedAndroidGuide,
  isAndroidGuideEnabled,
  markAndroidGuideCompleted,
  resolveInitialGuideStep,
  shouldAutoLaunchAndroidGuide,
  type AndroidGuideStepId,
} from '../lib/androidGuide';
import { isAndroidNativeApp, useAndroidBackHandler } from '../lib/capacitorAndroid';
import { lazyWithRetry } from '../lib/lazyWithRetry';
import { subscribeSharedLiveResults } from '../lib/liveResultsStore';
import { claimRaceBib, claimableEntryLabel, parseRaceBibQr, previewRaceBibClaim, RaceBibClaimPreview } from '../lib/raceBibClaim';
import { getSharedRacesSnapshot, subscribeSharedRaces } from '../lib/racesStore';
import { getRunnerDataStore } from '../lib/runnerDataStore';
import { canDeleteTestRace, canViewTestRace, filterVisibleRaces, isMysteryRace, isTestRace } from '../lib/raceModes';
import {
  getRaceRegistrationRedirectUrl,
  isRaceRegistrationOpen,
  openExternalRegistrationUrl,
} from '../lib/raceRegistration';
import { deleteTestRace, seedTestRaceRunner } from '../lib/testRaceSeed';
import {
  buildFriendActivitySyncFingerprint,
  buildFriendDirectorySyncFingerprint,
  buildHomeFriendFeed,
  computeRunnerPortfolioCounts,
  countInboxUnreadTotal,
  mapExploreRacesMode,
  resolveAllowedRunnerTabs,
  resolveBackNavigationTarget,
  resolveDefaultRunnerTab,
  RUNNER_TAB_ORDER,
  type ExploreRacesFilter,
  type ExploreSection,
  type RunnerTab,
  type YouSection,
} from '../lib/runnerShell';
import { resolveRunnerDesktopNavActiveKey } from '../lib/runnerRegistrationGuide';
import {
  deleteRecordedRun,
  loadRecordedRunTrackPoints,
  submitGpsCheckpointPass,
  updateRecordedRun,
  type CompleteRecordedRunResponse,
} from '../lib/runs/communityRunsClient';
import { flushPendingCheckpointQueue, loadPendingCheckpointQueue } from '../lib/runs/checkpointTrigger';
import { slugifyFilename } from '../lib/runs/runLiveHelpers';
import { buildRunGpxXml } from '../lib/runs/runRecorderEngine';
import { pinAthleteBadges } from '../lib/community/leaderboardClient';
import { buildStoryCardModel, type StoryCardModel } from '../lib/shareStoryCard';
import type { RecordedRunPrivacy, RecordedRunSummary } from '../lib/runs/types';
import { useWorkspaceHeader } from '../lib/workspaceHeader';
import type { PersonalNavigationIntent } from '../lib/workspaceModes';
import { FriendActivity, FriendProfile, PublicLiveResults, Race, RunnerProfile, UserProfile } from '../types';
import type { WorkspaceNavItem } from './BottomNav';
import type { EngravingRacePrefill } from './CustomerForm';
import type { WorkspaceSwitchProps } from './DesktopSidebar';
import { RunnerRemindersPanel, useRunnerReminders } from './RunnerReminderCenter';
import WorkspaceShell from './WorkspaceShell';
import type { ExploreCourseRunTarget, ExploreMetrics } from './runner/RunnerExplorePanel';
import RunnerHomePanel from './runner/RunnerHomePanel';
import type {
  InboxFriendRequestItem,
  InboxRaceInviteItem,
} from './runner/RunnerInboxPanel';
import {
  RunnerOfflineBanner,
  RunnerQueueSkeleton,
} from './runner/RunnerMobilePrimitives';
import type { MyPassesFilter } from './runner/RunnerMyRacesPanel';
import RunnerOnboardingHint from './runner/RunnerOnboardingHint';
import {
  philippineTodayStr,
  useNetworkSyncStatus,
  useRunnerViewport,
  useSoftKeyboardOpen,
} from './runner/runnerUtils';
import DialogSurface from './ui/DialogSurface';
import { useFeedback } from './ui/FeedbackProvider';
import {
  AnimatedTabView,
  resolveTabDirection,
  type NavDirection,
} from './ui/MotionPrimitives';

const accountPrivacyLazy = lazyWithRetry(() => import('./AccountPrivacyModal'));
const customerFormLazy = lazyWithRetry(() => import('./CustomerForm'));
const qrScannerLazy = lazyWithRetry(() => import('./QrScannerModal'));
const androidGuideLazy = lazyWithRetry(() => import('./runner/AndroidOnboardingGuide'));
const runnerExploreLazy = lazyWithRetry(() => import('./runner/RunnerExplorePanel'));
const runnerInboxLazy = lazyWithRetry(() => import('./runner/RunnerInboxPanel'));
const runnerRecordLazy = lazyWithRetry(() => import('./runner/RunnerRecordPanel'));
const runnerYouHubLazy = lazyWithRetry(() => import('./runner/RunnerYouHubPanel'));
const achievementToastLazy = lazyWithRetry(() => import('./runner/AchievementUnlockToast'));
const runnerRewindLazy = lazyWithRetry(() => import('./runner/RunnerRewindModal'));
const shareStoryCardLazy = lazyWithRetry(() => import('./runner/ShareStoryCardDialog'));

const AccountPrivacyModal = accountPrivacyLazy.Component;
const CustomerForm = customerFormLazy.Component;
const QrScannerModal = qrScannerLazy.Component;
const AndroidOnboardingGuide = androidGuideLazy.Component;
const RunnerExplorePanel = runnerExploreLazy.Component;
const RunnerInboxPanel = runnerInboxLazy.Component;
const RunnerRecordPanel = runnerRecordLazy.Component;
const RunnerYouHubPanel = runnerYouHubLazy.Component;
const AchievementUnlockToast = achievementToastLazy.Component;
const RunnerRewindModal = runnerRewindLazy.Component;
const ShareStoryCardDialog = shareStoryCardLazy.Component;

interface RunnerDashboardProps {
  profile: UserProfile;
  initialRaceId?: string | null;
  onInitialRaceHandled?: () => void;
  initialPersonalIntent?: PersonalNavigationIntent | null;
  onPersonalIntentHandled?: () => void;
  onOpenSocials?: () => void;
  onReturnToOperations?: () => void;
  registerBeforeSwitchGuard?: (guard: (() => Promise<boolean>) | null) => void;
  workspaceSwitch?: WorkspaceSwitchProps;
  pendingApprovalNotice?: boolean;
}

interface FriendshipDoc {
  fromUid: string;
  toUid: string;
  members: string[];
  createdAt: string;
}

function mergeAwardedBadges(
  existing: readonly UserBadgeAward[],
  incoming: readonly UserBadgeAward[],
): UserBadgeAward[] {
  if (incoming.length === 0) return [...existing];
  const byBadgeId = new Map<string, UserBadgeAward>();
  for (const item of existing) {
    if (item?.badgeId) byBadgeId.set(item.badgeId, item);
  }
  for (const item of incoming) {
    if (!item?.badgeId) continue;
    const prev = byBadgeId.get(item.badgeId);
    byBadgeId.set(
      item.badgeId,
      prev ? { ...item, seenByUser: prev.seenByUser || item.seenByUser } : item,
    );
  }
  return Array.from(byBadgeId.values()).sort((a, b) =>
    String(b.earnedAt || '').localeCompare(String(a.earnedAt || '')),
  );
}

export default function RunnerDashboard({
  profile,
  initialRaceId,
  onInitialRaceHandled,
  initialPersonalIntent,
  onPersonalIntentHandled,
  onOpenSocials,
  onReturnToOperations,
  registerBeforeSwitchGuard,
  workspaceSwitch,
  pendingApprovalNotice,
}: RunnerDashboardProps) {
  const { can, inScope, authority, role } = useAccess();
  const isE2e = import.meta.env.DEV && profile.uid.startsWith('e2e-');
  const { confirm, notify } = useFeedback();
  const headerCtx = useWorkspaceHeader();
  const { isCompact, isSplitPane, isDesktop } = useRunnerViewport();
  const { online } = useNetworkSyncStatus();
  const [mobileCanvasActive, setMobileCanvasActive] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>(() =>
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
      ? 'dark'
      : 'light',
  );

  const [runnerProfiles, setRunnerProfiles] = useState<RunnerProfile[] | undefined>(() =>
    isE2e ? undefined : getRunnerDataStore().getRunnerProfilesSnapshot(profile.uid).profiles,
  );
  const [sharedRaces, setSharedRaces] = useState<Race[]>(() => getSharedRacesSnapshot().races);
  const [racesLoaded, setRacesLoaded] = useState<boolean>(() => getSharedRacesSnapshot().loaded);
  const [racesError, setRacesError] = useState<string | null>(() => getSharedRacesSnapshot().error);
  const [friendsCount, setFriendsCount] = useState<number>(() =>
    isE2e ? 0 : getRunnerDataStore().getFriendshipsSnapshot(profile.uid).count,
  );
  const [friendsLoaded, setFriendsLoaded] = useState<boolean>(() =>
    isE2e ? false : getRunnerDataStore().getFriendshipsSnapshot(profile.uid).loaded,
  );
  const [, startUiTransition] = useTransition();
  const lastDirectorySyncFpRef = useRef<{ uid: string; fp: string } | null>(null);
  const lastActivitySyncFpRef = useRef<{ uid: string; fp: string } | null>(null);

  const [incomingRequests, setIncomingRequests] = useState<InboxFriendRequestItem[]>(() =>
    isE2e ? [] : getRunnerDataStore().getIncomingRequestsSnapshot(profile.uid).items,
  );
  const [raceInvites, setRaceInvites] = useState<InboxRaceInviteItem[]>(() =>
    isE2e ? [] : getRunnerDataStore().getRaceInvitesSnapshot(profile.uid).items,
  );
  const [friendProfilesByUid, setFriendProfilesByUid] = useState<Record<string, FriendProfile>>(() =>
    isE2e ? {} : getRunnerDataStore().getFriendDetailsSnapshot(profile.uid).profilesByUid,
  );
  const [friendActivitiesByUid, setFriendActivitiesByUid] = useState<Record<string, FriendActivity>>(() =>
    isE2e ? {} : getRunnerDataStore().getFriendDetailsSnapshot(profile.uid).activitiesByUid,
  );
  const [friendDetailsLoaded, setFriendDetailsLoaded] = useState<boolean>(() =>
    isE2e ? false : getRunnerDataStore().getFriendDetailsSnapshot(profile.uid).loaded,
  );
  const [homeNeedsFriendDetails, setHomeNeedsFriendDetails] = useState(false);
  const [recordedRuns, setRecordedRuns] = useState<RecordedRunSummary[]>(() =>
    isE2e ? [] : getRunnerDataStore().getRecordedRunsSnapshot(profile.uid).runs,
  );
  const [recordedRunsLoaded, setRecordedRunsLoaded] = useState<boolean>(() =>
    isE2e ? false : getRunnerDataStore().getRecordedRunsSnapshot(profile.uid).loaded,
  );
  const [recordedRunsError, setRecordedRunsError] = useState<string | null>(() =>
    isE2e ? null : getRunnerDataStore().getRecordedRunsSnapshot(profile.uid).error,
  );
  const [isRecordingRun, setIsRecordingRun] = useState(false);
  const [badgeCatalog, setBadgeCatalog] = useState<BadgeDefinition[]>(() =>
    isE2e ? [] : getRunnerDataStore().getBadgeCatalogSnapshot().badges,
  );
  const [badgesLoaded, setBadgesLoaded] = useState<boolean>(() =>
    isE2e ? false : getRunnerDataStore().getBadgeCatalogSnapshot().loaded,
  );
  const [badgesError, setBadgesError] = useState<string | null>(() =>
    isE2e ? null : getRunnerDataStore().getBadgeCatalogSnapshot().error,
  );
  const [userBadges, setUserBadges] = useState<UserBadgeAward[]>(() =>
    isE2e ? [] : getRunnerDataStore().getUserBadgesSnapshot(profile.uid).awards,
  );
  const [userBadgesLoaded, setUserBadgesLoaded] = useState<boolean>(() =>
    isE2e ? false : getRunnerDataStore().getUserBadgesSnapshot(profile.uid).loaded,
  );
  const [athleteProgression, setAthleteProgression] = useState<AthleteProgression>(() =>
    isE2e
      ? createDefaultAthleteProgression(profile.uid)
      : getRunnerDataStore().getAthleteProgressionState(profile.uid).progression,
  );
  const [eligibleBadgeIds, setEligibleBadgeIds] = useState<string[]>([]);
  const [claimingBadgeId, setClaimingBadgeId] = useState<string | null>(null);
  const [claimingAllBadges, setClaimingAllBadges] = useState(false);

  const canFriends = can('personal.friends');
  const canInvites = can('personal.invites');
  const canSocial = can('personal.social');
  const canEngraving = can('personal.engraving');
  const canRegister = can('personal.register');
  const canRecord = can('personal.record');
  const canAnyRunnerData =
    can('personal.register') ||
    can('personal.results') ||
    can('personal.bibs') ||
    can('personal.certificates');

  const hasPaymentParam =
    typeof window !== 'undefined' && Boolean(new URLSearchParams(window.location.search).get('payment'));

  const allowedTabs = useMemo(() => resolveAllowedRunnerTabs(can), [can]);
  const homeTab = useMemo(() => resolveDefaultRunnerTab(can, false), [can]);

  const [tab, setTab] = useState<RunnerTab>(() => {
    if (initialRaceId && allowedTabs.includes('explore')) {
      return 'explore';
    }
    return resolveDefaultRunnerTab(can, hasPaymentParam);
  });
  const [tabDirection, setTabDirection] = useState<NavDirection>('forward');
  useEffect(() => {
    if (tab === 'record') return;
    let active = true;
    const flush = async () => {
      if (navigator.onLine === false || !loadPendingCheckpointQueue(profile.uid).length) return;
      const result = await flushPendingCheckpointQueue(profile.uid, submitGpsCheckpointPass, undefined, (item) => {
        if (active) notify({ tone: 'error', title: `Checkpoint needs review: ${item.markerName}`, message: 'Official timing did not accept this queued GPS pass. Contact the race organizer.' });
      });
      if (active && result.synced) notify({ tone: 'success', title: `${result.synced} race checkpoint${result.synced === 1 ? '' : 's'} synced` });
    };
    void flush();
    const timer = window.setInterval(() => void flush(), 12_000);
    window.addEventListener('online', flush);
    return () => { active = false; window.clearInterval(timer); window.removeEventListener('online', flush); };
  }, [tab, profile.uid, notify]);
  const [showProfile, setShowProfile] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);

  // Shared QR scanner + Bib Claim dialogs
  const [showEventQrScanner, setShowEventQrScanner] = useState(false);
  const [scannedRaceId, setScannedRaceId] = useState<string | null>(null);
  const [pendingDeepLinkRaceId, setPendingDeepLinkRaceId] = useState<string | null>(() => initialRaceId || null);
  const [pendingDeepLinkAction, setPendingDeepLinkAction] = useState<'inspect' | 'register'>('inspect');
  const [requestedPassRaceId, setRequestedPassRaceId] = useState<string | null>(null);
  const [eventQrMessage, setEventQrMessage] = useState('');
  const [eventQrError, setEventQrError] = useState('');
  const [pendingBibClaim, setPendingBibClaim] = useState<
    (RaceBibClaimPreview & { payload: { raceId: string; bibNumber: string } }) | null
  >(null);
  const [claimingBib, setClaimingBib] = useState(false);
  const [bibClaimError, setBibClaimError] = useState('');

  // Explore hub state
  const [exploreSection, setExploreSection] = useState<ExploreSection>('races');
  const [exploreRacesFilter, setExploreRacesFilter] = useState<ExploreRacesFilter>('open');
  const [exploreSearch, setExploreSearch] = useState('');
  const [exploreMetrics, setExploreMetrics] = useState<ExploreMetrics>({
    total: 0,
    unjoined: 0,
    registered: 0,
    catalogAll: 0,
    catalogUpcoming: 0,
    catalogCompleted: 0,
    showing: 0,
    routesCount: 0,
  });
  const [eventsInFormFlow, setEventsInFormFlow] = useState(false);

  // You hub state
  const [youSection, setYouSection] = useState<YouSection>('overview');
  const [myPassesSearch, setMyPassesSearch] = useState('');
  const [myPassesFilter, setMyPassesFilter] = useState<MyPassesFilter>('all');
  const [myPassesMetrics, setMyPassesMetrics] = useState({ all: 0, upcoming: 0, completed: 0, showing: 0 });
  const [friendsSearch, setFriendsSearch] = useState('');

  // Record preview preselected course & Inbox thread deep-link target
  const [preselectedCourse, setPreselectedCourse] = useState<ExploreCourseRunTarget | null>(null);
  const [requestedInboxTarget, setRequestedInboxTarget] = useState<
    { type: 'club'; clubId: string } | { type: 'dm'; targetUid: string } | null
  >(null);
  const [inboxExtraUnread, setInboxExtraUnread] = useState(0);

  const androidGuideEnabled = useMemo(
    () =>
      isAndroidGuideEnabled({
        isAndroidNative: isAndroidNativeApp(),
        isDev: import.meta.env.DEV,
      }),
    [],
  );
  const [androidGuideOpen, setAndroidGuideOpen] = useState(false);
  const [androidGuideInitialStep, setAndroidGuideInitialStep] = useState<AndroidGuideStepId>('home');
  const [shareCardModel, setShareCardModel] = useState<StoryCardModel | null>(null);
  const [rewindOpen, setRewindOpen] = useState(false);
  const [simulatedTestRaceId, setSimulatedTestRaceId] = useState<string | null>(null);
  const [simViewMode, setSimViewMode] = useState<'runner' | 'visitor'>('runner');
  const [reseedingTestRunner, setReseedingTestRunner] = useState(false);
  const [deletingSimulatedTestRace, setDeletingSimulatedTestRace] = useState(false);
  const autoLaunchedGuideUidRef = useRef<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent('racepulse:android-guide-open', { detail: { open: androidGuideOpen } }));
    return () => {
      if (androidGuideOpen) {
        window.dispatchEvent(new CustomEvent('racepulse:android-guide-open', { detail: { open: false } }));
      }
    };
  }, [androidGuideOpen]);

  useEffect(() => {
    setInboxExtraUnread(0);
  }, [profile.uid]);

  const handleExploreMetricsChange = useCallback((next: ExploreMetrics) => {
    setExploreMetrics((prev) =>
      prev.total === next.total &&
      prev.unjoined === next.unjoined &&
      prev.registered === next.registered &&
      prev.catalogAll === next.catalogAll &&
      prev.catalogUpcoming === next.catalogUpcoming &&
      prev.catalogCompleted === next.catalogCompleted &&
      prev.showing === next.showing &&
      prev.routesCount === next.routesCount
        ? prev
        : next,
    );
  }, []);

  const handleMyPassesMetricsChange = useCallback(
    (next: { all: number; upcoming: number; completed: number; showing: number }) => {
      setMyPassesMetrics((prev) =>
        prev.all === next.all &&
        prev.upcoming === next.upcoming &&
        prev.completed === next.completed &&
        prev.showing === next.showing
          ? prev
          : next,
      );
    },
    [],
  );

  const handleEventsDeepLinkHandled = useCallback(() => {
    setScannedRaceId(null);
    setPendingDeepLinkRaceId(null);
    setPendingDeepLinkAction('inspect');
  }, []);

  const handlePassDeepLinkHandled = useCallback(() => {
    setRequestedPassRaceId(null);
  }, []);

  const headerSearchRef = useRef<HTMLInputElement>(null);
  const tabRef = useRef<RunnerTab>(tab);
  tabRef.current = tab;
  const homeTabRef = useRef<RunnerTab>(homeTab);
  homeTabRef.current = homeTab;
  const exploreSectionRef = useRef<ExploreSection>(exploreSection);
  exploreSectionRef.current = exploreSection;
  const youSectionRef = useRef<YouSection>(youSection);
  youSectionRef.current = youSection;
  const showProfileRef = useRef(showProfile);
  showProfileRef.current = showProfile;
  const alertsOpenRef = useRef(alertsOpen);
  alertsOpenRef.current = alertsOpen;
  const isRecordingRunRef = useRef(isRecordingRun);
  isRecordingRunRef.current = isRecordingRun;

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    const syncTheme = () => setTheme(root.classList.contains('dark') ? 'dark' : 'light');
    syncTheme();
    const observer = new MutationObserver(syncTheme);
    observer.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (tab !== 'record') {
      setIsRecordingRun(false);
    }
  }, [tab]);

  const selectTab = useCallback(
    async (
      nextTab: RunnerTab,
      explicitDirection?: NavDirection,
      options?: { force?: boolean },
    ): Promise<boolean> => {
      const currentTab = tabRef.current;
      if (nextTab === currentTab) return true;
      if (!options?.force && isRecordingRunRef.current && currentTab === 'record' && nextTab !== 'record') {
        const leave = await confirm({
          title: 'Leave active run?',
          message:
            'Leaving Map stops live GPS tracking. Your latest saved snapshot stays recoverable when you return to Map.',
          confirmLabel: 'Leave Map',
          cancelLabel: 'Stay on Map',
        });
        if (!leave) return false;
      }
      setMobileCanvasActive(false);
      setEventsInFormFlow(false);
      startUiTransition(() => {
        setTabDirection(explicitDirection ?? resolveTabDirection(RUNNER_TAB_ORDER, currentTab, nextTab));
        setTab(nextTab);
      });
      if (typeof window !== 'undefined') {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
      return true;
    },
    [confirm],
  );

  useEffect(() => {
    if (!registerBeforeSwitchGuard) return undefined;
    registerBeforeSwitchGuard(async () => {
      if (isRecordingRunRef.current && tabRef.current === 'record') {
        return confirm({
          title: 'Leave active run?',
          message:
            'Leaving Map stops live GPS tracking. Your latest saved snapshot stays recoverable when you return to Map.',
          confirmLabel: 'Leave Map',
          cancelLabel: 'Stay on Map',
        });
      }
      return true;
    });
    return () => {
      registerBeforeSwitchGuard(null);
    };
  }, [registerBeforeSwitchGuard, confirm]);

  const switchTabThen = useCallback(
    (nextTab: RunnerTab, afterSwitch?: () => void, explicitDirection?: NavDirection) => {
      if (isRecordingRunRef.current && tabRef.current === 'record' && nextTab !== 'record') {
        void selectTab(nextTab, explicitDirection).then((moved) => {
          if (moved) afterSwitch?.();
        });
        return;
      }
      afterSwitch?.();
      void selectTab(nextTab, explicitDirection);
    },
    [selectTab],
  );

  useEffect(() => {
    if (!allowedTabs.includes(tab)) {
      void selectTab(homeTab, 'back', { force: true });
    }
  }, [allowedTabs, tab, homeTab, selectTab]);

  const handleOpenClubChat = useCallback(
    (clubId: string) => {
      if (!allowedTabs.includes('inbox')) return;
      switchTabThen('inbox', () => {
        setRequestedInboxTarget({ type: 'club', clubId });
      });
    },
    [allowedTabs, switchTabThen],
  );

  const handleStartDm = useCallback(
    (targetUid: string) => {
      if (!allowedTabs.includes('inbox')) return;
      switchTabThen('inbox', () => {
        setRequestedInboxTarget({ type: 'dm', targetUid });
      });
    },
    [allowedTabs, switchTabThen],
  );

  useEffect(() => {
    if (!canRecord) {
      setRecordedRuns([]);
      setRecordedRunsLoaded(true);
      setRecordedRunsError(null);
      return;
    }
    if (import.meta.env.DEV && profile.uid.startsWith('e2e-') && typeof window !== 'undefined') {
      try {
        const raw = window.sessionStorage.getItem('racepulse_e2e_recorded_runs');
        if (raw !== null) {
          const parsed = JSON.parse(raw) as RecordedRunSummary[];
          if (Array.isArray(parsed)) {
            setRecordedRuns(parsed);
            setRecordedRunsLoaded(true);
            setRecordedRunsError(null);
            return;
          }
        }
      } catch (err) {
        console.warn('[RunnerDashboard] Ignored invalid E2E recordedRuns fixture:', err);
      }
    }
    return getRunnerDataStore().subscribeRecordedRuns(profile.uid, (snap) => {
      setRecordedRuns(snap.runs);
      setRecordedRunsLoaded(snap.loaded);
      setRecordedRunsError(snap.error);
    });
  }, [canRecord, profile.uid]);

  useEffect(() => {
    if (import.meta.env.DEV && profile.uid.startsWith('e2e-')) {
      let cancelled = false;
      void import('../lib/badges/e2eFixtures').then((fx) => {
        if (cancelled) return;
        setBadgeCatalog(fx.readDevSessionJson<BadgeDefinition>(fx.E2E_BADGES_KEY) ?? []);
        setBadgesLoaded(true);
        setBadgesError(null);
        setUserBadges(fx.readDevUserBadgesFixture());
        setUserBadgesLoaded(true);
        setAthleteProgression(fx.readDevProgressionFixture(profile.uid));
      });
      return () => {
        cancelled = true;
      };
    }

    const store = getRunnerDataStore();
    const unsubCatalog = store.subscribeBadgeCatalog((snap) => {
      setBadgeCatalog(snap.badges);
      setBadgesLoaded(snap.loaded);
      setBadgesError(snap.error);
    });

    const unsubUserBadges = store.subscribeUserBadges(profile.uid, (snap) => {
      setUserBadges(snap.awards);
      setUserBadgesLoaded(snap.loaded);
      if (snap.error) {
        setBadgesError((prevErr) => prevErr ?? snap.error);
      }
    });

    const unsubProgression = store.subscribeAthleteProgression(profile.uid, (snap) => {
      setAthleteProgression(snap.progression);
    });

    return () => {
      unsubCatalog();
      unsubUserBadges();
      unsubProgression();
    };
  }, [profile.uid]);

  const earnedBadgeIdsKey = useMemo(
    () => userBadges.map((item) => item.badgeId).sort().join(','),
    [userBadges],
  );
  const shouldCheckEligibleBadges =
    tab === 'you' && (youSection === 'badges' || youSection === 'overview');

  useEffect(() => {
    if (!profile.uid) {
      setEligibleBadgeIds([]);
      return;
    }
    if (import.meta.env.DEV && profile.uid.startsWith('e2e-')) {
      let cancelled = false;
      void import('../lib/badges/e2eFixtures').then((fx) => {
        if (cancelled) return;
        const earnedSet = new Set(earnedBadgeIdsKey ? earnedBadgeIdsKey.split(',') : []);
        const catalogSet = new Set(badgeCatalog.map((item) => item.badgeId));
        const eligible = fx
          .readDevEligibleBadgeIdsFixture()
          .filter((id) => !earnedSet.has(id) && (catalogSet.size === 0 || catalogSet.has(id)));
        setEligibleBadgeIds(eligible);
      });
      return () => {
        cancelled = true;
      };
    }
    if (!shouldCheckEligibleBadges || !badgesLoaded || !userBadgesLoaded) return;

    let cancelled = false;
    const fingerprint = `${profile.primaryClubId || ''}|${earnedBadgeIdsKey}`;
    void getRunnerDataStore()
      .fetchEligibleBadgesCached(profile.uid, fingerprint)
      .then((eligibleIds) => {
        if (cancelled) return;
        const earnedSet = new Set(earnedBadgeIdsKey ? earnedBadgeIdsKey.split(',') : []);
        setEligibleBadgeIds(eligibleIds.filter((id) => !earnedSet.has(id)));
      })
      .catch((err) => {
        console.warn('[RunnerDashboard] fetchEligibleBadges skipped or failed:', err);
      });
    return () => {
      cancelled = true;
    };
  }, [
    profile.uid,
    profile.primaryClubId,
    shouldCheckEligibleBadges,
    badgesLoaded,
    userBadgesLoaded,
    earnedBadgeIdsKey,
    badgeCatalog,
  ]);

  const handleClaimBadge = useCallback(
    async (badgeId: string) => {
      if (!profile.uid || !badgeId || claimingBadgeId || claimingAllBadges) return;
      setClaimingBadgeId(badgeId);
      try {
        if (import.meta.env.DEV && profile.uid.startsWith('e2e-')) {
          const fx = await import('../lib/badges/e2eFixtures');
          const outcome = fx.claimDevBadgesFixture(
            badgeCatalog,
            [badgeId],
            profile.uid,
            userBadges,
          );
          setUserBadges(outcome.nextAwards);
          setEligibleBadgeIds(outcome.remainingEligibleIds);
          setAthleteProgression(outcome.progression);
          const claimed = outcome.claimedBadges[0];
          notify({
            tone: 'success',
            title: 'Badge claimed',
            message: claimed
              ? `Claimed ${claimed.badgeName} (+${claimed.xpAwarded} XP).`
              : 'Badge added to your Trophy Case.',
          });
          return;
        }
        const res = await claimBadges({ badgeId });
        const store = getRunnerDataStore();
        store.invalidateEligibleBadges(profile.uid);
        if (res.claimedBadges.length > 0) {
          setUserBadges((prev) => mergeAwardedBadges(prev, res.claimedBadges));
          store.updateUserBadgesOptimistic(profile.uid, (prev) =>
            mergeAwardedBadges(prev, res.claimedBadges),
          );
        }
        setEligibleBadgeIds(res.eligibleBadgeIds.filter((id) => id !== badgeId));
        if (res.progression) {
          const normalized = normalizeAthleteProgression(profile.uid, res.progression);
          setAthleteProgression(normalized);
          store.setAthleteProgressionOptimistic(profile.uid, normalized);
        }
        const claimed = res.claimedBadges[0];
        notify({
          tone: 'success',
          title: 'Badge claimed',
          message: claimed
            ? `Claimed ${claimed.badgeName} (+${claimed.xpAwarded} XP).`
            : 'Badge added to your Trophy Case.',
        });
      } catch (err) {
        notify({
          tone: 'error',
          title: 'Unable to claim badge',
          message: err instanceof Error && err.message ? err.message : 'Please try again.',
        });
      } finally {
        setClaimingBadgeId(null);
      }
    },
    [profile.uid, claimingBadgeId, claimingAllBadges, badgeCatalog, userBadges, notify],
  );

  const handleClaimAllBadges = useCallback(async () => {
    if (!profile.uid || eligibleBadgeIds.length === 0 || claimingBadgeId || claimingAllBadges) return;
    setClaimingAllBadges(true);
    try {
      if (import.meta.env.DEV && profile.uid.startsWith('e2e-')) {
        const fx = await import('../lib/badges/e2eFixtures');
        const outcome = fx.claimDevBadgesFixture(
          badgeCatalog,
          eligibleBadgeIds,
          profile.uid,
          userBadges,
        );
        setUserBadges(outcome.nextAwards);
        setEligibleBadgeIds(outcome.remainingEligibleIds);
        setAthleteProgression(outcome.progression);
        notify({
          tone: 'success',
          title: 'Milestones claimed',
          message: `Claimed ${outcome.claimedBadges.length} badge${outcome.claimedBadges.length === 1 ? '' : 's'} into your Trophy Case.`,
        });
        return;
      }
      const res = await claimBadges({ claimAll: true });
      const store = getRunnerDataStore();
      store.invalidateEligibleBadges(profile.uid);
      if (res.claimedBadges.length > 0) {
        setUserBadges((prev) => mergeAwardedBadges(prev, res.claimedBadges));
        store.updateUserBadgesOptimistic(profile.uid, (prev) =>
          mergeAwardedBadges(prev, res.claimedBadges),
        );
      }
      const claimedSet = new Set(res.claimedBadges.map((item) => item.badgeId));
      setEligibleBadgeIds(res.eligibleBadgeIds.filter((id) => !claimedSet.has(id)));
      if (res.progression) {
        const normalized = normalizeAthleteProgression(profile.uid, res.progression);
        setAthleteProgression(normalized);
        store.setAthleteProgressionOptimistic(profile.uid, normalized);
      }
      notify({
        tone: 'success',
        title: 'Milestones claimed',
        message: `Claimed ${res.claimedBadges.length} badge${res.claimedBadges.length === 1 ? '' : 's'} into your Trophy Case.`,
      });
    } catch (err) {
      notify({
        tone: 'error',
        title: 'Unable to claim badges',
        message: err instanceof Error && err.message ? err.message : 'Please try again.',
      });
    } finally {
      setClaimingAllBadges(false);
    }
  }, [profile.uid, eligibleBadgeIds, claimingBadgeId, claimingAllBadges, badgeCatalog, userBadges, notify]);

  useEffect(() => {
    return subscribeSharedRaces((rawList, loaded, err) => {
      if (err) {
        console.warn('Runner portal races listener failed:', err);
        setRacesError(err || 'Unable to load race events.');
        setRacesLoaded(true);
        return;
      }
      if (loaded) {
        setSharedRaces(rawList);
        setRacesError(null);
        setRacesLoaded(true);
      }
    });
  }, []);

  // Incoming pending friend requests listener (warm-cached)
  useEffect(() => {
    if (!canFriends || isE2e) {
      setIncomingRequests([]);
      return;
    }
    return getRunnerDataStore().subscribeIncomingRequests(profile.uid, (snap) => {
      setIncomingRequests(snap.items);
    });
  }, [canFriends, isE2e, profile.uid]);

  // Incoming pending race invites listener (warm-cached)
  useEffect(() => {
    if (!canInvites || isE2e) {
      setRaceInvites([]);
      return;
    }
    return getRunnerDataStore().subscribeRaceInvites(profile.uid, (snap) => {
      setRaceInvites(snap.items);
    });
  }, [canInvites, isE2e, profile.uid]);

  // Lightweight friendships listener (count + friend UIDs only)
  useEffect(() => {
    if (!canFriends || isE2e) {
      setFriendsCount(0);
      setFriendsLoaded(true);
      return;
    }
    return getRunnerDataStore().subscribeFriendships(profile.uid, (snap) => {
      setFriendsCount(snap.count);
      setFriendsLoaded(snap.loaded);
    });
  }, [canFriends, isE2e, profile.uid]);

  const shouldSubscribeFriendDetails =
    canFriends &&
    !isE2e &&
    ((tab === 'home' && homeNeedsFriendDetails) ||
      tab === 'inbox' ||
      (tab === 'you' && youSection === 'friends'));

  // Lazy, microtask-batched per-friend profile & activity doc listeners
  useEffect(() => {
    if (!shouldSubscribeFriendDetails) return undefined;
    return getRunnerDataStore().subscribeFriendDetails(profile.uid, (snap) => {
      setFriendProfilesByUid(snap.profilesByUid);
      setFriendActivitiesByUid(snap.activitiesByUid);
      setFriendDetailsLoaded(snap.loaded);
    });
  }, [shouldSubscribeFriendDetails, profile.uid]);

  const handleRequestFriendDetails = useCallback(() => {
    setHomeNeedsFriendDetails(true);
  }, []);

  useAndroidBackHandler(showProfile, () => setShowProfile(false));
  useAndroidBackHandler(alertsOpen, () => setAlertsOpen(false));
  useAndroidBackHandler(Boolean(pendingBibClaim), () => {
    if (!claimingBib) setPendingBibClaim(null);
  });

  useEffect(() => {
    const handleBack = (event: Event) => {
      const hardware = event instanceof CustomEvent && Boolean(event.detail?.hardware);
      if (hardware) {
        if (event.defaultPrevented) return;
        if (showProfileRef.current || alertsOpenRef.current) {
          event.preventDefault();
          setShowProfile(false);
          setAlertsOpen(false);
          return;
        }
        if (tabRef.current === 'record' && isRecordingRunRef.current) {
          event.preventDefault();
          return;
        }
        const target = resolveBackNavigationTarget({
          tab: tabRef.current,
          homeTab: homeTabRef.current,
          exploreSection: exploreSectionRef.current,
          youSection: youSectionRef.current,
        });
        if (!target) return;
        event.preventDefault();
        if (target.exploreSection) setExploreSection(target.exploreSection);
        if (target.youSection) setYouSection(target.youSection);
        void selectTab(target.tab, 'back');
        return;
      }

      if (tabRef.current === 'record' && isRecordingRunRef.current) {
        void selectTab(homeTabRef.current, 'back');
        return;
      }

      setShowProfile(false);
      setAlertsOpen(false);
      setExploreSection('races');
      setYouSection('overview');
      void selectTab(homeTabRef.current, 'back');
    };
    window.addEventListener('racepulse:back', handleBack);
    return () => window.removeEventListener('racepulse:back', handleBack);
  }, [selectTab]);

  // A race pass (for example a Virtual Run Proof card) can ask to open the
  // Record tab with the runner's registered course already selected.
  useEffect(() => {
    const handleStartCourseRun = (event: Event) => {
      const course = (event as CustomEvent<ExploreCourseRunTarget>).detail;
      if (!course?.raceId || !course.distanceId || !allowedTabs.includes('record')) return;
      setPreselectedCourse(course);
      void selectTab('record');
    };
    window.addEventListener('racepulse:start-course-run', handleStartCourseRun);
    return () => window.removeEventListener('racepulse:start-course-run', handleStartCourseRun);
  }, [allowedTabs, selectTab]);

  useEffect(() => {
    if (!initialRaceId) return;
    setPendingDeepLinkRaceId(initialRaceId);
    setExploreSection('races');
    setExploreRacesFilter('open');
    if (allowedTabs.includes('explore')) {
      selectTab('explore');
    }
    onInitialRaceHandled?.();
  }, [initialRaceId, allowedTabs, onInitialRaceHandled, selectTab]);

  useEffect(() => {
    if (!initialPersonalIntent) return;
    if (initialPersonalIntent.dmTargetUid && allowedTabs.includes('inbox')) {
      handleStartDm(initialPersonalIntent.dmTargetUid);
      onPersonalIntentHandled?.();
      return;
    }
    if (initialPersonalIntent.exploreSection) {
      setExploreSection(initialPersonalIntent.exploreSection);
    }
    if (initialPersonalIntent.exploreRacesFilter) {
      setExploreRacesFilter(initialPersonalIntent.exploreRacesFilter);
    }
    if (initialPersonalIntent.raceId) {
      setPendingDeepLinkRaceId(initialPersonalIntent.raceId);
    }
    if (initialPersonalIntent.youSection) {
      setYouSection(initialPersonalIntent.youSection);
    }
    if (initialPersonalIntent.simulateTestRaceId) {
      setSimulatedTestRaceId(initialPersonalIntent.simulateTestRaceId);
      setSimViewMode('runner');
      if (initialPersonalIntent.tab === 'you' && initialPersonalIntent.raceId) {
        setMyPassesFilter('all');
        setRequestedPassRaceId(initialPersonalIntent.raceId);
      }
    }
    if (allowedTabs.includes(initialPersonalIntent.tab)) {
      void selectTab(initialPersonalIntent.tab);
    }
    onPersonalIntentHandled?.();
  }, [initialPersonalIntent, allowedTabs, handleStartDm, onPersonalIntentHandled, selectTab]);

  useEffect(() => {
    if (!canAnyRunnerData) {
      setRunnerProfiles([]);
      return;
    }
    if (isE2e) {
      setRunnerProfiles([]);
      return;
    }
    return getRunnerDataStore().subscribeRunnerProfiles(profile.uid, (snap) => {
      if (snap.loaded) {
        setRunnerProfiles(snap.profiles ?? []);
      }
    });
  }, [profile.uid, canAnyRunnerData, isE2e]);

  const viewerContext = useMemo(
    () => ({
      uid: profile.uid,
      role: profile.role,
      isSuperAdmin: authority,
    }),
    [profile.uid, profile.role, authority],
  );

  const visibleRaces = useMemo(
    () => filterVisibleRaces(sharedRaces, viewerContext),
    [sharedRaces, viewerContext],
  );

  const effectiveRunnerProfiles = useMemo(() => {
    if (!runnerProfiles) return undefined;
    const raceById = new Map(sharedRaces.map((r) => [r.id, r]));
    const viewerFiltered = runnerProfiles.filter((rp) => {
      const race = raceById.get(rp.raceId);
      if (!race || !isTestRace(race)) return true;
      return canViewTestRace(race, viewerContext);
    });
    if (!simulatedTestRaceId || simViewMode !== 'visitor') return viewerFiltered;
    return viewerFiltered.filter((rp) => rp.raceId !== simulatedTestRaceId);
  }, [runnerProfiles, sharedRaces, viewerContext, simulatedTestRaceId, simViewMode]);

  const simulatedTestRace = useMemo(
    () => (simulatedTestRaceId ? visibleRaces.find((r) => r.id === simulatedTestRaceId) || null : null),
    [simulatedTestRaceId, visibleRaces],
  );

  const simulatedTestRunner = useMemo(
    () =>
      simulatedTestRaceId && runnerProfiles
        ? runnerProfiles.find((rp) => rp.raceId === simulatedTestRaceId) || null
        : null,
    [simulatedTestRaceId, runnerProfiles],
  );

  const runnerRecentRaces = useMemo(() => {
    if (!runnerProfiles || !racesLoaded) return null;
    const raceById = new Map(visibleRaces.map((r) => [r.id, r]));
    return [...runnerProfiles]
      .map((runner) => {
        const race = raceById.get(runner.raceId);
        if (!race || isTestRace(race)) return null;
        return { raceId: race.id, raceName: race.name, date: race.date, distance: runner.distance };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
      .slice(0, 6);
  }, [runnerProfiles, racesLoaded, visibleRaces]);

  // Publish safe public friend card only when semantic identity fields actually changed
  useEffect(() => {
    const username = profile.username?.trim().toLowerCase();
    if (!username) return;
    const fp = buildFriendDirectorySyncFingerprint({
      uid: profile.uid,
      username,
      displayName: profile.displayName,
      nickname: profile.nickname,
      photoURL: profile.photoURL,
      runClub: profile.runClub,
      role: profile.role,
    });
    const storageKey = `rp_friend_dir_fp:${profile.uid}`;
    let storedFp =
      lastDirectorySyncFpRef.current?.uid === profile.uid ? lastDirectorySyncFpRef.current.fp : null;
    if (!storedFp && typeof window !== 'undefined') {
      try {
        storedFp = window.sessionStorage.getItem(storageKey);
      } catch {
        // Ignore restricted sessionStorage contexts.
      }
    }
    if (storedFp === fp) return;

    let cancelled = false;
    const payload = {
      uid: profile.uid,
      username,
      displayName: profile.displayName,
      ...(profile.nickname ? { nickname: profile.nickname } : {}),
      ...(profile.photoURL ? { photoURL: profile.photoURL } : {}),
      updatedAt: new Date().toISOString(),
    };
    void Promise.all([
      setDoc(doc(db, 'friendDirectory', username), payload, { merge: true }),
      setDoc(doc(db, 'friendProfiles', profile.uid), payload, { merge: true }),
    ])
      .then(() => {
        if (cancelled) return;
        lastDirectorySyncFpRef.current = { uid: profile.uid, fp };
        try {
          if (typeof window !== 'undefined') {
            window.sessionStorage.setItem(storageKey, fp);
          }
        } catch {
          // Ignore restricted sessionStorage contexts.
        }
      })
      .catch((err) => console.warn('Failed to update friend profile:', err));

    return () => {
      cancelled = true;
    };
  }, [profile.uid, profile.username, profile.displayName, profile.nickname, profile.photoURL, profile.runClub, profile.role]);

  // Publish short race activity summary only when recentRaces fingerprint changed
  useEffect(() => {
    if (!runnerRecentRaces) return;
    const fp = buildFriendActivitySyncFingerprint({
      uid: profile.uid,
      displayName: profile.displayName,
      nickname: profile.nickname,
      photoURL: profile.photoURL,
      recentRaces: runnerRecentRaces,
    });
    const storageKey = `rp_friend_act_fp:${profile.uid}`;
    let storedFp =
      lastActivitySyncFpRef.current?.uid === profile.uid ? lastActivitySyncFpRef.current.fp : null;
    if (!storedFp && typeof window !== 'undefined') {
      try {
        storedFp = window.sessionStorage.getItem(storageKey);
      } catch {
        // Ignore restricted sessionStorage contexts.
      }
    }
    if (storedFp === fp) return;

    let cancelled = false;
    void (async () => {
      try {
        await setDoc(doc(db, 'friendActivities', profile.uid), {
          uid: profile.uid,
          recentRaces: runnerRecentRaces,
          updatedAt: new Date().toISOString(),
        } satisfies FriendActivity);
        if (cancelled) return;
        lastActivitySyncFpRef.current = { uid: profile.uid, fp };
        try {
          if (typeof window !== 'undefined') {
            window.sessionStorage.setItem(storageKey, fp);
          }
        } catch {
          // Ignore restricted sessionStorage contexts.
        }
      } catch (err) {
        console.warn('Failed to update friend activity:', err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [profile.uid, profile.displayName, profile.nickname, profile.photoURL, runnerRecentRaces]);

  const { reminders, dismiss, notificationPermission, requestAlerts } = useRunnerReminders(effectiveRunnerProfiles);

  const inboxUnreadCount =
    countInboxUnreadTotal({
      pendingRequestsCount: incomingRequests.length,
      pendingInvitesCount: raceInvites.length,
      remindersCount: reminders.length,
    }) + inboxExtraUnread;

  const friendProfilesList = useMemo(
    () => Object.values(friendProfilesByUid),
    [friendProfilesByUid],
  );

  const friendFeed = useMemo(
    () => buildHomeFriendFeed(friendProfilesList, friendActivitiesByUid),
    [friendProfilesList, friendActivitiesByUid],
  );

  // Keep Runner Portal inside the unified 100dvh frame unless active registration form sticky scrolling is open.
  const isShellLocked = !eventsInFormFlow;
  const isLocked = isDesktop && isShellLocked;
  const isSplitLocked = isShellLocked;
  const imeOpen = useSoftKeyboardOpen(
    isCompact && !showProfile && !showEventQrScanner && !pendingBibClaim && !alertsOpen,
  );

  useEffect(() => {
    if (isSplitPane) setMobileCanvasActive(false);
  }, [isSplitPane, tab]);

  // Global desktop `/` focus shortcut for active top-bar search input
  useEffect(() => {
    if (!isDesktop) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
      if (showProfile || showEventQrScanner || Boolean(pendingBibClaim)) return;
      const target = event.target as HTMLElement | null;
      const isFormField =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable;
      if (isFormField) return;
      if (!headerSearchRef.current) return;
      event.preventDefault();
      headerSearchRef.current.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isDesktop, showProfile, showEventQrScanner, pendingBibClaim]);

  const scanEventQr = async (text: string): Promise<boolean> => {
    const bibPayload = parseRaceBibQr(text);
    if (bibPayload) {
      try {
        setEventQrError('');
        setEventQrMessage('Checking your race bib...');
        const preview = await previewRaceBibClaim(bibPayload);
        setPendingBibClaim({ ...preview, payload: bibPayload });
        setEventQrMessage(
          preview.alreadyLinked ? 'This race is already in My Passes.' : 'Race bib found: review the details to add it.',
        );
        window.setTimeout(() => setShowEventQrScanner(false), 300);
        return true;
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : 'We could not find a runner for this race bib QR code.';
        setEventQrError(msg);
        return false;
      }
    }
    try {
      const url = new URL(text.trim());
      const allowedHosts = new Set([
        'racepulseph.com',
        'www.racepulseph.com',
        'racepulseph.web.app',
        'racepulseph.firebaseapp.com',
        'localhost',
      ]);
      const raceId = url.searchParams.get('register')?.trim();
      if (!allowedHosts.has(url.hostname) || !raceId || !/^[A-Za-z0-9_-]{1,64}$/.test(raceId)) {
        setEventQrError('This is not a valid RacePulse event registration QR code.');
        return false;
      }
      setEventQrError('');
      setEventQrMessage('Event found: opening its registration form...');
      switchTabThen('explore', () => {
        setScannedRaceId(raceId);
        setExploreSection('races');
        setExploreRacesFilter('open');
      });
      window.setTimeout(() => setShowEventQrScanner(false), 450);
      return true;
    } catch {
      setEventQrError('This is not a valid RacePulse event registration QR code.');
      return false;
    }
  };

  const confirmBibClaim = async () => {
    if (!pendingBibClaim || pendingBibClaim.alreadyLinked) {
      const raceId = pendingBibClaim?.race.id;
      setPendingBibClaim(null);
      switchTabThen('you', () => {
        if (raceId) {
          setRequestedPassRaceId(raceId);
        }
        setYouSection('passes');
      });
      return;
    }
    setClaimingBib(true);
    setBibClaimError('');
    try {
      await claimRaceBib(pendingBibClaim.payload);
      const raceId = pendingBibClaim.race.id;
      setPendingBibClaim(null);
      switchTabThen('you', () => {
        setRequestedPassRaceId(raceId);
        setYouSection('passes');
      });
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : 'Unable to add this race to your account.';
      setBibClaimError(msg);
    } finally {
      setClaimingBib(false);
    }
  };

  const openQrScanner = () => {
    setEventQrError('');
    setEventQrMessage('');
    setBibClaimError('');
    setShowEventQrScanner(true);
  };

  const handleAcceptFriendRequest = useCallback(async (req: InboxFriendRequestItem) => {
    const requestRef = doc(db, 'friendRequests', `${req.fromUid}_${req.toUid}`);
    const batch = writeBatch(db);
    batch.update(requestRef, { status: 'accepted', respondedAt: new Date().toISOString() });
    batch.set(doc(db, 'friendships', `${req.fromUid}_${req.toUid}`), {
      fromUid: req.fromUid,
      toUid: req.toUid,
      members: [req.fromUid, req.toUid],
      createdAt: new Date().toISOString(),
    } satisfies FriendshipDoc);
    await batch.commit();
  }, []);

  const handleDeclineFriendRequest = useCallback(async (req: InboxFriendRequestItem) => {
    await updateDoc(doc(db, 'friendRequests', `${req.fromUid}_${req.toUid}`), {
      status: 'declined',
      respondedAt: new Date().toISOString(),
    });
  }, []);

  const handleOpenRaceInvite = useCallback(
    async (invite: InboxRaceInviteItem) => {
      try {
        await updateDoc(doc(db, 'raceInvites', `${invite.fromUid}_${invite.toUid}_${invite.raceId}`), {
          status: 'opened',
        });
      } catch (error) {
        console.warn('[RunnerDashboard] Failed to update raceInvite status:', error);
      }
      if (!allowedTabs.includes('explore')) return;
      setPendingDeepLinkRaceId(invite.raceId);
      setExploreSection('races');
      setExploreRacesFilter('open');
      selectTab('explore');
    },
    [allowedTabs, selectTab],
  );

  const badgesById = useMemo(
    () => new Map(badgeCatalog.map((item) => [item.badgeId, item])),
    [badgeCatalog],
  );

  const nextToastItem = useMemo(
    () => selectNextToastBadge(userBadges, badgesById),
    [userBadges, badgesById],
  );

  const handleDismissAchievementToast = useCallback(
    (award: UserBadgeAward) => {
      const markSeen = (prev: UserBadgeAward[]) =>
        prev.map((item) =>
          item.badgeId === award.badgeId ? { ...item, seenByUser: true } : item,
        );
      setUserBadges(markSeen);
      getRunnerDataStore().updateUserBadgesOptimistic(profile.uid, markSeen);
      if (import.meta.env.DEV && profile.uid.startsWith('e2e-')) {
        void import('../lib/badges/e2eFixtures').then((fx) => {
          fx.acknowledgeDevSeenBadgesFixture([award.badgeId]);
        });
        return;
      }
      void acknowledgeSeenBadges([award.badgeId]).catch((err) => {
        console.warn('[RunnerDashboard] acknowledgeSeenBadges failed:', err);
      });
    },
    [profile.uid],
  );

  const handleRunSaved = useCallback(
    (savedRun: RecordedRunSummary, outcome?: CompleteRecordedRunResponse) => {
      const store = getRunnerDataStore();
      const upsertRun = (prev: RecordedRunSummary[]) =>
        [savedRun, ...prev.filter((item) => item.runId !== savedRun.runId)].sort((a, b) =>
          String(b.startedAt || '').localeCompare(String(a.startedAt || '')),
        );
      setRecordedRuns(upsertRun);
      store.updateRecordedRunsOptimistic(profile.uid, upsertRun);
      store.invalidateEligibleBadges(profile.uid);
      setRecordedRunsLoaded(true);
      setRecordedRunsError(null);
      if (outcome?.newlyAwardedBadges && outcome.newlyAwardedBadges.length > 0) {
        const awarded = outcome.newlyAwardedBadges;
        setUserBadges((prev) => mergeAwardedBadges(prev, awarded));
        store.updateUserBadgesOptimistic(profile.uid, (prev) => mergeAwardedBadges(prev, awarded));
      }
      if (outcome?.progression) {
        const normalized = normalizeAthleteProgression(profile.uid, outcome.progression);
        setAthleteProgression(normalized);
        store.setAthleteProgressionOptimistic(profile.uid, normalized);
      }
    },
    [profile.uid],
  );

  const handleUpdateRunPrivacy = useCallback(
    async (run: RecordedRunSummary, nextPrivacy: RecordedRunPrivacy) => {
      if (run.privacy === nextPrivacy) return;
      try {
        const updated = await updateRecordedRun({ runId: run.runId, privacy: nextPrivacy });
        const applyUpdate = (prev: RecordedRunSummary[]) =>
          prev.map((item) => (item.runId === updated.runId ? updated : item));
        setRecordedRuns(applyUpdate);
        getRunnerDataStore().updateRecordedRunsOptimistic(profile.uid, applyUpdate);
        notify({
          tone: 'success',
          title: 'Run visibility updated',
          message: `"${updated.title}" is now set to ${updated.privacy}.`,
        });
      } catch (err) {
        const message =
          err instanceof Error && err.message ? err.message : 'Unable to update run visibility right now.';
        notify({
          tone: 'error',
          title: 'Visibility update failed',
          message,
        });
      }
    },
    [notify],
  );

  const handleDeleteRun = useCallback(
    async (run: RecordedRunSummary) => {
      const confirmed = await confirm({
        title: 'Delete recorded run?',
        message: `Delete "${run.title}" (${(run.distanceM / 1000).toFixed(2)} km)? This permanently removes the run summary and stored GPS track.`,
        confirmLabel: 'Delete run',
        cancelLabel: 'Keep run',
        destructive: true,
      });
      if (!confirmed) return;
      try {
        await deleteRecordedRun(run.runId);
        const removeRun = (prev: RecordedRunSummary[]) =>
          prev.filter((item) => item.runId !== run.runId);
        setRecordedRuns(removeRun);
        getRunnerDataStore().updateRecordedRunsOptimistic(profile.uid, removeRun);
        notify({
          tone: 'info',
          title: 'Recorded run deleted',
          message: `"${run.title}" was removed from your profile.`,
        });
      } catch (err) {
        const message =
          err instanceof Error && err.message ? err.message : 'Unable to delete this recorded run right now.';
        notify({
          tone: 'error',
          title: 'Delete failed',
          message,
        });
      }
    },
    [confirm, notify],
  );

  const handlePinBadges = useCallback(
    async (nextBadgeIds: string[]) => {
      try {
        const res = await pinAthleteBadges(nextBadgeIds, profile.uid, athleteProgression);
        const normalized = normalizeAthleteProgression(profile.uid, res.progression);
        setAthleteProgression(normalized);
        getRunnerDataStore().setAthleteProgressionOptimistic(profile.uid, normalized);
        notify({
          tone: 'success',
          title: 'Trophy case updated',
          message: `${res.pinnedBadgeIds.length}/3 trophies pinned to your profile.`,
        });
      } catch (err) {
        notify({
          tone: 'error',
          title: 'Could not pin trophies',
          message: err instanceof Error && err.message ? err.message : 'Try again in a moment.',
        });
      }
    },
    [profile.uid, athleteProgression, notify],
  );

  const handleOpenShareRun = useCallback(
    (run: RecordedRunSummary) => {
      setShareCardModel(
        buildStoryCardModel({
          kind: 'run',
          run,
          progression: athleteProgression,
          runnerName: profile.displayName || 'Runner',
        }),
      );
    },
    [athleteProgression, profile.displayName],
  );

  const handleOpenShareBadge = useCallback(
    (badge: BadgeDefinition, award: UserBadgeAward) => {
      setShareCardModel(
        buildStoryCardModel({
          kind: 'badge',
          badge,
          award,
          progression: athleteProgression,
          runnerName: profile.displayName || 'Runner',
        }),
      );
    },
    [athleteProgression, profile.displayName],
  );

  const handleExportRunGpx = useCallback(
    async (run: RecordedRunSummary) => {
      try {
        const points = await loadRecordedRunTrackPoints(run);
        if (points.length === 0) {
          notify({
            tone: 'info',
            title: 'No GPX points to export',
            message: run.homePrivacyTrimEnabled
              ? 'Runs under 450 m fall inside the 200 m privacy trim zone, so GPS coordinates are omitted.'
              : 'No GPS track points were stored for this recorded run.',
          });
          return;
        }
        const xml = buildRunGpxXml({
          title: run.title,
          startedAt: run.startedAt,
          points,
          privacyTrimApplied: run.homePrivacyTrimEnabled,
          author: profile.displayName || 'RacePulsePH',
          distanceM: run.distanceM,
          elevationGainM: run.elevationGainM,
          elevationLossM: run.elevationLossM,
          courseName: run.courseRef
            ? `${run.courseRef.raceName} ${run.courseRef.distanceLabel}`.trim()
            : undefined,
        });
        const blob = new Blob([xml], { type: 'application/gpx+xml' });
        const url = URL.createObjectURL(blob);
        try {
          const link = document.createElement('a');
          link.href = url;
          link.download = `${slugifyFilename(run.title)}.gpx`;
          document.body.appendChild(link);
          link.click();
          document.body.removeChild(link);
        } finally {
          URL.revokeObjectURL(url);
        }
        notify({
          tone: 'success',
          title: 'GPX track exported',
          message: `${points.length} track points saved for "${run.title}".`,
        });
      } catch (err) {
        const message =
          err instanceof Error && err.message ? err.message : 'Unable to export GPX track right now.';
        notify({
          tone: 'error',
          title: 'GPX export failed',
          message,
        });
      }
    },
    [notify],
  );

  const registeredRaceIds = useMemo(
    () => new Set((effectiveRunnerProfiles || []).map((rp) => rp.raceId)),
    [effectiveRunnerProfiles],
  );
  const todayStr = philippineTodayStr();

  const portfolioCounts = useMemo(
    () => computeRunnerPortfolioCounts(effectiveRunnerProfiles || [], visibleRaces, todayStr),
    [effectiveRunnerProfiles, visibleRaces, todayStr],
  );

  const navItems: WorkspaceNavItem[] = useMemo(
    () =>
      allowedTabs.map((key) => {
        switch (key) {
          case 'home':
            return {
              key: 'home',
              icon: <Home className="w-4 h-4" />,
              label: 'Home',
              shortLabel: 'Home',
              active: tab === 'home',
              onClick: () => selectTab('home'),
            };
          case 'explore':
            return {
              key: 'explore',
              icon: <Flag className="w-4 h-4" />,
              label: 'Events & Explore',
              shortLabel: 'Events',
              active: tab === 'explore',
              onPreload: () => {
                void runnerExploreLazy.preload().catch(() => {});
              },
              onClick: () => {
                if (tab !== 'explore') {
                  switchTabThen('explore', () => {
                    setExploreSection('races');
                    setExploreRacesFilter('open');
                  });
                } else {
                  void selectTab('explore');
                }
              },
            };
          case 'record':
            return {
              key: 'record',
              icon: <MapIcon className="w-4 h-4" />,
              label: 'Map',
              shortLabel: 'Map',
              emphasis: 'primary-record',
              active: tab === 'record',
              onPreload: () => {
                void runnerRecordLazy.preload().catch(() => {});
              },
              onClick: () => selectTab('record'),
            };
          case 'inbox':
            return {
              key: 'inbox',
              icon: <Inbox className="w-4 h-4" />,
              label: 'Inbox',
              shortLabel: 'Inbox',
              badgeCount: inboxUnreadCount,
              active: tab === 'inbox',
              onPreload: () => {
                void runnerInboxLazy.preload().catch(() => {});
              },
              onClick: () => selectTab('inbox'),
            };
          case 'you':
            return {
              key: 'you',
              icon: <User className="w-4 h-4" />,
              label: 'You',
              shortLabel: 'You',
              active: tab === 'you',
              onPreload: () => {
                void runnerYouHubLazy.preload().catch(() => {});
              },
              onClick: () => selectTab('you'),
            };
        }
      }),
    [allowedTabs, tab, inboxUnreadCount, selectTab, switchTabThen],
  );

  const activeDesktopNavKey = useMemo(
    () =>
      resolveRunnerDesktopNavActiveKey({
        tab,
        exploreSection,
        exploreRacesFilter,
        youSection,
      }),
    [tab, exploreSection, exploreRacesFilter, youSection],
  );

  const desktopNavItems: WorkspaceNavItem[] = useMemo(() => {
    const items: WorkspaceNavItem[] = [];
    const canSeeMyRaces =
      can('personal.results') || can('personal.bibs') || can('personal.certificates');

    if (allowedTabs.includes('explore') && (canRegister || can('personal.results'))) {
      items.push({
        key: 'events',
        group: 'Race Hub',
        tourTarget: 'nav-events',
        icon: <Flag className="w-4 h-4" />,
        label: 'Events',
        shortLabel: 'Events',
        countLabel: racesLoaded && portfolioCounts.openRaces > 0 ? portfolioCounts.openRaces : undefined,
        active: activeDesktopNavKey === 'events',
        onPreload: () => {
          void runnerExploreLazy.preload().catch(() => {});
        },
        onClick: () =>
          switchTabThen('explore', () => {
            setExploreSection('races');
            setExploreRacesFilter('open');
          }),
      });
      items.push({
        key: 'all-races',
        group: 'Race Hub',
        icon: <Trophy className="w-4 h-4" />,
        label: 'All Races',
        shortLabel: 'All Races',
        active: activeDesktopNavKey === 'all-races',
        onPreload: () => {
          void runnerExploreLazy.preload().catch(() => {});
        },
        onClick: () =>
          switchTabThen('explore', () => {
            setExploreSection('races');
            setExploreRacesFilter('all');
          }),
      });
    }

    if (allowedTabs.includes('you') && canSeeMyRaces) {
      items.push({
        key: 'my-races',
        group: 'Race Hub',
        tourTarget: 'nav-my-races',
        icon: <ClipboardList className="w-4 h-4" />,
        label: 'My Races',
        shortLabel: 'My Races',
        countLabel: portfolioCounts.totalPasses > 0 ? portfolioCounts.totalPasses : undefined,
        active: activeDesktopNavKey === 'my-races',
        onPreload: () => {
          void runnerYouHubLazy.preload().catch(() => {});
        },
        onClick: () =>
          switchTabThen('you', () => {
            setMyPassesFilter('all');
            setYouSection('passes');
          }),
      });
    }

    if (allowedTabs.includes('you') && canFriends) {
      items.push({
        key: 'friends',
        group: 'Race Hub',
        icon: <Users2 className="w-4 h-4" />,
        label: 'Friends',
        shortLabel: 'Friends',
        countLabel: friendsCount > 0 ? friendsCount : undefined,
        active: activeDesktopNavKey === 'friends',
        onPreload: () => {
          void runnerYouHubLazy.preload().catch(() => {});
        },
        onClick: () =>
          switchTabThen('you', () => {
            setYouSection('friends');
          }),
      });
    }

    if (allowedTabs.includes('you') && canEngraving) {
      items.push({
        key: 'engraving',
        group: 'Race Hub',
        icon: <Award className="w-4 h-4" />,
        label: 'Engraving',
        shortLabel: 'Engraving',
        active: activeDesktopNavKey === 'engraving',
        onPreload: () => {
          void runnerYouHubLazy.preload().catch(() => {});
        },
        onClick: () =>
          switchTabThen('you', () => {
            setYouSection('engraving');
          }),
      });
    }

    if (allowedTabs.includes('home')) {
      items.push({
        key: 'home',
        group: 'Portal & Training',
        icon: <Home className="w-4 h-4" />,
        label: 'Home',
        shortLabel: 'Home',
        active: activeDesktopNavKey === 'home',
        onClick: () => selectTab('home'),
      });
    }

    if (allowedTabs.includes('explore')) {
      items.push({
        key: 'routes-clubs',
        group: 'Portal & Training',
        icon: <Compass className="w-4 h-4" />,
        label: 'Routes & Clubs',
        shortLabel: 'Routes',
        active: activeDesktopNavKey === 'routes-clubs',
        onPreload: () => {
          void runnerExploreLazy.preload().catch(() => {});
        },
        onClick: () =>
          switchTabThen('explore', () => {
            setExploreSection('routes');
          }),
      });
    }

    if (allowedTabs.includes('record')) {
      items.push({
        key: 'record',
        group: 'Portal & Training',
        icon: <MapIcon className="w-4 h-4" />,
        label: 'Map',
        shortLabel: 'Map',
        emphasis: 'primary-record',
        active: activeDesktopNavKey === 'record',
        onPreload: () => {
          void runnerRecordLazy.preload().catch(() => {});
        },
        onClick: () => selectTab('record'),
      });
    }

    if (allowedTabs.includes('inbox')) {
      items.push({
        key: 'inbox',
        group: 'Portal & Training',
        icon: <Inbox className="w-4 h-4" />,
        label: 'Inbox',
        shortLabel: 'Inbox',
        badgeCount: inboxUnreadCount,
        active: activeDesktopNavKey === 'inbox',
        onPreload: () => {
          void runnerInboxLazy.preload().catch(() => {});
        },
        onClick: () => selectTab('inbox'),
      });
    }

    if (allowedTabs.includes('you')) {
      items.push({
        key: 'profile-badges',
        group: 'Portal & Training',
        icon: <User className="w-4 h-4" />,
        label: 'Profile & Badges',
        shortLabel: 'Profile',
        active: activeDesktopNavKey === 'profile-badges',
        onPreload: () => {
          void runnerYouHubLazy.preload().catch(() => {});
        },
        onClick: () =>
          switchTabThen('you', () => {
            setYouSection('overview');
          }),
      });
    }

    return items;
  }, [
    activeDesktopNavKey,
    allowedTabs,
    can,
    canEngraving,
    canFriends,
    canRegister,
    friendsCount,
    inboxUnreadCount,
    portfolioCounts.openRaces,
    portfolioCounts.totalPasses,
    racesLoaded,
    selectTab,
    switchTabThen,
  ]);

  const activeTabMeta: Record<RunnerTab, { title: string; icon: React.ReactNode }> = {
    home: {
      title: 'Home',
      icon: <Home className="w-4 h-4 text-red-400 shrink-0" aria-hidden="true" />,
    },
    explore: {
      title: 'Explore',
      icon: <Compass className="w-4 h-4 text-red-400 shrink-0" aria-hidden="true" />,
    },
    record: {
      title: 'Map',
      icon: <MapIcon className="w-4 h-4 text-red-400 shrink-0" aria-hidden="true" />,
    },
    inbox: {
      title: 'Inbox',
      icon: <Inbox className="w-4 h-4 text-red-400 shrink-0" aria-hidden="true" />,
    },
    you: {
      title: 'You',
      icon: <User className="w-4 h-4 text-red-400 shrink-0" aria-hidden="true" />,
    },
  };
  const currentMeta = activeTabMeta[tab] ?? activeTabMeta.home;

  // Active header search config per tab/sub-section
  const activeSearchConfig =
    tab === 'explore' &&
    (exploreSection === 'races' || exploreSection === 'routes' || exploreSection === 'clubs') &&
    !eventsInFormFlow
      ? {
          id: 'runner_explore_header_search',
          value: exploreSearch,
          onChange: setExploreSearch,
          label:
            exploreSection === 'routes'
              ? 'Search published Philippine courses by race, region, or distance'
              : exploreSection === 'clubs'
                ? 'Search running clubs by name, city, or schedule'
                : 'Search races by name, date, or distance',
          placeholder:
            exploreSection === 'routes'
              ? 'Search route, province, or distance... (/)'
              : exploreSection === 'clubs'
                ? 'Search clubs by name, city, or schedule... (/)'
                : 'Search race, date, or distance... (/)',
        }
      : tab === 'you' && youSection === 'passes'
      ? {
          id: 'runner_passes_header_search',
          value: myPassesSearch,
          onChange: setMyPassesSearch,
          label: 'Search your registered race passes',
          placeholder: 'Search race, bib #, or distance... (/)',
        }
      : tab === 'you' && youSection === 'friends'
      ? {
          id: 'runner_friends_header_search',
          value: friendsSearch,
          onChange: setFriendsSearch,
          label: 'Filter connected friends by name or handle',
          placeholder: 'Filter connected friends... (/)',
        }
      : null;

  const headerLeftMarkup = (
    <div className="flex items-center gap-3 flex-1 min-w-0">
      <span className="h-5 w-px bg-white/15 shrink-0" aria-hidden="true" />
      <div className="flex items-center gap-2 shrink-0">
        {currentMeta.icon}
        <span className="text-xs font-display font-semibold uppercase tracking-wider text-white whitespace-nowrap">
          {currentMeta.title}
        </span>
      </div>

      {activeSearchConfig && (
        <div className="relative flex-1 min-w-[180px] max-w-sm">
          <Search
            className="w-3.5 h-3.5 text-zinc-300 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <label htmlFor={activeSearchConfig.id} className="sr-only">
            {activeSearchConfig.label}
          </label>
          <input
            ref={headerSearchRef}
            id={activeSearchConfig.id}
            type="text"
            value={activeSearchConfig.value}
            onChange={(e) => activeSearchConfig.onChange(e.target.value)}
            placeholder={activeSearchConfig.placeholder}
            className="w-full h-9 rounded-lg border border-white/15 bg-white/10 pl-8 pr-9 text-xs font-semibold text-white placeholder-zinc-300 focus:outline-none focus:ring-2 focus:ring-red-400"
          />
          {activeSearchConfig.value && (
            <button
              type="button"
              onClick={() => activeSearchConfig.onChange('')}
              aria-label="Clear search"
              className="absolute right-1 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center rounded-md text-zinc-300 hover:text-white"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      )}
    </div>
  );

  const renderSegmentedHeaderFilter = <T extends string>(
    ariaLabel: string,
    options: { key: T; label: string; count: number; tourTarget?: string }[],
    value: T,
    onChange: (next: T) => void,
  ) => (
    <div
      className="inline-flex rounded-lg border border-white/15 bg-white/10 p-1 shrink-0"
      role="group"
      aria-label={ariaLabel}
    >
      {options.map((item) => {
        const active = value === item.key;
        return (
          <button
            key={item.key}
            type="button"
            data-tour-target={item.tourTarget}
            onClick={() => startUiTransition(() => onChange(item.key))}
            aria-pressed={active}
            className={`h-8 px-2.5 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 ${
              active ? 'bg-red-700 text-white' : 'text-zinc-200 hover:bg-white/10 hover:text-white'
            }`}
          >
            <span>{item.label}</span>
            <span className={`font-mono text-xs tabular-nums ${active ? 'text-white' : 'text-zinc-300'}`}>
              {item.count}
            </span>
          </button>
        );
      })}
    </div>
  );

  const showExploreRacesHeaderFilter = tab === 'explore' && exploreSection === 'races' && !eventsInFormFlow;
  const showPassesHeaderFilter = tab === 'you' && youSection === 'passes';
  const showHeaderAlerts = (runnerProfiles?.length ?? 0) > 0;
  const hasHeaderRightFilter = showExploreRacesHeaderFilter || showPassesHeaderFilter;
  const hasHeaderRightControls = hasHeaderRightFilter || showHeaderAlerts;

  const headerRightMarkup = hasHeaderRightControls ? (
    <div className="flex items-center gap-2" role="toolbar" aria-label="Runner view controls">
      {showExploreRacesHeaderFilter &&
        renderSegmentedHeaderFilter<ExploreRacesFilter>(
          'Filter explore races by status',
          [
            { key: 'open', label: 'Open Now', count: exploreMetrics.total, tourTarget: 'explore-open-filter' },
            { key: 'upcoming', label: 'Upcoming', count: exploreMetrics.catalogUpcoming },
            { key: 'completed', label: 'Completed', count: exploreMetrics.catalogCompleted },
            { key: 'all', label: 'All', count: exploreMetrics.catalogAll },
            { key: 'joined', label: 'Joined', count: exploreMetrics.registered },
          ],
          exploreRacesFilter,
          setExploreRacesFilter,
        )}

      {showPassesHeaderFilter &&
        renderSegmentedHeaderFilter<MyPassesFilter>(
          'Filter my passes by status',
          [
            { key: 'all', label: 'All Passes', count: myPassesMetrics.all },
            { key: 'upcoming', label: 'Upcoming', count: myPassesMetrics.upcoming },
            { key: 'completed', label: 'Done', count: myPassesMetrics.completed },
          ],
          myPassesFilter,
          setMyPassesFilter,
        )}

      {hasHeaderRightFilter && showHeaderAlerts && (
        <span
          role="separator"
          aria-orientation="vertical"
          className="h-5 border-l border-white/15 shrink-0"
        />
      )}

      {showHeaderAlerts && (
        <button
          type="button"
          onClick={() => setAlertsOpen((open) => !open)}
          aria-expanded={alertsOpen}
          aria-controls="runner_alerts_drawer"
          aria-label={`Race alerts (${reminders.length})`}
          className={`min-h-11 px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 ${
            alertsOpen
              ? 'border-red-500/40 bg-red-700 text-white'
              : reminders.length > 0
                ? 'border-amber-400/35 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                : 'border-white/15 bg-white/10 text-zinc-200 hover:bg-white/15 hover:text-white'
          }`}
        >
          <BellRing className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span className="hidden xl:inline">Alerts</span>
          <span className="font-mono text-xs tabular-nums">{reminders.length}</span>
        </button>
      )}
    </div>
  ) : null;

  const exploreRacesMode = mapExploreRacesMode(exploreRacesFilter);
  const telemetryContextSummary =
    tab === 'home'
      ? `${portfolioCounts.openRaces}`
      : tab === 'explore'
        ? exploreSection === 'routes'
          ? `${exploreMetrics.showing}/${exploreMetrics.routesCount}`
          : exploreSection === 'clubs'
            ? profile.runClub?.trim()
              ? '1'
              : '0'
            : exploreSection === 'rankings'
              ? `Lv ${athleteProgression.level}`
              : exploreRacesMode.mode === 'events'
                ? `${exploreMetrics.showing}/${exploreMetrics.total}`
                : `${exploreMetrics.showing}/${exploreMetrics.catalogAll}`
        : tab === 'record'
          ? recordedRunsLoaded
            ? `${recordedRuns.length} ${recordedRuns.length === 1 ? 'run' : 'runs'}`
            : profile.weightKg
              ? `${profile.weightKg}kg`
              : 'Map'
          : tab === 'inbox'
            ? `${inboxUnreadCount}`
            : youSection === 'runs'
              ? recordedRunsLoaded
                ? `${recordedRuns.length}`
                : '0'
              : youSection === 'badges'
                ? userBadgesLoaded
                  ? `${userBadges.length}`
                  : '0'
                : youSection === 'passes'
                ? `${myPassesMetrics.showing}/${myPassesMetrics.all}`
                : youSection === 'friends'
                  ? `${friendsCount}`
                  : `${portfolioCounts.totalPasses}`;

  const showCompactHeader = !isDesktop && !(isCompact && mobileCanvasActive);

  const mobileHeaderLeftMarkup = (
    <div className="flex items-center gap-2 min-w-0 flex-1">
      <span className="h-4 w-px bg-white/15 shrink-0" aria-hidden="true" />
      <h1 className="font-display font-semibold text-sm sm:text-base text-white truncate">
        {currentMeta.title}
      </h1>
      {!(tab === 'explore' && eventsInFormFlow) && (
        <span className="font-mono text-xs font-semibold tabular-nums text-zinc-300 shrink-0">
          {telemetryContextSummary}
        </span>
      )}
    </div>
  );

  const mobileHeaderRightMarkup = (
    <div className="flex items-center gap-0.5 shrink-0">
      {(runnerProfiles?.length ?? 0) > 0 && (
        <button
          type="button"
          onClick={() => setAlertsOpen((open) => !open)}
          aria-expanded={alertsOpen}
          aria-label={`Race alerts (${reminders.length})`}
          className={`min-w-[44px] min-h-[44px] px-1.5 rounded-full inline-flex items-center justify-center gap-1 text-xs font-semibold transition-colors ${
            alertsOpen
              ? 'bg-red-700 text-white'
              : reminders.length > 0
                ? 'text-amber-300 hover:bg-white/10'
                : 'text-white/90 hover:bg-white/10'
          }`}
        >
          <BellRing className="w-4 h-4 shrink-0" aria-hidden="true" />
          {reminders.length > 0 && (
            <span className="font-mono text-xs tabular-nums">{reminders.length}</span>
          )}
        </button>
      )}
      <button
        type="button"
        onClick={() => setShowProfile(true)}
        aria-label="Open profile and account settings"
        className="min-w-[44px] min-h-[44px] rounded-full inline-flex items-center justify-center hover:bg-white/10"
      >
        <span
          className="w-7 h-7 rounded-full overflow-hidden bg-red-700 text-white flex items-center justify-center text-xs font-semibold border border-white/25"
          aria-hidden="true"
        >
          {profile.photoURL ? (
            <img src={profile.photoURL} alt="" width={28} height={28} className="w-full h-full object-cover" />
          ) : (
            (profile.nickname || profile.displayName || 'R').charAt(0).toUpperCase()
          )}
        </span>
      </button>
    </div>
  );

  const hintSuppressed =
    showProfile ||
    alertsOpen ||
    showEventQrScanner ||
    Boolean(pendingBibClaim) ||
    imeOpen ||
    isRecordingRun ||
    (isCompact && mobileCanvasActive) ||
    eventsInFormFlow ||
    androidGuideOpen;

  useEffect(() => {
    if (autoLaunchedGuideUidRef.current === profile.uid) return;
    const blocked = Boolean(
      initialRaceId ||
      hasPaymentParam ||
      showProfile ||
      alertsOpen ||
      showEventQrScanner ||
      pendingBibClaim ||
      isRecordingRun ||
      mobileCanvasActive ||
      eventsInFormFlow,
    );
    const shouldLaunch = shouldAutoLaunchAndroidGuide({
      isAndroid: androidGuideEnabled,
      uid: profile.uid,
      hasCompleted: hasCompletedAndroidGuide(profile.uid),
      canRegister,
      hasExploreTab: allowedTabs.includes('explore'),
      profilesLoaded: runnerProfiles !== undefined,
      blocked,
    });
    if (!shouldLaunch) return;
    autoLaunchedGuideUidRef.current = profile.uid;
    setAndroidGuideOpen(true);
  }, [
    androidGuideEnabled,
    profile.uid,
    canRegister,
    allowedTabs,
    runnerProfiles,
    initialRaceId,
    hasPaymentParam,
    showProfile,
    alertsOpen,
    showEventQrScanner,
    pendingBibClaim,
    isRecordingRun,
    mobileCanvasActive,
    eventsInFormFlow,
  ]);

  const handleAndroidGuideStepChange = useCallback(
    (stepId: AndroidGuideStepId) => {
      if (eventsInFormFlow) {
        return;
      }
      if (stepId === 'home') {
        if (allowedTabs.includes('home') && tabRef.current !== 'home') {
          void selectTab('home', 'back', { force: true });
        }
        return;
      }
      if (stepId === 'explore' || stepId === 'register' || stepId === 'details' || stepId === 'payment') {
        if (allowedTabs.includes('explore')) {
          setExploreSection('races');
          setExploreRacesFilter('open');
          if (tabRef.current !== 'explore') {
            void selectTab('explore', undefined, { force: true });
          }
        }
        return;
      }
      if (stepId === 'discover') {
        if (allowedTabs.includes('explore')) {
          setExploreSection('rankings');
          if (tabRef.current !== 'explore') {
            void selectTab('explore', undefined, { force: true });
          }
        }
        return;
      }
      if (stepId === 'map') {
        if (allowedTabs.includes('record') && tabRef.current !== 'record') {
          void selectTab('record', undefined, { force: true });
        }
        return;
      }
      if (stepId === 'socials') {
        if ((!isDesktop && (tabRef.current === 'record' || mobileCanvasActive)) && allowedTabs.includes('home')) {
          void selectTab('home', 'back', { force: true });
        }
        return;
      }
      if (stepId === 'inbox') {
        if (allowedTabs.includes('inbox') && tabRef.current !== 'inbox') {
          void selectTab('inbox', undefined, { force: true });
        }
        return;
      }
      if (stepId === 'passes') {
        if (allowedTabs.includes('you')) {
          setYouSection('passes');
          if (tabRef.current !== 'you') {
            void selectTab('you', undefined, { force: true });
          }
        }
        return;
      }
      if (stepId === 'profile') {
        if (allowedTabs.includes('you')) {
          setYouSection('overview');
          if (tabRef.current !== 'you') {
            void selectTab('you', undefined, { force: true });
          }
        }
      }
    },
    [allowedTabs, eventsInFormFlow, isDesktop, mobileCanvasActive, selectTab],
  );

  const handleAndroidGuideComplete = useCallback(
    (action: 'finish' | 'skip', options?: { navigateToExplore?: boolean }) => {
      markAndroidGuideCompleted(profile.uid, action === 'finish' ? 'completed' : 'skipped');
      setAndroidGuideOpen(false);
      setAndroidGuideInitialStep('home');
      if (
        action === 'finish' &&
        options?.navigateToExplore === true &&
        !eventsInFormFlow &&
        allowedTabs.includes('explore')
      ) {
        setExploreSection('races');
        setExploreRacesFilter('open');
        if (tabRef.current !== 'explore') {
          void selectTab('explore', undefined, { force: true });
        }
      }
    },
    [profile.uid, allowedTabs, eventsInFormFlow, selectTab],
  );

  const handleReplayAndroidGuide = useCallback(() => {
    const startStep = resolveInitialGuideStep({
      eventsInFormFlow,
      tab: tabRef.current,
      exploreSection,
      youSection,
    });
    setAndroidGuideInitialStep(startStep);
    setAndroidGuideOpen(true);
  }, [eventsInFormFlow, exploreSection, youSection]);

  return (
    <WorkspaceShell
      spaceTitle="Runner Portal"
      navLabel="Runner navigation"
      items={navItems}
      desktopItems={desktopNavItems}
      profile={profile}
      workspaceSwitch={workspaceSwitch}
      hideWorkspaceSwitch={isCompact && (mobileCanvasActive || eventsInFormFlow || imeOpen || isRecordingRun)}
      pendingApprovalNotice={pendingApprovalNotice}
      maxWidthClass="max-w-[1800px]"
      desktopLocked={isLocked}
      splitLocked={isSplitLocked}
      mobileBreakpoint="md600"
      bottomNavVariant="docked"
      hideBottomNav={imeOpen || isRecordingRun || (isCompact && mobileCanvasActive)}
      compactGutters
      onOpenProfile={() => setShowProfile(true)}
    >
      {isDesktop && headerCtx?.leftSlotEl?.isConnected ? createPortal(headerLeftMarkup, headerCtx.leftSlotEl) : null}
      {isDesktop && headerRightMarkup && headerCtx?.rightSlotEl?.isConnected
        ? createPortal(headerRightMarkup, headerCtx.rightSlotEl)
        : null}
      {!isDesktop && showCompactHeader && headerCtx?.leftSlotEl?.isConnected
        ? createPortal(mobileHeaderLeftMarkup, headerCtx.leftSlotEl)
        : null}
      {!isDesktop && showCompactHeader && headerCtx?.rightSlotEl?.isConnected
        ? createPortal(mobileHeaderRightMarkup, headerCtx.rightSlotEl)
        : null}

      <RunnerOfflineBanner online={online} />

      {simulatedTestRace && (
        <section
          aria-label="Test Run Simulation controls"
          className="shrink-0 mx-3 sm:mx-4 mt-2 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5"
        >
          <div className="min-w-0 flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-xl bg-amber-500/20 text-amber-800 dark:text-amber-300 flex items-center justify-center shrink-0">
              <Eye className="w-4 h-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-semibold uppercase tracking-wider text-amber-900 dark:text-amber-200">
                  Test Run Simulation
                </span>
                {isMysteryRace(simulatedTestRace) && (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-md border border-violet-500/35 bg-violet-500/15 text-[11px] font-semibold text-violet-900 dark:text-violet-200">
                    Mystery
                  </span>
                )}
                <span className="inline-flex items-center px-2 py-0.5 rounded-md border border-amber-500/30 bg-[var(--surface-card)] text-[11px] font-mono font-semibold text-[var(--text-primary)]">
                  {simViewMode === 'visitor'
                    ? 'Unregistered view'
                    : simulatedTestRunner
                      ? `Bib #${simulatedTestRunner.bibNumber}`
                      : 'No test runner'}
                </span>
              </div>
              <p className="text-xs font-semibold text-[var(--text-primary)] truncate">
                {simulatedTestRace.name}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <div
              role="group"
              aria-label="Simulation perspective"
              className="inline-flex rounded-xl border border-amber-500/35 bg-[var(--surface-card)] p-0.5"
            >
              <button
                type="button"
                aria-pressed={simViewMode === 'runner'}
                onClick={() => setSimViewMode('runner')}
                className={`min-h-10 px-2.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  simViewMode === 'runner'
                    ? 'bg-amber-600 text-white'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                Test Runner
              </button>
              <button
                type="button"
                aria-pressed={simViewMode === 'visitor'}
                onClick={() => setSimViewMode('visitor')}
                className={`min-h-10 px-2.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  simViewMode === 'visitor'
                    ? 'bg-amber-600 text-white'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                Unregistered View
              </button>
            </div>

            {allowedTabs.includes('you') && (
              <button
                type="button"
                onClick={() => {
                  setSimViewMode('runner');
                  setMyPassesFilter('all');
                  setRequestedPassRaceId(simulatedTestRace.id);
                  setYouSection('passes');
                  void selectTab('you');
                }}
                className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] cursor-pointer"
              >
                My Pass &amp; Bib
              </button>
            )}

            {allowedTabs.includes('explore') && (
              <button
                type="button"
                onClick={() => {
                  setPendingDeepLinkAction('inspect');
                  setPendingDeepLinkRaceId(simulatedTestRace.id);
                  switchTabThen('explore', () => {
                    setExploreSection('races');
                    setExploreRacesFilter(
                      isMysteryRace(simulatedTestRace) || !isRaceRegistrationOpen(simulatedTestRace, todayStr)
                        ? 'all'
                        : 'open',
                    );
                  });
                }}
                className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] cursor-pointer"
              >
                Event Card
              </button>
            )}

            {!simulatedTestRunner && !isE2e && (
              <button
                type="button"
                disabled={reseedingTestRunner}
                onClick={async () => {
                  setReseedingTestRunner(true);
                  try {
                    const res = await seedTestRaceRunner({
                      race: simulatedTestRace,
                      actorUid: profile.uid,
                      actorDisplayName: profile.displayName,
                    });
                    notify({
                      tone: 'success',
                      title: 'Test Runner seeded',
                      message: `Bib #${res.runner.bibNumber} is active on your account.`,
                    });
                  } catch (err) {
                    notify({
                      tone: 'error',
                      title: 'Could not seed Test Runner',
                      message: err instanceof Error && err.message ? err.message : 'Please try again.',
                    });
                  } finally {
                    setReseedingTestRunner(false);
                  }
                }}
                className="min-h-11 px-3 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
              >
                {reseedingTestRunner ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <UserCheck className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>Re-seed Test Runner</span>
              </button>
            )}

            {onReturnToOperations && (
              <button
                type="button"
                onClick={onReturnToOperations}
                className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Back to Operations</span>
              </button>
            )}

            {canDeleteTestRace(simulatedTestRace, {
              uid: profile.uid,
              role,
              isSuperAdmin: authority,
              canEditRace: can('race.edit'),
              inScope: inScope(simulatedTestRace),
            }) && (
              <button
                type="button"
                disabled={deletingSimulatedTestRace}
                onClick={async () => {
                  const confirmed = await confirm({
                    title: 'Delete Test Run?',
                    message: `Permanently delete "${simulatedTestRace.name}" along with its seeded test runner, test checkpoint scans, and test live results? This cannot be undone.`,
                    confirmLabel: 'Delete Test Run',
                    cancelLabel: 'Keep Test Run',
                    destructive: true,
                  });
                  if (!confirmed) return;
                  setDeletingSimulatedTestRace(true);
                  try {
                    if (!isE2e) {
                      await deleteTestRace(simulatedTestRace);
                    }
                    setSimulatedTestRaceId(null);
                    setSimViewMode('runner');
                    notify({
                      tone: 'success',
                      title: 'Test Run deleted',
                      message: `"${simulatedTestRace.name}" and its sandbox test data were removed.`,
                    });
                    onReturnToOperations?.();
                  } catch (err) {
                    notify({
                      tone: 'error',
                      title: 'Could not delete Test Run',
                      message: err instanceof Error && err.message ? err.message : 'Please try again.',
                    });
                  } finally {
                    setDeletingSimulatedTestRace(false);
                  }
                }}
                className="min-h-11 px-3 rounded-xl border border-red-600/35 bg-red-600/10 hover:bg-red-700 hover:text-white text-xs font-semibold text-red-700 dark:text-red-300 inline-flex items-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer"
              >
                {deletingSimulatedTestRace ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>{deletingSimulatedTestRace ? 'Deleting...' : 'Delete Test Run'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setSimulatedTestRaceId(null);
                setSimViewMode('runner');
              }}
              aria-label="Exit test race simulation"
              title="Exit simulation"
              className="min-h-11 min-w-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </section>
      )}

      {/* Strictly one <h1> in the active DOM at every breakpoint */}
      {isDesktop ? (
        <h1 className="sr-only">{currentMeta.title}</h1>
      ) : showCompactHeader && !headerCtx?.leftSlotEl ? (
        <header className="shrink-0 h-12 px-3 sm:px-4 border-b border-[var(--border-default)] bg-[var(--surface-card)] flex items-center justify-between gap-2">
          <div className="min-w-0 flex items-baseline gap-2">
            <h1 className="font-display font-semibold text-base text-[var(--text-primary)] truncate">
              {currentMeta.title}
            </h1>
            <span className="font-mono text-xs font-semibold tabular-nums text-[var(--text-secondary)] shrink-0">
              {telemetryContextSummary}
            </span>
          </div>
        </header>
      ) : !showCompactHeader ? (
        <h1 className="sr-only">{currentMeta.title}</h1>
      ) : null}

      {alertsOpen && (runnerProfiles?.length ?? 0) > 0 && (
        isCompact ? (
          <DialogSurface
            variant="sheet"
            dismissOnBackdropClick
            titleId="runner-alerts-sheet-title"
            onRequestClose={() => setAlertsOpen(false)}
          >
            <RunnerRemindersPanel
              titleId="runner-alerts-sheet-title"
              reminders={reminders}
              dismiss={dismiss}
              notificationPermission={notificationPermission}
              requestAlerts={requestAlerts}
              onOpenPass={(raceId) => {
                switchTabThen('you', () => {
                  setAlertsOpen(false);
                  setMyPassesFilter('all');
                  setRequestedPassRaceId(raceId);
                  setYouSection('passes');
                });
              }}
              onClose={() => setAlertsOpen(false)}
            />
          </DialogSurface>
        ) : (
          <div id="runner_alerts_drawer" className="shrink-0">
            <RunnerRemindersPanel
              reminders={reminders}
              dismiss={dismiss}
              notificationPermission={notificationPermission}
              requestAlerts={requestAlerts}
              onOpenPass={(raceId) => {
                switchTabThen('you', () => {
                  setAlertsOpen(false);
                  setMyPassesFilter('all');
                  setRequestedPassRaceId(raceId);
                  setYouSection('passes');
                });
              }}
              onClose={() => setAlertsOpen(false)}
            />
          </div>
        )
      )}

      {showProfile && (
        <Suspense fallback={null}>
          <AccountPrivacyModal profile={profile} runnerProfiles={runnerProfiles || []} onClose={() => setShowProfile(false)} />
        </Suspense>
      )}

      {pendingBibClaim && (
        <DialogSurface
          variant="sheet"
          dismissOnBackdropClick={!claimingBib}
          maxWidthCss="28rem"
          titleId="pending-bib-claim-title"
          onRequestClose={() => {
            if (!claimingBib) setPendingBibClaim(null);
          }}
          bodyClassName="p-4 sm:p-6 space-y-4"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2
                id="pending-bib-claim-title"
                className="text-lg font-semibold font-display text-[var(--text-primary)]"
              >
                {pendingBibClaim.alreadyLinked ? 'Already in My Passes' : 'Add this race bib?'}
              </h2>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5 tabular-nums">
                {pendingBibClaim.race.name} · {pendingBibClaim.race.date}
              </p>
            </div>
            <button
              type="button"
              aria-label="Close bib confirmation dialog"
              onClick={() => setPendingBibClaim(null)}
              disabled={claimingBib}
              className="min-h-11 min-w-11 flex items-center justify-center rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 shrink-0"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>

          <dl className="border-y border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)] text-xs">
            <div className="py-2 flex items-center justify-between gap-3">
              <dt className="text-[var(--text-secondary)]">Runner / team</dt>
              <dd className="font-semibold text-[var(--text-primary)] text-right truncate">
                {pendingBibClaim.runner.fullName}
              </dd>
            </div>
            <div className="py-2 flex items-center justify-between gap-3">
              <dt className="text-[var(--text-secondary)]">Bib number</dt>
              <dd className="text-base font-mono font-semibold tabular-nums text-red-700 dark:text-red-400">
                #{pendingBibClaim.runner.bibNumber}
              </dd>
            </div>
            <div className="py-2 flex items-center justify-between gap-3">
              <dt className="text-[var(--text-secondary)]">Distance · Category</dt>
              <dd className="font-semibold text-[var(--text-primary)] capitalize">
                {pendingBibClaim.runner.distance} · {claimableEntryLabel(pendingBibClaim.runner.entryCategory)} ({pendingBibClaim.runner.gender})
              </dd>
            </div>
          </dl>

          {pendingBibClaim.runner.teamMembers && pendingBibClaim.runner.teamMembers.length > 1 && (
            <p className="text-xs text-[var(--text-secondary)]">
              <span className="font-semibold text-[var(--text-primary)]">Members: </span>
              {pendingBibClaim.runner.teamMembers.join(' · ')}
            </p>
          )}
          {bibClaimError && (
            <p role="alert" className="text-xs font-semibold text-red-700 dark:text-red-400">
              {bibClaimError}
            </p>
          )}
          <p className="text-xs text-[var(--text-secondary)]">
            Only confirm if this is your official race bib. Splits and published results appear under My Passes.
          </p>
          <div className="grid grid-cols-2 gap-2 pt-1">
            <button
              type="button"
              onClick={() => setPendingBibClaim(null)}
              disabled={claimingBib}
              className="min-h-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-xs font-semibold text-[var(--text-primary)]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={confirmBibClaim}
              disabled={claimingBib}
              className="min-h-11 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold disabled:opacity-60"
            >
              {claimingBib ? 'Adding...' : pendingBibClaim.alreadyLinked ? 'Open My Passes' : 'Confirm & Add Race'}
            </button>
          </div>
        </DialogSurface>
      )}

      {effectiveRunnerProfiles === undefined ? (
        <RunnerQueueSkeleton rows={6} label="Loading runner portal" />
      ) : (
        <AnimatedTabView
          tabKey={tab}
          direction={tabDirection}
          className="flex-1 min-h-0 flex flex-col"
        >
          {tab === 'home' && allowedTabs.includes('home') && (
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain rp-runner-scroll px-3 sm:px-4 py-2 sm:py-3">
              <div className="w-full max-w-[1800px] mx-auto">
                <RunnerHomePanel
                  profile={profile}
                  runnerProfiles={effectiveRunnerProfiles}
                  races={visibleRaces}
                  racesLoaded={racesLoaded}
                  friendsCount={friendsCount}
                  friendFeed={friendFeed}
                  recordedRuns={recordedRuns}
                  athleteProgression={athleteProgression}
                  canSocial={canSocial}
                  canRegister={canRegister && allowedTabs.includes('explore')}
                  canFriends={canFriends && allowedTabs.includes('you')}
                  canEngraving={canEngraving && allowedTabs.includes('you')}
                  canInvite={canInvites}
                  friendIdentity={{ username: profile.username, displayName: profile.nickname || profile.displayName }}
                  sharedFriends={friendDetailsLoaded ? friendProfilesList : undefined}
                  onRequestFriendDetails={handleRequestFriendDetails}
                  onOpenSocials={onOpenSocials}
                  onOpenPass={
                    allowedTabs.includes('you')
                      ? (raceId) => {
                          setMyPassesFilter('all');
                          setRequestedPassRaceId(raceId);
                          setYouSection('passes');
                          void selectTab('you');
                        }
                      : undefined
                  }
                  onOpenExplore={
                    allowedTabs.includes('explore')
                      ? (section = 'races', filter = 'open', raceId) => {
                          setExploreSection(section);
                          setExploreRacesFilter(filter);
                          setPendingDeepLinkAction('inspect');
                          if (raceId) {
                            setPendingDeepLinkRaceId(raceId);
                          }
                          void selectTab('explore');
                        }
                      : undefined
                  }
                  onRegisterRace={
                    allowedTabs.includes('explore') && canRegister
                      ? (raceId) => {
                          const targetRace = visibleRaces.find((candidate) => candidate.id === raceId);
                          const redirectUrl = getRaceRegistrationRedirectUrl(targetRace, todayStr);
                          if (redirectUrl) {
                            openExternalRegistrationUrl(redirectUrl);
                            return;
                          }
                          setExploreSection('races');
                          setExploreRacesFilter('open');
                          setPendingDeepLinkAction('register');
                          setPendingDeepLinkRaceId(raceId);
                          void selectTab('explore');
                        }
                      : undefined
                  }
                  onInspectRace={
                    allowedTabs.includes('explore')
                      ? (raceId) => {
                          setExploreSection('races');
                          setExploreRacesFilter('open');
                          setPendingDeepLinkAction('inspect');
                          setPendingDeepLinkRaceId(raceId);
                          void selectTab('explore');
                        }
                      : undefined
                  }
                  onOpenMyRaces={
                    allowedTabs.includes('you')
                      ? () => {
                          setMyPassesFilter('all');
                          setYouSection('passes');
                          void selectTab('you');
                        }
                      : undefined
                  }
                  onOpenEngraving={
                    canEngraving && allowedTabs.includes('you')
                      ? () => {
                          setYouSection('engraving');
                          void selectTab('you');
                        }
                      : undefined
                  }
                  onOpenRegistrationGuide={handleReplayAndroidGuide}
                  onScanQr={openQrScanner}
                  onOpenRecord={allowedTabs.includes('record') ? () => void selectTab('record') : undefined}
                  onOpenRuns={
                    allowedTabs.includes('you') && (canRecord || recordedRuns.length > 0)
                      ? () => {
                          setYouSection('runs');
                          void selectTab('you');
                        }
                      : undefined
                  }
                  onOpenFriends={
                    canFriends && allowedTabs.includes('you')
                      ? () => {
                          setYouSection('friends');
                          void selectTab('you');
                        }
                      : undefined
                  }
                />
              </div>
            </div>
          )}

          {tab === 'explore' && allowedTabs.includes('explore') && (
            <Suspense fallback={<RunnerQueueSkeleton rows={5} label="Loading Explore" />}>
              <RunnerExplorePanel
                section={exploreSection}
                onSectionChange={(next) => startUiTransition(() => setExploreSection(next))}
                racesFilter={exploreRacesFilter}
                onRacesFilterChange={(next) => startUiTransition(() => setExploreRacesFilter(next))}
                searchQuery={exploreSearch}
                onSearchQueryChange={setExploreSearch}
                uid={profile.uid}
                profile={profile}
                friendIdentity={{ username: profile.username, displayName: profile.nickname || profile.displayName }}
                sharedFriends={friendDetailsLoaded ? friendProfilesList : undefined}
                runnerProfiles={effectiveRunnerProfiles}
                registeredRaceIds={registeredRaceIds}
                initialShirtSize={profile.shirtSize}
                profileRunClub={profile.runClub}
                badgeCatalog={badgeCatalog}
                requestedRaceId={scannedRaceId || pendingDeepLinkRaceId}
                requestedRaceAction={scannedRaceId ? 'inspect' : pendingDeepLinkAction}
                onRequestedRaceHandled={handleEventsDeepLinkHandled}
                onScanQr={openQrScanner}
                onOpenGuide={handleReplayAndroidGuide}
                onOpenEngraving={
                  canEngraving && allowedTabs.includes('you')
                    ? () => {
                        setYouSection('engraving');
                        void selectTab('you');
                      }
                    : undefined
                }
                onSaved={() => {
                  setMyPassesFilter('all');
                  setYouSection('passes');
                  selectTab('you');
                }}
                onOpenProfile={() => setShowProfile(true)}
                onStartCourseRun={
                  allowedTabs.includes('record')
                    ? (course) => {
                        setPreselectedCourse(course);
                        selectTab('record');
                      }
                    : undefined
                }
                onOpenClubChat={allowedTabs.includes('inbox') ? handleOpenClubChat : undefined}
                onOpenRecord={allowedTabs.includes('record') ? () => void selectTab('record') : undefined}
                onStartDm={allowedTabs.includes('inbox') ? handleStartDm : undefined}
                athleteProgression={athleteProgression}
                races={visibleRaces}
                racesLoaded={racesLoaded}
                racesError={racesError}
                isDesktop={isDesktop}
                isSplitPane={isSplitPane}
                isCompact={isCompact}
                imeOpen={imeOpen}
                onCanvasModeChange={setMobileCanvasActive}
                onMetricsChange={handleExploreMetricsChange}
                onFormViewChange={setEventsInFormFlow}
                desktopSearchRef={headerSearchRef}
              />
            </Suspense>
          )}

          {tab === 'record' && allowedTabs.includes('record') && (
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
              <Suspense
                fallback={
                  <div className="p-3 sm:p-4">
                    <RunnerQueueSkeleton rows={5} label="Loading run map" />
                  </div>
                }
              >
                <RunnerRecordPanel
                  profile={profile}
                  registeredRaceIds={registeredRaceIds}
                  preselectedCourse={preselectedCourse}
                  onSelectCourse={setPreselectedCourse}
                  onOpenProfile={() => setShowProfile(true)}
                  onBrowseRoutes={
                    allowedTabs.includes('explore')
                      ? () => {
                          switchTabThen('explore', () => {
                            setExploreSection('routes');
                          });
                        }
                      : undefined
                  }
                  onRecordingStateChange={setIsRecordingRun}
                  onRunSaved={handleRunSaved}
                  theme={theme}
                />
              </Suspense>
            </div>
          )}

          {tab === 'inbox' && allowedTabs.includes('inbox') && (
            <Suspense fallback={<RunnerQueueSkeleton rows={5} label="Loading Inbox" />}>
              <RunnerInboxPanel
                profile={profile}
                incomingRequests={incomingRequests}
                raceInvites={raceInvites}
                reminders={reminders}
                friends={friendProfilesList}
                races={visibleRaces}
                recordedRuns={recordedRuns}
                badgeCatalog={badgeCatalog}
                userBadges={userBadges}
                canFriends={canFriends}
                canInvites={canInvites}
                isDesktop={isDesktop}
                isSplitPane={isSplitPane}
                isCompact={isCompact}
                requestedTarget={requestedInboxTarget}
                onRequestedTargetHandled={() => setRequestedInboxTarget(null)}
                onMobileThreadOpenChange={setMobileCanvasActive}
                onUnreadSummaryChange={setInboxExtraUnread}
                onAcceptRequest={handleAcceptFriendRequest}
                onDeclineRequest={handleDeclineFriendRequest}
                onOpenInvite={handleOpenRaceInvite}
                onOpenPass={
                  allowedTabs.includes('you')
                    ? (raceId) => {
                        setMyPassesFilter('all');
                        setRequestedPassRaceId(raceId);
                        setYouSection('passes');
                        selectTab('you');
                      }
                    : undefined
                }
                onDismissReminder={dismiss}
                onOpenFriends={
                  canFriends && allowedTabs.includes('you')
                    ? () => {
                        setYouSection('friends');
                        selectTab('you');
                      }
                    : undefined
                }
                onOpenExploreRace={
                  allowedTabs.includes('explore')
                    ? (raceId) => {
                        setPendingDeepLinkRaceId(raceId);
                        switchTabThen('explore', () => {
                          setExploreSection('races');
                          setExploreRacesFilter('open');
                        });
                      }
                    : undefined
                }
                onOpenExploreClub={
                  allowedTabs.includes('explore')
                    ? () => {
                        switchTabThen('explore', () => {
                          setExploreSection('clubs');
                        });
                      }
                    : undefined
                }
                onOpenBadges={
                  allowedTabs.includes('you')
                    ? () => switchTabThen('you', () => setYouSection('badges'))
                    : undefined
                }
                onOpenRuns={
                  allowedTabs.includes('you')
                    ? () => switchTabThen('you', () => setYouSection('runs'))
                    : undefined
                }
              />
            </Suspense>
          )}

          {tab === 'you' && allowedTabs.includes('you') && (
            <Suspense fallback={<RunnerQueueSkeleton rows={5} label="Loading athlete hub" />}>
              <RunnerYouHubPanel
                section={youSection}
                onSectionChange={(next) => startUiTransition(() => setYouSection(next))}
                profile={profile}
                runnerProfiles={effectiveRunnerProfiles}
                races={visibleRaces}
                racesLoaded={racesLoaded}
                friendsCount={friendsCount}
                canFriends={canFriends}
                canEngraving={canEngraving}
                canRecord={canRecord}
                recordedRuns={recordedRuns}
                recordedRunsLoaded={recordedRunsLoaded}
                recordedRunsError={recordedRunsError}
                onUpdateRunPrivacy={handleUpdateRunPrivacy}
                onDeleteRun={handleDeleteRun}
                onExportRunGpx={handleExportRunGpx}
                onShareRun={handleOpenShareRun}
                onPinBadges={handlePinBadges}
                onShareBadge={handleOpenShareBadge}
                onOpenRewind={() => setRewindOpen(true)}
                onOpenRankings={
                  allowedTabs.includes('explore')
                    ? () => {
                        setExploreSection('rankings');
                        void selectTab('explore');
                      }
                    : undefined
                }
                badgeCatalog={badgeCatalog}
                badgesLoaded={badgesLoaded}
                badgesError={badgesError}
                userBadges={userBadges}
                userBadgesLoaded={userBadgesLoaded}
                athleteProgression={athleteProgression}
                eligibleBadgeIds={eligibleBadgeIds}
                claimingBadgeId={claimingBadgeId}
                claimingAllBadges={claimingAllBadges}
                onClaimBadge={handleClaimBadge}
                onClaimAllBadges={handleClaimAllBadges}
                requestedPassRaceId={requestedPassRaceId}
                onRequestedPassHandled={handlePassDeepLinkHandled}
                onBrowseEvents={() => {
                  if (!allowedTabs.includes('explore')) return;
                  setExploreSection('races');
                  setExploreRacesFilter('open');
                  selectTab('explore');
                }}
                onOpenExploreRace={(raceId) => {
                  if (!allowedTabs.includes('explore')) return;
                  setScannedRaceId(raceId);
                  setExploreSection('races');
                  setExploreRacesFilter('open');
                  selectTab('explore');
                }}
                onScanQr={openQrScanner}
                onOpenProfile={() => setShowProfile(true)}
                onOpenRecord={allowedTabs.includes('record') ? () => selectTab('record') : undefined}
                onStartDm={allowedTabs.includes('inbox') ? handleStartDm : undefined}
                myPassesSearch={myPassesSearch}
                onMyPassesSearchChange={setMyPassesSearch}
                myPassesFilter={myPassesFilter}
                onMyPassesFilterChange={(next) => startUiTransition(() => setMyPassesFilter(next))}
                onMyPassesMetricsChange={handleMyPassesMetricsChange}
                friendsSearch={friendsSearch}
                onFriendsSearchChange={setFriendsSearch}
                isDesktop={isDesktop}
                isSplitPane={isSplitPane}
                isCompact={isCompact}
                onCanvasModeChange={setMobileCanvasActive}
                desktopSearchRef={headerSearchRef}
                onReplayAndroidGuide={handleReplayAndroidGuide}
                sharedFriends={friendProfilesList}
                sharedFriendsLoaded={shouldSubscribeFriendDetails ? friendDetailsLoaded : friendsLoaded}
                sharedActivities={friendActivitiesByUid}
                sharedIncomingRequests={incomingRequests}
                sharedRaceInvites={raceInvites}
                engravingNode={
                  canEngraving ? (
                    <RunnerEngravingView
                      profile={profile}
                      runnerProfiles={effectiveRunnerProfiles}
                      races={visibleRaces}
                      onBackToMyRaces={() => setYouSection('passes')}
                    />
                  ) : undefined
                }
              />
            </Suspense>
          )}
        </AnimatedTabView>
      )}

      {tab === 'explore' && (
        <RunnerOnboardingHint
          id="runner-explore-hint"
          storageKey="racepulse_hint_explore_v1"
          title="Events, Routes, Clubs & Rankings"
          body="Switch between Races, Course Maps, Clubs, and Rankings from the Explore bar."
          suppress={hintSuppressed || Boolean(nextToastItem)}
        />
      )}

      {tab === 'record' && (
        <RunnerOnboardingHint
          id="runner-record-hint"
          storageKey="racepulse_hint_record_v1"
          title="Run Map & Tracker"
          body="Pick a race route or Free Run, track live pace and Speed XP, and trim 200 m around your home when saving."
          suppress={hintSuppressed || Boolean(nextToastItem)}
        />
      )}

      {nextToastItem && (
        <Suspense fallback={null}>
          <AchievementUnlockToast
            award={nextToastItem.award}
            badge={nextToastItem.badge}
            suppress={hintSuppressed || isRecordingRun}
            onOpenBadges={() => switchTabThen('you', () => setYouSection('badges'))}
            onDismiss={handleDismissAchievementToast}
          />
        </Suspense>
      )}

      {showEventQrScanner && (
        <Suspense fallback={null}>
          <QrScannerModal
            onClose={() => setShowEventQrScanner(false)}
            onScanSuccess={scanEventQr}
            successMessage={eventQrMessage}
            errorMessage={eventQrError}
            title="Claim Bib / Event"
            subtitle="BIB OR EVENT QR"
            instructions="Scan the QR printed on your race bib to add it to My Passes, or scan an organizer event QR to open registration."
          />
        </Suspense>
      )}

      {androidGuideOpen && (
        <Suspense fallback={null}>
          <AndroidOnboardingGuide
            open={androidGuideOpen}
            initialStepId={androidGuideInitialStep}
            onStepChange={handleAndroidGuideStepChange}
            onComplete={handleAndroidGuideComplete}
          />
        </Suspense>
      )}

      {rewindOpen && (
        <Suspense fallback={null}>
          <RunnerRewindModal
            open={rewindOpen}
            onClose={() => setRewindOpen(false)}
            runs={recordedRuns}
            progression={athleteProgression}
            awards={userBadges}
            badges={badgeCatalog}
            runnerName={profile.displayName || 'Runner'}
            onShareSlide={(slide) => {
              setRewindOpen(false);
              setShareCardModel(
                buildStoryCardModel({
                  kind: 'rewind',
                  slide,
                  progression: athleteProgression,
                  runnerName: profile.displayName || 'Runner',
                }),
              );
            }}
          />
        </Suspense>
      )}

      {shareCardModel && (
        <Suspense fallback={null}>
          <ShareStoryCardDialog
            model={shareCardModel}
            onClose={() => setShareCardModel(null)}
          />
        </Suspense>
      )}
    </WorkspaceShell>
  );
}

// ========== RUNNER ENGRAVING AUTOFILL ==========

function RunnerEngravingView({
  profile,
  runnerProfiles,
  races,
  onBackToMyRaces,
}: {
  profile: UserProfile;
  runnerProfiles: RunnerProfile[];
  races: Race[];
  onBackToMyRaces: () => void;
}) {
  const [resultsByRaceId, setResultsByRaceId] = useState<Record<string, PublicLiveResults | null>>({});

  const uniqueRaceIds = useMemo(
    () => Array.from(new Set(runnerProfiles.map((rp) => rp.raceId))).sort(),
    [runnerProfiles],
  );

  useEffect(() => {
    if (uniqueRaceIds.length === 0) {
      setResultsByRaceId({});
      return;
    }
    const raceSet = new Set(uniqueRaceIds);
    return subscribeSharedLiveResults((map, loaded, err) => {
      if (err) {
        setResultsByRaceId({});
        return;
      }
      if (!loaded) return;
      const next: Record<string, PublicLiveResults | null> = {};
      raceSet.forEach((raceId) => {
        next[raceId] = map[raceId] ?? null;
      });
      setResultsByRaceId(next);
    });
  }, [uniqueRaceIds]);

  const raceById = useMemo(() => new Map(races.map((r) => [r.id, r])), [races]);

  const racePrefills = useMemo<EngravingRacePrefill[]>(() => {
    return [...runnerProfiles]
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .map((rp) => {
        const race = raceById.get(rp.raceId);
        const liveSummary = resultsByRaceId[rp.raceId];
        const entry = liveSummary?.officialResults?.find((item) => item.bibNumber === rp.bibNumber);
        const overallRank = entry ? entry.overallRank ?? entry.rank : undefined;
        const rankText = overallRank
          ? `#${overallRank}${entry?.categoryRank ? ` (${entry.categoryLabel || 'Cat'} #${entry.categoryRank})` : ''}`
          : undefined;
        return {
          key: `${rp.raceId}_${rp.bibNumber}`,
          label: `${race?.name || rp.raceId} · ${rp.distance} · Bib #${rp.bibNumber}`,
          runnerName: rp.fullName || profile.displayName || '',
          bibNumber: rp.bibNumber,
          distance: rp.distance,
          finishingTime: entry?.finishTime,
          rank: rankText,
        };
      });
  }, [runnerProfiles, raceById, resultsByRaceId, profile.displayName]);

  const fallbackProfile = runnerProfiles[0];
  return (
    <Suspense fallback={<RunnerQueueSkeleton rows={4} label="Loading medal engraving" />}>
      <CustomerForm
        embedded
        onBackToRoleSelection={onBackToMyRaces}
        backLabel="← Back to My Passes"
        ownerUid={profile.uid}
        initialRunnerName={fallbackProfile?.fullName || profile.displayName || ''}
        initialBibNumber={fallbackProfile?.bibNumber || ''}
        racePrefills={racePrefills}
      />
    </Suspense>
  );
}
