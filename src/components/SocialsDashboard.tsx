import { Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  Calendar,
  Compass,
  ImagePlus,
  Inbox,
  Map as MapIcon,
  MapPin,
  Newspaper,
  PlusCircle,
  RefreshCw,
  Users,
  Users2,
} from 'lucide-react';
import { useAccess } from '../lib/access';
import type { BadgeDefinition, UserBadgeAward } from '../lib/badges/types';
import { lazyWithRetry } from '../lib/lazyWithRetry';
import { isRaceRegistrationOpen } from '../lib/raceRegistration';
import { filterPublicRaces } from '../lib/raceModes';
import { getSharedRacesSnapshot, subscribeSharedRaces } from '../lib/racesStore';
import { getRunnerDataStore } from '../lib/runnerDataStore';
import { sortHomeDiscoverRaces } from '../lib/runnerShell';
import type { RecordedRunSummary } from '../lib/runs/types';
import type { SocialPostRecord } from '../lib/social/types';
import { useWorkspaceHeader } from '../lib/workspaceHeader';
import type { PersonalNavigationIntent } from '../lib/workspaceModes';
import type { Race, UserProfile } from '../types';
import type { WorkspaceNavItem } from './BottomNav';
import type { WorkspaceSwitchProps } from './DesktopSidebar';
import WorkspaceShell from './WorkspaceShell';
import { RunnerOfflineBanner } from './runner/RunnerMobilePrimitives';
import RunnerSocialFeedPanel from './runner/RunnerSocialFeedPanel';
import {
  formatFeeRangePH,
  philippineTodayStr,
  sortedRaceDistances,
  useNetworkSyncStatus,
  useRunnerViewport,
} from './runner/runnerUtils';

const accountPrivacyLazy = lazyWithRetry(() => import('./AccountPrivacyModal'));
const publicProfileLazy = lazyWithRetry(() => import('./runner/PublicRunnerProfileDialog'));
const postComposerLazy = lazyWithRetry(() => import('./runner/SocialPostComposerDialog'));

const AccountPrivacyModal = accountPrivacyLazy.Component;
const PublicRunnerProfileDialog = publicProfileLazy.Component;
const SocialPostComposerDialog = postComposerLazy.Component;

const preloadComposer = () => {
  void postComposerLazy.preload().catch(() => {});
};

export interface SocialsDashboardProps {
  profile: UserProfile;
  workspaceSwitch?: WorkspaceSwitchProps;
  pendingApprovalNotice?: boolean;
  onOpenPersonalTarget?: (intent: Omit<PersonalNavigationIntent, 'nonce'>) => void;
}

type FeedMode = 'discover' | 'following';
type ComposerAction = 'default' | 'media' | 'run' | 'location';

