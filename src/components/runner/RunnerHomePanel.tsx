import React, { memo, Suspense, useEffect, useId, useMemo, useRef, useState } from 'react';
import { doc, updateDoc } from 'firebase/firestore';
import {
  ArrowRight,
  Award,
  BellRing,
  Calendar,
  CheckCircle2,
  ChevronRight,
  Circle,
  ClipboardList,
  Compass,
  ExternalLink,
  Flag,
  HelpCircle,
  Map as MapIcon,
  Newspaper,
  QrCode,
  Trophy,
  UserPlus,
  Users2,
  X,
} from 'lucide-react';
import { db } from '../../firebase';
import type { AthleteProgression } from '../../lib/badges/types';
import {
  getRaceRegistrationRedirectUrl,
  isRaceRegistrationOpen,
  openExternalRegistrationUrl,
} from '../../lib/raceRegistration';
import { isMysteryRace, isTestRace } from '../../lib/raceModes';
import {
  computeRegistrationCountdown,
  summarizeRacePaymentMode,
} from '../../lib/runnerRegistrationGuide';
import {
  computeRunnerPortfolioCounts,
  computeStarterTrailProgress,
  findUpcomingRaceWeekPass,
  normalizeOnboardingStepIds,
  sortHomeDiscoverRaces,
  type ExploreRacesFilter,
  type ExploreSection,
  type HomeFriendFeedItem,
} from '../../lib/runnerShell';
import { formatDuration, formatPace } from '../../lib/runs/runLiveHelpers';
import type { RecordedRunSummary } from '../../lib/runs/types';
import type { FriendProfile, Race, RunnerProfile, UserProfile } from '../../types';
import {
  KineticRaceCard,
  OdometerNumber,
  PulseDivider,
  TimingChipDot,
  TopographicContoursSvg,
  isTrailRace,
} from '../ui/KineticTelemetry';
import { lazyWithRetry } from '../../lib/lazyWithRetry';
import { RunnerQueueSkeleton } from './RunnerMobilePrimitives';
import { formatFeeRangePH, philippineTodayStr, sortedRaceDistances } from './runnerUtils';

const inviteFriendSheetLazy = lazyWithRetry(() => import('./InviteFriendSheet'));
const InviteFriendSheet = inviteFriendSheetLazy.Component;

export interface RunnerHomePanelProps {
  profile: UserProfile;
  runnerProfiles: RunnerProfile[];
  races: Race[];
  racesLoaded: boolean;
  friendsCount: number;
  friendFeed: HomeFriendFeedItem[];
  recordedRuns?: RecordedRunSummary[];
  athleteProgression?: AthleteProgression;
  remindersCount?: number;
  alertsOpen?: boolean;
  onToggleAlerts?: () => void;
  canSocial?: boolean;
  canRegister?: boolean;
  canFriends?: boolean;
  canEngraving?: boolean;
  canInvite?: boolean;
  friendIdentity?: { username?: string; displayName: string };
  sharedFriends?: FriendProfile[];
  onRequestFriendDetails?: () => void;
  onOpenSocials?: () => void;
  onOpenPass?: (raceId: string) => void;
  onOpenExplore?: (section?: ExploreSection, filter?: ExploreRacesFilter, raceId?: string) => void;
  onRegisterRace?: (raceId: string) => void;
  onInspectRace?: (raceId: string) => void;
  onOpenMyRaces?: () => void;
  onOpenEngraving?: () => void;
  onOpenRegistrationGuide?: () => void;
  onScanQr?: () => void;
  onOpenRecord?: () => void;
  onOpenRuns?: () => void;
  onOpenFriends?: () => void;
}

type FeedTab = 'discover' | 'following';

function readStarterTrailDismissed(uid: string): boolean {
  if (!uid || typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(`racepulse_starter_trail_dismissed_${uid}`) === '1';
  } catch {
    return false;
  }
}

