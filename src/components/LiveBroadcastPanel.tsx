import { createPortal } from 'react-dom';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import LiveRunnerMap from './routes/LiveRunnerMap';
import { doc, onSnapshot, setDoc, updateDoc } from 'firebase/firestore';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  CirclePlay,
  ExternalLink,
  FlaskConical,
  ListFilter,
  MapPinned,
  Radio,
  RefreshCw,
  Save,
  Search,
  Trophy,
  Tv,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { db } from '../firebase';
import { useAccess, useScopedRacesState } from '../lib/access';
import {
  getSharedRaceChipReadsSnapshot,
  getSharedRaceRunnersSnapshot,
  subscribeSharedRaceChipReads,
  subscribeSharedRaceRunners,
} from '../lib/raceDataStore';
import { embeddableMapUrl, safeExternalUrl, youtubeEmbedUrl } from '../lib/liveBroadcast';
import { isTestRace } from '../lib/raceModes';
import { formatClockTime, formatDateTime, formatRaceTime } from '../lib/preciseTime';
import GearPenaltyBadge from './ui/GearPenaltyBadge';
import { SAFE_IFRAME_SANDBOX } from '../lib/security';
import { isUnnamedFreeSlot, runnerDivisionLabel } from '../lib/raceEntry';
import {
  buildPublicLeaders,
  buildPublicOfficialResults,
} from '../lib/liveResultsPayload';
import { buildPublicRaceStats } from '../lib/publicLandingStats';
import { hasAnyLiveWave } from '../lib/liveRankings';
import { getRunnerCourseStatus } from '../lib/courseTracking';
import { computeResults, getCheckpointByType } from '../lib/timing';
import { useWorkspaceHeader } from '../lib/workspaceHeader';
import {
  ChipRead,
  PublicLeaderboardEntry,
  PublicLiveResults,
  Race,
  RunnerProfile,
  RunnerResult,
} from '../types';
import { useFeedback } from './ui/FeedbackProvider';
import { AnimatedMetricValue, ValueSkeleton } from './ui/MotionPrimitives';
import { Select } from './ui/Select';

export interface LiveBroadcastLaunchRequest {
  raceId: string;
  nonce: number;
}

interface LiveBroadcastPanelProps {
  uid: string;
  launchRequest?: LiveBroadcastLaunchRequest | null;
}

type MasterTab = 'leaderboard' | 'scans';
type PreviewTab = 'stream' | 'map';
type LeaderboardStatusFilter = 'all' | 'finished' | 'on-course' | 'dns' | 'missing-start' | 'review';

const DESKTOP_QUERY = '(min-width: 1024px)';
const ACTIVE_RACE_STORAGE_KEY = 'racepulse_active_race';

