import React, { Suspense, lazy, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Award,
  ChevronRight,
  ClipboardList,
  Download,
  Frame,
  HelpCircle,
  Lock,
  Map as MapIcon,
  QrCode,
  RefreshCw,
  Scale,
  Settings,
  Share2,
  ShieldCheck,
  Sparkles,
  Trash2,
  Trophy,
  User,
  Users2,
  X,
} from 'lucide-react';
import { buildAwardFallbackBadge, computeLevelXpWindow } from '../../lib/badges/presets';
import type { AthleteProgression, BadgeDefinition, UserBadgeAward } from '../../lib/badges/types';
import { computeRunnerPortfolioCounts, type YouSection } from '../../lib/runnerShell';
import { formatDuration, formatPace, PRIVACY_OPTIONS } from '../../lib/runs/runLiveHelpers';
import type { RecordedRunPrivacy, RecordedRunSummary } from '../../lib/runs/types';
import type { FriendActivity, FriendProfile, Race, RunnerProfile, UserProfile } from '../../types';
import BadgeArtwork from '../badges/BadgeArtwork';
import DialogSurface from '../ui/DialogSurface';
import {
  OdometerNumber,
  PulseDivider,
  TimingChipDot,
  TopographicContoursSvg,
} from '../ui/KineticTelemetry';
import Select from '../ui/Select';
import type { InboxFriendRequestItem, InboxRaceInviteItem } from './RunnerInboxPreviewPanel';
import { RunnerQueueSkeleton } from './RunnerMobilePrimitives';
import type { MyPassesFilter } from './RunnerMyRacesPanel';
import { philippineTodayStr } from './runnerUtils';

const RunnerBadgesPanel = lazy(() => import('./RunnerBadgesPanel'));
const RunnerFriendsPanel = lazy(() => import('./RunnerFriendsPanel'));
const RunnerMyRacesPanel = lazy(() => import('./RunnerMyRacesPanel'));
const FrameStudio = lazy(() => import('../frames/FrameStudio'));

const manilaRunDateFormatter = new Intl.DateTimeFormat('en-PH', {
  timeZone: 'Asia/Manila',
  dateStyle: 'medium',
  timeStyle: 'short',
});

function formatManilaRunTimestamp(isoString: string): string {
  const parsedMs = Date.parse(isoString);
  if (!Number.isFinite(parsedMs)) return isoString;
  try {
    return manilaRunDateFormatter.format(new Date(parsedMs));
  } catch {
    return isoString;
  }
}

type RunCardBusyAction = 'privacy' | 'gpx' | 'delete';

export interface RunnerYouHubPanelProps {
  section: YouSection;
  onSectionChange: (next: YouSection) => void;
  profile: UserProfile;
  runnerProfiles: RunnerProfile[];
  races: Race[];
  racesLoaded: boolean;
  friendsCount: number;
  canFriends: boolean;
  canEngraving: boolean;
  canRecord: boolean;
  recordedRuns: RecordedRunSummary[];
  recordedRunsLoaded: boolean;
  recordedRunsError?: string | null;
  onUpdateRunPrivacy?: (run: RecordedRunSummary, nextPrivacy: RecordedRunPrivacy) => Promise<void>;
  onDeleteRun?: (run: RecordedRunSummary) => Promise<void>;
  onExportRunGpx?: (run: RecordedRunSummary) => Promise<void> | void;
  onShareRun?: (run: RecordedRunSummary) => void;
  onPinBadges?: (nextBadgeIds: string[]) => Promise<void>;
  onShareBadge?: (badge: BadgeDefinition, award: UserBadgeAward) => void;
  onOpenRewind?: () => void;
  onOpenRankings?: () => void;
  badgeCatalog: BadgeDefinition[];
  badgesLoaded: boolean;
  badgesError: string | null;
  userBadges: UserBadgeAward[];
  userBadgesLoaded: boolean;
  athleteProgression: AthleteProgression;
  eligibleBadgeIds?: readonly string[];
  claimingBadgeId?: string | null;
  claimingAllBadges?: boolean;
  onClaimBadge?: (badgeId: string) => Promise<void>;
  onClaimAllBadges?: () => Promise<void>;
  requestedPassRaceId?: string | null;
  onRequestedPassHandled?: () => void;
  onBrowseEvents: () => void;
  onOpenExploreRace: (raceId: string) => void;
  onScanQr: () => void;
  onOpenProfile: () => void;
  onOpenRecord?: () => void;
  onStartDm?: (targetUid: string) => void;
  myPassesSearch: string;
  onMyPassesSearchChange: (value: string) => void;
  myPassesFilter: MyPassesFilter;
  onMyPassesFilterChange: (value: MyPassesFilter) => void;
  onMyPassesMetricsChange?: (metrics: { all: number; upcoming: number; completed: number; showing: number }) => void;
  friendsSearch: string;
  onFriendsSearchChange: (value: string) => void;
  isDesktop: boolean;
  isSplitPane: boolean;
  isCompact: boolean;
  onCanvasModeChange?: (active: boolean) => void;
  desktopSearchRef?: React.RefObject<HTMLInputElement | null>;
  onReplayAndroidGuide?: () => void;
  engravingNode?: React.ReactNode;
  sharedFriends?: FriendProfile[];
  sharedFriendsLoaded?: boolean;
  sharedActivities?: Record<string, FriendActivity>;
  sharedIncomingRequests?: InboxFriendRequestItem[];
  sharedRaceInvites?: InboxRaceInviteItem[];
}