export default function SocialsDashboard({
  profile,
  workspaceSwitch,
  pendingApprovalNotice = false,
  onOpenPersonalTarget,
}: SocialsDashboardProps) {
  const { can } = useAccess();
  const headerCtx = useWorkspaceHeader();
  const { isDesktop } = useRunnerViewport();
  const { online } = useNetworkSyncStatus();
  const baseId = useId();

  const canSocial = can('personal.social');
  const canRecord = can('personal.record');
  const canInbox = can('personal.inbox');
  const canFriends = can('personal.friends');
  const isE2e = import.meta.env.DEV && profile.uid.startsWith('e2e-');

  const [feedMode, setFeedMode] = useState<FeedMode>('discover');
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [composerState, setComposerState] = useState<{ open: boolean; action: ComposerAction }>({
    open: false,
    action: 'default',
  });
  const [latestCreatedPost, setLatestCreatedPost] = useState<SocialPostRecord | null>(null);
  const [profileTargetUid, setProfileTargetUid] = useState<string | null>(null);
  const [blockedUids, setBlockedUids] = useState<Set<string>>(() => new Set());
  const [showProfile, setShowProfile] = useState(false);

  const [races, setRaces] = useState<Race[]>(() => {
    const snap = getSharedRacesSnapshot();
    return snap.loaded ? filterPublicRaces(snap.races) : [];
  });
  const [recordedRuns, setRecordedRuns] = useState<RecordedRunSummary[]>(() =>
    isE2e ? [] : getRunnerDataStore().getRecordedRunsSnapshot(profile.uid).runs,
  );
  const [badgeCatalog, setBadgeCatalog] = useState<BadgeDefinition[]>(() =>
    isE2e ? [] : getRunnerDataStore().getBadgeCatalogSnapshot().badges,
  );
  const [userBadges, setUserBadges] = useState<UserBadgeAward[]>(() =>
    isE2e ? [] : getRunnerDataStore().getUserBadgesSnapshot(profile.uid).awards,
  );

  const tabRefs = useRef<Record<FeedMode, HTMLButtonElement | null>>({
    discover: null,
    following: null,
  });

  useEffect(() => {
    return subscribeSharedRaces((rawList, loaded) => {
      if (loaded) {
        setRaces(filterPublicRaces(rawList));
      }
    });
  }, []);

  // Only subscribe to personal recorded runs when the composer is actually opened.
  useEffect(() => {
    if (!composerState.open || !canRecord) {
      return undefined;
    }
    if (isE2e && typeof window !== 'undefined') {
      try {
        const raw = window.sessionStorage.getItem('racepulse_e2e_recorded_runs');
        if (raw !== null) {
          const parsed = JSON.parse(raw) as RecordedRunSummary[];
          if (Array.isArray(parsed)) {
            setRecordedRuns(parsed);
            return undefined;
          }
        }
      } catch {
        // Ignore sessionStorage parse failures in dev fixtures.
      }
    }
    return getRunnerDataStore().subscribeRecordedRuns(profile.uid, (snap) => {
      setRecordedRuns(snap.runs);
    });
  }, [composerState.open, canRecord, isE2e, profile.uid]);

  // Keep shared badge catalog warm for post badge chips; defer userBadges listener until composer opens.
  useEffect(() => {
    if (isE2e) {
      let cancelled = false;
      void import('../lib/badges/e2eFixtures').then((fx) => {
        if (cancelled) return;
        setBadgeCatalog(fx.readDevSessionJson<BadgeDefinition>(fx.E2E_BADGES_KEY) ?? []);
      });
      return () => {
        cancelled = true;
      };
    }

    return getRunnerDataStore().subscribeBadgeCatalog((snap) => {
      setBadgeCatalog(snap.badges);
    });
  }, [isE2e]);

  useEffect(() => {
    if (!composerState.open) return undefined;
    if (isE2e) {
      let cancelled = false;
      void import('../lib/badges/e2eFixtures').then((fx) => {
        if (cancelled) return;
        setUserBadges(fx.readDevUserBadgesFixture());
      });
      return () => {
        cancelled = true;
      };
    }

    return getRunnerDataStore().subscribeUserBadges(profile.uid, (snap) => {
      setUserBadges(snap.awards);
    });
  }, [composerState.open, isE2e, profile.uid]);

  const openComposer = useCallback((action: ComposerAction = 'default') => {
    preloadComposer();
    setComposerState({ open: true, action });
  }, []);

  const handleOpenProfile = useCallback(() => {
    setShowProfile(true);
  }, []);

  const handleOpenExploreRace = useMemo(
    () =>
      onOpenPersonalTarget
        ? (raceId: string) =>
            onOpenPersonalTarget({
              tab: 'explore',
              exploreSection: 'races',
              exploreRacesFilter: 'open',
              raceId,
            })
        : undefined,
    [onOpenPersonalTarget],
  );

  const handleBlockedUser = useCallback((blockedUid: string) => {
    setBlockedUids((prev) => new Set([...prev, blockedUid]));
  }, []);

  const handleTabKeyDown = useCallback((event: KeyboardEvent<HTMLButtonElement>, current: FeedMode) => {
    const order: FeedMode[] = ['discover', 'following'];
    const idx = order.indexOf(current);
    let next: FeedMode | null = null;
    if (event.key === 'ArrowRight') next = order[(idx + 1) % order.length];
    else if (event.key === 'ArrowLeft') next = order[(idx - 1 + order.length) % order.length];
    else if (event.key === 'Home') next = order[0];
    else if (event.key === 'End') next = order[order.length - 1];
    if (!next) return;
    event.preventDefault();
    setFeedMode(next);
    tabRefs.current[next]?.focus();
  }, []);

  const todayStr = philippineTodayStr();
  const topOpenRaces = useMemo(
    () =>
      sortHomeDiscoverRaces(races, todayStr)
        .filter((race) => isRaceRegistrationOpen(race, todayStr))
        .slice(0, 3),
    [races, todayStr],
  );

  const navItems = useMemo<WorkspaceNavItem[]>(
    () => [
      {
        key: 'discover',
        icon: <Compass className="w-4 h-4" aria-hidden="true" />,
        label: 'Discover',
        shortLabel: 'Discover',
        active: feedMode === 'discover',
        onClick: () => setFeedMode('discover'),
      },
      {
        key: 'following',
        icon: <Users className="w-4 h-4" aria-hidden="true" />,
        label: 'Following',
        shortLabel: 'Following',
        active: feedMode === 'following',
        onClick: () => setFeedMode('following'),
      },
      ...(canSocial
        ? [
            {
              key: 'compose',
              icon: <PlusCircle className="w-4 h-4" aria-hidden="true" />,
              label: 'New Post',
              shortLabel: 'Post',
              active: false,
              emphasis: 'primary-record' as const,
              onClick: () => openComposer('default'),
              onPreload: preloadComposer,
            },
          ]
        : []),
      ...(canRecord && onOpenPersonalTarget
        ? [
            {
              key: 'record',
              icon: <MapIcon className="w-4 h-4" aria-hidden="true" />,
              label: 'Map',
              shortLabel: 'Map',
              active: false,
              onClick: () => onOpenPersonalTarget({ tab: 'record' }),
            },
          ]
        : []),
      ...(canInbox && onOpenPersonalTarget
        ? [
            {
              key: 'inbox',
              icon: <Inbox className="w-4 h-4" aria-hidden="true" />,
              label: 'Inbox',
              shortLabel: 'Inbox',
              active: false,
              onClick: () => onOpenPersonalTarget({ tab: 'inbox' }),
            },
          ]
        : []),
    ],
    [canInbox, canRecord, canSocial, feedMode, onOpenPersonalTarget, openComposer],
  );

  const firstName = (profile.nickname || profile.displayName || 'Runner').trim().split(/\s+/)[0] || 'Runner';
  const avatarInitial = (profile.nickname || profile.displayName || 'R').trim().charAt(0).toUpperCase() || 'R';
  const feedModeLabel = feedMode === 'discover' ? 'Discover' : 'Following';

  const headerLeftMarkup = useMemo(
    () => (
      <div className="flex items-center gap-3 flex-1 min-w-0">
        <span className="h-5 w-px bg-white/15 shrink-0" aria-hidden="true" />
        <div className="flex items-center gap-2 shrink-0">
          <Newspaper className="w-4 h-4 text-red-400" aria-hidden="true" />
          <span className="text-xs font-display font-semibold uppercase tracking-wider text-white whitespace-nowrap">
            Socials
          </span>
          <span className="text-xs font-medium text-zinc-300 whitespace-nowrap">{feedModeLabel}</span>
        </div>
      </div>
    ),
    [feedModeLabel],
  );

  const headerRightMarkup = useMemo(
    () =>
      canSocial ? (
        <div className="flex items-center gap-2">
          <button
            type="button"
            onPointerEnter={preloadComposer}
            onFocus={preloadComposer}
            onClick={() => openComposer('default')}
            className="min-h-11 px-3.5 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
          >
            <PlusCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>New Post</span>
          </button>
        </div>
      ) : null,
    [canSocial, openComposer],
  );

  const mobileHeaderLeftMarkup = useMemo(
    () => (
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <span className="h-4 w-px bg-white/15 shrink-0" aria-hidden="true" />
        <h1 className="font-display font-semibold text-sm sm:text-base text-white truncate">
          Socials
        </h1>
        <span className="text-xs font-semibold text-zinc-300 shrink-0">{feedModeLabel}</span>
      </div>
    ),
    [feedModeLabel],
  );

  const mobileHeaderRightMarkup = useMemo(
    () => (
      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={handleOpenProfile}
          aria-label="Open profile and account settings"
          className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center hover:bg-white/10 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
        >
          <span className="w-8 h-8 rounded-full overflow-hidden border border-white/25 bg-red-700 text-white text-xs font-semibold flex items-center justify-center">
            {profile.photoURL ? (
              <img src={profile.photoURL} alt="" width={32} height={32} decoding="async" className="w-full h-full object-cover" />
            ) : (
              avatarInitial
            )}
          </span>
        </button>
      </div>
    ),
    [avatarInitial, handleOpenProfile, profile.photoURL],
  );

  return (
    <WorkspaceShell
      spaceTitle="Socials"
      navLabel="Socials navigation"
      items={navItems}
      profile={profile}
      workspaceSwitch={workspaceSwitch}
      pendingApprovalNotice={pendingApprovalNotice}
      maxWidthClass="max-w-6xl"
      desktopLocked
      splitLocked
      mobileBreakpoint="md600"
      bottomNavVariant="docked"
      compactGutters
      onOpenProfile={handleOpenProfile}
    >
      {isDesktop && headerCtx?.leftSlotEl?.isConnected ? createPortal(headerLeftMarkup, headerCtx.leftSlotEl) : null}
      {isDesktop && headerCtx?.rightSlotEl?.isConnected && headerRightMarkup
        ? createPortal(headerRightMarkup, headerCtx.rightSlotEl)
        : null}
      {!isDesktop && headerCtx?.leftSlotEl?.isConnected ? createPortal(mobileHeaderLeftMarkup, headerCtx.leftSlotEl) : null}
      {!isDesktop && headerCtx?.rightSlotEl?.isConnected ? createPortal(mobileHeaderRightMarkup, headerCtx.rightSlotEl) : null}

      <RunnerOfflineBanner online={online} />

      {/* Maintain strictly one <h1> in the active DOM across all viewports */}
      {isDesktop ? (
        <h1 className="sr-only">Socials {feedModeLabel} Feed</h1>
      ) : !headerCtx?.leftSlotEl ? (
        <h1 className="font-display font-semibold text-lg text-[var(--text-primary)] px-3 pt-2">
          Socials {feedModeLabel}
        </h1>
      ) : null}

      <div className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain rp-runner-scroll px-3 sm:px-4">
        <div className="w-full py-2 sm:py-4 xl:grid xl:grid-cols-[minmax(0,680px)_320px] xl:justify-center xl:gap-6">
        {/* Main Feed Column */}
        <div className="w-full max-w-[680px] mx-auto xl:mx-0 space-y-3">
          {canSocial && (
            <section
              aria-label="Create a post"
              className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-3 sm:p-4 space-y-3"
            >
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={handleOpenProfile}
                  aria-label="Open profile"
                  className="w-10 h-10 rounded-full overflow-hidden bg-red-700/10 text-red-700 dark:bg-red-500/15 dark:text-red-300 border border-red-600/25 flex items-center justify-center text-sm font-semibold shrink-0 cursor-pointer"
                >
                  {profile.photoURL ? (
                    <img src={profile.photoURL} alt="" width={40} height={40} decoding="async" className="w-full h-full object-cover" />
                  ) : (
                    avatarInitial
                  )}
                </button>
                <button
                  type="button"
                  onPointerEnter={preloadComposer}
                  onFocus={preloadComposer}
                  onClick={() => openComposer('default')}
                  className="flex-1 min-h-11 rounded-full border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] px-4 text-left text-xs sm:text-sm text-[var(--text-secondary)] truncate cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                >
                  Share a run, photo, or race update, {firstName}...
                </button>
              </div>

              <div className="pt-2 border-t border-[var(--border-subtle)] grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  aria-label="Photo or video"
                  onPointerEnter={preloadComposer}
                  onClick={() => openComposer('media')}
                  className="min-h-11 px-1.5 sm:px-2 rounded-xl text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-hover)] inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                >
                  <ImagePlus className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                  <span className="sm:hidden">Media</span>
                  <span className="hidden sm:inline truncate">Photo / Video</span>
                </button>
                <button
                  type="button"
                  aria-label="Attach recorded run"
                  onPointerEnter={preloadComposer}
                  onClick={() => openComposer('run')}
                  className="min-h-11 px-1.5 sm:px-2 rounded-xl text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-hover)] inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                >
                  <Activity className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                  <span className="sm:hidden">Run</span>
                  <span className="hidden sm:inline truncate">Attach Run</span>
                </button>
                <button
                  type="button"
                  aria-label="Location pin"
                  onPointerEnter={preloadComposer}
                  onClick={() => openComposer('location')}
                  className="min-h-11 px-1.5 sm:px-2 rounded-xl text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-hover)] inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                >
                  <MapPin className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                  <span className="sm:hidden">Location</span>
                  <span className="hidden sm:inline truncate">Location Pin</span>
                </button>
              </div>
            </section>
          )}

          {/* Feed Mode Selector + Refresh */}
          <div className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-1.5 flex items-center justify-between gap-2">
            <div role="tablist" aria-label="Social feed stream" className="grid grid-cols-2 gap-1 flex-1">
              {(['discover', 'following'] as const).map((mode) => {
                const selected = feedMode === mode;
                const label = mode === 'discover' ? 'Discover' : 'Following';
                return (
                  <button
                    key={mode}
                    ref={(el) => {
                      tabRefs.current[mode] = el;
                    }}
                    id={`${baseId}-tab-${mode}`}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    aria-controls={`${baseId}-panel`}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => setFeedMode(mode)}
                    onKeyDown={(e) => handleTabKeyDown(e, mode)}
                    className={`min-h-11 px-3 rounded-xl text-xs sm:text-sm font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
                      selected
                        ? 'bg-red-700 text-white'
                        : 'text-zinc-700 dark:text-zinc-300 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              aria-label="Refresh feed"
              onClick={() => setRefreshNonce((n) => n + 1)}
              className="min-h-11 min-w-11 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)] flex items-center justify-center shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
            >
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          <div
            id={`${baseId}-panel`}
            role="tabpanel"
            aria-labelledby={`${baseId}-tab-${feedMode}`}
          >
            <RunnerSocialFeedPanel
              mode={feedMode}
              profile={profile}
              canSocial={canSocial}
              races={races}
              badgeCatalog={badgeCatalog}
              refreshNonce={refreshNonce}
              incomingNewPost={latestCreatedPost}
              blockedAuthorUids={blockedUids}
              onOpenAuthorProfile={setProfileTargetUid}
              onOpenExploreRace={handleOpenExploreRace}
              onBlockedUser={handleBlockedUser}
            />
          </div>
        </div>

        {/* Wide Desktop Sticky Right Context Rail */}
        <aside aria-label="Runner context and upcoming races" className="hidden xl:flex xl:flex-col xl:gap-4 self-start sticky top-4">
          <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-4 space-y-3">
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-11 h-11 rounded-full overflow-hidden bg-red-700/10 text-red-700 dark:bg-red-500/15 dark:text-red-300 border border-red-600/25 flex items-center justify-center text-sm font-semibold shrink-0">
                {profile.photoURL ? (
                  <img src={profile.photoURL} alt="" width={44} height={44} decoding="async" className="w-full h-full object-cover" />
                ) : (
                  avatarInitial
                )}
              </span>
              <div className="min-w-0">
                <h2 className="font-display font-semibold text-sm text-[var(--text-primary)] truncate">
                  {profile.nickname || profile.displayName || 'Runner'}
                </h2>
                {profile.username && (
                  <p className="font-mono text-xs text-[var(--text-secondary)] truncate">
                    @{profile.username}
                  </p>
                )}
                {profile.runClub && (
                  <p className="text-xs text-[var(--text-secondary)] truncate">{profile.runClub}</p>
                )}
              </div>
            </div>

            {onOpenPersonalTarget && (canRecord || canFriends) && (
              <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[var(--border-subtle)]">
                {canRecord && (
                  <button
                    type="button"
                    onClick={() => onOpenPersonalTarget({ tab: 'record' })}
                    className="min-h-11 px-3 rounded-xl border border-[var(--border-button)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <MapIcon className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                    <span>Open Map</span>
                  </button>
                )}
                {canFriends && (
                  <button
                    type="button"
                    onClick={() => onOpenPersonalTarget({ tab: 'you', youSection: 'friends' })}
                    className="min-h-11 px-3 rounded-xl border border-[var(--border-button)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Users2 className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                    <span>Find Friends</span>
                  </button>
                )}
              </div>
            )}
          </section>

          <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display font-semibold text-sm text-[var(--text-primary)]">
                Open Philippine Races
              </h2>
              <Calendar className="w-4 h-4 text-[var(--text-secondary)] shrink-0" aria-hidden="true" />
            </div>

            {topOpenRaces.length === 0 ? (
              <p className="text-xs text-[var(--text-secondary)]">
                No open race registrations published yet.
              </p>
            ) : (
              <div className="divide-y divide-[var(--border-subtle)]">
                {topOpenRaces.map((race) => {
                  const distances = sortedRaceDistances(race);
                  const distanceSummary = distances.map((d) => d.label).join(' / ') || 'Open Category';
                  return (
                    <div key={race.id} className="py-2.5 first:pt-0 last:pb-0 flex items-center justify-between gap-2">
                      <div className="min-w-0 space-y-0.5">
                        <p className="text-xs font-semibold text-[var(--text-primary)] truncate">
                          {race.name}
                        </p>
                        <p className="text-[11px] font-mono tabular-nums text-[var(--text-secondary)] truncate">
                          {race.date} · {distanceSummary}
                        </p>
                        <p className="text-[11px] text-[var(--text-secondary)] truncate">
                          {formatFeeRangePH(race.distances)}
                        </p>
                      </div>
                      {onOpenPersonalTarget && (
                        <button
                          type="button"
                          onClick={() =>
                            onOpenPersonalTarget({
                              tab: 'explore',
                              exploreSection: 'races',
                              exploreRacesFilter: 'open',
                              raceId: race.id,
                            })
                          }
                          className="min-h-11 px-3 rounded-xl border border-[var(--border-button)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] shrink-0 cursor-pointer"
                        >
                          View
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </aside>
        </div>
      </div>

      {composerState.open && (
        <Suspense fallback={null}>
          <SocialPostComposerDialog
            open
            initialAction={composerState.action}
            profile={profile}
            recordedRuns={recordedRuns}
            userBadges={userBadges}
            badgeCatalog={badgeCatalog}
            races={races}
            onClose={() => setComposerState((prev) => ({ ...prev, open: false }))}
            onPostCreated={(post) => {
              setLatestCreatedPost(post);
              if (post.visibility !== 'public') {
                setFeedMode('following');
              }
            }}
          />
        </Suspense>
      )}

      {profileTargetUid && (
        <Suspense fallback={null}>
          <PublicRunnerProfileDialog
            targetUid={profileTargetUid}
            viewerUid={profile.uid}
            onClose={() => setProfileTargetUid(null)}
            onStartDm={
              canInbox && onOpenPersonalTarget
                ? (targetUid) => {
                    setProfileTargetUid(null);
                    onOpenPersonalTarget({ tab: 'inbox', dmTargetUid: targetUid });
                  }
                : undefined
            }
            onBlockedUser={handleBlockedUser}
          />
        </Suspense>
      )}

      {showProfile && (
        <Suspense fallback={null}>
          <AccountPrivacyModal profile={profile} onClose={() => setShowProfile(false)} />
        </Suspense>
      )}
    </WorkspaceShell>
  );
}