function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia(DESKTOP_QUERY).matches : true,
  );

  useEffect(() => {
    const media = window.matchMedia(DESKTOP_QUERY);
    const update = () => setIsDesktop(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  return isDesktop;
}

function sanitizeFallback(value: string): string {
  return !value || value === '—' ? '--' : value;
}

function formatDisplayTime(value?: string): string {
  if (!value) return '--';
  return sanitizeFallback(formatRaceTime(value));
}

function formatDisplayClock(value?: string): string {
  if (!value) return '--';
  return sanitizeFallback(formatClockTime(value));
}

function formatDisplayTimestamp(value?: string): string {
  if (!value) return '--';
  return sanitizeFallback(formatDateTime(value));
}

function runnerPublicName(profile?: RunnerProfile, bibNumber = ''): string {
  if (isUnnamedFreeSlot(profile)) return `Bib ${bibNumber}`;
  return profile?.fullName || `Bib ${bibNumber}`;
}

function timingMethodLabel(method?: 'chip' | 'gun' | 'transition' | 'virtual'): string {
  if (method === 'virtual') return 'Virtual';
  if (method === 'gun') return 'Gun';
  if (method === 'transition') return 'Transition';
  return 'Chip';
}

// Operator broadcast studio: merges event context, master visibility switch,
// real-time WYSIWYG leaderboard verification, and media/map preview into one locked console.
export default function LiveBroadcastPanel({ uid: _uid, launchRequest }: LiveBroadcastPanelProps) {
  const { can } = useAccess();
  const { races, loading: racesLoading, error: racesError } = useScopedRacesState();
  const { notify } = useFeedback();
  const headerCtx = useWorkspaceHeader();
  const isDesktop = useIsDesktop();

  const sortedRaces = useMemo(
    () => [...races].sort((a, b) => (b.date || '').localeCompare(a.date || '')),
    [races],
  );

  const [activeRaceId, setActiveRaceId] = useState<string>(() => {
    if (launchRequest?.raceId) return launchRequest.raceId;
    try {
      return localStorage.getItem(ACTIVE_RACE_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });

  const [runnerProfiles, setRunnerProfiles] = useState<RunnerProfile[]>([]);
  const [chipReads, setChipReads] = useState<ChipRead[]>([]);
  const [runnersLoaded, setRunnersLoaded] = useState(false);
  const [readsLoaded, setReadsLoaded] = useState(false);
  const [runnersError, setRunnersError] = useState<string | null>(null);
  const [readsError, setReadsError] = useState<string | null>(null);
  const [publishedSnapshot, setPublishedSnapshot] = useState<PublicLiveResults | null>(null);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);

  const [enabled, setEnabled] = useState(false);
  const [livestreamUrl, setLivestreamUrl] = useState('');
  const [routeMapUrl, setRouteMapUrl] = useState('');
  const [togglingPublic, setTogglingPublic] = useState(false);
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);

  const [masterTab, setMasterTab] = useState<MasterTab>('leaderboard');
  const [previewTab, setPreviewTab] = useState<PreviewTab>('stream');
  const [searchQuery, setSearchQuery] = useState('');
  const [distanceFilter, setDistanceFilter] = useState<string>('all');
  const [ageCategoryFilter, setAgeCategoryFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<LeaderboardStatusFilter>('all');
  const [checkpointFilter, setCheckpointFilter] = useState<string>('all');
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );

  const publishingRef = useRef(false);
  const lastSyncedRaceRef = useRef<string>('');
  const lastSyncedLinksRef = useRef<{ stream: string; map: string }>({ stream: '', map: '' });
  const streamInputRef = useRef<HTMLInputElement>(null);
  const mapInputRef = useRef<HTMLInputElement>(null);

  const setDesktopLocked = headerCtx?.setDesktopLocked;
  useEffect(() => {
    if (!setDesktopLocked) return;
    setDesktopLocked(isDesktop);
    return () => setDesktopLocked(false);
  }, [isDesktop, setDesktopLocked]);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    if (launchRequest?.raceId) {
      setActiveRaceId(launchRequest.raceId);
    }
  }, [launchRequest?.nonce, launchRequest?.raceId]);

  useEffect(() => {
    if (sortedRaces.length > 0 && !sortedRaces.some((race) => race.id === activeRaceId)) {
      const requested =
        launchRequest?.raceId && sortedRaces.some((race) => race.id === launchRequest.raceId)
          ? launchRequest.raceId
          : '';
      setActiveRaceId(requested || sortedRaces[0]?.id || '');
    }
  }, [sortedRaces, activeRaceId, launchRequest?.raceId]);

  useEffect(() => {
    if (!activeRaceId) return;
    try {
      localStorage.setItem(ACTIVE_RACE_STORAGE_KEY, activeRaceId);
    } catch {
      // Ignore storage quota errors in restricted browsing contexts.
    }
  }, [activeRaceId]);

  const activeRace = useMemo(
    () => sortedRaces.find((race) => race.id === activeRaceId),
    [sortedRaces, activeRaceId],
  );

  // Sync incoming Firestore settings without discarding unsaved local URL edits
  // when toggling public visibility on the same race.
  useEffect(() => {
    if (!activeRace) {
      lastSyncedRaceRef.current = '';
      lastSyncedLinksRef.current = { stream: '', map: '' };
      setEnabled(false);
      setLivestreamUrl('');
      setRouteMapUrl('');
      return;
    }

    const nextStream = activeRace.livestreamUrl || '';
    const nextMap = activeRace.routeMapUrl || '';
    const isNewRace = lastSyncedRaceRef.current !== activeRace.id;

    setEnabled(!!activeRace.liveBroadcastEnabled);

    if (isNewRace) {
      lastSyncedRaceRef.current = activeRace.id;
      lastSyncedLinksRef.current = { stream: nextStream, map: nextMap };
      setLivestreamUrl(nextStream);
      setRouteMapUrl(nextMap);
      setSearchQuery('');
      setDistanceFilter('all');
      setStatusFilter('all');
      setCheckpointFilter('all');
      setPreviewTab(!nextStream && nextMap ? 'map' : 'stream');
      return;
    }

    setLivestreamUrl((current) =>
      current === lastSyncedLinksRef.current.stream ? nextStream : current,
    );
    setRouteMapUrl((current) =>
      current === lastSyncedLinksRef.current.map ? nextMap : current,
    );
    lastSyncedLinksRef.current = { stream: nextStream, map: nextMap };
  }, [
    activeRace,
    activeRace?.id,
    activeRace?.liveBroadcastEnabled,
    activeRace?.livestreamUrl,
    activeRace?.routeMapUrl,
  ]);

  const canViewRoster = can('roster.view');
  const canViewTiming = can('timing.view');
  const canInspectTiming = canViewRoster && canViewTiming;

  // Subscribe to private roster + scan feeds (when permitted) and public liveResults snapshot.
  useEffect(() => {
    if (!activeRace?.id) {
      setRunnerProfiles([]);
      setChipReads([]);
      setRunnersLoaded(false);
      setReadsLoaded(false);
      setRunnersError(null);
      setReadsError(null);
      setPublishedSnapshot(null);
      setSnapshotError(null);
      return;
    }

    setPublishedSnapshot(null);
    setSnapshotError(null);

    const snapshotUnsubscribe = onSnapshot(
      doc(db, 'liveResults', activeRace.id),
      (snap) => {
        setPublishedSnapshot(snap.exists() ? (snap.data() as PublicLiveResults) : null);
        setSnapshotError(null);
      },
      (error) => {
        setSnapshotError(error.message || 'Could not load published leaderboard snapshot.');
      },
    );

    if (!canInspectTiming) {
      setRunnerProfiles([]);
      setChipReads([]);
      setRunnersLoaded(false);
      setReadsLoaded(false);
      setRunnersError(null);
      setReadsError(null);
      return () => {
        snapshotUnsubscribe();
      };
    }

    // Fresh race selection resets local collections so temporary empty arrays never
    // overwrite an already published leaderboard.
    const warmRunners = getSharedRaceRunnersSnapshot(activeRace.id);
    const warmReads = getSharedRaceChipReadsSnapshot(activeRace.id);
    setRunnerProfiles(warmRunners.loaded ? warmRunners.items : []);
    setChipReads(warmReads.loaded ? warmReads.items : []);
    setRunnersLoaded(warmRunners.loaded);
    setReadsLoaded(warmReads.loaded);
    setRunnersError(warmRunners.error);
    setReadsError(warmReads.error);

    const runnersUnsubscribe = subscribeSharedRaceRunners(activeRace.id, (snap) => {
      if (snap.loaded) {
        setRunnerProfiles(snap.items);
        setRunnersLoaded(true);
        setRunnersError(null);
      } else if (snap.error) {
        setRunnersError(snap.error || 'Could not load race roster.');
      }
    });

    const readsUnsubscribe = subscribeSharedRaceChipReads(activeRace.id, (snap) => {
      if (snap.loaded) {
        setChipReads(snap.items);
        setReadsLoaded(true);
        setReadsError(null);
      } else if (snap.error) {
        setReadsError(snap.error || 'Could not load checkpoint scans.');
      }
    });

    return () => {
      snapshotUnsubscribe();
      runnersUnsubscribe();
      readsUnsubscribe();
    };
  }, [activeRace?.id, canInspectTiming]);

  const results = useMemo(
    () =>
      activeRace && canInspectTiming
        ? computeResults(
          activeRace.checkpoints,
          chipReads,
          runnerProfiles,
          activeRace.ageCategories || [],
          activeRace,
        )
        : [],
    [activeRace, canInspectTiming, chipReads, runnerProfiles],
  );

  const checkpointNameById = useMemo(() => {
    const map = new Map<string, string>();
    (activeRace?.checkpoints || []).forEach((cp) => map.set(cp.id, cp.label));
    return map;
  }, [activeRace?.checkpoints]);

  const runnerByBib = useMemo(() => {
    const map = new Map<string, RunnerProfile>();
    runnerProfiles.forEach((runner) => map.set(runner.bibNumber, runner));
    return map;
  }, [runnerProfiles]);

  const finishCheckpointId = useMemo(() => {
    const ordered = [...(activeRace?.checkpoints || [])].sort((a, b) => a.order - b.order);
    return getCheckpointByType(ordered, 'finish')?.id ?? ordered.at(-1)?.id;
  }, [activeRace?.checkpoints]);

  const startedBibSet = useMemo(() => {
    return new Set(
      results
        .filter((result) => {
          const courseStatus = getRunnerCourseStatus(result, finishCheckpointId);
          return courseStatus === 'on-course' || courseStatus === 'finished';
        })
        .map((result) => result.bibNumber),
    );
  }, [results, finishCheckpointId]);

  const startedCount = startedBibSet.size;
  const finishedResults = useMemo(
    () => results.filter((result) => getRunnerCourseStatus(result, finishCheckpointId) === 'finished'),
    [results, finishCheckpointId],
  );
  const finishedCount = finishedResults.length;

  const missingStartBibs = useMemo(
    () =>
      new Set(
        finishedResults
          .filter((result) => Boolean(result.missingStartScan))
          .map((result) => result.bibNumber),
      ),
    [finishedResults],
  );

  const dnsCount = useMemo(
    () =>
      results.reduce(
        (count, result) =>
          count +
          (!result.finishTime &&
          !result.disqualified &&
          !startedBibSet.has(result.bibNumber) &&
          !result.corralVerified &&
          result.splits.length === 0
            ? 1
            : 0),
        0,
      ),
    [results, startedBibSet],
  );

  const reviewRequiredCount = useMemo(
    () => finishedResults.filter((result) => result.finishReviewRequired).length,
    [finishedResults],
  );

  const registeredCount = canInspectTiming
    ? runnerProfiles.length
    : publishedSnapshot?.totalRegistered ?? 0;
  const displayStartedCount = canInspectTiming
    ? startedCount
    : publishedSnapshot?.totalStarted ?? 0;
  const displayFinishedCount = canInspectTiming
    ? finishedCount
    : publishedSnapshot?.totalFinished ?? 0;

  const hasStartFinishDelta =
    canInspectTiming &&
    (finishedCount > startedCount || missingStartBibs.size > 0);
  const startDeltaBadgeCount = Math.max(
    finishedCount - startedCount,
    missingStartBibs.size,
  );

  const hasWaveStarted = !!activeRace && hasAnyLiveWave(activeRace);
  const canPublishBoard = !!activeRace && (!!activeRace.completedAt || hasWaveStarted);

  const publishResults = useCallback(
    async (quiet = false) => {
      if (!activeRace || activeRace.completedAt || !can('results.publish') || publishingRef.current) {
        return;
      }
      if (!runnersLoaded || !readsLoaded) {
        if (!quiet) {
          notify({
            tone: 'info',
            title: 'Timing data still syncing',
            message: 'Wait for the roster and checkpoint reads to finish loading, then publish again.',
          });
        }
        return;
      }
      publishingRef.current = true;
      setPublishing(true);
      try {
        const leaders: PublicLeaderboardEntry[] = buildPublicLeaders(results, activeRace.checkpoints);
        const officialResults: PublicLeaderboardEntry[] = buildPublicOfficialResults(results, activeRace.checkpoints);

        const summary: PublicLiveResults = {
          raceId: activeRace.id,
          raceName: activeRace.name,
          updatedAt: new Date().toISOString(),
          status: activeRace.completedAt ? 'completed' : hasWaveStarted ? 'live' : 'upcoming',
          totalRegistered: runnerProfiles.length,
          totalStarted: startedCount,
          totalFinished: finishedCount,
          leaders: canPublishBoard ? leaders : [],
          officialResults: canPublishBoard ? officialResults : [],
          publicStats: buildPublicRaceStats({
            race: activeRace,
            raceRunners: runnerProfiles,
            chipReads,
            completed: Boolean(activeRace.completedAt),
            canPublishTiming: canPublishBoard,
          }),
        };
        await setDoc(doc(db, 'liveResults', activeRace.id), summary);
        if (!quiet) {
          notify({
            tone: 'success',
            title: 'Leaderboard published',
            message: `${officialResults.length} official finisher${officialResults.length === 1 ? '' : 's'} pushed to the public hub.`,
          });
        }
      } catch (error: unknown) {
        const errorMessage =
          error instanceof Error ? error.message : 'Could not publish the live leaderboard.';
        if (!quiet) {
          notify({
            tone: 'error',
            title: 'Publish failed',
            message: errorMessage,
          });
        }
      } finally {
        publishingRef.current = false;
        setPublishing(false);
      }
    },
    [
      activeRace,
      can,
      canPublishBoard,
      finishedCount,
      hasWaveStarted,
      notify,
      readsLoaded,
      results,
      runnerProfiles.length,
      runnersLoaded,
      startedCount,
    ],
  );

  // Debounced auto-publish while live broadcast is active (skips completed races so
  // official archived boards are never overwritten by a stale open tab).
  useEffect(() => {
    if (!activeRace?.liveBroadcastEnabled || activeRace.completedAt || !runnersLoaded || !readsLoaded) {
      return;
    }
    const timeout = window.setTimeout(() => {
      void publishResults(true);
    }, 700);
    return () => window.clearTimeout(timeout);
  }, [
    activeRace?.completedAt,
    activeRace?.id,
    activeRace?.liveBroadcastEnabled,
    chipReads,
    publishResults,
    readsLoaded,
    runnerProfiles,
    runnersLoaded,
  ]);

  const cleanStreamUrl = livestreamUrl.trim();
  const cleanMapUrl = routeMapUrl.trim();
  const streamUrlError =
    cleanStreamUrl && !safeExternalUrl(cleanStreamUrl)
      ? 'Enter a valid https:// or http:// livestream URL.'
      : '';
  const mapUrlError =
    cleanMapUrl && !safeExternalUrl(cleanMapUrl)
      ? 'Enter a valid https:// or http:// course map URL.'
      : '';

  const streamEmbed = youtubeEmbedUrl(cleanStreamUrl);
  const mapEmbed = embeddableMapUrl(cleanMapUrl);
  const externalStreamHref = safeExternalUrl(cleanStreamUrl);
  const externalMapHref = safeExternalUrl(cleanMapUrl);

  const hasUnsavedLinks =
    !!activeRace &&
    (cleanStreamUrl !== (activeRace.livestreamUrl || '') ||
      cleanMapUrl !== (activeRace.routeMapUrl || ''));

  const handleTogglePublicLive = async () => {
    if (!activeRace || !can('hub.publish') || togglingPublic) return;
    const nextEnabled = !enabled;
    setEnabled(nextEnabled);
    setTogglingPublic(true);
    try {
      await updateDoc(doc(db, 'races', activeRace.id), {
        liveBroadcastEnabled: nextEnabled,
      });
      notify({
        tone: 'success',
        title: nextEnabled ? 'Race is now publicly live' : 'Public live view paused',
        message: nextEnabled
          ? 'Spectators can now open the Live Race Hub while new scans sync automatically.'
          : 'Live Race Hub is hidden from public visitors (draft mode).',
      });
    } catch (error: unknown) {
      setEnabled(!nextEnabled);
      notify({
        tone: 'error',
        title: 'Visibility change failed',
        message: error instanceof Error ? error.message : 'Could not update broadcast status.',
      });
    } finally {
      setTogglingPublic(false);
    }
  };

  const handleSave = async () => {
    if (!activeRace) return;
    if (streamUrlError) {
      streamInputRef.current?.focus();
      notify({ tone: 'error', title: 'Invalid livestream link', message: streamUrlError });
      return;
    }
    if (mapUrlError) {
      mapInputRef.current?.focus();
      notify({ tone: 'error', title: 'Invalid course map link', message: mapUrlError });
      return;
    }
    if (!can('hub.manage') && !can('hub.publish')) return;

    setSaving(true);
    try {
      await updateDoc(doc(db, 'races', activeRace.id), {
        ...(can('hub.publish') ? { liveBroadcastEnabled: enabled } : {}),
        ...(can('hub.manage') ? { livestreamUrl: cleanStreamUrl, routeMapUrl: cleanMapUrl } : {}),
      });
      lastSyncedLinksRef.current = { stream: cleanStreamUrl, map: cleanMapUrl };
      notify({
        tone: 'success',
        title: 'Live Hub saved',
        message: enabled
          ? 'Media links saved and public broadcast is active.'
          : 'Media links saved in draft mode.',
      });
    } catch (error: unknown) {
      notify({
        tone: 'error',
        title: 'Could not save settings',
        message: error instanceof Error ? error.message : 'Could not save broadcast settings.',
      });
    } finally {
      setSaving(false);
    }
  };

  const availableAgeCategories = useMemo(() => {
    const labels = new Set<string>();
    for (const result of results) {
      if (!result.categoryLabel) continue;
      if (distanceFilter !== 'all' && result.runnerProfile?.distance !== distanceFilter) continue;
      labels.add(result.categoryLabel);
    }
    return [...labels].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }, [distanceFilter, results]);

  useEffect(() => {
    if (ageCategoryFilter !== 'all' && !availableAgeCategories.includes(ageCategoryFilter)) {
      setAgeCategoryFilter('all');
    }
  }, [ageCategoryFilter, availableAgeCategories]);

  // Filtered rows for the WYSIWYG leaderboard table.
  const filteredResults = useMemo(() => {
    const term = searchQuery.trim().toLowerCase();
    const list = results.filter((result) => {
      if (distanceFilter !== 'all' && result.runnerProfile?.distance !== distanceFilter) {
        return false;
      }
      if (ageCategoryFilter !== 'all' && result.categoryLabel !== ageCategoryFilter) {
        return false;
      }

      const courseStatus = getRunnerCourseStatus(result, finishCheckpointId);
      const isFinished = courseStatus === 'finished';
      const isOnCourse = courseStatus === 'on-course';
      const isMissingStart = Boolean(result.missingStartScan);
      const isDns = !isFinished && !result.disqualified && !startedBibSet.has(result.bibNumber) && !result.corralVerified && result.splits.length === 0;

      if (statusFilter === 'finished' && !isFinished) return false;
      if (statusFilter === 'on-course' && !isOnCourse) return false;
      if (statusFilter === 'dns' && !isDns) return false;
      if (statusFilter === 'missing-start' && !isMissingStart) return false;
      if (statusFilter === 'review' && !result.finishReviewRequired) return false;

      if (!term) return true;
      const name = runnerPublicName(result.runnerProfile, result.bibNumber).toLowerCase();
      const division = runnerDivisionLabel(result.runnerProfile).toLowerCase();
      const category = (result.categoryLabel || '').toLowerCase();
      return (
        result.bibNumber.toLowerCase().includes(term) ||
        name.includes(term) ||
        division.includes(term) ||
        category.includes(term)
      );
    });
    if (ageCategoryFilter !== 'all') {
      return [...list].sort(
        (a, b) =>
          (a.categoryRank ?? Number.MAX_SAFE_INTEGER) - (b.categoryRank ?? Number.MAX_SAFE_INTEGER)
          || a.bibNumber.localeCompare(b.bibNumber, undefined, { numeric: true }),
      );
    }
    return list;
  }, [ageCategoryFilter, distanceFilter, finishCheckpointId, results, searchQuery, statusFilter]);

  // Filtered checkpoint scan stream (newest-first).
  const filteredScans = useMemo(() => {
    const term = searchQuery.trim().toLowerCase();
    return [...chipReads]
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
      .filter((read) => {
        const profile = runnerByBib.get(read.bibNumber);
        if (distanceFilter !== 'all' && profile?.distance !== distanceFilter) return false;
        if (checkpointFilter !== 'all' && read.checkpointId !== checkpointFilter) return false;
        if (!term) return true;
        const runnerName = runnerPublicName(profile, read.bibNumber).toLowerCase();
        const cpName = (checkpointNameById.get(read.checkpointId) || '').toLowerCase();
        return (
          read.bibNumber.toLowerCase().includes(term) ||
          runnerName.includes(term) ||
          cpName.includes(term)
        );
      });
  }, [checkpointFilter, checkpointNameById, chipReads, distanceFilter, runnerByBib, searchQuery]);

  const hasActiveFilters =
    searchQuery.trim() !== '' ||
    distanceFilter !== 'all' ||
    ageCategoryFilter !== 'all' ||
    statusFilter !== 'all' ||
    checkpointFilter !== 'all';

  const clearFilters = () => {
    setSearchQuery('');
    setDistanceFilter('all');
    setAgeCategoryFilter('all');
    setStatusFilter('all');
    setCheckpointFilter('all');
  };

  const toggleStartDeltaFilter = () => {
    setMasterTab('leaderboard');
    setStatusFilter((prev) => (prev === 'missing-start' ? 'all' : 'missing-start'));
  };

  const publishDisabledReason = !activeRace
    ? 'Select a race event first'
    : activeRace.completedAt
      ? 'Completed races are locked here; republish corrections from Timing Console'
      : !enabled
        ? 'Turn Public Live on before publishing'
        : !canInspectTiming
          ? 'Requires timing.view and roster.view permissions'
          : !runnersLoaded || !readsLoaded
            ? 'Waiting for roster and timing reads to sync'
            : 'Push current official leaderboard to public spectators';

  const streamStatusLabel = streamEmbed
    ? 'YouTube'
    : externalStreamHref
      ? 'External'
      : 'Unlinked';
  const mapStatusLabel = mapEmbed
    ? 'Embedded'
    : externalMapHref
      ? 'External'
      : 'Unlinked';

  const renderRaceEventSelect = (
    id: string,
    surface: 'header' | 'inset',
    size: 'sm' | 'md',
    className?: string,
  ) => (
    <Select
      id={id}
      value={activeRaceId}
      disabled={sortedRaces.length === 0}
      onChange={setActiveRaceId}
      searchable={sortedRaces.length >= 6}
      searchPlaceholder="Filter race events..."
      surface={surface}
      size={size}
      className={className}
      options={
        sortedRaces.length === 0
          ? [{ value: '', label: racesLoading ? 'Loading events...' : 'No race events' }]
          : sortedRaces.map((race) => ({
              value: race.id,
              label: `${isTestRace(race) ? '[TEST] ' : ''}${race.name} (${race.date})`,
            }))
      }
    />
  );

  // Desktop Header Left Cluster (Portaled next to brand logo in App.tsx)
  const headerLeftMarkup = (
    <div className="flex items-center gap-3 min-w-0 flex-1">
      <span className="h-5 w-px bg-white/15 shrink-0" aria-hidden="true" />
      <div className="flex items-center gap-2 min-w-0">
        <Tv className="w-3.5 h-3.5 text-red-400 shrink-0" aria-hidden="true" />
        <span className="hidden 2xl:inline text-xs font-semibold uppercase tracking-wider text-zinc-300 shrink-0">
          Live Hub
        </span>
        <label htmlFor="hub_header_event_select" className="sr-only">
          Active race event for Live Race Hub
        </label>
        {renderRaceEventSelect(
          'hub_header_event_select',
          'header',
          'sm',
          'w-auto min-w-[160px] max-w-[220px] xl:max-w-[300px]',
        )}
      </div>

      <div
        className="hidden xl:flex items-center gap-2 px-3 h-8 rounded-lg border border-white/10 bg-white/5 text-xs font-mono text-zinc-200 shrink-0"
        title={isOnline ? 'Firestore live stream connected' : 'Offline connection mode'}
      >
        {isOnline ? (
          <Wifi className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
        ) : (
          <WifiOff className="w-3.5 h-3.5 text-red-400" aria-hidden="true" />
        )}
        <span>{isOnline ? 'SYNC' : 'OFFLINE'}</span>
      </div>
    </div>
  );

  // Desktop Header Right Cluster (Master Broadcast Switch + Publish + Save Hub)
  const headerRightMarkup = (
    <div className="flex items-center gap-2" role="toolbar" aria-label="Broadcast control actions">
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        disabled={!activeRace || !can('hub.publish') || togglingPublic}
        onClick={() => void handleTogglePublicLive()}
        title={
          can('hub.publish')
            ? enabled
              ? 'Public spectators can view Live Hub. Click to pause.'
              : 'Live Hub is hidden from visitors. Click to go publicly live.'
            : 'You need hub.publish permission to toggle public visibility'
        }
        className={`h-9 px-3 rounded-lg border text-xs font-semibold flex items-center gap-2 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 whitespace-nowrap disabled:opacity-50 ${enabled
            ? 'bg-emerald-700 hover:bg-emerald-600 border-emerald-500/40 text-white'
            : 'bg-white/10 hover:bg-white/15 border-white/15 text-zinc-200 hover:text-white'
          }`}
      >
        <Radio className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>{togglingPublic ? 'Updating...' : enabled ? 'Public Live: On' : 'Public Live: Off'}</span>
      </button>

      {can('results.publish') && (
        <button
          type="button"
          onClick={() => void publishResults(false)}
          disabled={
            !activeRace ||
            !enabled ||
            publishing ||
            !runnersLoaded ||
            !readsLoaded ||
            !!activeRace?.completedAt
          }
          title={publishDisabledReason}
          className="h-9 px-3 rounded-lg border border-white/15 bg-white/10 hover:bg-white/15 text-white text-xs font-semibold flex items-center gap-2 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 whitespace-nowrap disabled:opacity-45"
        >
          {publishing ? (
            <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
          ) : (
            <Trophy className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
          )}
          <span className="hidden 2xl:inline">Publish Leaderboard Now</span>
          <span className="2xl:hidden">Publish</span>
        </button>
      )}

      {(can('hub.manage') || can('hub.publish')) && (
        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={!activeRace || saving}
          title="Save livestream and course map links"
          className="h-9 px-3 rounded-lg bg-red-700 hover:bg-red-600 text-white border border-red-500/30 text-xs font-semibold flex items-center gap-2 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 whitespace-nowrap disabled:opacity-50"
        >
          {saving ? (
            <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
          ) : (
            <Save className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          )}
          <span>Save Live Hub</span>
          {hasUnsavedLinks && (
            <span className="inline-block w-2 h-2 rounded-full bg-white" aria-label="Unsaved link edits" />
          )}
        </button>
      )}
    </div>
  );

  return (
    <div
      id="live_hub_console"
      className="w-full flex flex-col lg:flex-1 lg:min-h-0 lg:overflow-hidden"
    >
      <h1 className="sr-only">Live Race Hub Broadcast Console</h1>

      {isDesktop && headerCtx?.leftSlotEl && createPortal(headerLeftMarkup, headerCtx.leftSlotEl)}
      {isDesktop && headerCtx?.rightSlotEl && createPortal(headerRightMarkup, headerCtx.rightSlotEl)}

      {/* Mobile / Tablet Responsive Command Header (< 1024px) */}
      {!isDesktop && (
        <section
          aria-label="Live Race Hub controls"
          className="glass-panel p-4 mb-4 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-lg font-display font-semibold text-[var(--text-primary)]">
                Live Race Hub
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                {isOnline ? 'Firestore sync active' : 'Offline connection mode'}
              </p>
            </div>
            <span
              className={`px-3 py-1 rounded-full text-xs font-semibold border ${enabled
                  ? 'bg-emerald-700 text-white border-emerald-500/40'
                  : 'bg-[var(--surface-inset)] text-[var(--text-secondary)] border-[var(--border-default)]'
                }`}
            >
              {enabled ? 'Public Live: On' : 'Draft Mode'}
            </span>
          </div>

          <div>
            <label
              htmlFor="hub_mobile_event_select"
              className="block text-xs font-semibold text-[var(--text-secondary)] mb-1"
            >
              Race event
            </label>
            {renderRaceEventSelect('hub_mobile_event_select', 'inset', 'md')}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              disabled={!activeRace || !can('hub.publish') || togglingPublic}
              onClick={() => void handleTogglePublicLive()}
              className={`min-h-11 px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-2 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:opacity-50 ${enabled
                  ? 'bg-emerald-700 hover:bg-emerald-600 border-emerald-500/40 text-white'
                  : 'bg-[var(--surface-inset)] hover:bg-[var(--surface-card)] border-[var(--border-default)] text-[var(--text-primary)]'
                }`}
            >
              <Radio className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{enabled ? 'Public Live: On' : 'Public Live: Off'}</span>
            </button>

            {can('results.publish') && (
              <button
                type="button"
                onClick={() => void publishResults(false)}
                disabled={
                  !activeRace ||
                  !enabled ||
                  publishing ||
                  !runnersLoaded ||
                  !readsLoaded ||
                  !!activeRace?.completedAt
                }
                title={publishDisabledReason}
                className="min-h-11 px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-card)] text-[var(--text-primary)] text-xs font-semibold flex items-center justify-center gap-2 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:opacity-45"
              >
                {publishing ? (
                  <RefreshCw className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
                ) : (
                  <Trophy className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" aria-hidden="true" />
                )}
                <span>Publish Board</span>
              </button>
            )}

            {(can('hub.manage') || can('hub.publish')) && (
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={!activeRace || saving}
                className="min-h-11 px-3 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-semibold flex items-center justify-center gap-2 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:opacity-50"
              >
                {saving ? (
                  <RefreshCw className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
                ) : (
                  <Save className="w-4 h-4 shrink-0" aria-hidden="true" />
                )}
                <span>Save Live Hub</span>
              </button>
            )}
          </div>
        </section>
      )}

      {racesError ? (
        <div role="alert" className="glass-panel p-6 m-2 text-center space-y-2">
          <AlertTriangle className="w-7 h-7 text-red-700 dark:text-red-400 mx-auto" aria-hidden="true" />
          <p className="text-sm font-semibold text-[var(--text-primary)]">Could not load race events</p>
          <p className="text-xs text-[var(--text-secondary)]">{racesError}</p>
        </div>
      ) : sortedRaces.length === 0 ? (
        <div className="glass-panel p-8 m-2 text-center space-y-2">
          {racesLoading ? (
            <div role="status" aria-label="Loading race events" className="max-w-md mx-auto space-y-3 py-2">
              <ValueSkeleton widthClass="w-44 mx-auto" heightClass="h-4" />
              <ValueSkeleton widthClass="w-64 mx-auto" heightClass="h-3" />
            </div>
          ) : (
            <>
              <Radio className="w-8 h-8 text-[var(--text-secondary)] mx-auto" aria-hidden="true" />
              <p className="text-sm font-semibold text-[var(--text-primary)]">Create a race first</p>
              <p className="text-xs text-[var(--text-secondary)]">
                Your events will appear here for livestream, route map, and public leaderboard setup.
              </p>
            </>
          )}
        </div>
      ) : (
        <>
          {activeRace && isTestRace(activeRace) && (
            <div
              role="status"
              className="shrink-0 mb-3 lg:mb-0 border border-amber-600/50 lg:border-x-0 lg:border-t-0 rounded-2xl lg:rounded-none bg-amber-500/12 px-4 py-2 flex flex-wrap items-center gap-2"
            >
              <span className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-2.5 py-0.5 text-xs font-semibold text-black shrink-0">
                <FlaskConical className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Test Race Environment</span>
              </span>
              <span className="text-xs font-semibold text-amber-950 dark:text-amber-200">
                This is a test race environment. It is only visible to assigned tester runners, organizers, and admins.
              </span>
            </div>
          )}

          {/* 48px Live Broadcast Telemetry Ribbon matching Engraving Command Center */}
          <section
            aria-label="Live broadcast telemetry"
            className="shrink-0 border border-[var(--border-default)] lg:border-x-0 lg:border-t-0 rounded-2xl lg:rounded-none bg-[var(--surface-card)] mb-4 lg:mb-0 lg:h-12 px-3 sm:px-4 py-3 lg:py-0 flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 lg:gap-4 lg:overflow-x-auto"
          >
            <div className="flex flex-wrap lg:flex-nowrap items-center gap-3 sm:gap-4 text-xs min-w-0">
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-[var(--text-secondary)]">Status:</span>
                <span
                  className={`px-2 py-1 rounded-full text-xs font-semibold border ${enabled
                      ? 'bg-emerald-700 text-white border-emerald-500/40'
                      : 'bg-[var(--surface-inset)] text-[var(--text-secondary)] border-[var(--border-default)]'
                    }`}
                >
                  {enabled ? 'PUBLIC LIVE' : 'DRAFT'}
                </span>
                {activeRace?.completedAt && (
                  <span className="px-2 py-1 rounded-full text-xs font-semibold border bg-blue-100 text-blue-900 border-blue-300 dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-800">
                    COMPLETED
                  </span>
                )}
              </div>

              <span className="hidden lg:inline h-4 w-px bg-[var(--border-default)] shrink-0" aria-hidden="true" />

              <div className="flex items-center gap-3 sm:gap-4 shrink-0">
                <span className="text-[var(--text-secondary)]">
                  Registered:{' '}
                  <strong className="font-mono tabular-nums font-semibold text-[var(--text-primary)]">
                    <AnimatedMetricValue
                      value={registeredCount}
                      loading={!runnersLoaded}
                      skeletonWidthClass="w-8"
                      skeletonHeightClass="h-4"
                    />
                  </strong>
                </span>
                <span className="text-[var(--text-secondary)]">
                  Started:{' '}
                  <strong className="font-mono tabular-nums font-semibold text-[var(--text-primary)]">
                    <AnimatedMetricValue
                      value={displayStartedCount}
                      loading={!runnersLoaded || !readsLoaded}
                      skeletonWidthClass="w-8"
                      skeletonHeightClass="h-4"
                    />
                  </strong>
                </span>
                <span className="text-[var(--text-secondary)]">
                  Finished:{' '}
                  <strong className="font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-400">
                    <AnimatedMetricValue
                      value={displayFinishedCount}
                      loading={!runnersLoaded || !readsLoaded}
                      skeletonWidthClass="w-8"
                      skeletonHeightClass="h-4"
                    />
                  </strong>
                </span>
              </div>

              {hasStartFinishDelta && (
                <button
                  type="button"
                  onClick={toggleStartDeltaFilter}
                  aria-pressed={statusFilter === 'missing-start'}
                  title="Finished runners lack a recorded Start checkpoint scan. Click to inspect affected bibs."
                  className={`min-h-11 lg:min-h-8 px-3 py-1 rounded-full border text-xs font-semibold flex items-center gap-1 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-yellow-500 shrink-0 ${statusFilter === 'missing-start'
                      ? 'bg-yellow-300 text-yellow-950 border-yellow-600 dark:bg-yellow-500 dark:text-zinc-950 dark:border-yellow-400'
                      : 'bg-yellow-100 text-yellow-900 border-yellow-400 hover:bg-yellow-200 dark:bg-yellow-950/60 dark:text-yellow-300 dark:border-yellow-700 dark:hover:bg-yellow-900/60'
                    }`}
                >
                  <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
                  <span>Start Delta (+{startDeltaBadgeCount})</span>
                </button>
              )}

              <span className="hidden lg:inline h-4 w-px bg-[var(--border-default)] shrink-0" aria-hidden="true" />

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setPreviewTab('stream')}
                  className={`min-h-11 lg:min-h-8 px-3 py-1 rounded-md border text-xs font-semibold flex items-center gap-1 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 ${previewTab === 'stream'
                      ? 'border-red-500/40 bg-red-500/10 text-[var(--text-primary)]'
                      : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                >
                  <CirclePlay className="w-3 h-3 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                  <span>Stream: {streamStatusLabel}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewTab('map')}
                  className={`min-h-11 lg:min-h-8 px-3 py-1 rounded-md border text-xs font-semibold flex items-center gap-1 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 ${previewTab === 'map'
                      ? 'border-red-500/40 bg-red-500/10 text-[var(--text-primary)]'
                      : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                >
                  <MapPinned className="w-3 h-3 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                  <span>Map: {mapStatusLabel}</span>
                </button>
              </div>
            </div>

            <div className="text-xs font-mono text-[var(--text-secondary)] shrink-0 whitespace-nowrap">
              {publishedSnapshot
                ? `Published: ${formatDisplayClock(publishedSnapshot.updatedAt)}`
                : 'Board: Not published'}
            </div>
          </section>

          {/* Split Control Room Workspace with 8px perimeter/gutter margin */}
          <div className="flex-1 min-h-0 flex flex-col lg:grid lg:grid-cols-[minmax(0,64fr)_minmax(0,36fr)] gap-4 lg:gap-2 lg:p-2 lg:overflow-hidden">
            {/* LEFT MASTER PANE (64%): WYSIWYG Public Leaderboard & Checkpoint Scan Stream */}
            <section
              aria-label="Live leaderboard and scan monitor"
              className="flex-1 min-h-0 flex flex-col rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] overflow-hidden"
            >
              {/* Filter & Tab Header */}
              <div className="shrink-0 px-4 py-3 border-b border-[var(--border-default)] space-y-3 bg-[var(--surface-card)]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div
                    role="tablist"
                    aria-label="Live telemetry views"
                    className="inline-flex items-center rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-1"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={masterTab === 'leaderboard'}
                      onClick={() => setMasterTab('leaderboard')}
                      className={`min-h-11 lg:min-h-8 px-3 rounded-lg text-xs font-semibold flex items-center gap-2 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 ${masterTab === 'leaderboard'
                          ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-sm'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                    >
                      <Trophy className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                      <span>Leaderboard Preview</span>
                      <span className="font-mono tabular-nums text-xs text-[var(--text-secondary)]">
                        {filteredResults.length}
                      </span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={masterTab === 'scans'}
                      onClick={() => setMasterTab('scans')}
                      className={`min-h-11 lg:min-h-8 px-3 rounded-lg text-xs font-semibold flex items-center gap-2 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 ${masterTab === 'scans'
                          ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-sm'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                    >
                      <Radio className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" aria-hidden="true" />
                      <span>Checkpoint Scans</span>
                      <span className="font-mono tabular-nums text-xs text-[var(--text-secondary)]">
                        {filteredScans.length}
                      </span>
                    </button>
                  </div>

                  <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 flex-1 sm:max-w-md justify-end">
                    <div className="relative flex-1 min-w-[160px]">
                      <Search
                        className="w-3.5 h-3.5 text-[var(--text-secondary)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                        aria-hidden="true"
                      />
                      <label htmlFor="hub_runner_search" className="sr-only">
                        Search bib or runner name
                      </label>
                      <input
                        id="hub_runner_search"
                        type="text"
                        value={searchQuery}
                        onChange={(event) => setSearchQuery(event.target.value)}
                        placeholder="Search bib or runner..."
                        className="w-full min-h-11 lg:min-h-9 rounded-lg border border-[var(--border-default)] bg-[var(--surface-inset)] pl-8 pr-11 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
                      />
                      {searchQuery && (
                        <button
                          type="button"
                          onClick={() => setSearchQuery('')}
                          aria-label="Clear search"
                          className="absolute right-1 top-1/2 -translate-y-1/2 w-11 h-11 lg:w-8 lg:h-8 flex items-center justify-center rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
                        >
                          <X className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>

                    {masterTab === 'leaderboard' ? (
                      <div className="shrink-0">
                        <label htmlFor="hub_status_filter" className="sr-only">
                          Filter runners by timing status
                        </label>
                        <Select
                          id="hub_status_filter"
                          value={statusFilter}
                          onChange={(value) => setStatusFilter(value as LeaderboardStatusFilter)}
                          surface="inset"
                          size="sm"
                          className="w-full sm:w-auto sm:min-w-[170px]"
                          options={[
                            { value: 'all', label: 'All runners' },
                            { value: 'finished', label: `Finished (${finishedCount})` },
                            { value: 'on-course', label: 'On course (started)' },
                            { value: 'dns', label: `DNS / No scan (${dnsCount})` },
                            { value: 'missing-start', label: `No start scan (${missingStartBibs.size})` },
                            ...(reviewRequiredCount > 0
                              ? [{ value: 'review', label: `Needs finish review (${reviewRequiredCount})` }]
                              : []),
                          ]}
                        />
                      </div>
                    ) : (
                      <div className="shrink-0">
                        <label htmlFor="hub_checkpoint_filter" className="sr-only">
                          Filter scans by checkpoint
                        </label>
                        <Select
                          id="hub_checkpoint_filter"
                          value={checkpointFilter}
                          onChange={setCheckpointFilter}
                          surface="inset"
                          size="sm"
                          className="w-full sm:w-auto sm:min-w-[170px]"
                          options={[
                            { value: 'all', label: 'All checkpoints' },
                            ...(activeRace?.checkpoints || []).map((cp) => ({
                              value: cp.id,
                              label: cp.label,
                            })),
                          ]}
                        />
                      </div>
                    )}
                  </div>
                </div>

                {/* Distance Filter Chips */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Distance filter">
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--text-secondary)] mr-1">
                      <ListFilter className="w-3 h-3" aria-hidden="true" />
                      Distance:
                    </span>
                    <button
                      type="button"
                      onClick={() => setDistanceFilter('all')}
                      className={`min-h-11 lg:min-h-8 px-3 rounded-lg border text-xs font-semibold transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 ${distanceFilter === 'all'
                          ? 'bg-red-700 text-white border-red-500/40'
                          : 'bg-[var(--surface-inset)] text-[var(--text-secondary)] border-[var(--border-default)] hover:text-[var(--text-primary)]'
                        }`}
                    >
                      All
                    </button>
                    {(activeRace?.distances || []).map((distance) => (
                      <button
                        key={distance.label}
                        type="button"
                        onClick={() => setDistanceFilter(distance.label)}
                        className={`min-h-11 lg:min-h-8 px-3 rounded-lg border text-xs font-semibold transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 ${distanceFilter === distance.label
                            ? 'bg-red-700 text-white border-red-500/40'
                            : 'bg-[var(--surface-inset)] text-[var(--text-secondary)] border-[var(--border-default)] hover:text-[var(--text-primary)]'
                          }`}
                      >
                        {distance.label}
                      </button>
                    ))}
                  </div>

                  {hasActiveFilters && (
                    <button
                      type="button"
                      onClick={clearFilters}
                      className="min-h-11 lg:min-h-8 inline-flex items-center text-xs font-semibold text-red-700 dark:text-red-400 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 rounded px-2"
                    >
                      Clear filters
                    </button>
                  )}
                </div>

                {masterTab === 'leaderboard' && availableAgeCategories.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Age category filter">
                    <span className="text-xs font-semibold text-[var(--text-secondary)] mr-1">Age Category:</span>
                    <button
                      type="button"
                      aria-pressed={ageCategoryFilter === 'all'}
                      onClick={() => setAgeCategoryFilter('all')}
                      className={`min-h-9 lg:min-h-8 px-3 rounded-lg border text-xs font-semibold transition-colors ${
                        ageCategoryFilter === 'all'
                          ? 'bg-amber-600 text-white border-amber-500/40'
                          : 'bg-[var(--surface-inset)] text-[var(--text-secondary)] border-[var(--border-default)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      All
                    </button>
                    {availableAgeCategories.map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        aria-pressed={ageCategoryFilter === cat}
                        onClick={() => setAgeCategoryFilter(cat)}
                        className={`min-h-9 lg:min-h-8 px-3 rounded-lg border text-xs font-semibold transition-colors ${
                          ageCategoryFilter === cat
                            ? 'bg-amber-600 text-white border-amber-500/40'
                            : 'bg-[var(--surface-inset)] text-[var(--text-secondary)] border-[var(--border-default)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {cat}
                      </button>
                    ))}
                  </div>
                )}

                {/* Operational Advisories */}
                {!canInspectTiming && (
                  <p className="text-xs text-[var(--text-secondary)] bg-[var(--surface-inset)] border border-[var(--border-default)] rounded-lg px-3 py-2">
                    Detailed roster and scan inspection require both roster.view and timing.view access. Public board totals appear in the telemetry ribbon above.
                  </p>
                )}
                {canInspectTiming && !canPublishBoard && (
                  <p className="text-xs text-yellow-900 bg-yellow-100 border border-yellow-300 dark:text-yellow-300 dark:bg-yellow-950/50 dark:border-yellow-800 rounded-lg px-3 py-2">
                    No wave gun start is recorded yet. Public visitors see an empty board until a wave starts or the race completes.
                  </p>
                )}
              </div>

              {/* Scrollable Feed / Leaderboard Area */}
              <div className="flex-1 min-h-0 overflow-y-auto">
                {!canInspectTiming ? (
                  <div className="p-6 text-center space-y-2">
                    <Trophy className="w-7 h-7 text-[var(--text-secondary)] mx-auto" aria-hidden="true" />
                    <p className="text-sm font-semibold text-[var(--text-primary)]">
                      Published Snapshot View
                    </p>
                    <p className="text-xs text-[var(--text-secondary)] max-w-md mx-auto">
                      {publishedSnapshot && publishedSnapshot.officialResults.length > 0
                        ? `${publishedSnapshot.officialResults.length} official finisher${publishedSnapshot.officialResults.length === 1 ? '' : 's'} currently live on the spectator leaderboard.`
                        : 'No official leaderboard entries are published yet for this event.'}
                    </p>
                  </div>
                ) : runnersError || readsError ? (
                  <div role="alert" className="p-6 text-center space-y-2">
                    <AlertTriangle className="w-7 h-7 text-red-700 dark:text-red-400 mx-auto" aria-hidden="true" />
                    <p className="text-sm font-semibold text-[var(--text-primary)]">
                      Could not load live timing feed
                    </p>
                    <p className="text-xs text-[var(--text-secondary)]">
                      {runnersError || readsError}
                    </p>
                  </div>
                ) : !runnersLoaded || !readsLoaded ? (
                  <div role="status" aria-label="Syncing runner roster and checkpoint scans" className="p-4 space-y-3">
                    {[0, 1, 2, 3, 4].map((idx) => (
                      <div key={idx} className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] px-4 py-3">
                        <div className="flex items-center gap-3">
                          <ValueSkeleton widthClass="w-8" heightClass="h-4" />
                          <ValueSkeleton widthClass="w-40" heightClass="h-4" />
                        </div>
                        <ValueSkeleton widthClass="w-20" heightClass="h-4" />
                      </div>
                    ))}
                  </div>
                ) : masterTab === 'leaderboard' ? (
                  filteredResults.length === 0 ? (
                    <div className="p-8 text-center space-y-2">
                      <Trophy className="w-7 h-7 text-[var(--text-secondary)] mx-auto" aria-hidden="true" />
                      <p className="text-sm font-semibold text-[var(--text-primary)]">
                        {results.length === 0 ? 'No runners registered yet' : 'No matching leaderboard rows'}
                      </p>
                      <p className="text-xs text-[var(--text-secondary)]">
                        {results.length === 0
                          ? 'Registered participants and incoming splits appear here in real time.'
                          : 'Try clearing the search term or switching the distance/status filter.'}
                      </p>
                    </div>
                  ) : (
                    <>
                      {/* Desktop High-Density Table */}
                      <table className="hidden lg:table w-full table-fixed text-left border-collapse">
                        <thead className="sticky top-0 z-10 bg-[var(--surface-card)] border-b border-[var(--border-default)] text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                          <tr>
                            <th className="py-3 pl-4 pr-2 w-14">Rank</th>
                            <th className="py-3 px-2">Runner / Bib</th>
                            <th className="py-3 px-2 w-24">Division</th>
                            <th className="py-3 px-2 w-48">Official Time</th>
                            <th className="py-3 pl-2 pr-4 w-36 text-right">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border-default)] text-xs">
                          {filteredResults.map((result) => {
                            const courseStatus = getRunnerCourseStatus(result, finishCheckpointId);
                            const isDisqualified = courseStatus === 'disqualified';
                            const isFinished = courseStatus === 'finished';
                            const isOnCourse = courseStatus === 'on-course';
                            const isMissingStart = Boolean(result.missingStartScan);
                            const isDns = !isFinished && !result.disqualified && !startedBibSet.has(result.bibNumber) && !result.corralVerified && result.splits.length === 0;
                            const division = runnerDivisionLabel(result.runnerProfile);

                            return (
                              <tr
                                key={result.bibNumber}
                                className="hover:bg-[var(--surface-inset)] transition-colors duration-150"
                              >
                                <td className="py-3 pl-4 pr-2 font-mono tabular-nums font-semibold text-[var(--text-primary)]">
                                  {result.podiumIneligible ? 'NR' : result.rank ? `#${result.rank}` : '--'}
                                </td>
                                <td className="py-3 px-2 min-w-0">
                                  <div className="flex items-center gap-2 min-w-0">
                                    <span className="font-mono tabular-nums text-xs font-semibold px-2 py-1 rounded bg-[var(--surface-inset)] border border-[var(--border-default)] text-[var(--text-primary)] shrink-0">
                                      {result.bibNumber}
                                    </span>
                                    <span className="font-semibold text-[var(--text-primary)] truncate">
                                      {runnerPublicName(result.runnerProfile, result.bibNumber)}
                                    </span>
                                  </div>
                                  {(result.podiumIneligible || result.categoryLabel || result.specialAgeAwards?.length) && (
                                    <div className="text-xs text-[var(--text-secondary)] mt-1">
                                      {result.podiumIneligible ? (
                                        <span className="text-amber-700 dark:text-amber-300 font-medium">
                                          {result.podiumIneligibleReason || 'Not eligible for podium'}
                                        </span>
                                      ) : (
                                        <>
                                          {result.categoryLabel && (
                                            <span>
                                              {result.categoryLabel}
                                              {result.categoryRank ? ` (#${result.categoryRank})` : ''}
                                            </span>
                                          )}
                                          {result.specialAgeAwards?.length ? (
                                            <span className="ml-2 text-emerald-700 dark:text-emerald-400">
                                              {result.specialAgeAwards.join(', ')}
                                            </span>
                                          ) : null}
                                        </>
                                      )}
                                    </div>
                                  )}
                                </td>
                                <td className="py-3 px-2 text-[var(--text-secondary)] truncate">
                                  {division}
                                </td>
                                <td className="py-3 px-2">
                                  {isFinished ? (
                                    <div>
                                      <div className="flex flex-wrap items-center gap-1.5 whitespace-nowrap">
                                        <span className="font-mono tabular-nums font-semibold text-[var(--text-primary)]">
                                          {formatDisplayTime(result.finishTime)}
                                        </span>
                                        <GearPenaltyBadge
                                          penaltySeconds={result.penaltySeconds}
                                          penaltyLabel={result.penaltyLabel}
                                          missingGearNote={result.missingGearNote}
                                        />
                                        <span className="px-2 py-1 rounded text-xs font-semibold border border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)]">
                                          {timingMethodLabel(result.timingMethod)}
                                        </span>
                                      </div>
                                      {(result.chipTime || result.gunTime) && (
                                        <div className="text-xs font-mono tabular-nums text-[var(--text-secondary)] leading-tight mt-1">
                                          {result.chipTime ? `Chip ${formatDisplayTime(result.chipTime)}` : 'No chip start'}
                                          {result.gunTime ? ` / Gun ${formatDisplayTime(result.gunTime)}` : ''}
                                        </div>
                                      )}
                                    </div>
                                  ) : (
                                    <span className="font-mono text-[var(--text-secondary)]">--</span>
                                  )}
                                </td>
                                <td className="py-3 pl-2 pr-4 text-right">
                                  <div className="inline-flex flex-wrap items-center justify-end gap-1">
                                    {result.finishReviewRequired && (
                                      <span className="px-2 py-1 rounded-full text-xs font-semibold border bg-yellow-100 text-yellow-900 border-yellow-400 dark:bg-yellow-950/60 dark:text-yellow-300 dark:border-yellow-700">
                                        Review
                                      </span>
                                    )}
                                    {isDisqualified ? (
                                      <span className="px-2 py-1 rounded-full text-xs font-semibold border bg-rose-100 text-rose-900 border-rose-300 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800">
                                        Disqualified
                                      </span>
                                    ) : isFinished ? (
                                      <>
                                        {isMissingStart && (
                                          <span
                                            title="Finish recorded without a Start checkpoint scan"
                                            className="px-2 py-1 rounded-full text-xs font-semibold border bg-amber-100 text-amber-900 border-amber-400 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-700"
                                          >
                                            Flagged: No Start Scan
                                          </span>
                                        )}
                                        <span className="px-2 py-1 rounded-full text-xs font-semibold border bg-emerald-700 text-white border-emerald-500/40">
                                          Finished
                                        </span>
                                      </>
                                    ) : isOnCourse ? (
                                      <span className={`px-2 py-1 rounded-full text-xs font-semibold border ${result.startStatus === 'course-fallback' ? 'bg-amber-100 text-amber-900 border-amber-400 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-700' : 'bg-blue-100 text-blue-900 border-blue-300 dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-800'}`}>
                                        {result.startStatus === 'course-fallback' ? 'On Course (No Start)' : 'On Course'}
                                      </span>
                                    ) : courseStatus === 'in-corral' ? (
                                      <span className="px-2 py-1 rounded-full text-xs font-semibold border bg-sky-100 text-sky-900 border-sky-300 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800">
                                        Checked In
                                      </span>
                                    ) : isDns && canPublishBoard ? (
                                      <span
                                        title="Did Not Start: no checkpoint or corral scan recorded on race day"
                                        className="px-2 py-1 rounded-full text-xs font-semibold border bg-slate-500/15 text-slate-700 border-slate-500/35 dark:text-slate-300"
                                      >
                                        DNS
                                      </span>
                                    ) : (
                                      <span className="px-2 py-1 rounded-full text-xs font-semibold border bg-[var(--surface-inset)] text-[var(--text-secondary)] border-[var(--border-default)]">
                                        Registered
                                      </span>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>

                      {/* Mobile / Tablet Stacked Cards (< 1024px) */}
                      <div className="lg:hidden divide-y divide-[var(--border-default)]">
                        {filteredResults.map((result) => {
                          const courseStatus = getRunnerCourseStatus(result, finishCheckpointId);
                          const isDisqualified = courseStatus === 'disqualified';
                          const isFinished = courseStatus === 'finished';
                          const isOnCourse = courseStatus === 'on-course';
                          const isMissingStart = Boolean(result.missingStartScan);
                          const isDns = !isFinished && !result.disqualified && !startedBibSet.has(result.bibNumber) && !result.corralVerified && result.splits.length === 0;
                          return (
                            <div key={result.bibNumber} className="p-4 space-y-2">
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2">
                                    <span className="font-mono text-xs font-semibold text-[var(--text-secondary)]">
                                      {result.podiumIneligible ? 'NR' : result.rank ? `#${result.rank}` : '--'}
                                    </span>
                                    <span className="font-mono text-xs font-semibold px-2 py-1 rounded bg-[var(--surface-inset)] border border-[var(--border-default)] text-[var(--text-primary)]">
                                      {result.bibNumber}
                                    </span>
                                    <span className="text-sm font-semibold text-[var(--text-primary)] truncate">
                                      {runnerPublicName(result.runnerProfile, result.bibNumber)}
                                    </span>
                                  </div>
                                  <p className="text-xs text-[var(--text-secondary)] mt-1">
                                    {runnerDivisionLabel(result.runnerProfile)}
                                    {!result.podiumIneligible && result.categoryLabel ? ` · ${result.categoryLabel}` : ''}
                                  </p>
                                  {result.podiumIneligible && (
                                    <p className="text-xs font-medium text-amber-700 dark:text-amber-300 mt-0.5">
                                      {result.podiumIneligibleReason || 'Not eligible for podium'}
                                    </p>
                                  )}
                                </div>
                                <div className="text-right shrink-0 space-y-1">
                                  <p className="inline-flex flex-wrap items-center justify-end gap-1.5 font-mono tabular-nums text-sm font-semibold text-[var(--text-primary)]">
                                    <span>{isFinished ? formatDisplayTime(result.finishTime) : '--'}</span>
                                    <GearPenaltyBadge
                                      penaltySeconds={result.penaltySeconds}
                                      penaltyLabel={result.penaltyLabel}
                                      missingGearNote={result.missingGearNote}
                                    />
                                  </p>
                                  <div className="flex flex-wrap items-center justify-end gap-1">
                                    {isFinished && isMissingStart && (
                                      <span className="inline-block px-2 py-0.5 rounded-full text-xs font-semibold border bg-amber-100 text-amber-900 border-amber-400 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-700">
                                        Flagged: No Start
                                      </span>
                                    )}
                                    <span
                                      className={`inline-block px-2 py-1 rounded-full text-xs font-semibold border ${isDisqualified
                                          ? 'bg-rose-100 text-rose-900 border-rose-300 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800'
                                          : isFinished
                                            ? 'bg-emerald-700 text-white border-emerald-500/40'
                                            : isOnCourse
                                              ? 'bg-blue-100 text-blue-900 border-blue-300 dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-800'
                                                : courseStatus === 'in-corral'
                                                  ? 'bg-sky-100 text-sky-900 border-sky-300 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800'
                                                  : isDns && canPublishBoard
                                                    ? 'bg-slate-500/15 text-slate-700 border-slate-500/35 dark:text-slate-300'
                                                    : 'bg-[var(--surface-inset)] text-[var(--text-secondary)] border-[var(--border-default)]'
                                          }`}
                                      >
                                        {isDisqualified
                                          ? 'Disqualified'
                                          : isFinished
                                            ? 'Finished'
                                            : isOnCourse
                                              ? (result.startStatus === 'course-fallback' ? 'On Course (No Start)' : 'On Course')
                                              : courseStatus === 'in-corral'
                                                ? 'Checked In'
                                                : isDns && canPublishBoard
                                                  ? 'DNS'
                                                  : 'Registered'}
                                      </span>
                                    </div>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )
                ) : filteredScans.length === 0 ? (
                  <div className="p-8 text-center space-y-2">
                    <Radio className="w-7 h-7 text-[var(--text-secondary)] mx-auto" aria-hidden="true" />
                    <p className="text-sm font-semibold text-[var(--text-primary)]">
                      {chipReads.length === 0 ? 'No checkpoint scans yet' : 'No matching checkpoint scans'}
                    </p>
                    <p className="text-xs text-[var(--text-secondary)]">
                      {chipReads.length === 0
                        ? 'UHF RFID and manual checkpoint scans appear here as runners cross timing mats.'
                        : 'Try clearing the search term or checkpoint filter.'}
                    </p>
                  </div>
                ) : (
                  <>
                    <table className="hidden lg:table w-full table-fixed text-left border-collapse">
                      <thead className="sticky top-0 z-10 bg-[var(--surface-card)] border-b border-[var(--border-default)] text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                        <tr>
                          <th className="py-3 pl-4 pr-2 w-28">Clock</th>
                          <th className="py-3 px-2">Bib / Runner</th>
                          <th className="py-3 px-2 w-20">Distance</th>
                          <th className="py-3 px-2 w-32">Checkpoint</th>
                          <th className="py-3 pl-2 pr-4 w-28 text-right">Source</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-default)] text-xs">
                        {filteredScans.map((read) => {
                          const profile = runnerByBib.get(read.bibNumber);
                          return (
                            <tr
                              key={read.id}
                              className="hover:bg-[var(--surface-inset)] transition-colors duration-150"
                            >
                              <td className="py-3 pl-4 pr-2 font-mono tabular-nums text-[var(--text-secondary)] whitespace-nowrap">
                                {formatDisplayClock(read.timestamp)}
                              </td>
                              <td className="py-3 px-2 min-w-0">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="font-mono tabular-nums text-xs font-semibold px-2 py-1 rounded bg-[var(--surface-inset)] border border-[var(--border-default)] text-[var(--text-primary)] shrink-0">
                                    {read.bibNumber}
                                  </span>
                                  <span className="font-semibold text-[var(--text-primary)] truncate">
                                    {runnerPublicName(profile, read.bibNumber)}
                                  </span>
                                </div>
                              </td>
                              <td className="py-3 px-2 text-[var(--text-secondary)] truncate">
                                {profile?.distance || '--'}
                              </td>
                              <td className="py-3 px-2 font-semibold text-[var(--text-primary)] truncate">
                                {checkpointNameById.get(read.checkpointId) || read.checkpointId}
                              </td>
                              <td className="py-3 pl-2 pr-4 text-right whitespace-nowrap">
                                <span className="px-2 py-1 rounded-md border border-[var(--border-default)] bg-[var(--surface-inset)] text-xs font-mono text-[var(--text-secondary)]">
                                  {read.source === 'rfid-bridge'
                                    ? `RFID${read.antenna ? ` · ANT ${read.antenna}` : ''}`
                                    : read.source === 'gps-checkpoint'
                                      ? 'GPS/GPX'
                                      : 'Manual'}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>

                    <div className="lg:hidden divide-y divide-[var(--border-default)]">
                      {filteredScans.map((read) => {
                        const profile = runnerByBib.get(read.bibNumber);
                        return (
                          <div key={read.id} className="p-4 flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="font-mono text-xs font-semibold px-2 py-1 rounded bg-[var(--surface-inset)] border border-[var(--border-default)] text-[var(--text-primary)]">
                                  {read.bibNumber}
                                </span>
                                <span className="text-sm font-semibold text-[var(--text-primary)] truncate">
                                  {runnerPublicName(profile, read.bibNumber)}
                                </span>
                              </div>
                              <p className="text-xs text-[var(--text-secondary)] mt-1">
                                {checkpointNameById.get(read.checkpointId) || read.checkpointId}
                                {profile?.distance ? ` · ${profile.distance}` : ''}
                              </p>
                            </div>
                            <div className="text-right shrink-0">
                              <p className="font-mono tabular-nums text-xs font-semibold text-[var(--text-primary)]">
                                {formatDisplayClock(read.timestamp)}
                              </p>
                              <p className="text-xs font-mono text-[var(--text-secondary)]">
                                {read.source === 'rfid-bridge'
                                  ? 'RFID'
                                  : read.source === 'gps-checkpoint'
                                    ? 'GPS/GPX'
                                    : 'Manual'}
                              </p>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            </section>

            {/* RIGHT DETAIL DOCK (36%): Media URL Inputs + Tabbed 16:9 Live Preview */}
            <aside
              aria-label="Broadcast media and route preview studio"
              className="shrink-0 lg:shrink lg:min-h-0 flex flex-col rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] overflow-hidden"
            >
              <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 space-y-4">
                {/* Co-located URL Inputs */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-[var(--text-primary)] flex items-center gap-2">
                      <Calendar className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                      <span>Broadcast Media & Course Links</span>
                    </h2>
                    {hasUnsavedLinks && (
                      <span className="text-xs font-semibold px-2 py-1 rounded-full bg-yellow-100 text-yellow-900 border border-yellow-400 dark:bg-yellow-950/60 dark:text-yellow-300 dark:border-yellow-700">
                        Unsaved edits
                      </span>
                    )}
                  </div>

                  {/* Livestream URL Input */}
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <label
                        htmlFor="hub_livestream_url"
                        className="text-xs font-semibold text-[var(--text-secondary)] flex items-center gap-2"
                      >
                        <CirclePlay className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                        <span>Livestream link</span>
                      </label>
                      {externalStreamHref && (
                        <a
                          href={externalStreamHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="min-h-11 lg:min-h-8 text-xs font-semibold text-red-700 dark:text-red-400 hover:underline inline-flex items-center gap-1 px-1"
                        >
                          <span>Test link</span>
                          <ExternalLink className="w-3 h-3" aria-hidden="true" />
                        </a>
                      )}
                    </div>
                    <div className="relative">
                      <input
                        ref={streamInputRef}
                        id="hub_livestream_url"
                        type="url"
                        value={livestreamUrl}
                        disabled={!can('hub.manage')}
                        onChange={(event) => {
                          setLivestreamUrl(event.target.value);
                          setPreviewTab('stream');
                        }}
                        placeholder="YouTube Live or Facebook Live URL"
                        aria-invalid={!!streamUrlError}
                        className={`w-full min-h-11 lg:min-h-10 rounded-xl border bg-[var(--surface-inset)] px-3 pr-11 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:opacity-60 ${streamUrlError ? 'border-red-500' : 'border-[var(--border-default)]'
                          }`}
                      />
                      {livestreamUrl && can('hub.manage') && (
                        <button
                          type="button"
                          onClick={() => setLivestreamUrl('')}
                          aria-label="Clear livestream link"
                          className="absolute right-1 top-1/2 -translate-y-1/2 w-11 h-11 lg:w-8 lg:h-8 flex items-center justify-center rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
                        >
                          <X className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                    {streamUrlError ? (
                      <p role="alert" className="text-xs font-semibold text-red-700 dark:text-red-400 mt-1">
                        {streamUrlError}
                      </p>
                    ) : (
                      <p className="text-xs text-[var(--text-secondary)] mt-1">
                        YouTube Live embeds directly below. Other platforms show a launch button.
                      </p>
                    )}
                  </div>

                  {activeRace && (canViewTiming || activeRace.liveBroadcastEnabled) && (
                    <LiveRunnerMap
                      race={activeRace}
                      chipReads={chipReads}
                      runners={runnerProfiles}
                      enableLanRelay={canViewTiming}
                      includeRfidOnlyParticipants={canViewTiming}
                    />
                  )}
                  {/* Course Map URL Input */}
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <label
                        htmlFor="hub_route_map_url"
                        className="text-xs font-semibold text-[var(--text-secondary)] flex items-center gap-2"
                      >
                        <MapPinned className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                        <span>Course map link</span>
                      </label>
                      {externalMapHref && (
                        <a
                          href={externalMapHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="min-h-11 lg:min-h-8 text-xs font-semibold text-red-700 dark:text-red-400 hover:underline inline-flex items-center gap-1 px-1"
                        >
                          <span>Test link</span>
                          <ExternalLink className="w-3 h-3" aria-hidden="true" />
                        </a>
                      )}
                    </div>
                    <div className="relative">
                      <input
                        ref={mapInputRef}
                        id="hub_route_map_url"
                        type="url"
                        value={routeMapUrl}
                        disabled={!can('hub.manage')}
                        onChange={(event) => {
                          setRouteMapUrl(event.target.value);
                          setPreviewTab('map');
                        }}
                        placeholder="Google Maps embed or route share URL"
                        aria-invalid={!!mapUrlError}
                        className={`w-full min-h-11 lg:min-h-10 rounded-xl border bg-[var(--surface-inset)] px-3 pr-11 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:opacity-60 ${mapUrlError ? 'border-red-500' : 'border-[var(--border-default)]'
                          }`}
                      />
                      {routeMapUrl && can('hub.manage') && (
                        <button
                          type="button"
                          onClick={() => setRouteMapUrl('')}
                          aria-label="Clear course map link"
                          className="absolute right-1 top-1/2 -translate-y-1/2 w-11 h-11 lg:w-8 lg:h-8 flex items-center justify-center rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
                        >
                          <X className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                    {mapUrlError ? (
                      <p role="alert" className="text-xs font-semibold text-red-700 dark:text-red-400 mt-1">
                        {mapUrlError}
                      </p>
                    ) : (
                      <p className="text-xs text-[var(--text-secondary)] mt-1">
                        Paste a Google Maps Embed or OpenStreetMap embed link for an in-page map.
                      </p>
                    )}
                  </div>
                </div>

                {/* Tabbed 16:9 Interactive Embed Preview */}
                <div className="pt-3 border-t border-[var(--border-default)] space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                      Public Embed Preview
                    </span>
                    <div
                      role="tablist"
                      aria-label="Public embed preview mode"
                      className="inline-flex items-center rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-1"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={previewTab === 'stream'}
                        onClick={() => setPreviewTab('stream')}
                        className={`min-h-11 lg:min-h-8 px-3 rounded-lg text-xs font-semibold flex items-center gap-2 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 ${previewTab === 'stream'
                            ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-sm'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          }`}
                      >
                        <CirclePlay className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                        <span>Stream</span>
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={previewTab === 'map'}
                        onClick={() => setPreviewTab('map')}
                        className={`min-h-11 lg:min-h-8 px-3 rounded-lg text-xs font-semibold flex items-center gap-2 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 ${previewTab === 'map'
                            ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-sm'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          }`}
                      >
                        <MapPinned className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                        <span>Map</span>
                      </button>
                    </div>
                  </div>

                  {/* Fixed 16:9 container prevents layout shift while loading iframes */}
                  <div className="aspect-video w-full rounded-xl overflow-hidden border border-[var(--border-default)] bg-[var(--surface-inset)] flex items-center justify-center">
                    {previewTab === 'stream' ? (
                      streamEmbed ? (
                        <iframe
                          title="Livestream preview"
                          src={streamEmbed}
                          className="w-full h-full border-0"
                          sandbox={SAFE_IFRAME_SANDBOX}
                          referrerPolicy="strict-origin-when-cross-origin"
                          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                          allowFullScreen
                        />
                      ) : externalStreamHref ? (
                        <div className="p-4 text-center space-y-2">
                          <CirclePlay className="w-7 h-7 text-red-700 dark:text-red-400 mx-auto" aria-hidden="true" />
                          <p className="text-xs text-[var(--text-secondary)]">
                            External stream link configured. Spectators will launch it in a new tab.
                          </p>
                          <a
                            href={externalStreamHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex min-h-11 lg:min-h-9 items-center gap-2 px-3 py-2 rounded-lg bg-red-700 hover:bg-red-600 text-white text-xs font-semibold transition-colors duration-150"
                          >
                            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Open livestream</span>
                          </a>
                        </div>
                      ) : (
                        <div className="p-4 text-center space-y-2">
                          <CirclePlay className="w-7 h-7 text-[var(--text-secondary)] mx-auto" aria-hidden="true" />
                          <p className="text-xs font-semibold text-[var(--text-secondary)]">
                            No livestream link yet
                          </p>
                          <p className="text-xs text-[var(--text-secondary)]">
                            Paste a YouTube or Facebook Live URL above to preview.
                          </p>
                        </div>
                      )
                    ) : mapEmbed ? (
                      <iframe
                        title="Course map preview"
                        src={mapEmbed}
                        className="w-full h-full border-0"
                        sandbox={SAFE_IFRAME_SANDBOX}
                        referrerPolicy="strict-origin-when-cross-origin"
                        loading="lazy"
                      />
                    ) : externalMapHref ? (
                      <div className="p-4 text-center space-y-2">
                        <MapPinned className="w-7 h-7 text-red-700 dark:text-red-400 mx-auto" aria-hidden="true" />
                        <p className="text-xs text-[var(--text-secondary)]">
                          External map URL configured. Spectators will open it in a new tab.
                        </p>
                        <a
                          href={externalMapHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex min-h-11 lg:min-h-9 items-center gap-2 px-3 py-2 rounded-lg bg-red-700 hover:bg-red-600 text-white text-xs font-semibold transition-colors duration-150"
                        >
                          <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Open course map</span>
                        </a>
                      </div>
                    ) : (
                      <div className="p-4 text-center space-y-2">
                        <MapPinned className="w-7 h-7 text-[var(--text-secondary)] mx-auto" aria-hidden="true" />
                        <p className="text-xs font-semibold text-[var(--text-secondary)]">
                          No course map link yet
                        </p>
                        <p className="text-xs text-[var(--text-secondary)]">
                          Paste a Google Maps or OpenStreetMap embed URL above to preview.
                        </p>
                      </div>
                    )}
                  </div>
                </div>

                {/* Published Spectator Snapshot Readout */}
                <div className="pt-3 border-t border-[var(--border-default)]">
                  <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--text-primary)] flex items-center gap-2">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" aria-hidden="true" />
                        <span>Spectator Snapshot</span>
                      </span>
                      <span className="text-xs font-mono uppercase text-[var(--text-secondary)]">
                        {publishedSnapshot ? publishedSnapshot.status : 'Unpublished'}
                      </span>
                    </div>
                    {snapshotError ? (
                      <p className="text-xs text-red-700 dark:text-red-400">{snapshotError}</p>
                    ) : publishedSnapshot ? (
                      <div className="grid grid-cols-2 gap-2 text-xs text-[var(--text-secondary)]">
                        <div>
                          <span className="block text-[var(--text-secondary)]">Last pushed</span>
                          <span className="font-mono text-[var(--text-primary)]">
                            {formatDisplayTimestamp(publishedSnapshot.updatedAt)}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[var(--text-secondary)]">Published board</span>
                          <span className="font-mono text-[var(--text-primary)]">
                            {publishedSnapshot.officialResults.length} finishers ({publishedSnapshot.totalStarted} started)
                          </span>
                        </div>
                      </div>
                    ) : (
                      <p className="text-xs text-[var(--text-secondary)]">
                        No public leaderboard snapshot has been written for this race yet. Turn Public Live on or click Publish.
                      </p>
                    )}
                  </div>
                </div>
              </div>
            </aside>
          </div>
        </>
      )}
    </div>
  );
}