export default function RunnerYouHubPanel({
  section,
  onSectionChange,
  profile,
  runnerProfiles,
  races,
  racesLoaded,
  friendsCount,
  canFriends,
  canEngraving,
  canRecord,
  recordedRuns,
  recordedRunsLoaded,
  recordedRunsError,
  onUpdateRunPrivacy,
  onDeleteRun,
  onExportRunGpx,
  onShareRun,
  onPinBadges,
  onShareBadge,
  onOpenRewind,
  onOpenRankings,
  badgeCatalog,
  badgesLoaded,
  badgesError,
  userBadges,
  userBadgesLoaded,
  athleteProgression,
  eligibleBadgeIds,
  claimingBadgeId,
  claimingAllBadges,
  onClaimBadge,
  onClaimAllBadges,
  requestedPassRaceId,
  onRequestedPassHandled,
  onBrowseEvents,
  onOpenExploreRace,
  onScanQr,
  onOpenProfile,
  onOpenRecord,
  onStartDm,
  myPassesSearch,
  onMyPassesSearchChange,
  myPassesFilter,
  onMyPassesFilterChange,
  onMyPassesMetricsChange,
  friendsSearch,
  onFriendsSearchChange,
  isDesktop,
  isSplitPane,
  isCompact,
  onCanvasModeChange,
  desktopSearchRef,
  onReplayAndroidGuide,
  engravingNode,
  sharedFriends,
  sharedFriendsLoaded,
  sharedActivities,
  sharedIncomingRequests,
  sharedRaceInvites,
}: RunnerYouHubPanelProps) {
  const baseId = useId();
  const [mobileCanvasActive, setMobileCanvasActive] = useState(false);
  const [busyByRunId, setBusyByRunId] = useState<Record<string, RunCardBusyAction | undefined>>({});
  const [framesOpen, setFramesOpen] = useState(false);
  const tabRefs = useRef<Record<YouSection, HTMLButtonElement | null>>({
    overview: null,
    runs: null,
    badges: null,
    passes: null,
    friends: null,
    engraving: null,
  });

  const xpWindow = useMemo(
    () => computeLevelXpWindow(athleteProgression),
    [athleteProgression],
  );

  const recentEarnedBadges = useMemo(() => {
    const byId = new Map(badgeCatalog.map((b) => [b.badgeId, b]));
    return userBadges
      .slice(0, 3)
      .map((award) => byId.get(award.badgeId) ?? buildAwardFallbackBadge(award));
  }, [badgeCatalog, userBadges]);

  const showRunsSection = canRecord || recordedRuns.length > 0;

  const privacySelectOptions = useMemo(
    () =>
      PRIVACY_OPTIONS.map((opt) => ({
        value: opt.value,
        label: opt.label,
        sublabel: opt.hint,
      })),
    [],
  );

  const sections = useMemo(() => {
    const items: Array<{ key: YouSection; label: string; count?: number }> = [
      { key: 'overview', label: 'Overview' },
    ];
    if (showRunsSection) {
      items.push({
        key: 'runs',
        label: 'Runs',
        count: recordedRunsLoaded ? recordedRuns.length : undefined,
      });
    }
    items.push({
      key: 'badges',
      label: 'Badges',
      count: userBadgesLoaded ? userBadges.length : undefined,
    });
    items.push({ key: 'passes', label: 'My Races', count: runnerProfiles.length });
    if (canFriends) {
      items.push({ key: 'friends', label: 'Friends', count: friendsCount });
    }
    if (canEngraving) {
      items.push({ key: 'engraving', label: 'Engraving' });
    }
    return items;
  }, [
    showRunsSection,
    recordedRunsLoaded,
    recordedRuns.length,
    userBadgesLoaded,
    userBadges.length,
    runnerProfiles.length,
    canFriends,
    friendsCount,
    canEngraving,
  ]);

  const setRunBusy = useCallback((runId: string, action: RunCardBusyAction | undefined) => {
    setBusyByRunId((prev) => {
      if (action === undefined) {
        if (!(runId in prev)) return prev;
        const next = { ...prev };
        delete next[runId];
        return next;
      }
      return { ...prev, [runId]: action };
    });
  }, []);

  const handlePrivacyChange = useCallback(
    async (run: RecordedRunSummary, nextPrivacy: RecordedRunPrivacy) => {
      if (!onUpdateRunPrivacy || run.privacy === nextPrivacy) return;
      setRunBusy(run.runId, 'privacy');
      try {
        await onUpdateRunPrivacy(run, nextPrivacy);
      } finally {
        setRunBusy(run.runId, undefined);
      }
    },
    [onUpdateRunPrivacy, setRunBusy],
  );

  const handleExportGpx = useCallback(
    async (run: RecordedRunSummary) => {
      if (!onExportRunGpx) return;
      setRunBusy(run.runId, 'gpx');
      try {
        await onExportRunGpx(run);
      } finally {
        setRunBusy(run.runId, undefined);
      }
    },
    [onExportRunGpx, setRunBusy],
  );

  const handleDelete = useCallback(
    async (run: RecordedRunSummary) => {
      if (!onDeleteRun) return;
      setRunBusy(run.runId, 'delete');
      try {
        await onDeleteRun(run);
      } finally {
        setRunBusy(run.runId, undefined);
      }
    },
    [onDeleteRun, setRunBusy],
  );

  const effectiveSection: YouSection =
    sections.some((item) => item.key === section) ? section : 'overview';
  const prevSectionRef = useRef<YouSection>(effectiveSection);

  useEffect(() => {
    if (prevSectionRef.current === effectiveSection) return;
    prevSectionRef.current = effectiveSection;
    tabRefs.current[effectiveSection]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [effectiveSection]);

  useEffect(() => {
    if (effectiveSection !== 'passes') {
      setMobileCanvasActive(false);
      onCanvasModeChange?.(false);
    }
  }, [effectiveSection, onCanvasModeChange]);

  const handleCanvasModeChange = useCallback(
    (active: boolean) => {
      setMobileCanvasActive(active);
      onCanvasModeChange?.(active);
    },
    [onCanvasModeChange],
  );

  const handleSectionKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const currentIndex = sections.findIndex((item) => item.key === effectiveSection);
    if (currentIndex === -1) return;

    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % sections.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + sections.length) % sections.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = sections.length - 1;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    const nextKey = sections[nextIndex].key;
    onSectionChange(nextKey);
    tabRefs.current[nextKey]?.focus();
  };

  const todayStr = philippineTodayStr();
  const portfolioCounts = useMemo(
    () => computeRunnerPortfolioCounts(runnerProfiles, races, todayStr),
    [runnerProfiles, races, todayStr],
  );
  const nextUpcomingPass = useMemo(() => {
    if (runnerProfiles.length === 0) return null;
    const raceById = new Map(races.map((r) => [r.id, r]));
    const upcoming = runnerProfiles
      .map((rp) => ({ profile: rp, race: raceById.get(rp.raceId) }))
      .filter((item) => item.race && !item.race.completedAt && item.race.date >= todayStr)
      .sort((a, b) => (a.race?.date || '').localeCompare(b.race?.date || ''));
    return upcoming[0] || { profile: runnerProfiles[0], race: raceById.get(runnerProfiles[0].raceId) };
  }, [runnerProfiles, races, todayStr]);

  const isLockedSection = effectiveSection === 'passes' || effectiveSection === 'friends';
  const hideTopSwitcher = isCompact && mobileCanvasActive && effectiveSection === 'passes';
  const displayName = (profile.nickname || profile.displayName || 'Runner').trim();
  const avatarInitial = displayName.charAt(0).toUpperCase() || 'R';
  const trimmedRunClub = (profile.runClub || '').trim();
  const hasWeight = profile.weightKg != null && Number.isFinite(profile.weightKg);

  return (
    <div
      className={`flex-1 min-h-0 flex flex-col ${
        isLockedSection
          ? 'overflow-hidden bg-[var(--surface-page)]'
          : 'overflow-y-auto overscroll-y-contain rp-runner-scroll px-3 sm:px-4 py-2 sm:py-3'
      }`}
    >
      {!hideTopSwitcher && (
        <div
          className={`shrink-0 bg-[var(--surface-card)] ${
            isLockedSection
              ? 'border-b border-[var(--border-default)] px-3 pt-1'
              : 'rounded-2xl border border-[var(--border-default)] px-3 pt-1 mb-3'
          }`}
        >
          <div
            role="tablist"
            aria-label="You hub sections"
            onKeyDown={handleSectionKeyDown}
            className="rp-anchor-tablist rp-tablist-scroll items-center gap-1 min-w-0"
          >
            {sections.map((item) => {
              const active = effectiveSection === item.key;
              return (
                <button
                  key={item.key}
                  ref={(el) => {
                    tabRefs.current[item.key] = el;
                  }}
                  id={`${baseId}-tab-${item.key}`}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  tabIndex={active ? 0 : -1}
                  onClick={() => onSectionChange(item.key)}
                  className={`min-h-11 px-3 sm:px-4 text-xs font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
                    active
                      ? 'text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span>{item.label}</span>
                  {item.count !== undefined && (
                    <span
                      className={`font-mono text-xs tabular-nums ${
                        active ? 'text-red-700 dark:text-red-400' : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div
        role="tabpanel"
        aria-labelledby={hideTopSwitcher ? undefined : `${baseId}-tab-${effectiveSection}`}
        aria-label={
          hideTopSwitcher
            ? sections.find((item) => item.key === effectiveSection)?.label ?? 'You hub'
            : undefined
        }
        className={`flex-1 min-h-0 flex flex-col ${isLockedSection ? 'overflow-hidden' : ''}`}
      >
        {effectiveSection === 'overview' && (
          <div className="w-full max-w-5xl mx-auto space-y-4 pb-4">
            {/* Athlete Dossier Header */}
            <section
              aria-labelledby={`${baseId}-athlete-heading`}
              className="rp-cq-surface rp-athlete-stage"
            >
              <TopographicContoursSvg variant="hero" />

              <div className="relative z-10 p-4 sm:p-5 space-y-4">
                <div className="rp-dossier-grid">
                  <div className="flex items-center gap-3.5 min-w-0">
                    <span className="w-14 h-14 rounded-2xl overflow-hidden bg-red-700/10 text-red-700 dark:bg-red-500/15 dark:text-red-300 border border-red-600/25 flex items-center justify-center text-lg font-semibold shrink-0">
                      {profile.photoURL ? (
                        <img src={profile.photoURL} alt="" width={56} height={56} className="w-full h-full object-cover" />
                      ) : (
                        avatarInitial
                      )}
                    </span>

                    <div className="min-w-0 space-y-1">
                      <h2
                        id={`${baseId}-athlete-heading`}
                        className="font-display font-semibold text-lg sm:text-xl text-[var(--text-primary)] truncate"
                      >
                        {displayName}
                      </h2>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-[var(--text-secondary)]">
                        <span className="font-mono truncate">
                          {profile.username ? `@${profile.username}` : 'No @username set'}
                        </span>
                        {trimmedRunClub && (
                          <span className="truncate font-semibold text-[var(--text-primary)]">
                            {trimmedRunClub}
                          </span>
                        )}
                      </div>
                      <p className="text-xs font-mono tabular-nums text-[var(--text-secondary)]">
                        Lv {athleteProgression.level} {athleteProgression.rankTitle} ·{' '}
                        {xpWindow.xpIntoLevel.toLocaleString('en-US')} /{' '}
                        {xpWindow.xpForNextLevel.toLocaleString('en-US')} XP
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-col sm:items-end gap-2.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      {onReplayAndroidGuide && (
                        <button
                          type="button"
                          onClick={onReplayAndroidGuide}
                          className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                        >
                          <HelpCircle className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                          <span>Guide</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={onOpenProfile}
                        className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                      >
                        <Scale className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                        <span className="tabular-nums">
                          {hasWeight ? `${profile.weightKg} kg` : 'Set Weight'}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={onOpenProfile}
                        className="min-h-11 px-3.5 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                      >
                        <Settings className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>Profile &amp; Settings</span>
                      </button>
                    </div>

                    <div className="w-full sm:max-w-xs space-y-1">
                      <div
                        role="progressbar"
                        aria-label="Level XP progress"
                        aria-valuenow={xpWindow.percent}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        className="h-1.5 w-full rounded-full bg-[var(--surface-inset)] overflow-hidden"
                      >
                        <div
                          className="h-full rounded-full bg-red-700 dark:bg-red-500 transition-all duration-200"
                          style={{ width: `${xpWindow.percent}%` }}
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* Clickable Hairline Telemetry Strip */}
                <dl className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[var(--border-subtle)] rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)]/80">
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onSectionChange('passes')}
                      className="w-full min-h-11 px-3 py-2.5 flex flex-col items-start gap-0.5 text-left hover:bg-[var(--surface-hover)]/65 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                    >
                      <dt className="text-xs font-normal text-[var(--text-secondary)]">Passes</dt>
                      <dd className="font-mono text-base font-semibold tabular-nums text-[var(--text-primary)]">
                        <OdometerNumber value={portfolioCounts.totalPasses} />
                      </dd>
                    </button>
                  </div>
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onSectionChange('passes')}
                      className="w-full min-h-11 px-3 py-2.5 flex flex-col items-start gap-0.5 text-left hover:bg-[var(--surface-hover)]/65 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                    >
                      <dt className="text-xs font-normal text-[var(--text-secondary)]">Upcoming</dt>
                      <dd className="font-mono text-base font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                        <OdometerNumber value={portfolioCounts.upcomingPasses} />
                      </dd>
                    </button>
                  </div>
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onSectionChange('passes')}
                      className="w-full min-h-11 px-3 py-2.5 flex flex-col items-start gap-0.5 text-left hover:bg-[var(--surface-hover)]/65 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                    >
                      <dt className="text-xs font-normal text-[var(--text-secondary)]">Completed</dt>
                      <dd className="font-mono text-base font-semibold tabular-nums text-[var(--text-primary)]">
                        <OdometerNumber value={portfolioCounts.completedPasses} />
                      </dd>
                    </button>
                  </div>
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => (canFriends ? onSectionChange('friends') : onSectionChange('badges'))}
                      className="w-full min-h-11 px-3 py-2.5 flex flex-col items-start gap-0.5 text-left hover:bg-[var(--surface-hover)]/65 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                    >
                      <dt className="text-xs font-normal text-[var(--text-secondary)]">
                        {canFriends ? 'Friends' : 'Badges'}
                      </dt>
                      <dd className="font-mono text-base font-semibold tabular-nums text-[var(--text-primary)]">
                        <OdometerNumber value={canFriends ? friendsCount : userBadges.length} />
                      </dd>
                    </button>
                  </div>
                </dl>
              </div>

              <PulseDivider surface="section" className="relative z-10" />
            </section>

            {/* Running Rewind, Photo Frames & Rankings Spotlight */}
            <section
              aria-label="Running Rewind, Photo Frames, and Rankings"
              className="rounded-2xl border border-red-600/30 bg-[var(--surface-card)] p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
            >
              <div className="min-w-0 space-y-0.5">
                <p className="text-xs font-semibold text-red-700 dark:text-red-400 inline-flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Highlights &amp; Prestige</span>
                </p>
                <p className="text-xs text-[var(--text-secondary)]">
                  Replay your verified running story, add race photo frames, or check your standing across the Philippines.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {onOpenRewind && (
                  <button
                    type="button"
                    onClick={onOpenRewind}
                    className="min-h-11 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Running Rewind</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setFramesOpen(true)}
                  className="min-h-11 px-3.5 rounded-xl border border-[var(--border-button)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Frame className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                  <span>Photo frames</span>
                </button>
                {onOpenRankings && (
                  <button
                    type="button"
                    onClick={onOpenRankings}
                    className="min-h-11 px-3.5 rounded-xl border border-[var(--border-button)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Trophy className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                    <span>Rankings</span>
                  </button>
                )}
              </div>
            </section>

            {/* Live Pass Highlight (when registered passes exist) */}
            {nextUpcomingPass && (
              <section
                aria-label="Featured race pass"
                className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border border-red-600/25 bg-red-600/10 font-mono text-xs font-semibold tabular-nums text-red-700 dark:text-red-300">
                      <TimingChipDot />
                      <span>Bib #{nextUpcomingPass.profile.bibNumber}</span>
                    </span>
                    <span className="font-mono text-xs font-normal text-[var(--text-secondary)]">
                      {nextUpcomingPass.profile.distance}
                      {nextUpcomingPass.race?.date ? ` · ${nextUpcomingPass.race.date}` : ''}
                    </span>
                  </div>
                  <h3 className="font-display font-semibold text-base text-[var(--text-primary)] truncate">
                    {nextUpcomingPass.race?.name || 'Registered Race Pass'}
                  </h3>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onSectionChange('passes')}
                    className="min-h-11 px-3.5 rounded-xl border border-[var(--border-button)] bg-[var(--surface-inset)] hover:border-red-600/50 hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
                  >
                    <QrCode className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                    <span>Open Pass</span>
                  </button>
                  <button
                    type="button"
                    onClick={onScanQr}
                    className="min-h-11 px-3.5 rounded-xl border border-[var(--border-default)] bg-[var(--surface-page)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
                  >
                    <span>Claim Bib</span>
                  </button>
                </div>
              </section>
            )}

            {/* Clean Architectural Directory Rows (replaces copy-paste 3-card wall) */}
            <nav
              aria-label="Athlete workspace directory"
              className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] divide-y divide-[var(--border-subtle)] overflow-hidden"
            >
              <div className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
                  <span className="w-10 h-10 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] flex items-center justify-center text-red-700 dark:text-red-400 shrink-0">
                    <ClipboardList className="w-4 h-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <h3 className="font-display font-semibold text-sm sm:text-base text-[var(--text-primary)]">
                      My Races &amp; QR Passes
                    </h3>
                    <p className="text-xs font-normal text-[var(--text-secondary)] tabular-nums">
                      {runnerProfiles.length > 0
                        ? `${runnerProfiles.length} registered ${runnerProfiles.length === 1 ? 'pass' : 'passes'} · digital bibs, live splits & E-Certificates`
                        : 'Open digital bibs, live checkpoint splits, and QR check-in passes.'}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0 pl-13 sm:pl-0">
                  <button
                    type="button"
                    onClick={onScanQr}
                    className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <QrCode className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                    <span>Claim Bib</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onSectionChange('passes')}
                    className="min-h-11 px-3 rounded-xl border border-[var(--border-button)] bg-[var(--surface-card)] hover:border-red-600/50 hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer transition-colors"
                  >
                    <span>Open</span>
                    <ChevronRight className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" aria-hidden="true" />
                  </button>
                </div>
              </div>

              {(showRunsSection || onOpenRecord) && (
                <div className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
                    <span className="w-10 h-10 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] flex items-center justify-center text-red-700 dark:text-red-400 shrink-0">
                      <MapIcon className="w-4 h-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <h3 className="font-display font-semibold text-sm sm:text-base text-[var(--text-primary)]">
                        GPS Runs &amp; Map
                      </h3>
                      <p className="text-xs font-normal text-[var(--text-secondary)] tabular-nums">
                        {!recordedRunsLoaded
                          ? 'Loading your recorded GPS activities...'
                          : recordedRuns.length > 0
                            ? `${recordedRuns.length} ${recordedRuns.length === 1 ? 'saved run' : 'saved runs'} · Latest: ${recordedRuns[0].title} (${(recordedRuns[0].distanceM / 1000).toFixed(2)} km)`
                            : 'Save Free Runs or course tracks with 200 m home privacy trim.'}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0 pl-13 sm:pl-0">
                    {onOpenRecord && (
                      <button
                        type="button"
                        onClick={onOpenRecord}
                        className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                      >
                        <MapIcon className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                        <span>Open Map</span>
                      </button>
                    )}
                    {showRunsSection && (
                      <button
                        type="button"
                        onClick={() => onSectionChange('runs')}
                        className="min-h-11 px-3 rounded-xl border border-[var(--border-button)] bg-[var(--surface-card)] hover:border-red-600/50 hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer transition-colors"
                      >
                        <span>View Runs</span>
                        <ChevronRight className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
                  <span className="w-10 h-10 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] flex items-center justify-center text-amber-700 dark:text-amber-300 shrink-0">
                    <Trophy className="w-4 h-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <h3 className="font-display font-semibold text-sm sm:text-base text-[var(--text-primary)]">
                      Trophy Case &amp; Badges
                    </h3>
                    <p className="text-xs font-normal text-[var(--text-secondary)] tabular-nums">
                      {userBadges.length} {userBadges.length === 1 ? 'badge' : 'badges'} earned · Lv {athleteProgression.level} {athleteProgression.rankTitle}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0 pl-13 sm:pl-0">
                  {recentEarnedBadges.length > 0 && (
                    <div className="hidden sm:flex items-center gap-1.5 pr-1">
                      {recentEarnedBadges.map((badgeItem) => (
                        <BadgeArtwork key={badgeItem.badgeId} badge={badgeItem} size="sm" />
                      ))}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => onSectionChange('badges')}
                    className="min-h-11 px-3 rounded-xl border border-[var(--border-button)] bg-[var(--surface-card)] hover:border-red-600/50 hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer transition-colors"
                  >
                    <span>Trophy Case</span>
                    <ChevronRight className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" aria-hidden="true" />
                  </button>
                </div>
              </div>

              {canFriends && (
                <div className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
                    <span className="w-10 h-10 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] flex items-center justify-center text-red-700 dark:text-red-400 shrink-0">
                      <Users2 className="w-4 h-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <h3 className="font-display font-semibold text-sm sm:text-base text-[var(--text-primary)]">
                        Friends &amp; Race Invites
                      </h3>
                      <p className="text-xs font-normal text-[var(--text-secondary)] tabular-nums">
                        {friendsCount} connected {friendsCount === 1 ? 'friend' : 'friends'} on RacePulsePH.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 pl-13 sm:pl-0">
                    <button
                      type="button"
                      onClick={() => onSectionChange('friends')}
                      className="min-h-11 px-3 rounded-xl border border-[var(--border-button)] bg-[var(--surface-card)] hover:border-red-600/50 hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1 shrink-0 cursor-pointer transition-colors"
                    >
                      <span>Manage Crew</span>
                      <ChevronRight className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}

              {canEngraving && (
                <div className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
                    <span className="w-10 h-10 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] flex items-center justify-center text-red-700 dark:text-red-400 shrink-0">
                      <Award className="w-4 h-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <h3 className="font-display font-semibold text-sm sm:text-base text-[var(--text-primary)]">
                        Finisher Medal Engraving
                      </h3>
                      <p className="text-xs font-normal text-[var(--text-secondary)]">
                        Auto-fill your finish time, bib number, and rank onto race medal plates.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 pl-13 sm:pl-0">
                    <button
                      type="button"
                      onClick={() => onSectionChange('engraving')}
                      className="min-h-11 px-3 rounded-xl border border-[var(--border-button)] bg-[var(--surface-card)] hover:border-red-600/50 hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1 shrink-0 cursor-pointer transition-colors"
                    >
                      <span>Engrave Medal</span>
                      <ChevronRight className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}
            </nav>
          </div>
        )}

        {effectiveSection === 'badges' && (
          <section
            aria-labelledby={`${baseId}-badges-heading`}
            className="w-full max-w-5xl mx-auto space-y-4 pb-2"
          >
            <div className="min-w-0 px-1">
              <h2
                id={`${baseId}-badges-heading`}
                className="font-display font-semibold text-lg text-[var(--text-primary)]"
              >
                Trophy Case &amp; Level
              </h2>
              <p className="text-xs font-normal text-[var(--text-secondary)]">
                Verified distance, streak, and official race milestones on your RacePulsePH profile.
              </p>
            </div>
            <Suspense fallback={<RunnerQueueSkeleton rows={4} label="Loading badges" />}>
              <RunnerBadgesPanel
                badges={badgeCatalog}
                badgesLoaded={badgesLoaded}
                badgesError={badgesError}
                userBadges={userBadges}
                userBadgesLoaded={userBadgesLoaded}
                athleteProgression={athleteProgression}
                pinnedBadgeIds={athleteProgression.pinnedBadgeIds}
                eligibleBadgeIds={eligibleBadgeIds}
                claimingBadgeId={claimingBadgeId}
                claimingAllBadges={claimingAllBadges}
                onClaimBadge={onClaimBadge}
                onClaimAllBadges={onClaimAllBadges}
                onPinBadges={onPinBadges}
                onShareBadge={onShareBadge}
              />
            </Suspense>
          </section>
        )}

        {effectiveSection === 'runs' && (
          <section
            aria-labelledby={`${baseId}-runs-heading`}
            className="w-full max-w-5xl mx-auto space-y-4 pb-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 px-1">
              <div className="min-w-0">
                <h2
                  id={`${baseId}-runs-heading`}
                  className="font-display font-semibold text-lg text-[var(--text-primary)]"
                >
                  Recorded Runs
                </h2>
                <p className="text-xs font-normal text-[var(--text-secondary)] tabular-nums">
                  {recordedRunsLoaded
                    ? `${recordedRuns.length} ${recordedRuns.length === 1 ? 'activity' : 'activities'} saved to your RacePulsePH profile.`
                    : 'Loading your recorded GPS activities...'}
                </p>
              </div>
              {onOpenRecord && (
                <button
                  type="button"
                  onClick={onOpenRecord}
                  className="min-h-11 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                >
                  <MapIcon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Open Map</span>
                </button>
              )}
            </div>

            {recordedRunsError && (
              <div
                role="alert"
                className="rounded-xl border border-red-600/35 bg-red-500/10 px-3 py-2.5 text-xs font-semibold text-red-800 dark:text-red-300 flex items-start gap-2"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{recordedRunsError}</span>
              </div>
            )}

            {!recordedRunsLoaded ? (
              <div className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] overflow-hidden">
                <RunnerQueueSkeleton rows={4} label="Loading recorded runs" />
              </div>
            ) : !recordedRunsError && recordedRuns.length === 0 ? (
              <div className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-6 text-center space-y-3">
                <MapIcon className="w-7 h-7 text-[var(--text-secondary)] mx-auto" aria-hidden="true" />
                <h3 className="font-display font-semibold text-base text-[var(--text-primary)]">
                  No saved runs yet
                </h3>
                <p className="text-xs font-normal text-[var(--text-secondary)] max-w-md mx-auto">
                  Track a Free Run or follow a published Philippine race course on the Map to save splits, elevation gain, and GPX tracks.
                </p>
                {onOpenRecord && (
                  <button
                    type="button"
                    onClick={onOpenRecord}
                    className="min-h-11 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                  >
                    <MapIcon className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>Open Map</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                {recordedRuns.map((run, runIdx) => {
                  const busyAction = busyByRunId[run.runId];
                  const isBusy = Boolean(busyAction);
                  const isFlagged = run.verificationStatus === 'flagged';
                  const modeLabel =
                    run.mode === 'course' && run.courseRef
                      ? `${run.courseRef.raceName} (${run.courseRef.distanceLabel})`
                      : 'Free Run';
                  const privacyControlId = `${baseId}-run-privacy-${run.runId}`;

                  return (
                    <article
                      key={run.runId}
                      className={`rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-3 sm:p-4 space-y-3 ${
                        runIdx >= 2 ? 'rp-deferred-card' : ''
                      }`}
                    >
                      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="font-display font-semibold text-base text-[var(--text-primary)] break-words">
                              {run.title}
                            </h3>
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-xs font-semibold whitespace-nowrap ${
                                isFlagged
                                  ? 'border-amber-600/35 bg-amber-500/10 text-amber-900 dark:text-amber-300'
                                  : 'border-emerald-600/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
                              }`}
                            >
                              {isFlagged ? (
                                <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              ) : (
                                <ShieldCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              )}
                              <span>{isFlagged ? 'Flagged / Under Review' : 'Verified'}</span>
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
                            <time dateTime={run.startedAt} className="font-mono tabular-nums">
                              {formatManilaRunTimestamp(run.startedAt)}
                            </time>
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-inset)] font-semibold text-[var(--text-primary)]">
                              {modeLabel}
                            </span>
                          </div>
                        </div>
                      </div>

                      <dl className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] px-3 py-2 flex flex-col gap-0.5">
                          <dt className="text-xs font-normal text-[var(--text-secondary)]">Distance</dt>
                          <dd className="font-mono text-sm font-semibold tabular-nums text-[var(--text-primary)]">
                            {(run.distanceM / 1000).toFixed(2)} km
                          </dd>
                        </div>
                        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] px-3 py-2 flex flex-col gap-0.5">
                          <dt className="text-xs font-normal text-[var(--text-secondary)]">Moving Time</dt>
                          <dd className="font-mono text-sm font-semibold tabular-nums text-[var(--text-primary)]">
                            {formatDuration(run.movingTimeMs)}
                          </dd>
                        </div>
                        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] px-3 py-2 flex flex-col gap-0.5">
                          <dt className="text-xs font-normal text-[var(--text-secondary)]">Avg Pace</dt>
                          <dd className="font-mono text-sm font-semibold tabular-nums text-[var(--text-primary)]">
                            {formatPace(run.avgPaceSecPerKm)}
                          </dd>
                        </div>
                        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] px-3 py-2 flex flex-col gap-0.5">
                          <dt className="text-xs font-normal text-[var(--text-secondary)]">Elev Gain</dt>
                          <dd className="font-mono text-sm font-semibold tabular-nums text-[var(--text-primary)]">
                            +{Math.round(run.elevationGainM)} m
                          </dd>
                        </div>
                        <div className="col-span-2 sm:col-span-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] px-3 py-2 flex flex-col gap-0.5">
                          <dt className="text-xs font-normal text-[var(--text-secondary)]">Calories</dt>
                          <dd className="font-mono text-sm font-semibold tabular-nums text-[var(--text-primary)]">
                            {(Number.isFinite(run.caloriesKcal) ? run.caloriesKcal : 0).toFixed(1)} kcal
                          </dd>
                        </div>
                      </dl>

                      {run.homePrivacyTrimEnabled && (
                        <p className="text-xs font-normal text-[var(--text-secondary)] inline-flex items-center gap-1.5">
                          <Lock className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                          <span>
                            200 m home privacy trim
                            {run.pointCount === 0 ? ' (GPS track omitted under 450 m)' : ''}
                          </span>
                        </p>
                      )}

                      <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0 sm:w-56">
                          <label
                            htmlFor={privacyControlId}
                            className="text-xs font-semibold text-[var(--text-secondary)] shrink-0 cursor-pointer"
                          >
                            Visibility
                          </label>
                          <div className="flex-1 min-w-0">
                            <Select
                              id={privacyControlId}
                              ariaLabel={`Visibility for ${run.title}`}
                              value={run.privacy}
                              options={privacySelectOptions}
                              onChange={(nextValue) =>
                                void handlePrivacyChange(run, nextValue as RecordedRunPrivacy)
                              }
                              disabled={isBusy || !onUpdateRunPrivacy}
                              size="md"
                              surface="inset"
                            />
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {onShareRun && (
                            <button
                              type="button"
                              onClick={() => onShareRun(run)}
                              disabled={isBusy}
                              className="min-h-11 flex-1 sm:flex-initial px-3.5 rounded-xl border border-[var(--border-button)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-60 transition-colors"
                            >
                              <Share2 className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                              <span>Share Card</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleExportGpx(run)}
                            disabled={isBusy || !onExportRunGpx}
                            className="min-h-11 flex-1 sm:flex-initial px-3.5 rounded-xl border border-[var(--border-button)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                          >
                            {busyAction === 'gpx' ? (
                              <RefreshCw className="w-3.5 h-3.5 motion-safe:animate-spin shrink-0" aria-hidden="true" />
                            ) : (
                              <Download className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                            )}
                            <span>{busyAction === 'gpx' ? 'Exporting...' : 'Export GPX'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => void handleDelete(run)}
                            disabled={isBusy || !onDeleteRun}
                            aria-label={`Delete ${run.title}`}
                            className="min-h-11 px-3.5 rounded-xl border border-red-600/30 bg-red-500/10 hover:bg-red-500/15 text-xs font-semibold text-red-800 dark:text-red-300 inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                          >
                            {busyAction === 'delete' ? (
                              <RefreshCw className="w-3.5 h-3.5 motion-safe:animate-spin shrink-0" aria-hidden="true" />
                            ) : (
                              <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            )}
                            <span>{busyAction === 'delete' ? 'Deleting...' : 'Delete'}</span>
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {effectiveSection === 'passes' && (
          <div className="flex-1 min-h-0 flex flex-col">
            <Suspense fallback={<RunnerQueueSkeleton rows={5} label="Loading race passes" />}>
              <RunnerMyRacesPanel
                runnerProfiles={runnerProfiles}
                races={races}
                racesLoaded={racesLoaded}
                onBrowseEvents={onBrowseEvents}
                onScanQr={onScanQr}
                onOpenEngraving={canEngraving ? () => onSectionChange('engraving') : undefined}
                requestedRaceId={requestedPassRaceId}
                onRequestedRaceHandled={onRequestedPassHandled}
                isDesktop={isDesktop}
                isSplitPane={isSplitPane}
                isCompact={isCompact}
                onCanvasModeChange={handleCanvasModeChange}
                searchQuery={myPassesSearch}
                onSearchQueryChange={onMyPassesSearchChange}
                statusFilter={myPassesFilter}
                onStatusFilterChange={onMyPassesFilterChange}
                onMetricsChange={onMyPassesMetricsChange}
                desktopSearchRef={desktopSearchRef}
              />
            </Suspense>
          </div>
        )}

        {effectiveSection === 'friends' && canFriends && (
          <div className="flex-1 min-h-0 flex flex-col">
            <Suspense fallback={<RunnerQueueSkeleton rows={4} label="Loading friends" />}>
              <RunnerFriendsPanel
                profile={profile}
                onOpenRace={onOpenExploreRace}
                onOpenProfile={onOpenProfile}
                onStartDm={onStartDm}
                searchQuery={friendsSearch}
                onSearchQueryChange={onFriendsSearchChange}
                isDesktop={isDesktop}
                isSplitPane={isSplitPane}
                desktopSearchRef={desktopSearchRef}
                sharedFriends={sharedFriends}
                sharedFriendsLoaded={sharedFriendsLoaded}
                sharedActivities={sharedActivities}
                sharedIncomingRequests={sharedIncomingRequests}
                sharedRaceInvites={sharedRaceInvites}
              />
            </Suspense>
          </div>
        )}

        {effectiveSection === 'engraving' && canEngraving && (
          <div className="flex-1 min-h-0 flex flex-col">{engravingNode}</div>
        )}
      </div>

      {framesOpen && (
        <DialogSurface
          titleId="runner-frames-dialog-title"
          descriptionId="runner-frames-dialog-desc"
          onRequestClose={() => setFramesOpen(false)}
          maxWidthCss="1120px"
          className="w-full rounded-2xl border border-[var(--border-default)] bg-[var(--surface-page)] p-4 sm:p-5 text-[var(--text-primary)] max-h-[90dvh] overflow-y-auto"
        >
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="runner-frames-dialog-title" className="text-base sm:text-lg font-semibold font-display text-[var(--text-primary)]">
                  Photo Frames
                </h2>
                <p id="runner-frames-dialog-desc" className="text-xs text-[var(--text-secondary)]">
                  Overlay official race frames on your run photos and download individually or as a ZIP.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setFramesOpen(false)}
                aria-label="Close photo frames"
                className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <Suspense fallback={<RunnerQueueSkeleton rows={4} label="Loading photo frames" />}>
              <FrameStudio mode="runner" uid={profile.uid} />
            </Suspense>
          </div>
        </DialogSurface>
      )}
    </div>
  );
}
