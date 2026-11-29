import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  Calendar,
  Compass,
  ImagePlus,
  Inbox,
  LocateFixed,
  MapPin,
  Navigation,
  Newspaper,
  PlusCircle,
  RefreshCw,
  Users,
  Users2,
} from 'lucide-react';
import { useAccess } from '../lib/access';
import { subscribeBadgeCatalog, subscribeUserBadges } from '../lib/badges/client';
import {
  E2E_BADGES_KEY,
  readDevSessionJson,
  readDevUserBadgesFixture,
} from '../lib/badges/e2eFixtures';
import type { BadgeDefinition, UserBadgeAward } from '../lib/badges/types';
import { isRaceRegistrationOpen } from '../lib/raceRegistration';
import { subscribeSharedRaces } from '../lib/racesStore';
import { sortHomeDiscoverRaces } from '../lib/runnerShell';
import { subscribeMyRecordedRuns } from '../lib/runs/communityRunsClient';
import type { RecordedRunSummary } from '../lib/runs/types';
import type { SocialPostRecord } from '../lib/social/types';
import { useWorkspaceHeader } from '../lib/workspaceHeader';
import type { PersonalNavigationIntent } from '../lib/workspaceModes';
import type { Race, UserProfile } from '../types';
import AccountPrivacyModal from './AccountPrivacyModal';
import type { WorkspaceNavItem } from './BottomNav';
import type { WorkspaceSwitchProps } from './DesktopSidebar';
import WorkspaceShell from './WorkspaceShell';
import PublicRunnerProfileDialog from './runner/PublicRunnerProfileDialog';
import { RunnerOfflineBanner } from './runner/RunnerMobilePrimitives';
import RunnerSocialFeedPanel from './runner/RunnerSocialFeedPanel';
import SocialPostComposerDialog from './runner/SocialPostComposerDialog';
import {
  formatFeeRangePH,
  philippineTodayStr,
  sortedRaceDistances,
  useNetworkSyncStatus,
  useRunnerViewport,
} from './runner/runnerUtils';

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

  const [races, setRaces] = useState<Race[]>([]);
  const [recordedRuns, setRecordedRuns] = useState<RecordedRunSummary[]>([]);
  const [badgeCatalog, setBadgeCatalog] = useState<BadgeDefinition[]>([]);
  const [userBadges, setUserBadges] = useState<UserBadgeAward[]>([]);

  const tabRefs = useRef<Record<FeedMode, HTMLButtonElement | null>>({
    discover: null,
    following: null,
  });

  useEffect(() => {
    return subscribeSharedRaces((rawList, loaded) => {
      if (loaded) {
        setRaces(rawList);
      }
    });
  }, []);

  useEffect(() => {
    if (!canRecord) {
      setRecordedRuns([]);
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
    return subscribeMyRecordedRuns(profile.uid, (runs) => {
      setRecordedRuns(runs);
    });
  }, [canRecord, isE2e, profile.uid]);

  useEffect(() => {
    if (isE2e) {
      setBadgeCatalog(readDevSessionJson<BadgeDefinition>(E2E_BADGES_KEY) ?? []);
      setUserBadges(readDevUserBadgesFixture());
      return undefined;
    }

    const unsubCatalog = subscribeBadgeCatalog(
      (snap) => setBadgeCatalog(snap.badges),
      { includeArchived: false },
    );
    const unsubUserBadges = subscribeUserBadges(profile.uid, (snap) => {
      setUserBadges(snap.awards);
    });
    return () => {
      unsubCatalog();
      unsubUserBadges();
    };
  }, [isE2e, profile.uid]);

  const openComposer = useCallback((action: ComposerAction = 'default') => {
    setComposerState({ open: true, action });
  }, []);

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, current: FeedMode) => {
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
  };

  const todayStr = philippineTodayStr();
  const topOpenRaces = useMemo(
    () =>
      sortHomeDiscoverRaces(races, todayStr)
        .filter((race) => isRaceRegistrationOpen(race, todayStr))
        .slice(0, 3),
    [races, todayStr],
  );

  const navItems: WorkspaceNavItem[] = [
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
          },
        ]
      : []),
    ...(canRecord && onOpenPersonalTarget
      ? [
          {
            key: 'record',
            icon: <LocateFixed className="w-4 h-4" aria-hidden="true" />,
            label: 'Record',
            shortLabel: 'Record',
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
  ];

  const firstName = (profile.nickname || profile.displayName || 'Runner').trim().split(/\s+/)[0] || 'Runner';
  const avatarInitial = (profile.nickname || profile.displayName || 'R').trim().charAt(0).toUpperCase() || 'R';
  const feedModeLabel = feedMode === 'discover' ? 'Discover' : 'Following';

  const headerLeftMarkup = (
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
  );

  const headerRightMarkup = canSocial ? (
    <div className="flex items-center gap-2">
      <button
        type="button"
        onClick={() => openComposer('default')}
        className="min-h-11 px-3.5 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
      >
        <PlusCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
        <span>New Post</span>
      </button>
    </div>
  ) : null;

  const mobileHeaderLeftMarkup = (
    <div className="flex items-center gap-2 min-w-0 flex-1">
      <span className="h-4 w-px bg-white/15 shrink-0" aria-hidden="true" />
      <h1 className="font-display font-semibold text-sm sm:text-base text-white truncate">
        Socials
      </h1>
      <span className="text-xs font-semibold text-zinc-300 shrink-0">{feedModeLabel}</span>
    </div>
  );

  const mobileHeaderRightMarkup = (
    <div className="flex items-center gap-1 shrink-0">
      <button
        type="button"
        onClick={() => setShowProfile(true)}
        aria-label="Open profile and account settings"
        className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center hover:bg-white/10 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
      >
        <span className="w-8 h-8 rounded-full overflow-hidden border border-white/25 bg-red-700 text-white text-xs font-semibold flex items-center justify-center">
          {profile.photoURL ? (
            <img src={profile.photoURL} alt="" width={32} height={32} className="w-full h-full object-cover" />
          ) : (
            avatarInitial
          )}
        </span>
      </button>
    </div>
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
      onOpenProfile={() => setShowProfile(true)}
    >
      {isDesktop && headerCtx?.leftSlotEl ? createPortal(headerLeftMarkup, headerCtx.leftSlotEl) : null}
      {isDesktop && headerCtx?.rightSlotEl && headerRightMarkup
        ? createPortal(headerRightMarkup, headerCtx.rightSlotEl)
        : null}
      {!isDesktop && headerCtx?.leftSlotEl ? createPortal(mobileHeaderLeftMarkup, headerCtx.leftSlotEl) : null}
      {!isDesktop && headerCtx?.rightSlotEl ? createPortal(mobileHeaderRightMarkup, headerCtx.rightSlotEl) : null}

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
        {/* Main Facebook-style Feed Column */}
        <div className="w-full max-w-[680px] mx-auto xl:mx-0 space-y-3">
          {canSocial && (
            <section
              aria-label="Create a post"
              className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-3 sm:p-4 space-y-3"
            >
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setShowProfile(true)}
                  aria-label="Open profile"
                  className="w-10 h-10 rounded-full overflow-hidden bg-red-700/10 text-red-700 dark:bg-red-500/15 dark:text-red-300 border border-red-600/25 flex items-center justify-center text-sm font-semibold shrink-0 cursor-pointer"
                >
                  {profile.photoURL ? (
                    <img src={profile.photoURL} alt="" width={40} height={40} className="w-full h-full object-cover" />
                  ) : (
                    avatarInitial
                  )}
                </button>
                <button
                  type="button"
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
              onOpenExploreRace={
                onOpenPersonalTarget
                  ? (raceId) =>
                      onOpenPersonalTarget({
                        tab: 'explore',
                        exploreSection: 'races',
                        exploreRacesFilter: 'open',
                        raceId,
                      })
                  : undefined
              }
              onBlockedUser={(blockedUid) =>
                setBlockedUids((prev) => new Set([...prev, blockedUid]))
              }
            />
          </div>
        </div>

        {/* Wide Desktop Sticky Right Context Rail */}
        <aside aria-label="Runner context and upcoming races" className="hidden xl:flex xl:flex-col xl:gap-4 self-start sticky top-4">
          <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-4 space-y-3">
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-11 h-11 rounded-full overflow-hidden bg-red-700/10 text-red-700 dark:bg-red-500/15 dark:text-red-300 border border-red-600/25 flex items-center justify-center text-sm font-semibold shrink-0">
                {profile.photoURL ? (
                  <img src={profile.photoURL} alt="" width={44} height={44} className="w-full h-full object-cover" />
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
                    <Navigation className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                    <span>Record Run</span>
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

      <SocialPostComposerDialog
        open={composerState.open}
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
        onBlockedUser={(blockedUid) =>
          setBlockedUids((prev) => new Set([...prev, blockedUid]))
        }
      />

      {showProfile && (
        <AccountPrivacyModal profile={profile} onClose={() => setShowProfile(false)} />
      )}
    </WorkspaceShell>
  );
}