const RunnerHomePanel = memo(function RunnerHomePanel({
  profile,
  runnerProfiles,
  races,
  racesLoaded,
  friendsCount,
  friendFeed,
  recordedRuns = [],
  athleteProgression,
  remindersCount = 0,
  alertsOpen = false,
  onToggleAlerts,
  canSocial = false,
  canRegister = true,
  canFriends = true,
  canEngraving = true,
  canInvite = false,
  friendIdentity,
  sharedFriends,
  onRequestFriendDetails,
  onOpenSocials,
  onOpenPass,
  onOpenExplore,
  onRegisterRace,
  onInspectRace,
  onOpenMyRaces,
  onOpenEngraving,
  onOpenRegistrationGuide,
  onScanQr,
  onOpenRecord,
  onOpenRuns,
  onOpenFriends,
}: RunnerHomePanelProps) {
  const baseId = useId();
  const todayStr = philippineTodayStr();
  const [feedTab, setFeedTab] = useState<FeedTab>('discover');
  const [failedPosterSrc, setFailedPosterSrc] = useState<string | null>(null);
  const [inviteModalRace, setInviteModalRace] = useState<Race | null>(null);
  const [trailDismissed, setTrailDismissed] = useState<boolean>(() => readStarterTrailDismissed(profile.uid));
  const feedTabRefs = useRef<Record<FeedTab, HTMLButtonElement | null>>({
    discover: null,
    following: null,
  });
  const prevFeedTabRef = useRef<FeedTab>(feedTab);

  useEffect(() => {
    setTrailDismissed(readStarterTrailDismissed(profile.uid));
  }, [profile.uid]);

  useEffect(() => {
    if (feedTab === 'following') {
      onRequestFriendDetails?.();
    }
  }, [feedTab, onRequestFriendDetails]);

  useEffect(() => {
    if (prevFeedTabRef.current === feedTab) return;
    prevFeedTabRef.current = feedTab;
    feedTabRefs.current[feedTab]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [feedTab]);

  const registeredRaceIds = useMemo(
    () => new Set(runnerProfiles.map((rp) => rp.raceId)),
    [runnerProfiles],
  );

  const trailProgress = useMemo(
    () =>
      computeStarterTrailProgress(profile.onboardingSteps, {
        hasRuns: recordedRuns.length > 0,
        hasJoinedRaceOrClub: runnerProfiles.length > 0 || Boolean(profile.primaryClubId || profile.runClub),
        hasFriends: friendsCount > 0,
      }),
    [profile.onboardingSteps, recordedRuns.length, profile.primaryClubId, profile.runClub, runnerProfiles.length, friendsCount],
  );

  const raceWeekMatch = useMemo(
    () => findUpcomingRaceWeekPass(runnerProfiles, races, todayStr),
    [runnerProfiles, races, todayStr],
  );

  const portfolioCounts = useMemo(
    () => computeRunnerPortfolioCounts(runnerProfiles, races, todayStr),
    [runnerProfiles, races, todayStr],
  );

  const openEvents = useMemo(
    () =>
      races
        .filter((race) => isRaceRegistrationOpen(race, todayStr))
        .sort(
          (a, b) =>
            String(a.date || '').localeCompare(String(b.date || '')) ||
            String(a.name || '').localeCompare(String(b.name || '')),
        ),
    [races, todayStr],
  );

  const featuredEvent = openEvents[0];
  const secondaryOpenEvents = openEvents.slice(1, 5);

  const calendarScheduleRaces = useMemo(() => {
    const spotlightIds = new Set<string>();
    if (featuredEvent) spotlightIds.add(featuredEvent.id);
    for (const race of secondaryOpenEvents) spotlightIds.add(race.id);
    return sortHomeDiscoverRaces(races, todayStr).filter((race) => !spotlightIds.has(race.id));
  }, [races, todayStr, featuredEvent, secondaryOpenEvents]);

  const handleDismissTrail = async () => {
    setTrailDismissed(true);
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(`racepulse_starter_trail_dismissed_${profile.uid}`, '1');
      }
    } catch {
      // Restricted browser storage keeps dismissal in component state for this session.
    }
    try {
      const validSteps = normalizeOnboardingStepIds(profile.onboardingSteps, trailProgress.completed);
      await updateDoc(doc(db, 'users', profile.uid), { onboardingSteps: validSteps });
    } catch (error) {
      console.warn('[RunnerHomePanel] Failed to persist onboarding steps:', error);
    }
  };

  const handleFeedKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const order: readonly FeedTab[] = ['discover', 'following'];
    const currentIndex = order.indexOf(feedTab);
    let nextTab: FeedTab | null = null;
    if (event.key === 'ArrowRight') {
      nextTab = order[(currentIndex + 1) % order.length];
    } else if (event.key === 'ArrowLeft') {
      nextTab = order[(currentIndex - 1 + order.length) % order.length];
    } else if (event.key === 'Home') {
      nextTab = order[0];
    } else if (event.key === 'End') {
      nextTab = order[order.length - 1];
    }
    if (!nextTab) return;
    event.preventDefault();
    setFeedTab(nextTab);
    feedTabRefs.current[nextTab]?.focus();
  };

  const starterSteps: Array<{
    id: 'welcome' | 'first_run' | 'explore_community' | 'connect_friend';
    label: string;
    done: boolean;
    onClick?: () => void;
  }> = [
    {
      id: 'welcome',
      label: 'Welcome to RacePulsePH',
      done: trailProgress.completed.includes('welcome'),
      onClick: undefined,
    },
    ...(onOpenRecord
      ? [
          {
            id: 'first_run' as const,
            label: 'Try your first run on the Map',
            done: trailProgress.completed.includes('first_run'),
            onClick: onOpenRecord,
          },
        ]
      : []),
    ...(onOpenExplore
      ? [
          {
            id: 'explore_community' as const,
            label: 'Register for an Open Race',
            done: trailProgress.completed.includes('explore_community'),
            onClick: () => onOpenExplore('races', 'open'),
          },
        ]
      : []),
    ...(onOpenFriends
      ? [
          {
            id: 'connect_friend' as const,
            label: 'Add a Runner Friend',
            done: trailProgress.completed.includes('connect_friend'),
            onClick: onOpenFriends,
          },
        ]
      : []),
  ];

  const openRaceRegistration = (raceId: string) => {
    const targetRace = races.find((candidate) => candidate.id === raceId);
    const redirectUrl = getRaceRegistrationRedirectUrl(targetRace, todayStr);
    if (redirectUrl) {
      openExternalRegistrationUrl(redirectUrl);
      return;
    }
    if (onRegisterRace) {
      onRegisterRace(raceId);
      return;
    }
    onOpenExplore?.('races', 'open', raceId);
  };

  const openRaceDetails = (raceId: string) => {
    if (onInspectRace) {
      onInspectRace(raceId);
      return;
    }
    onOpenExplore?.('races', 'open', raceId);
  };

  const rawGreetingName = (profile.firstName || profile.nickname || profile.displayName || 'Runner').trim();
  const greetingName = rawGreetingName.split(/\s+/)[0] || 'Runner';
  const clubName = (profile.runClub || '').trim();
  const subtitleParts = [
    clubName || null,
    athleteProgression ? `Level ${athleteProgression.level} ${athleteProgression.rankTitle}` : null,
  ].filter((part): part is string => Boolean(part));

  const latestRun = recordedRuns[0];

  return (
    <div className="w-full max-w-5xl mx-auto space-y-5 pb-4">
      {/* Athlete Command Header */}
      <section
        aria-labelledby={`${baseId}-command-heading`}
        className="rp-cq-surface rp-athlete-stage"
      >
        <TopographicContoursSvg variant="hero" />

        <div className="relative z-10 p-4 sm:p-5 rp-home-command-grid">
          <div className="min-w-0 space-y-2.5">
            <div className="space-y-1">
              <h2
                id={`${baseId}-command-heading`}
                className="font-display font-semibold text-xl sm:text-2xl tracking-tight text-[var(--text-primary)] leading-tight"
              >
                Ready to run, {greetingName}
              </h2>
              <p className="text-xs font-normal text-[var(--text-secondary)]">
                {subtitleParts.length > 0
                  ? subtitleParts.join(' · ')
                  : 'Your race passes, live race times, and run log in one place.'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              {raceWeekMatch && onOpenPass ? (
                <button
                  type="button"
                  onClick={() => onOpenPass(raceWeekMatch.race.id)}
                  className="min-h-11 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                >
                  <QrCode className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Open Race Pass</span>
                </button>
              ) : onOpenExplore ? (
                <button
                  type="button"
                  onClick={() => onOpenExplore('races', 'open')}
                  className="min-h-11 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                >
                  <Flag className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Browse Open Events</span>
                </button>
              ) : null}

              {onScanQr && (
                <button
                  type="button"
                  onClick={onScanQr}
                  className="min-h-11 px-3.5 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                >
                  <QrCode className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                  <span>Scan Bib QR</span>
                </button>
              )}

              {onOpenRecord && (
                <button
                  type="button"
                  onClick={onOpenRecord}
                  className="min-h-11 px-3.5 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                >
                  <MapIcon className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                  <span>Open Map</span>
                </button>
              )}

              {runnerProfiles.length > 0 && onToggleAlerts && (
                <button
                  type="button"
                  onClick={onToggleAlerts}
                  aria-expanded={alertsOpen}
                  aria-controls="runner_alerts_drawer"
                  className={`min-h-11 px-3.5 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
                    alertsOpen
                      ? 'border-red-600 bg-red-600/10 text-red-700 dark:text-red-300'
                      : 'border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)]'
                  }`}
                >
                  <BellRing className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                  <span>Alerts</span>
                  {remindersCount > 0 && (
                    <span className="font-mono text-xs font-semibold tabular-nums text-red-700 dark:text-red-400">
                      {remindersCount}
                    </span>
                  )}
                </button>
              )}
            </div>
          </div>

          <dl className="grid grid-cols-4 divide-x divide-[var(--border-subtle)] rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)]/80">
            <div className="min-w-0">
              <button
                type="button"
                onClick={onOpenMyRaces}
                disabled={!onOpenMyRaces}
                className="w-full min-h-11 px-2 py-2.5 flex flex-col items-center justify-center gap-0.5 text-center cursor-pointer disabled:cursor-default hover:bg-[var(--surface-hover)]/65 rounded-l-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
              >
                <dt className="text-xs font-normal text-[var(--text-secondary)] truncate max-w-full">Passes</dt>
                <dd className="font-mono text-base font-semibold tabular-nums text-[var(--text-primary)]">
                  <OdometerNumber value={portfolioCounts.totalPasses} />
                </dd>
              </button>
            </div>
            <div className="min-w-0">
              <button
                type="button"
                onClick={onOpenMyRaces}
                disabled={!onOpenMyRaces}
                className="w-full min-h-11 px-2 py-2.5 flex flex-col items-center justify-center gap-0.5 text-center cursor-pointer disabled:cursor-default hover:bg-[var(--surface-hover)]/65 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
              >
                <dt className="text-xs font-normal text-[var(--text-secondary)] truncate max-w-full">Upcoming</dt>
                <dd className="font-mono text-base font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                  <OdometerNumber value={portfolioCounts.upcomingPasses} />
                </dd>
              </button>
            </div>
            <div className="min-w-0">
              <button
                type="button"
                onClick={() => onOpenExplore?.('races', 'open')}
                disabled={!onOpenExplore}
                className="w-full min-h-11 px-2 py-2.5 flex flex-col items-center justify-center gap-0.5 text-center cursor-pointer disabled:cursor-default hover:bg-[var(--surface-hover)]/65 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
              >
                <dt className="text-xs font-normal text-[var(--text-secondary)] truncate max-w-full">Open</dt>
                <dd className="font-mono text-base font-semibold tabular-nums text-red-700 dark:text-red-400">
                  <OdometerNumber value={portfolioCounts.openRaces} />
                </dd>
              </button>
            </div>
            <div className="min-w-0">
              <button
                type="button"
                onClick={onOpenRuns}
                disabled={!onOpenRuns}
                className="w-full min-h-11 px-2 py-2.5 flex flex-col items-center justify-center gap-0.5 text-center cursor-pointer disabled:cursor-default hover:bg-[var(--surface-hover)]/65 rounded-r-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
              >
                <dt className="text-xs font-normal text-[var(--text-secondary)] truncate max-w-full">Runs</dt>
                <dd className="font-mono text-base font-semibold tabular-nums text-[var(--text-primary)]">
                  <OdometerNumber value={recordedRuns.length} />
                </dd>
              </button>
            </div>
          </dl>
        </div>

        <PulseDivider surface="section" className="relative z-10" />
      </section>

      {/* Conditional Race-Week Countdown Ticket Stage */}
      {raceWeekMatch && (
        <section
          aria-labelledby={`${baseId}-raceweek-heading`}
          className="rp-raceweek-stage p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4"
        >
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-red-700 text-white text-xs font-semibold tabular-nums">
                <TimingChipDot />
                <span>
                  {raceWeekMatch.daysUntil === 0
                    ? 'Race Day'
                    : raceWeekMatch.daysUntil === 1
                      ? 'Tomorrow'
                      : `${raceWeekMatch.daysUntil} days to go`}
                </span>
              </span>
              <span className="font-mono text-xs font-semibold tabular-nums text-red-300">
                Bib #{raceWeekMatch.profile.bibNumber}
              </span>
              <span className="font-mono text-xs font-normal text-zinc-300">
                {raceWeekMatch.profile.distance}
              </span>
            </div>

            <h2
              id={`${baseId}-raceweek-heading`}
              className="font-display font-semibold text-base sm:text-lg text-white truncate"
            >
              {raceWeekMatch.race.name}
            </h2>

            <p className="text-xs font-normal text-zinc-300 tabular-nums">
              {raceWeekMatch.race.date}. Keep your race bib and QR code ready at the start line.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {onOpenPass && (
              <button
                type="button"
                onClick={() => onOpenPass(raceWeekMatch.race.id)}
                className="min-h-11 px-4 rounded-xl bg-white hover:bg-zinc-100 text-[#141416] text-xs font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
              >
                <QrCode className="w-4 h-4 text-red-700 shrink-0" aria-hidden="true" />
                <span>Open Race Pass</span>
              </button>
            )}
            {canEngraving && onOpenEngraving && (
              <button
                type="button"
                onClick={onOpenEngraving}
                className="min-h-11 px-3.5 rounded-xl border border-white/20 bg-white/10 hover:bg-white/15 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
              >
                <Award className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Engraving</span>
              </button>
            )}
          </div>
        </section>
      )}

      {/* Featured Open Event Showcase */}
      <section aria-labelledby={`${baseId}-open-events-heading`} className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-2 flex-wrap">
              <h2
                id={`${baseId}-open-events-heading`}
                className="font-display font-semibold text-lg text-[var(--text-primary)]"
              >
                Open Events
              </h2>
              {racesLoaded && (
                <span className="font-mono text-xs font-semibold tabular-nums px-2 py-0.5 rounded-md border border-emerald-600/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 inline-flex items-center gap-1.5">
                  <TimingChipDot />
                  <span>{openEvents.length} open</span>
                </span>
              )}
            </div>
            <p className="text-xs font-normal text-[var(--text-secondary)]">
              Open Philippine races you can join now.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onOpenRegistrationGuide && (
              <button
                type="button"
                onClick={onOpenRegistrationGuide}
                className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
              >
                <HelpCircle className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                <span>Guide</span>
              </button>
            )}
            {onOpenExplore && (
              <button
                type="button"
                onClick={() => onOpenExplore('races', 'open')}
                className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:border-red-600/50 hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
              >
                <span>All open events</span>
                <ChevronRight className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {!racesLoaded ? (
          <RunnerQueueSkeleton rows={3} label="Loading open events" />
        ) : !featuredEvent ? (
          <div className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-5 text-center space-y-3">
            <Flag className="w-7 h-7 text-[var(--text-secondary)] mx-auto" aria-hidden="true" />
            <div className="space-y-1">
              <h3 className="font-display font-semibold text-base text-[var(--text-primary)]">
                No open race registrations right now
              </h3>
              <p className="text-xs font-normal text-[var(--text-secondary)] max-w-md mx-auto">
                Browse All Races for upcoming events and results, or scan an event QR code.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              {onOpenExplore && (
                <button
                  type="button"
                  onClick={() => onOpenExplore('races', 'all')}
                  className="min-h-11 px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                >
                  <Trophy className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Browse All Races</span>
                </button>
              )}
              {onScanQr && (
                <button
                  type="button"
                  onClick={onScanQr}
                  className="min-h-11 px-4 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-2 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                >
                  <QrCode className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                  <span>Scan Event QR</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {(() => {
              const dists = sortedRaceDistances(featuredEvent);
              const isJoined = registeredRaceIds.has(featuredEvent.id);
              const countdown = computeRegistrationCountdown(featuredEvent.date, todayStr);
              const minPositivePrice = dists.reduce((min, d) => (d.price > 0 && (min === 0 || d.price < min) ? d.price : min), 0);
              const paymentSummary = summarizeRacePaymentMode(featuredEvent, minPositivePrice);
              const distanceSummary = dists.map((d) => d.label).join(' · ') || 'Open Category';
              const featuredIsTrail = isTrailRace(featuredEvent);

              return (
                <KineticRaceCard isTrail={featuredIsTrail}>
                  <article
                    data-testid="home-featured-open-event"
                    className="relative z-10 grid grid-cols-1 md:grid-cols-12"
                  >
                    {featuredIsTrail && <TopographicContoursSvg variant="trail" />}

                    <div className="md:col-span-5 aspect-video md:aspect-auto md:min-h-[220px] bg-[#141416] border-b md:border-b-0 md:border-r border-[var(--border-default)] overflow-hidden flex items-center justify-center relative z-10">
                      {featuredEvent.posterImage && failedPosterSrc !== featuredEvent.posterImage ? (
                        <>
                          <span
                            aria-hidden="true"
                            className="absolute inset-0 flex flex-col items-center justify-center p-4 text-center text-white/45 pointer-events-none"
                          >
                            <Flag className="w-7 h-7 text-red-400/70 mb-1.5" />
                            <span className="font-display text-xs font-semibold line-clamp-1">{featuredEvent.name}</span>
                          </span>
                          <img
                            src={featuredEvent.posterImage}
                            alt={`${featuredEvent.name} event poster`}
                            width={960}
                            height={540}
                            loading="eager"
                            decoding="async"
                            fetchPriority="high"
                            onError={() => setFailedPosterSrc(featuredEvent.posterImage ?? null)}
                            className="rp-race-poster-img relative z-10 w-full h-full object-contain block"
                          />
                        </>
                      ) : (
                        <div className="p-6 text-center text-white space-y-2">
                          <Flag className="w-8 h-8 text-red-400 mx-auto" aria-hidden="true" />
                          <p className="font-display text-sm font-semibold line-clamp-2">{featuredEvent.name}</p>
                        </div>
                      )}
                    </div>

                    <div className="md:col-span-7 p-4 sm:p-5 flex flex-col justify-between gap-4 relative z-10">
                      <div className="space-y-2.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md border text-xs font-semibold ${
                              isJoined
                                ? 'bg-red-500/10 border-red-500/30 text-red-700 dark:text-red-300'
                                : 'bg-emerald-500/10 border-emerald-600/30 text-emerald-800 dark:text-emerald-300'
                            }`}
                          >
                            {!isJoined && <TimingChipDot />}
                            <span>{isJoined ? 'Registered' : 'Registration Open'}</span>
                          </span>
                          {countdown && (
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-md border text-xs font-mono font-semibold tabular-nums ${
                                countdown.urgent
                                  ? 'bg-amber-500/10 border-amber-600/35 text-amber-900 dark:text-amber-300'
                                  : 'bg-[var(--surface-inset)] border-[var(--border-default)] text-[var(--text-secondary)]'
                              }`}
                            >
                              {countdown.label}
                            </span>
                          )}
                            {isTestRace(featuredEvent) && (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-md border border-amber-500/35 bg-amber-500/10 text-xs font-semibold text-amber-800 dark:text-amber-300">
                                Test Run
                              </span>
                            )}
                          <span className="inline-flex items-center px-2 py-0.5 rounded-md border border-[var(--border-default)] bg-[var(--surface-inset)] text-xs font-semibold text-[var(--text-secondary)]">
                            {paymentSummary.badgeLabel}
                          </span>
                        </div>

                        <h3 className="font-display font-semibold text-lg sm:text-xl text-[var(--text-primary)] leading-snug">
                          {featuredEvent.name}
                        </h3>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-secondary)] tabular-nums">
                          <span className="inline-flex items-center gap-1.5 font-mono">
                            <Calendar className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                            <span>{featuredEvent.date}</span>
                          </span>
                          <span className="font-mono font-semibold text-[var(--text-primary)]">
                            {formatFeeRangePH(dists)}
                          </span>
                          <span className="font-mono truncate">{distanceSummary}</span>
                        </div>

                        {(featuredEvent.inclusions || []).length > 0 && (
                          <p className="text-xs text-[var(--text-secondary)] truncate">
                            Includes: {featuredEvent.inclusions.slice(0, 4).join(', ')}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {canRegister && (() => {
                          const featuredRedirectUrl = getRaceRegistrationRedirectUrl(featuredEvent, todayStr);
                          return (
                            <button
                              type="button"
                              onClick={() => openRaceRegistration(featuredEvent.id)}
                              className="min-h-11 flex-1 sm:flex-none px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                            >
                              <span>{featuredRedirectUrl ? 'Register Now' : isJoined ? 'Update Registration' : 'Register Now'}</span>
                              {featuredRedirectUrl ? (
                                <ExternalLink className="w-4 h-4 shrink-0" aria-hidden="true" />
                              ) : (
                                <ArrowRight className="w-4 h-4 shrink-0" aria-hidden="true" />
                              )}
                              {featuredRedirectUrl && (
                                <span className="sr-only"> (opens external registration in a new tab)</span>
                              )}
                            </button>
                          );
                        })()}
                        <button
                          type="button"
                          onClick={() => openRaceDetails(featuredEvent.id)}
                          className="min-h-11 px-4 rounded-xl border border-[var(--border-button)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                        >
                          <span>Event Details</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setInviteModalRace(featuredEvent)}
                          className="min-h-11 px-3.5 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:border-red-600/45 hover:text-red-700 dark:hover:text-red-400 text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                        >
                          <UserPlus className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                          <span>Invite a friend</span>
                        </button>
                      </div>
                    </div>
                  </article>
                </KineticRaceCard>
              );
            })()}

            {secondaryOpenEvents.length > 0 && (
              <div
                className={
                  secondaryOpenEvents.length === 1
                    ? 'grid grid-cols-1 gap-3'
                    : 'grid grid-cols-1 md:grid-cols-2 gap-3'
                }
              >
                {secondaryOpenEvents.map((race, idx) => {
                  const dists = sortedRaceDistances(race);
                  const isJoined = registeredRaceIds.has(race.id);
                  const countdown = computeRegistrationCountdown(race.date, todayStr);
                  const minPositivePrice = dists.reduce((min, d) => (d.price > 0 && (min === 0 || d.price < min) ? d.price : min), 0);
                  const paymentSummary = summarizeRacePaymentMode(race, minPositivePrice);
                  const distanceSummary = dists.map((d) => d.label).join(' · ') || 'Open Category';
                  const trail = isTrailRace(race);

                  return (
                    <KineticRaceCard
                      key={race.id}
                      isTrail={trail}
                      className={idx >= 2 ? 'rp-deferred-card' : undefined}
                    >
                      <article className="relative z-10 p-3.5 sm:p-4 flex flex-col justify-between gap-3 h-full">
                        {trail && <TopographicContoursSvg variant="trail" />}

                        <div className="relative z-10 space-y-2 min-w-0">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-xs font-semibold ${
                                  isJoined
                                    ? 'bg-red-500/10 border-red-500/30 text-red-700 dark:text-red-300'
                                    : 'bg-emerald-500/10 border-emerald-600/30 text-emerald-800 dark:text-emerald-300'
                                }`}
                              >
                                {!isJoined && <TimingChipDot />}
                                <span>{isJoined ? 'Joined' : 'Open Now'}</span>
                              </span>
                              {isTestRace(race) && (
                                <span className="inline-flex items-center px-2 py-0.5 rounded-md border border-amber-500/35 bg-amber-500/10 text-xs font-semibold text-amber-800 dark:text-amber-300">
                                  Test Run
                                </span>
                              )}
                              {countdown && (
                                <span className="inline-flex items-center px-2 py-0.5 rounded-md border border-[var(--border-default)] bg-[var(--surface-inset)] text-xs font-mono font-semibold tabular-nums text-[var(--text-secondary)]">
                                  {countdown.label}
                                </span>
                              )}
                            </div>
                            <span className="font-mono text-xs font-normal tabular-nums text-[var(--text-secondary)] inline-flex items-center gap-1">
                              <Calendar className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              <span>{race.date}</span>
                            </span>
                          </div>

                          <h3 className="font-display font-semibold text-base text-[var(--text-primary)] leading-snug">
                            {race.name}
                          </h3>

                          <p className="text-xs font-mono text-[var(--text-secondary)] truncate tabular-nums">
                            {distanceSummary} · {formatFeeRangePH(dists)} · {paymentSummary.badgeLabel}
                          </p>
                        </div>

                        <div className="relative z-10 space-y-2 pt-1">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => openRaceDetails(race.id)}
                              className="min-h-11 flex-1 px-3 rounded-xl border border-[var(--border-button)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center whitespace-nowrap cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                            >
                              Details
                            </button>
                            {canRegister && (() => {
                              const cardRedirectUrl = getRaceRegistrationRedirectUrl(race, todayStr);
                              return (
                                <button
                                  type="button"
                                  onClick={() => openRaceRegistration(race.id)}
                                  className="min-h-11 flex-1 px-3 rounded-xl border border-red-600/35 bg-red-600/10 hover:bg-red-700 hover:text-white text-red-700 dark:text-red-300 text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                                >
                                  <span>{cardRedirectUrl ? 'Register' : isJoined ? 'Edit Entry' : 'Register'}</span>
                                  {cardRedirectUrl ? (
                                    <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                  ) : (
                                    <ArrowRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                  )}
                                  {cardRedirectUrl && (
                                    <span className="sr-only"> (opens external registration in a new tab)</span>
                                  )}
                                </button>
                              );
                            })()}
                          </div>
                          <button
                            type="button"
                            onClick={() => setInviteModalRace(race)}
                            className="min-h-11 w-full px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:border-red-600/45 hover:text-red-700 dark:hover:text-red-400 text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                          >
                            <UserPlus className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                            <span>Invite a friend</span>
                          </button>
                        </div>
                      </article>
                    </KineticRaceCard>
                  );
                })}
              </div>
            )}

            {openEvents.length > 5 && onOpenExplore && (
              <div className="flex justify-center pt-1">
                <button
                  type="button"
                  onClick={() => onOpenExplore('races', 'open')}
                  className="min-h-11 px-4 rounded-xl border border-[var(--border-button)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-2 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                >
                  <Flag className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                  <span className="tabular-nums">See all {openEvents.length} open events</span>
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Training & Community Split Deck */}
      <div className="rp-cq-surface">
        <div className="rp-home-deck-grid">
          {/* Left Column: Training Log + Setup Progress */}
          <div className="space-y-3 min-w-0">
            <section
              aria-labelledby={`${baseId}-latest-run-heading`}
              className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-4 space-y-3"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-0.5">
                  <h2
                    id={`${baseId}-latest-run-heading`}
                    className="font-display font-semibold text-base text-[var(--text-primary)] truncate"
                  >
                    {latestRun ? `Latest Run: ${latestRun.title}` : 'Your Runs'}
                  </h2>
                  <p className="text-xs font-normal text-[var(--text-secondary)]">
                    {latestRun
                      ? 'Saved run with start and finish hidden near home.'
                      : 'Go for a Free Run or pick a race route on the Map.'}
                  </p>
                </div>
                {onOpenRecord && (
                  <button
                    type="button"
                    onClick={onOpenRecord}
                    className="min-h-11 px-3 rounded-xl border border-[var(--border-button)] bg-[var(--surface-inset)] hover:border-red-600/50 hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                  >
                    <MapIcon className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                    <span>Open Map</span>
                  </button>
                )}
              </div>

              {latestRun ? (
                <>
                  <dl className="grid grid-cols-3 divide-x divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] py-2 text-center font-mono tabular-nums">
                    <div className="px-2 min-w-0">
                      <dt className="font-sans text-xs font-normal text-[var(--text-secondary)]">Distance</dt>
                      <dd className="text-sm font-semibold text-[var(--text-primary)] truncate">
                        {(latestRun.distanceM / 1000).toFixed(2)} km
                      </dd>
                    </div>
                    <div className="px-2 min-w-0">
                      <dt className="font-sans text-xs font-normal text-[var(--text-secondary)]">Moving</dt>
                      <dd className="text-sm font-semibold text-[var(--text-primary)] truncate">
                        {formatDuration(latestRun.movingTimeMs)}
                      </dd>
                    </div>
                    <div className="px-2 min-w-0">
                      <dt className="font-sans text-xs font-normal text-[var(--text-secondary)]">Avg Pace</dt>
                      <dd className="text-sm font-semibold text-red-700 dark:text-red-400 truncate">
                        {formatPace(latestRun.avgPaceSecPerKm)}
                      </dd>
                    </div>
                  </dl>

                  {onOpenRuns && (
                    <button
                      type="button"
                      onClick={onOpenRuns}
                      className="min-h-11 w-full px-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-page)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-between gap-2 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                    >
                      <span className="inline-flex items-center gap-2">
                        <ClipboardList className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                        <span>View all recorded runs</span>
                      </span>
                      <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                        {recordedRuns.length}
                      </span>
                    </button>
                  )}
                </>
              ) : (
                onOpenExplore && (
                  <button
                    type="button"
                    onClick={() => onOpenExplore('routes')}
                    className="min-h-11 w-full px-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-between gap-2 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                  >
                    <span className="inline-flex items-center gap-2">
                      <Compass className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                      <span>Explore race routes</span>
                    </span>
                    <ChevronRight className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" aria-hidden="true" />
                  </button>
                )
              )}
            </section>

            {!trailDismissed && (
              <section
                aria-labelledby={`${baseId}-starter-heading`}
                className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-4 space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2
                        id={`${baseId}-starter-heading`}
                        className="font-display font-semibold text-base text-[var(--text-primary)]"
                      >
                        Starter Trail
                      </h2>
                      <span className="font-mono text-xs font-semibold tabular-nums px-2 py-0.5 rounded-md bg-red-600/10 border border-red-600/25 text-red-700 dark:text-red-400">
                        {trailProgress.completed.length}/{trailProgress.total}
                      </span>
                    </div>
                    <p className="text-xs font-normal text-[var(--text-secondary)]">
                      Quick steps to get started.
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleDismissTrail()}
                    aria-label="Dismiss starter trail"
                    className="min-h-11 min-w-11 px-2.5 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center justify-center shrink-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                  >
                    <X className="w-4 h-4 shrink-0" aria-hidden="true" />
                  </button>
                </div>

                <div
                  role="progressbar"
                  aria-label="Starter trail progress"
                  aria-valuenow={trailProgress.percent}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  className="h-1.5 w-full rounded-full bg-[var(--surface-inset)] overflow-hidden"
                >
                  <div
                    className="h-full rounded-full bg-red-700 transition-all duration-200"
                    style={{ width: `${trailProgress.percent}%` }}
                  />
                </div>

                <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)]/50">
                  {starterSteps.map((step) => {
                    const inner = (
                      <>
                        <span className="flex items-center gap-2 min-w-0">
                          {step.done ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" aria-hidden="true" />
                          ) : (
                            <Circle className="w-4 h-4 text-[var(--text-secondary)] shrink-0" aria-hidden="true" />
                          )}
                          <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                            {step.label}
                          </span>
                        </span>
                        {step.onClick ? (
                          <ChevronRight className="w-4 h-4 text-[var(--text-secondary)] shrink-0" aria-hidden="true" />
                        ) : (
                          <span className="text-xs font-mono font-semibold text-emerald-700 dark:text-emerald-400 shrink-0">
                            Done
                          </span>
                        )}
                      </>
                    );

                    if (!step.onClick) {
                      return (
                        <div key={step.id} className="min-h-11 px-3 flex items-center justify-between gap-2">
                          {inner}
                        </div>
                      );
                    }

                    return (
                      <button
                        key={step.id}
                        type="button"
                        onClick={step.onClick}
                        className="w-full min-h-11 px-3 flex items-center justify-between gap-2 text-left hover:bg-[var(--surface-hover)]/70 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                      >
                        {inner}
                      </button>
                    );
                  })}
                </div>
              </section>
            )}
          </div>

          {/* Right Column: Deduplicated Upcoming Calendar & Crew Activity */}
          <section
            aria-label="Race calendar and crew feed"
            className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] overflow-hidden min-w-0 flex flex-col"
          >
            <div className="px-3 pt-2 border-b border-[var(--border-default)] flex items-center justify-between gap-2">
              <div
                role="tablist"
                aria-label="Home feed"
                onKeyDown={handleFeedKeyDown}
                className="rp-anchor-tablist rp-tablist-scroll items-center gap-1 min-w-0 flex-1"
              >
                {(
                  [
                    { key: 'discover', label: 'Upcoming Schedule', count: racesLoaded ? calendarScheduleRaces.length : undefined },
                    { key: 'following', label: 'Following', count: friendFeed.length > 0 ? friendFeed.length : friendsCount },
                  ] as const
                ).map((item) => {
                  const active = feedTab === item.key;
                  return (
                    <button
                      key={item.key}
                      ref={(el) => {
                        feedTabRefs.current[item.key] = el;
                      }}
                      id={`${baseId}-tab-${item.key}`}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      tabIndex={active ? 0 : -1}
                      onClick={() => setFeedTab(item.key)}
                      className={`min-h-11 px-3 text-xs font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-red-600 dark:focus-visible:ring-red-400 ${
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

              {canSocial && onOpenSocials && (
                <button
                  type="button"
                  onClick={onOpenSocials}
                  className="min-h-11 px-2.5 rounded-lg text-xs font-semibold text-red-700 dark:text-red-400 hover:bg-[var(--surface-hover)] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                >
                  <Newspaper className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Socials</span>
                </button>
              )}
            </div>

            <div
              role="tabpanel"
              aria-labelledby={`${baseId}-tab-${feedTab}`}
              className="p-3 sm:p-4"
            >
              {feedTab === 'discover' ? (
                !racesLoaded ? (
                  <RunnerQueueSkeleton rows={3} label="Loading upcoming schedule" />
                ) : calendarScheduleRaces.length === 0 ? (
                  <div className="py-6 text-center space-y-2.5">
                    <Calendar className="w-6 h-6 text-[var(--text-secondary)] mx-auto" aria-hidden="true" />
                    <p className="text-xs font-normal text-[var(--text-secondary)] max-w-sm mx-auto">
                      {openEvents.length > 0
                        ? 'All currently scheduled races are highlighted in Open Events above.'
                        : 'No upcoming scheduled races posted yet.'}
                    </p>
                    {onOpenExplore && (
                      <button
                        type="button"
                        onClick={() => onOpenExplore('races', 'all')}
                        className="min-h-11 px-4 rounded-xl border border-[var(--border-button)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                      >
                        <Trophy className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                        <span>Browse Full Calendar</span>
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--border-subtle)] -mx-3 sm:-mx-4 -my-3 sm:-my-4">
                    {calendarScheduleRaces.slice(0, 6).map((race) => {
                      const mystery = isMysteryRace(race);
                      const testRace = isTestRace(race);
                      const isOpen = isRaceRegistrationOpen(race, todayStr);
                      const isJoined = registeredRaceIds.has(race.id);
                      const dists = sortedRaceDistances(race);
                      return (
                        <div
                          key={race.id}
                          className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <p className="text-sm font-semibold text-[var(--text-primary)] truncate">
                                {race.name}
                              </p>
                              {mystery && (
                                <span className="inline-flex items-center px-2 py-0.5 rounded-md border border-violet-500/35 bg-violet-500/10 text-xs font-semibold text-violet-800 dark:text-violet-300">
                                  Mystery Race
                                </span>
                              )}
                              {testRace && (
                                <span className="inline-flex items-center px-2 py-0.5 rounded-md border border-amber-500/35 bg-amber-500/10 text-xs font-semibold text-amber-800 dark:text-amber-300">
                                  Test Run
                                </span>
                              )}
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded-md border text-xs font-semibold ${
                                  isJoined
                                    ? 'bg-red-500/10 border-red-500/30 text-red-700 dark:text-red-300'
                                    : isOpen
                                      ? 'bg-emerald-500/10 border-emerald-600/30 text-emerald-800 dark:text-emerald-300'
                                      : 'bg-[var(--surface-inset)] border-[var(--border-default)] text-[var(--text-secondary)]'
                                }`}
                              >
                                {isJoined ? 'Registered' : mystery ? 'Locked' : isOpen ? 'Open' : 'Upcoming'}
                              </span>
                            </div>
                            <p className="text-xs font-mono text-[var(--text-secondary)] tabular-nums truncate mt-0.5">
                              {mystery
                                ? `${race.date} · Mystery Race · Details reveal soon`
                                : `${race.date} · ${dists.map((d) => d.label).join(' / ') || 'Open'} · ${formatFeeRangePH(dists)}`}
                            </p>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {isOpen && canRegister && !mystery ? (() => {
                              const scheduleRedirectUrl = getRaceRegistrationRedirectUrl(race, todayStr);
                              return (
                                <button
                                  type="button"
                                  onClick={() => openRaceRegistration(race.id)}
                                  className="min-h-11 lg:min-h-9 px-3 rounded-xl border border-red-600/35 bg-red-600/10 hover:bg-red-700 hover:text-white text-red-700 dark:text-red-300 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                                >
                                  <span>{scheduleRedirectUrl ? 'Register' : isJoined ? 'Edit' : 'Register'}</span>
                                  {scheduleRedirectUrl ? (
                                    <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                  ) : (
                                    <ArrowRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                  )}
                                  {scheduleRedirectUrl && (
                                    <span className="sr-only"> (opens external registration in a new tab)</span>
                                  )}
                                </button>
                              );
                            })() : onOpenExplore ? (
                              <button
                                type="button"
                                onClick={() => onOpenExplore('races', 'all', race.id)}
                                className="min-h-11 lg:min-h-9 px-3 rounded-xl border border-[var(--border-button)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                              >
                                <Compass className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                                <span>View</span>
                              </button>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )
              ) : friendFeed.length === 0 ? (
                friendsCount === 0 ? (
                  <div className="py-6 text-center space-y-3">
                    <Users2 className="w-6 h-6 text-[var(--text-secondary)] mx-auto" aria-hidden="true" />
                    <div className="space-y-1">
                      <h3 className="font-display font-semibold text-base text-[var(--text-primary)]">
                        Follow runner friends
                      </h3>
                      <p className="text-xs font-normal text-[var(--text-secondary)] max-w-sm mx-auto">
                        Add friends by @username to follow their entries and completed Philippine races.
                      </p>
                    </div>
                    {onOpenFriends && (
                      <button
                        type="button"
                        onClick={onOpenFriends}
                        className="min-h-11 px-4 rounded-xl border border-[var(--border-button)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-2 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:focus-visible:ring-red-400"
                      >
                        <Users2 className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                        <span>Find Runner Friends</span>
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="py-6 text-center space-y-3">
                    <Users2 className="w-6 h-6 text-[var(--text-secondary)] mx-auto" aria-hidden="true" />
                    <div className="space-y-1">
                      <h3 className="font-display font-semibold text-base text-[var(--text-primary)]">
                        No friend race finishes yet
                      </h3>
                      <p className="text-xs font-normal text-[var(--text-secondary)] max-w-sm mx-auto">
                        Friend updates, run photos, and route photos show up in Socials.
                      </p>
                    </div>
                    {canSocial && onOpenSocials && (
                      <button
                        type="button"
                        onClick={onOpenSocials}
                        className="min-h-11 px-4 rounded-xl border border-[var(--border-button)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
                      >
                        <Newspaper className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                        <span>Open Socials</span>
                      </button>
                    )}
                  </div>
                )
              ) : (
                <div className="space-y-3">
                  {friendFeed.map((friend, fIdx) => {
                    const initial = (friend.displayName || friend.username || 'R').charAt(0).toUpperCase();
                    return (
                      <article
                        key={friend.uid}
                        className={`rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)]/40 p-3 space-y-2.5 ${
                          fIdx >= 3 ? 'rp-deferred-card' : ''
                        }`}
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="w-9 h-9 rounded-full overflow-hidden bg-red-700/10 text-red-700 dark:bg-red-500/15 dark:text-red-300 border border-red-600/25 flex items-center justify-center text-xs font-semibold shrink-0">
                              {friend.photoURL ? (
                                <img
                                  src={friend.photoURL}
                                  alt=""
                                  width={36}
                                  height={36}
                                  loading="lazy"
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                initial
                              )}
                            </span>
                            <div className="min-w-0">
                              <h3 className="font-display font-semibold text-sm text-[var(--text-primary)] truncate">
                                {friend.displayName}
                              </h3>
                              {friend.username && (
                                <p className="font-mono text-xs font-normal text-[var(--text-secondary)] truncate">
                                  @{friend.username}
                                </p>
                              )}
                            </div>
                          </div>
                          <span className="font-mono text-xs font-semibold tabular-nums text-[var(--text-secondary)] shrink-0">
                            {friend.recentRaces.length} {friend.recentRaces.length === 1 ? 'event' : 'events'}
                          </span>
                        </div>

                        <div className="divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)]">
                          {friend.recentRaces.slice(0, 3).map((raceItem) => (
                            <div
                              key={`${friend.uid}_${raceItem.raceId}_${raceItem.distance}`}
                              className="px-3 py-2 flex items-center justify-between gap-3"
                            >
                              <div className="min-w-0">
                                <p className="text-xs font-semibold text-[var(--text-primary)] truncate">
                                  {raceItem.raceName}
                                </p>
                                <p className="text-xs font-mono font-normal text-[var(--text-secondary)] tabular-nums truncate">
                                  {raceItem.distance} · {raceItem.date}
                                </p>
                              </div>

                              {onOpenExplore && (
                                <button
                                  type="button"
                                  onClick={() => onOpenExplore('races', 'all', raceItem.raceId)}
                                  className="min-h-11 lg:min-h-8 px-2.5 rounded-lg border border-[var(--border-button)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                                >
                                  View
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
      {inviteModalRace && (
        <Suspense fallback={null}>
          <InviteFriendSheet
            open
            race={inviteModalRace}
            uid={profile.uid}
            senderName={friendIdentity?.displayName || profile.nickname || profile.displayName || 'A runner friend'}
            hasUsername={Boolean(friendIdentity?.username ?? profile.username)}
            canInvite={canInvite}
            sharedFriends={sharedFriends}
            onClose={() => setInviteModalRace(null)}
          />
        </Suspense>
      )}
    </div>
  );
});

export default RunnerHomePanel;
