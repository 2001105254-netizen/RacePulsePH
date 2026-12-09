import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { PluginListenerHandle } from '@capacitor/core';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Compass,
  Download,
  Flag,
  Info,
  LocateFixed,
  Lock,
  Navigation,
  Play,
  Radio,
  RefreshCw,
  Scale,
  SlidersHorizontal,
  Square,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { isClientNavigationClick } from '../../lib/appRouting';
import { useAndroidBackHandler } from '../../lib/capacitorAndroid';
import type { MapThemeMode } from '../../lib/routes/mapProviders';
import {
  findMatchingOfflinePack,
  predownloadOfflineMapArea,
  type OfflineDownloadProgress,
  type OfflineMapAreaSpec,
  type OfflineMapPackSummary,
} from '../../lib/routes/offlineMapCache';
import { createEmptyRouteGeometry, processCanonicalGeometry } from '../../lib/routes/geometry';
import { loadPublishedCourse, subscribePublishedCatalog } from '../../lib/routes/routeStore';
import { buildRaceCoursePath } from '../../lib/routes/routing';
import type {
  PublishedRaceRoute,
  RaceRouteCatalogEntry,
  RouteSelectionState,
} from '../../lib/routes/types';
import {
  createHeadingFusionState,
  updateFusedHeading,
  type HeadingFusionState,
} from '../../lib/routes/compassFusion';
import {
  createCalibrationState,
  ingestCalibrationSample,
  resetCalibrationState,
  type RouteCalibrationState,
} from '../../lib/routes/routeCalibration';
import { useDeviceCompass } from '../../lib/routes/useDeviceCompass';
import {
  computeRunnerLocationRelativeToRoute,
  useRunnerGeolocation,
} from '../../lib/routes/useRunnerGeolocation';
import {
  classifyRecordGnssStatus,
  filterPublishedExploreRoutes,
  sortRunnerMapCourses,
} from '../../lib/runnerShell';
import { resolveCalorieWeightKg } from '../../lib/runs/calorieEngine';
import {
  CommunityRunApiError,
  completeRecordedRunWithOutcome,
  createCommunityRequestId,
  createRecordedRunId,
  prepareCompleteRecordedRunInput,
  submitGpsCheckpointPass,
  type CompleteRecordedRunInput,
  type CompleteRecordedRunResponse,
} from '../../lib/runs/communityRunsClient';
import {
  createCheckpointTriggerState,
  enqueuePendingCheckpointPass,
  evaluateCheckpointCrossings,
  flushPendingCheckpointQueue,
  loadPendingCheckpointQueue,
  type CheckpointTriggerState,
  type PendingCheckpointPassPayload,
} from '../../lib/runs/checkpointTrigger';
import {
  decimateCourseForWear,
  WearSync,
} from '../../lib/runs/wearSync';
import {
  isLocationDisabledMessage,
  RunTracking,
  type DeviceLocationError,
  type DeviceTrackingReadiness,
  type EnsureTrackingReadyResult,
  type NativeRunFix,
} from '../../lib/runs/nativeRunTracking';
import {
  clearActiveRunSnapshot,
  listPendingRunUploads,
  loadActiveRunSnapshot,
  removePendingRunUpload,
  saveActiveRunSnapshot,
  savePendingRunUpload,
} from '../../lib/runs/runCrashRecovery';
import { BufferedFixCoordinator } from '../../lib/runs/bufferedFixCoordinator';
import { buildLiveTrailSegments } from '../../lib/runs/liveTrailTrack';
import {
  buildCourseKey,
  buildDefaultRunTitle,
  buildNotificationTitle,
  buildSummaryComputation,
  formatDuration,
  formatNotificationSubtitle,
  mergeAndFilterRunFixes,
  MIN_SERVER_MOVING_TIME_MS,
  slugifyFilename,
  toGpsRawFix,
  type SummaryComputation,
} from '../../lib/runs/runLiveHelpers';
import {
  buildRunGpxXml,
  computeActiveElapsedTimeMs,
  computePerKmSplits,
  createActiveRunSession,
  enrichRunTrackElevation,
  ingestRunFix,
  pauseActiveRun,
  resumeActiveRun,
} from '../../lib/runs/runRecorderEngine';
import type {
  ActiveRunSession,
  PendingRunUpload,
  RecordedRunCourseRef,
  RecordedRunPrivacy,
  RecordedRunSummary,
} from '../../lib/runs/types';
import type { UserProfile } from '../../types';
import DialogSurface from '../ui/DialogSurface';
import { useFeedback } from '../ui/FeedbackProvider';
import { Select, type SelectOption } from '../ui/Select';
import type { ExploreCourseRunTarget } from './RunnerExplorePanel';
import { SlideToStartControl } from './RunnerRecordControls';
import {
  RecordCalorieInfoDialog,
  RecordLiveView,
  RecordSummaryView,
  type LiveCheckpointStatusItem,
} from './RunnerRecordViews';

const RouteMapCanvas = React.lazy(() => import('../routes/RouteMapCanvas'));

export interface RunnerRecordPanelProps {
  profile: UserProfile;
  registeredRaceIds?: ReadonlySet<string>;
  preselectedCourse?: ExploreCourseRunTarget | null;
  onSelectCourse?: (course: ExploreCourseRunTarget | null) => void;
  onOpenProfile: () => void;
  onBrowseRoutes?: () => void;
  onRecordingStateChange?: (active: boolean) => void;
  onRunSaved?: (run: RecordedRunSummary, outcome?: CompleteRecordedRunResponse) => void;
  theme: 'light' | 'dark';
}

type RecordPhase = 'setup' | 'live' | 'summary';

function dispatchAppNavigate(url: string) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('racepulse:navigate', { detail: { url } }));
}

export default function RunnerRecordPanel({
  profile,
  registeredRaceIds,
  preselectedCourse,
  onSelectCourse,
  onOpenProfile,
  onBrowseRoutes,
  onRecordingStateChange,
  onRunSaved,
  theme: _appTheme,
}: RunnerRecordPanelProps) {
  const baseId = useId();
  const courseLabelId = `${baseId}-course-label`;
  const courseSelectId = `${baseId}-course-select`;
  const summaryTitleId = `${baseId}-summary-title`;
  const summaryTitleErrorId = `${baseId}-summary-title-error`;
  const calorieDialogTitleId = `${baseId}-calorie-dialog-title`;
  const calorieDialogDescId = `${baseId}-calorie-dialog-desc`;
  const settingsSheetTitleId = `${baseId}-settings-sheet-title`;
  const runPickerTitleId = `${baseId}-run-picker-title`;

  const { confirm, notify } = useFeedback();
  const geo = useRunnerGeolocation({ profile: 'tracking' });

  const [phase, setPhase] = useState<RecordPhase>('setup');
  const [mapStyleTheme, setMapStyleTheme] = useState<MapThemeMode>('light');
  const [sheetExpanded, setSheetExpanded] = useState(true);
  const [runPickerOpen, setRunPickerOpen] = useState(false);
  const sheetDragStartYRef = useRef<number | null>(null);
  const [settingsSheetOpen, setSettingsSheetOpen] = useState(false);
  const [publishedRoutes, setPublishedRoutes] = useState<RaceRouteCatalogEntry[]>([]);
  const [routesLoaded, setRoutesLoaded] = useState(false);
  const [selectedCourseKey, setSelectedCourseKey] = useState<string>(() =>
    preselectedCourse ? buildCourseKey(preselectedCourse.raceId, preselectedCourse.distanceId) : '',
  );
  const [recoveredCourseRef, setRecoveredCourseRef] = useState<RecordedRunCourseRef | null>(null);
  const [loadedCourse, setLoadedCourse] = useState<PublishedRaceRoute | null>(null);
  const [courseLoading, setCourseLoading] = useState(false);
  const [courseLoadError, setCourseLoadError] = useState<string | null>(null);
  const [homePrivacyTrimEnabled, setHomePrivacyTrimEnabled] = useState(true);
  const [calorieInfoOpen, setCalorieInfoOpen] = useState(false);

  const [recoveredDraft, setRecoveredDraft] = useState<ActiveRunSession | null>(null);
  const [pendingUploads, setPendingUploads] = useState<PendingRunUpload[]>([]);
  const [recoveryLoaded, setRecoveryLoaded] = useState(false);
  const [syncingPending, setSyncingPending] = useState(false);
  const [pendingError, setPendingError] = useState<string | null>(null);

  const [session, setSession] = useState<ActiveRunSession | null>(null);
  const [nowTickMs, setNowTickMs] = useState(() => Date.now());
  const [liveTrackingError, setLiveTrackingError] = useState<string | null>(null);
  const [splitsOpen, setSplitsOpen] = useState(false);
  const [is3DEnabled, setIs3DEnabled] = useState(true);
  const [autoFollowLive, setAutoFollowLive] = useState(true);
  const [headingUpMode, setHeadingUpMode] = useState(false);
  const [routeSnapEnabled, setRouteSnapEnabled] = useState(true);
  const [calibration, setCalibration] = useState<RouteCalibrationState>(() =>
    createCalibrationState({ route: null }),
  );
  const [fusedHeading, setFusedHeading] = useState<HeadingFusionState>(() =>
    createHeadingFusionState(),
  );
  const [checkpointStatuses, setCheckpointStatuses] = useState<
    Record<string, { status: 'synced' | 'queued'; passedAtMs: number }>
  >({});
  const [pendingCheckpointCount, setPendingCheckpointCount] = useState<number>(() =>
    loadPendingCheckpointQueue(profile.uid).length,
  );
  const [wearConnected, setWearConnected] = useState(false);
  const deviceCompass = useDeviceCompass(phase === 'setup' || phase === 'live');
  const headingFusionRef = useRef<HeadingFusionState>(fusedHeading);
  headingFusionRef.current = fusedHeading;
  const routeSnapEnabledRef = useRef(routeSnapEnabled);
  routeSnapEnabledRef.current = routeSnapEnabled;
  const checkpointTriggerRef = useRef<CheckpointTriggerState>(createCheckpointTriggerState());
  const lastWearSyncAtRef = useRef(0);
  const [flyToTrigger, setFlyToTrigger] = useState<{
    lat: number;
    lon: number;
    zoom?: number;
    nonce: number;
  } | null>(null);
  const [readiness, setReadiness] = useState<DeviceTrackingReadiness | null>(null);
  const [readinessLoading, setReadinessLoading] = useState(false);
  const [readinessError, setReadinessError] = useState<string | null>(null);
  const [offlinePack, setOfflinePack] = useState<OfflineMapPackSummary | null>(null);
  const [offlineDownloading, setOfflineDownloading] = useState(false);
  const [offlineProgress, setOfflineProgress] = useState<OfflineDownloadProgress | null>(null);
  const [offlineError, setOfflineError] = useState<string | null>(null);
  const offlineAbortRef = useRef<AbortController | null>(null);
  const autoPrefetchedKeysRef = useRef<Set<string>>(new Set());

  const [summaryData, setSummaryData] = useState<SummaryComputation | null>(null);
  const [enrichingSummary, setEnrichingSummary] = useState(false);
  const [summaryTitle, setSummaryTitle] = useState('');
  const [summaryPrivacy, setSummaryPrivacy] = useState<RecordedRunPrivacy>('private');
  const [summaryTitleError, setSummaryTitleError] = useState<string | null>(null);
  const [savingRun, setSavingRun] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const sessionRef = useRef<ActiveRunSession | null>(null);
  const phaseRef = useRef<RecordPhase>(phase);
  const profileWeightRef = useRef<number | null | undefined>(profile.weightKg);
  const onRecordingStateChangeRef = useRef(onRecordingStateChange);
  const listenerHandlesRef = useRef<PluginListenerHandle[]>([]);
  const trackingGenerationRef = useRef(0);
  const trackingStartedRef = useRef(false);
  const transitionLockRef = useRef(false);
  const enrichmentGenRef = useRef(0);
  const hasAutoCenteredRef = useRef(false);
  const mapReadyForFreeCenterRef = useRef(false);
  const autoFollowLiveRef = useRef(true);
  const pendingSetupLocateRef = useRef(false);
  const lastNotificationAtRef = useRef(0);
  const lastRawTimestampRef = useRef(0);
  const segmentStartFloorMsRef = useRef(0);
  const drainCoordinatorRef = useRef(new BufferedFixCoordinator());
  const prevCorridorChainageRef = useRef<number | undefined>(undefined);
  const flyNonceRef = useRef(0);
  const isMountedRef = useRef(true);
  const handlePauseRunRef = useRef<((options?: { notifyUser?: boolean }) => Promise<void>) | null>(null);
  const handleFinishRunRef = useRef<(() => Promise<void>) | null>(null);
  const triggerWakeDrainRef = useRef<(() => void) | null>(null);
  const geoPositionRef = useRef(geo.position);
  geoPositionRef.current = geo.position;

  // Latest-wins serialized IndexedDB writer so concurrent ticks never overwrite newer snapshots.
  const pendingSnapshotRef = useRef<ActiveRunSession | null>(null);
  const writingSnapshotRef = useRef(false);
  const snapshotWritePromiseRef = useRef<Promise<void>>(Promise.resolve());
  const lastSnapshotSavedAtRef = useRef(0);
  const lastSnapshotPointCountRef = useRef(0);

  phaseRef.current = phase;
  profileWeightRef.current = profile.weightKg;
  onRecordingStateChangeRef.current = onRecordingStateChange;

  const centerMapOn = useCallback((lat: number, lon: number, zoom?: number) => {
    flyNonceRef.current += 1;
    setFlyToTrigger({
      lat,
      lon,
      zoom,
      nonce: flyNonceRef.current,
    });
  }, []);

  useEffect(() => {
    if (phase !== 'setup' || !pendingSetupLocateRef.current || !geo.position) return;
    pendingSetupLocateRef.current = false;
    centerMapOn(geo.position.lat, geo.position.lon, 17);
  }, [phase, geo.position, centerMapOn]);

  const geoStatusRef = useRef(geo.status);
  geoStatusRef.current = geo.status;
  const geoStartTrackingRef = useRef(geo.startTracking);
  geoStartTrackingRef.current = geo.startTracking;
  const geoStopTrackingRef = useRef(geo.stopTracking);
  geoStopTrackingRef.current = geo.stopTracking;
  const selectedCourseKeyRef = useRef(selectedCourseKey);
  selectedCourseKeyRef.current = selectedCourseKey;

  const ensureTrackingReadySafely = useCallback(
    async (requestNotifications: boolean): Promise<EnsureTrackingReadyResult> => {
      try {
        const res = await RunTracking.ensureTrackingReady({ requestNotifications });
        setReadiness({
          locationPermission: res.locationPermission,
          notificationsPermission: res.notificationsPermission,
          locationEnabled: res.locationEnabled,
          mode: res.mode,
        });
        return res;
      } catch (err) {
        const msg =
          err instanceof Error && err.message
            ? err.message
            : 'Turn on device Location (GPS) and allow permission before starting.';
        const locDisabled = isLocationDisabledMessage(msg);
        const permDenied = /permission/i.test(msg);
        const currentReadiness = await RunTracking.checkDeviceReadiness().catch(() => null);
        if (currentReadiness) {
          setReadiness(currentReadiness);
        }
        return {
          ready: false,
          locationEnabled: locDisabled ? false : (currentReadiness?.locationEnabled ?? false),
          locationPermission: permDenied ? 'denied' : (currentReadiness?.locationPermission ?? 'prompt'),
          notificationsPermission: currentReadiness?.notificationsPermission ?? 'prompt',
          mode: currentReadiness?.mode ?? 'native-foreground-service',
          reason: msg,
        };
      }
    },
    [],
  );

  const refreshDeviceReadiness = useCallback(async (autoStartGps: boolean) => {
    try {
      const next = await RunTracking.checkDeviceReadiness();
      setReadiness(next);
      if (!next.locationEnabled) {
        setReadinessError('Location (GPS) is turned off on this device.');
        if (geoStatusRef.current !== 'idle') {
          geoStopTrackingRef.current();
        }
        return;
      }
      if (next.locationPermission === 'denied') {
        setReadinessError('Location permission is required to lock your GPS signal.');
        return;
      }
      setReadinessError(null);
      if (
        autoStartGps &&
        next.locationPermission === 'granted' &&
        (geoStatusRef.current === 'idle' ||
          geoStatusRef.current === 'unavailable' ||
          geoStatusRef.current === 'error')
      ) {
        if (!selectedCourseKeyRef.current) {
          pendingSetupLocateRef.current = true;
        }
        geoStartTrackingRef.current();
      }
    } catch {
      // Ignore readiness probe errors when unmounting or in restricted contexts.
    }
  }, []);

  useEffect(() => {
    if (!recoveryLoaded) return;
    if (phase === 'setup') {
      void refreshDeviceReadiness(true);
    }
  }, [phase, recoveryLoaded, refreshDeviceReadiness]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const onForeground = () => {
      if (document.visibilityState !== 'visible') return;
      if (phaseRef.current === 'setup') {
        void refreshDeviceReadiness(true);
      } else if (phaseRef.current === 'live') {
        void RunTracking.checkDeviceReadiness()
          .then((next) => {
            setReadiness(next);
            if (next.locationEnabled && next.locationPermission === 'granted') {
              setLiveTrackingError((prev) => (isLocationDisabledMessage(prev) ? null : prev));
            }
          })
          .catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', onForeground);
    window.addEventListener('focus', onForeground);
    return () => {
      document.removeEventListener('visibilitychange', onForeground);
      window.removeEventListener('focus', onForeground);
    };
  }, [refreshDeviceReadiness]);

  const handleEnableLocation = useCallback(
    async (mode: 'setup' | 'live' = 'setup') => {
      if (readinessLoading) return;
      setReadinessLoading(true);
      try {
        const res = await ensureTrackingReadySafely(false);
        if (!res.ready) {
          const msg = res.reason || 'Location permission and device GPS are required.';
          if (mode === 'setup') {
            setReadinessError(msg);
          } else {
            setLiveTrackingError(msg);
          }
          if (isLocationDisabledMessage(msg) && /Settings/i.test(msg)) {
            await RunTracking.openLocationSettings().catch(() => {});
          } else if (res.locationPermission === 'denied') {
            await RunTracking.openAppSettings().catch(() => {});
          }
          notify({
            tone: 'error',
            title: 'Enable Location (GPS)',
            message: msg,
          });
          return;
        }
        setReadinessError(null);
        if (mode === 'setup') {
          pendingSetupLocateRef.current = true;
          geoStartTrackingRef.current();
        } else {
          setLiveTrackingError(null);
        }
      } finally {
        setReadinessLoading(false);
      }
    },
    [ensureTrackingReadySafely, notify, readinessLoading],
  );

  const updateSession = useCallback((next: ActiveRunSession | null) => {
    sessionRef.current = next;
    setSession(next);
  }, []);

  const persistSnapshotLatest = useCallback((snapshot: ActiveRunSession): Promise<void> => {
    pendingSnapshotRef.current = snapshot;
    if (writingSnapshotRef.current) {
      return snapshotWritePromiseRef.current;
    }
    writingSnapshotRef.current = true;
    const writePromise = (async () => {
      try {
        while (pendingSnapshotRef.current) {
          const nextToWrite = pendingSnapshotRef.current;
          pendingSnapshotRef.current = null;
          lastSnapshotSavedAtRef.current = Date.now();
          lastSnapshotPointCountRef.current = nextToWrite.points.length;
          await saveActiveRunSnapshot(nextToWrite).catch((err) => {
            console.warn('[RunnerRecordPanel] snapshot persist failed', err);
          });
        }
      } finally {
        writingSnapshotRef.current = false;
      }
    })();
    snapshotWritePromiseRef.current = writePromise;
    return writePromise;
  }, []);

  const clearActiveSnapshotSafely = useCallback(async (uid: string) => {
    pendingSnapshotRef.current = null;
    await snapshotWritePromiseRef.current;
    await clearActiveRunSnapshot(uid).catch((err) => {
      console.warn('[RunnerRecordPanel] clearActiveRunSnapshot failed', err);
    });
  }, []);

  const stopNativeTracking = useCallback(async () => {
    trackingGenerationRef.current += 1;
    const handles = listenerHandlesRef.current;
    listenerHandlesRef.current = [];
    await Promise.all(
      handles.map((h) =>
        h.remove().catch((err) => {
          console.warn('[RunnerRecordPanel] listener remove skipped', err);
        }),
      ),
    );
    if (trackingStartedRef.current) {
      trackingStartedRef.current = false;
      await RunTracking.stopTracking().catch((err) => {
        console.warn('[RunnerRecordPanel] stopTracking warning', err);
      });
    }
  }, []);

  useEffect(() => {
    onRecordingStateChangeRef.current?.(phase === 'live' || phase === 'summary');
  }, [phase]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      void stopNativeTracking();
      onRecordingStateChangeRef.current?.(false);
    };
  }, [stopNativeTracking]);

  useEffect(() => {
    const unsubscribe = subscribePublishedCatalog((entries) => {
      setPublishedRoutes(filterPublishedExploreRoutes(entries));
      setRoutesLoaded(true);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!preselectedCourse) return;
    setSelectedCourseKey(buildCourseKey(preselectedCourse.raceId, preselectedCourse.distanceId));
  }, [preselectedCourse]);

  useEffect(() => {
    let cancelled = false;
    setRecoveredDraft(null);
    setPendingUploads([]);
    setRecoveryLoaded(false);
    setPendingError(null);

    Promise.all([loadActiveRunSnapshot(profile.uid), listPendingRunUploads(profile.uid)])
      .then(([draft, pending]) => {
        if (cancelled || phaseRef.current !== 'setup') return;
        setRecoveredDraft(draft);
        setPendingUploads(pending);
        setRecoveryLoaded(true);
      })
      .catch((err) => {
        if (cancelled) return;
        console.warn('[RunnerRecordPanel] crash recovery load failed', err);
        setRecoveryLoaded(true);
      });

    return () => {
      cancelled = true;
    };
  }, [profile.uid]);

  const selectedCatalogEntry = useMemo(
    () =>
      publishedRoutes.find(
        (entry) => buildCourseKey(entry.raceId, entry.distanceId) === selectedCourseKey,
      ) ?? null,
    [publishedRoutes, selectedCourseKey],
  );

  useEffect(() => {
    if (!selectedCourseKey) {
      setLoadedCourse(null);
      setCourseLoading(false);
      setCourseLoadError(null);
      return;
    }

    const [raceId, distanceId] = selectedCourseKey.split('::');
    if (!raceId || !distanceId) {
      setLoadedCourse(null);
      setCourseLoading(false);
      setCourseLoadError('Invalid course selection.');
      return;
    }

    const recoveredPubId =
      recoveredCourseRef &&
      recoveredCourseRef.raceId === raceId &&
      recoveredCourseRef.distanceId === distanceId
        ? recoveredCourseRef.publicationId
        : undefined;

    const publicationId =
      selectedCatalogEntry?.currentPublicationId ??
      (preselectedCourse &&
      buildCourseKey(preselectedCourse.raceId, preselectedCourse.distanceId) === selectedCourseKey
        ? preselectedCourse.publicationId
        : recoveredPubId);

    let cancelled = false;
    setCourseLoading(true);
    setCourseLoadError(null);

    loadPublishedCourse(raceId, distanceId, publicationId)
      .then((res) => {
        if (cancelled) return;
        if (!res.publication || res.withdrawn) {
          setLoadedCourse(null);
          setCourseLoadError(
            res.withdrawn
              ? res.withdrawalReason || 'This published course was withdrawn by the organizer.'
              : 'Course geometry could not be loaded. Try again or switch to Free Run.',
          );
        } else {
          setLoadedCourse(res.publication);
          setCourseLoadError(null);
        }
        setCourseLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        console.warn('[RunnerRecordPanel] loadPublishedCourse failed', err);
        setLoadedCourse(null);
        setCourseLoadError('Unable to load course map right now.');
        setCourseLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    selectedCourseKey,
    selectedCatalogEntry?.currentPublicationId,
    preselectedCourse,
    recoveredCourseRef,
  ]);

  const emptyFreeRunRoute = useMemo(
    () => processCanonicalGeometry(createEmptyRouteGeometry()),
    [],
  );

  const courseRoute = useMemo(
    () => (loadedCourse ? processCanonicalGeometry(loadedCourse.canonicalGeometry) : null),
    [loadedCourse],
  );

  const courseMarkers = useMemo(() => loadedCourse?.markers ?? [], [loadedCourse]);
  const courseRouteRef = useRef(courseRoute);
  courseRouteRef.current = courseRoute;
  const courseMarkersRef = useRef(courseMarkers);
  courseMarkersRef.current = courseMarkers;
  const loadedCourseRef = useRef(loadedCourse);
  loadedCourseRef.current = loadedCourse;

  // Reset pre-start calibration whenever the selected GPX route changes.
  useEffect(() => {
    setCalibration((prev) => resetCalibrationState(prev, courseRoute));
  }, [courseRoute]);

  // Feed live setup GNSS fixes into the pre-start recalibration cluster.
  useEffect(() => {
    if (phase !== 'setup' || !geo.position) return;
    setCalibration((prev) =>
      ingestCalibrationSample(prev, {
        lat: geo.position!.lat,
        lon: geo.position!.lon,
        accuracyM: geo.position!.accuracyM,
        compassAccuracy: deviceCompass.accuracy,
        timestampMs: geo.position!.updatedAtMs,
      }),
    );
  }, [phase, geo.position, deviceCompass.accuracy]);

  // Continuously fuse hardware/web compass heading with GNSS Course-Over-Ground.
  useEffect(() => {
    if (phase !== 'setup' && phase !== 'live') return;
    const activePos = phase === 'live' ? sessionRef.current?.gpsFilter.current : geo.position;
    const next = updateFusedHeading(headingFusionRef.current, {
      compassHeadingDeg: deviceCompass.headingDeg,
      compassAccuracy: deviceCompass.accuracy,
      gpsHeadingDeg: activePos?.headingDeg ?? null,
      gpsAccuracyM: activePos?.accuracyM ?? null,
      speedMps: activePos?.speedMps ?? 0,
      timestampMs: Math.max(deviceCompass.updatedAtMs, activePos?.updatedAtMs ?? 0) || Date.now(),
    });
    headingFusionRef.current = next;
    setFusedHeading(next);
  }, [
    phase,
    deviceCompass.headingDeg,
    deviceCompass.accuracy,
    deviceCompass.updatedAtMs,
    geo.position?.headingDeg,
    geo.position?.speedMps,
    geo.position?.accuracyM,
    geo.position?.updatedAtMs,
    session?.gpsFilter.current?.headingDeg,
    session?.gpsFilter.current?.speedMps,
    session?.gpsFilter.current?.accuracyM,
    session?.gpsFilter.current?.updatedAtMs,
  ]);

  const dispatchCheckpointPassPayload = useCallback(
    async (payload: PendingCheckpointPassPayload) => {
      try {
        const res = await submitGpsCheckpointPass(payload);
        setCheckpointStatuses((prev) => ({
          ...prev,
          [payload.checkpointId]: {
            status: 'synced',
            passedAtMs: Date.parse(payload.crossedAt) || Date.now(),
          },
        }));
        if (!res.replayed) {
          notify({
            tone: 'success',
            title: `Checkpoint passed: ${res.checkpointLabel || payload.markerName}`,
            message: 'Recorded on the Timing Console via GPS.',
          });
        }
      } catch (err) {
        const apiErr = err instanceof CommunityRunApiError ? err : null;
        if (!apiErr || apiErr.retryable) {
          const queued = enqueuePendingCheckpointPass(profile.uid, payload);
          setPendingCheckpointCount(queued.length);
          setCheckpointStatuses((prev) => ({
            ...prev,
            [payload.checkpointId]: {
              status: 'queued',
              passedAtMs: Date.parse(payload.crossedAt) || Date.now(),
            },
          }));
          notify({
            tone: 'info',
            title: `Checkpoint queued offline: ${payload.markerName}`,
            message: 'Will sync to Timing Console as soon as connection returns.',
          });
        }
      }
    },
    [notify, profile.uid],
  );

  // Flush offline-queued checkpoint passes whenever connectivity returns.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const flushNow = () => {
      void flushPendingCheckpointQueue(profile.uid, (item) => submitGpsCheckpointPass(item)).then(
        (outcome) => {
          setPendingCheckpointCount(outcome.remaining);
          if (outcome.synced > 0) {
            notify({
              tone: 'success',
              title:
                outcome.synced === 1
                  ? 'Synced 1 queued checkpoint'
                  : `Synced ${outcome.synced} queued checkpoints`,
            });
          }
        },
      );
    };
    flushNow();
    window.addEventListener('online', flushNow);
    return () => window.removeEventListener('online', flushNow);
  }, [notify, profile.uid]);

  // Wear OS Data Layer bridge: monitor paired watches, push course context, and accept watch commands/checkpoints.
  useEffect(() => {
    let cancelled = false;
    const handles: PluginListenerHandle[] = [];

    void (async () => {
      try {
        const status = await WearSync.getConnectedWatches();
        if (!cancelled) setWearConnected(Boolean(status.connected));
        handles.push(
          await WearSync.addListener('watchConnectionChanged', (next) => {
            if (!cancelled) setWearConnected(Boolean(next.connected));
          }),
        );
        handles.push(
          await WearSync.addListener('watchCheckpointPass', (ev) => {
            if (cancelled) return;
            void dispatchCheckpointPassPayload({
              requestId: createCommunityRequestId(),
              raceId: ev.raceId,
              publicationId: ev.publicationId,
              checkpointId: ev.checkpointId,
              markerName: ev.markerName || ev.checkpointId,
              lat: ev.lat,
              lon: ev.lon,
              rawLat: ev.rawLat,
              rawLon: ev.rawLon,
              accuracyM: ev.accuracyM,
              chainageM: ev.chainageM,
              headingDeg: ev.headingDeg ?? null,
              crossedAt: ev.crossedAt || new Date().toISOString(),
            });
          }),
        );
        handles.push(
          await WearSync.addListener('watchCommand', (ev) => {
            if (cancelled) return;
            if (ev.command === 'pause') void handlePauseRunRef.current?.({ notifyUser: false });
            else if (ev.command === 'finish') void handleFinishRunRef.current?.();
          }),
        );
      } catch {
        // WearSync is optional on web/non-Wear devices.
      }
    })();

    return () => {
      cancelled = true;
      for (const h of handles) {
        void h.remove().catch(() => {});
      }
    };
  }, [dispatchCheckpointPassPayload]);

  // Sync active GPX course & timing checkpoints to paired Wear OS watch whenever course changes.
  useEffect(() => {
    if (!wearConnected || !loadedCourse || !courseRoute) return;
    const timingCheckpoints = courseMarkers
      .filter((m) => Boolean(m.timingCheckpointId))
      .map((m) => ({
        id: m.timingCheckpointId!,
        label: m.name,
        lat: m.latitude,
        lon: m.longitude,
        chainageM: m.chainageM,
        mandatory: true,
      }));
    void WearSync.syncCourseContext({
      raceId: loadedCourse.raceId,
      raceName: loadedCourse.raceName,
      distanceId: loadedCourse.distanceId,
      distanceLabel: loadedCourse.distanceLabel,
      publicationId: loadedCourse.id,
      totalDistanceM: courseRoute.distanceM,
      routeSnapEnabled,
      polyline: decimateCourseForWear(courseRoute.points, 240),
      checkpoints: timingCheckpoints,
    }).catch(() => {});
  }, [wearConnected, loadedCourse, courseRoute, courseMarkers, routeSnapEnabled]);

  const handleRecalibrateSetup = useCallback(() => {
    setCalibration((prev) => resetCalibrationState(prev, courseRouteRef.current));
    pendingSetupLocateRef.current = true;
    geo.startTracking();
    if (deviceCompass.permissionState === 'prompt') {
      void deviceCompass.requestPermission();
    }
    notify({
      tone: 'info',
      title: 'Recalibrating GPS and compass',
      message: 'Hold steady outdoors for 3 fixes to align onto the route.',
    });
  }, [deviceCompass, geo, notify]);

  const handleRecalibrateLive = useCallback(() => {
    const current = sessionRef.current;
    if (!current) return;
    const nextSession: ActiveRunSession = {
      ...current,
      gpsFilter: {
        ...current.gpsFilter,
        varianceLatLonM2: 400,
        pendingJump: null,
      },
    };
    updateSession(nextSession);
    notify({
      tone: 'info',
      title: 'GPS lock recalibrated',
      message: 'Filter reset to snap cleanly onto your next satellite fixes.',
    });
  }, [notify, updateSession]);

  const localLatKey = geo.position ? geo.position.lat.toFixed(2) : null;
  const localLonKey = geo.position ? geo.position.lon.toFixed(2) : null;

  const offlineTarget = useMemo<{
    area: OfflineMapAreaSpec;
    scopeId: string;
    label: string;
  } | null>(() => {
    if (loadedCourse && courseRoute) {
      return {
        area: { bounds: courseRoute.bounds },
        scopeId: `${loadedCourse.raceId}_${loadedCourse.distanceId}`,
        label: `${loadedCourse.raceName} (${loadedCourse.distanceLabel})`,
      };
    }
    const pos = geoPositionRef.current;
    if (localLatKey && localLonKey && pos) {
      return {
        area: {
          center: { lat: pos.lat, lon: pos.lon },
          radiusKm: 2.5,
        },
        scopeId: `local_${localLatKey}_${localLonKey}`,
        label: 'Current area (2.5 km + 3D relief)',
      };
    }
    return null;
  }, [loadedCourse, courseRoute, localLatKey, localLonKey]);

  useEffect(() => {
    if (!offlineTarget) {
      setOfflinePack(null);
      return;
    }
    setOfflinePack(findMatchingOfflinePack(offlineTarget.area, offlineTarget.scopeId));
  }, [offlineTarget]);

  // Automatically warm nearby vector + 3D terrain tiles once GPS or course is ready
  useEffect(() => {
    if (phase !== 'setup' || !offlineTarget || offlineDownloading) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (findMatchingOfflinePack(offlineTarget.area, offlineTarget.scopeId)) return;
    const scopeId = offlineTarget.scopeId;
    if (autoPrefetchedKeysRef.current.has(scopeId)) return;

    autoPrefetchedKeysRef.current.add(scopeId);
    const ctrl = new AbortController();
    let completed = false;
    const prefetchArea: OfflineMapAreaSpec = offlineTarget.area.bounds
      ? offlineTarget.area
      : { ...offlineTarget.area, radiusKm: 1.2 };
    void predownloadOfflineMapArea({
      area: prefetchArea,
      scopeId,
      label: offlineTarget.label,
      include3DTerrain: true,
      maxVectorTiles: 36,
      maxDemTiles: 16,
      signal: ctrl.signal,
    })
      .then((summary) => {
        completed = true;
        if (!ctrl.signal.aborted && summary.vectorTileCount + summary.demTileCount > 0) {
          setOfflinePack(summary);
        }
      })
      .catch(() => {
        autoPrefetchedKeysRef.current.delete(scopeId);
      });

    return () => {
      ctrl.abort();
      if (!completed) {
        autoPrefetchedKeysRef.current.delete(scopeId);
      }
    };
  }, [phase, offlineTarget, offlineDownloading]);

  useEffect(
    () => () => {
      offlineAbortRef.current?.abort();
    },
    [],
  );

  const handleDownloadOfflineMap = useCallback(async () => {
    if (offlineDownloading) {
      offlineAbortRef.current?.abort();
      offlineAbortRef.current = null;
      setOfflineDownloading(false);
      return;
    }
    if (!offlineTarget) {
      notify({
        tone: 'info',
        title: 'Waiting for area',
        message: 'Wait for a GPS location lock or select a race course before downloading offline tiles.',
      });
      return;
    }
    const ctrl = new AbortController();
    offlineAbortRef.current = ctrl;
    setOfflineDownloading(true);
    setOfflineError(null);
    setOfflineProgress({ completed: 0, total: 0, cachedTiles: 0, failedTiles: 0, cachedBytes: 0 });
    try {
      const summary = await predownloadOfflineMapArea({
        area: offlineTarget.area,
        scopeId: offlineTarget.scopeId,
        label: offlineTarget.label,
        include3DTerrain: true,
        signal: ctrl.signal,
        onProgress: (progress) => setOfflineProgress(progress),
      });
      setOfflinePack(summary);
      notify({
        tone: 'success',
        title: 'Offline Map & 3D Ready',
        message: `Cached ${summary.vectorTileCount} map tiles and ${summary.demTileCount} 3D terrain tiles for ${summary.label}.`,
      });
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        const msg = 'Unable to finish downloading offline map tiles. Check your connection and retry.';
        setOfflineError(msg);
        notify({ tone: 'error', title: 'Offline download paused', message: msg });
      }
    } finally {
      if (offlineAbortRef.current === ctrl) {
        offlineAbortRef.current = null;
      }
      setOfflineDownloading(false);
    }
  }, [offlineDownloading, offlineTarget, notify]);

  const applyAcceptedFixBatch = useCallback(
    (fixes: NativeRunFix[], baseSession: ActiveRunSession): ActiveRunSession | null => {
      if (fixes.length === 0) return null;
      const weightKg = profileWeightRef.current;
      const activeCourseRoute = baseSession.mode === 'course' ? courseRouteRef.current : null;
      const nextSession = fixes.reduce(
        (acc, fix) =>
          ingestRunFix(acc, toGpsRawFix(fix), {
            weightKg,
            route: activeCourseRoute,
            routeSnapEnabled: routeSnapEnabledRef.current,
          }),
        baseSession,
      );
      lastRawTimestampRef.current = Math.max(
        lastRawTimestampRef.current,
        fixes[fixes.length - 1].timestamp,
      );
      updateSession(nextSession);
      setLiveTrackingError(null);

      // Evaluate course timing checkpoint crossings on live race runs and trigger Timing Console.
      if (
        nextSession.mode === 'course' &&
        nextSession.courseRef?.raceId &&
        courseMarkersRef.current.length > 0 &&
        nextSession.gpsFilter.current
      ) {
        const cur = nextSession.gpsFilter.current;
        const lastPt = nextSession.points[nextSession.points.length - 1];
        const evalRes = evaluateCheckpointCrossings(
          checkpointTriggerRef.current,
          courseMarkersRef.current,
          {
            lat: lastPt?.lat ?? cur.lat,
            lon: lastPt?.lon ?? cur.lon,
            rawLat: cur.rawLat,
            rawLon: cur.rawLon,
            accuracyM: cur.accuracyM,
            chainageM: nextSession.lastSnappedChainageM ?? lastPt?.chainageM ?? null,
            onCourse: nextSession.wasOnCourse ?? true,
            headingDeg: headingFusionRef.current.headingDeg ?? cur.headingDeg,
            timestampMs: cur.updatedAtMs,
          },
        );
        checkpointTriggerRef.current = evalRes.nextState;
        for (const crossed of evalRes.triggered) {
          void dispatchCheckpointPassPayload({
            requestId: createCommunityRequestId(),
            raceId: nextSession.courseRef.raceId,
            distanceId: nextSession.courseRef.distanceId,
            publicationId: nextSession.courseRef.publicationId ?? loadedCourseRef.current?.id,
            checkpointId: crossed.checkpointId,
            markerName: crossed.markerName,
            lat: crossed.lat,
            lon: crossed.lon,
            rawLat: crossed.rawLat,
            rawLon: crossed.rawLon,
            accuracyM: crossed.accuracyM,
            chainageM: crossed.chainageM,
            headingDeg: crossed.headingDeg,
            crossedAt: new Date(crossed.crossedAtMs).toISOString(),
          });
        }
      }

      if (nextSession.points.length > baseSession.points.length) {
        const nowMs = Date.now();
        const pointsSinceSave = nextSession.points.length - lastSnapshotPointCountRef.current;
        if (
          baseSession.points.length === 0
          || pointsSinceSave >= 5
          || nowMs - lastSnapshotSavedAtRef.current >= 10_000
        ) {
          void persistSnapshotLatest(nextSession);
        }
      }

      if (
        mapReadyForFreeCenterRef.current &&
        nextSession.gpsFilter.current &&
        (autoFollowLiveRef.current || !hasAutoCenteredRef.current)
      ) {
        const isFirstCenter = !hasAutoCenteredRef.current;
        hasAutoCenteredRef.current = true;
        centerMapOn(
          nextSession.gpsFilter.current.lat,
          nextSession.gpsFilter.current.lon,
          isFirstCenter ? 17 : undefined,
        );
      }

      const now = Date.now();
      if (now - lastNotificationAtRef.current >= 5000) {
        lastNotificationAtRef.current = now;
        const elapsedMs = computeActiveElapsedTimeMs(nextSession, now);
        void RunTracking.updateNotification({
          title: buildNotificationTitle(nextSession.mode, nextSession.courseRef),
          subtitle: formatNotificationSubtitle(nextSession, now),
          elapsedMs,
          distanceM: nextSession.distanceM,
        }).catch((err) => {
          console.warn('[RunnerRecordPanel] updateNotification failed', err);
        });
      }
      return nextSession;
    },
    [centerMapOn, dispatchCheckpointPassPayload, persistSnapshotLatest, updateSession],
  );

  const flushQueuedFixesIntoSession = useCallback(
    (
      baseSession: ActiveRunSession,
      incomingFixes: NativeRunFix[],
      minLastTimestampMs?: number,
    ): ActiveRunSession => {
      if (incomingFixes.length === 0) return baseSession;

      const existingTimestamps = new Set(baseSession.points.map((pt) => pt.timestampMs));
      const merged = mergeAndFilterRunFixes({
        incomingFixes,
        minAcceptedTimestampMs: segmentStartFloorMsRef.current,
        existingTimestamps,
        lastProcessedTimestampMs: minLastTimestampMs ?? lastRawTimestampRef.current,
      });
      return applyAcceptedFixBatch(merged, baseSession) ?? baseSession;
    },
    [applyAcceptedFixBatch],
  );

  const fetchNativeBufferedFixes = useCallback(async (): Promise<NativeRunFix[]> => {
    const result = await RunTracking.getBufferedFixes();
    return Array.isArray(result?.fixes) ? result.fixes : [];
  }, []);

  const stopAndFlushActiveSession = useCallback(async (): Promise<ActiveRunSession | null> => {
    const current = sessionRef.current;
    if (!current) return null;
    const stopDrain =
      current.status === 'recording'
        ? await drainCoordinatorRef.current.beginStopDrain(
            fetchNativeBufferedFixes,
            () => lastRawTimestampRef.current,
            (err) => console.warn('[RunnerRecordPanel] pre-stop buffered fix drain failed', err),
          )
        : { bufferedFixes: [], minLastTimestampMs: lastRawTimestampRef.current };
    await stopNativeTracking();
    const combinedFixes = drainCoordinatorRef.current.completeDrainAndTakeFixes(
      stopDrain.bufferedFixes,
    );
    const latestBase = sessionRef.current;
    if (!latestBase) return null;
    return flushQueuedFixesIntoSession(latestBase, combinedFixes, stopDrain.minLastTimestampMs);
  }, [fetchNativeBufferedFixes, flushQueuedFixesIntoSession, stopNativeTracking]);

  const handleIncomingFix = useCallback(
    (fix: NativeRunFix) => {
      if (phaseRef.current !== 'live' || sessionRef.current?.status !== 'recording') return;
      if (drainCoordinatorRef.current.isDraining()) {
        drainCoordinatorRef.current.enqueueLiveFix(fix);
        return;
      }

      const current = sessionRef.current;
      const fixTs =
        typeof fix.timestamp === 'number' && Number.isFinite(fix.timestamp) && fix.timestamp > 0
          ? fix.timestamp
          : Date.now();
      if (fixTs < segmentStartFloorMsRef.current || fixTs <= lastRawTimestampRef.current) {
        return;
      }
      applyAcceptedFixBatch([{ ...fix, timestamp: fixTs }], current);
    },
    [applyAcceptedFixBatch],
  );

  const handleTrackingError = useCallback(
    (err: DeviceLocationError) => {
      const msg = err.message || 'Waiting for stronger GPS signal.';
      setLiveTrackingError(msg);
      if (err.code === 1 && sessionRef.current?.status === 'recording') {
        void (handlePauseRunRef.current?.({ notifyUser: false }) ?? Promise.resolve()).then(() => {
          notify({
            tone: 'error',
            title: 'Location permission denied',
            message: 'Recording was paused. Enable location permission and tap Resume.',
          });
        });
      } else if (isLocationDisabledMessage(msg) && sessionRef.current?.status === 'recording') {
        notify({
          tone: 'error',
          title: 'Device GPS turned off',
          message: 'Turn on Location on your phone so distance and pace continue recording.',
        });
      }
    },
    [notify],
  );

  const startNativeTracking = useCallback(
    async (activeSession: ActiveRunSession) => {
      if (!isMountedRef.current) return;
      const gen = ++trackingGenerationRef.current;
      await Promise.all(
        listenerHandlesRef.current.map((h) =>
          h.remove().catch((err) => {
            console.warn('[RunnerRecordPanel] stale listener remove failed', err);
          }),
        ),
      );
      listenerHandlesRef.current = [];
      if (!isMountedRef.current || trackingGenerationRef.current !== gen) return;

      const detachPendingHandles = async (handles: PluginListenerHandle[]) => {
        await Promise.all(
          handles.map((h) =>
            h.remove().catch((err) => {
              console.warn('[RunnerRecordPanel] handle cleanup failed', err);
            }),
          ),
        );
      };

      let ownHandles: PluginListenerHandle[] = [];
      let ownStarted = false;

      try {
        const fixHandle = await RunTracking.addListener('locationFix', (fix) => {
          if (trackingGenerationRef.current !== gen) return;
          handleIncomingFix(fix);
        });
        if (!isMountedRef.current || trackingGenerationRef.current !== gen) {
          await detachPendingHandles([fixHandle]);
          return;
        }
        ownHandles = [fixHandle];

        const errHandle = await RunTracking.addListener('trackingError', (err) => {
          if (trackingGenerationRef.current !== gen) return;
          handleTrackingError(err);
        });
        if (!isMountedRef.current || trackingGenerationRef.current !== gen) {
          await detachPendingHandles([fixHandle, errHandle]);
          return;
        }
        ownHandles = [fixHandle, errHandle];

        const wakeDrainHandle = await RunTracking.addListener('bufferedFixesAvailable', () => {
          if (trackingGenerationRef.current !== gen) return;
          triggerWakeDrainRef.current?.();
        });
        if (!isMountedRef.current || trackingGenerationRef.current !== gen) {
          await detachPendingHandles([fixHandle, errHandle, wakeDrainHandle]);
          return;
        }

        ownHandles = [fixHandle, errHandle, wakeDrainHandle];
        listenerHandlesRef.current = ownHandles;
        trackingStartedRef.current = true;
        ownStarted = true;
        await RunTracking.startTracking({
          title: buildNotificationTitle(activeSession.mode, activeSession.courseRef),
          subtitle: formatNotificationSubtitle(activeSession),
          elapsedMs: computeActiveElapsedTimeMs(activeSession),
          distanceM: activeSession.distanceM,
        });

        if (
          !isMountedRef.current ||
          trackingGenerationRef.current !== gen ||
          phaseRef.current !== 'live' ||
          sessionRef.current?.status !== 'recording'
        ) {
          if (trackingGenerationRef.current === gen) {
            listenerHandlesRef.current = [];
            trackingStartedRef.current = false;
            await RunTracking.stopTracking().catch((err) => {
              console.warn('[RunnerRecordPanel] stale startTracking stop failed', err);
            });
          }
          await detachPendingHandles(ownHandles);
        }
      } catch (err) {
        await detachPendingHandles(ownHandles);
        if (!isMountedRef.current || trackingGenerationRef.current !== gen) return;
        listenerHandlesRef.current = [];
        if (ownStarted) {
          trackingStartedRef.current = false;
        }
        const message =
          err instanceof Error && err.message
            ? err.message
            : 'Unable to start GPS tracking on this device.';
        setLiveTrackingError(message);
        const active = sessionRef.current;
        if (active && active.status === 'recording' && phaseRef.current === 'live') {
          const pausedAt = Date.now();
          const paused = pauseActiveRun(active, pausedAt);
          updateSession(paused);
          setNowTickMs(paused.pausedAtMs ?? pausedAt);
          void persistSnapshotLatest(paused);
        }
        notify({
          tone: 'error',
          title: 'GPS tracking unavailable',
          message,
        });
      }
    },
    [handleIncomingFix, handleTrackingError, notify, persistSnapshotLatest, updateSession],
  );

  useEffect(() => {
    if (phase !== 'live' || session?.status !== 'recording') {
      return;
    }
    const timer = window.setInterval(() => {
      const now = Date.now();
      setNowTickMs(now);
      const current = sessionRef.current;
      if (
        current &&
        current.status === 'recording' &&
        now - lastNotificationAtRef.current >= 5000
      ) {
        lastNotificationAtRef.current = now;
        void RunTracking.updateNotification({
          title: buildNotificationTitle(current.mode, current.courseRef),
          subtitle: formatNotificationSubtitle(current, now),
          elapsedMs: computeActiveElapsedTimeMs(current, now),
          distanceM: current.distanceM,
        }).catch((err) => {
          console.warn('[RunnerRecordPanel] timer updateNotification failed', err);
        });
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [phase, session?.status]);

  const triggerWakeDrain = useCallback(() => {
    if (
      phaseRef.current !== 'live' ||
      sessionRef.current?.status !== 'recording' ||
      drainCoordinatorRef.current.isDraining()
    ) {
      return;
    }
    void drainCoordinatorRef.current
      .drainForWake(
        fetchNativeBufferedFixes,
        () => lastRawTimestampRef.current,
        (err) => console.warn('[RunnerRecordPanel] buffered fix drain failed', err),
      )
      .then((batch) => {
        if (!batch || batch.incomingFixes.length === 0) return;
        const latestSession = sessionRef.current;
        if (
          !latestSession ||
          latestSession.status !== 'recording' ||
          phaseRef.current !== 'live'
        ) {
          return;
        }
        flushQueuedFixesIntoSession(
          latestSession,
          batch.incomingFixes,
          batch.minLastTimestampMs,
        );
      });
  }, [fetchNativeBufferedFixes, flushQueuedFixesIntoSession]);

  triggerWakeDrainRef.current = triggerWakeDrain;

  useEffect(() => {
    if (phase !== 'live' || session?.status !== 'recording' || typeof document === 'undefined') {
      return;
    }
    const flushActiveSnapshot = () => {
      if (sessionRef.current) {
        void persistSnapshotLatest(sessionRef.current);
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushActiveSnapshot();
        return;
      }
      if (document.visibilityState !== 'visible') {
        return;
      }
      triggerWakeDrain();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', handleVisibilityChange);
      window.addEventListener('pagehide', flushActiveSnapshot);
    }
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', handleVisibilityChange);
        window.removeEventListener('pagehide', flushActiveSnapshot);
      }
    };
  }, [phase, session?.status, persistSnapshotLatest, triggerWakeDrain]);

  const handleCourseChange = (nextKey: string) => {
    setSelectedCourseKey(nextKey);
    setRecoveredCourseRef(null);
    if (!nextKey) {
      onSelectCourse?.(null);
      return;
    }
    const matched = publishedRoutes.find(
      (entry) => buildCourseKey(entry.raceId, entry.distanceId) === nextKey,
    );
    if (matched) {
      onSelectCourse?.({
        raceId: matched.raceId,
        distanceId: matched.distanceId,
        label: `${matched.raceName} (${matched.distanceLabel})`,
        publicationId: matched.currentPublicationId,
      });
    }
  };

  const resetToSetup = useCallback(async () => {
    enrichmentGenRef.current += 1;
    drainCoordinatorRef.current.reset();
    setEnrichingSummary(false);
    await stopNativeTracking();
    drainCoordinatorRef.current.reset();
    updateSession(null);
    setSummaryData(null);
    setSaveError(null);
    setSummaryTitleError(null);
    setLiveTrackingError(null);
    setSplitsOpen(false);
    setRecoveredCourseRef(null);
    hasAutoCenteredRef.current = false;
    mapReadyForFreeCenterRef.current = false;
    lastRawTimestampRef.current = 0;
    segmentStartFloorMsRef.current = 0;
    lastNotificationAtRef.current = 0;
    prevCorridorChainageRef.current = undefined;
    setPhase('setup');
    const latestPending = await listPendingRunUploads(profile.uid).catch((err) => {
      console.warn('[RunnerRecordPanel] listPendingRunUploads failed during reset', err);
      return [];
    });
    setPendingUploads(latestPending);
    setRecoveredDraft(null);
  }, [profile.uid, stopNativeTracking, updateSession]);

  const handleStartRun = async () => {
    if (transitionLockRef.current || !isMountedRef.current) return;
    transitionLockRef.current = true;
    try {
      const readyCheck = await ensureTrackingReadySafely(true);
      if (!isMountedRef.current) return;
      if (!readyCheck.ready) {
        const msg =
          readyCheck.reason ||
          'Turn on device Location (GPS) and allow permission before starting your run.';
        setReadinessError(msg);
        notify({
          tone: 'error',
          title: 'Enable Location to Start',
          message: msg,
        });
        return;
      }

      if (
        readyCheck.mode === 'native-foreground-service' &&
        readyCheck.notificationsPermission === 'denied'
      ) {
        notify({
          tone: 'info',
          title: 'Notifications disabled',
          message:
            'GPS tracking is active, but the Android run status notification is disabled in App Settings.',
        });
      }
      setReadinessError(null);

      const preStartPos =
        geo.position &&
        Date.now() - geo.position.updatedAtMs <= 15_000 &&
        geo.position.accuracyM <= 35
          ? geo.position
          : null;
      geo.stopTracking();
      pendingSetupLocateRef.current = false;
      hasAutoCenteredRef.current = false;
      mapReadyForFreeCenterRef.current = false;
      autoFollowLiveRef.current = true;
      setAutoFollowLive(true);
      lastNotificationAtRef.current = 0;
      prevCorridorChainageRef.current = undefined;
      drainCoordinatorRef.current.reset();
      setLiveTrackingError(null);
      setSplitsOpen(false);

      let courseRef: RecordedRunCourseRef | undefined;
      if (selectedCourseKey) {
        if (loadedCourse) {
          courseRef = {
            raceId: loadedCourse.raceId,
            distanceId: loadedCourse.distanceId,
            publicationId: loadedCourse.id,
            raceName: loadedCourse.raceName,
            distanceLabel: loadedCourse.distanceLabel,
            advertisedKm: loadedCourse.advertisedKm,
            ...(selectedCatalogEntry?.region ? { region: selectedCatalogEntry.region } : {}),
          };
        } else if (selectedCatalogEntry && !courseLoadError) {
          courseRef = {
            raceId: selectedCatalogEntry.raceId,
            distanceId: selectedCatalogEntry.distanceId,
            publicationId: selectedCatalogEntry.currentPublicationId,
            raceName: selectedCatalogEntry.raceName,
            distanceLabel: selectedCatalogEntry.distanceLabel,
            advertisedKm: selectedCatalogEntry.advertisedKm,
            region: selectedCatalogEntry.region,
          };
        } else {
          const fallbackToFree = await confirm({
            title: 'Selected course unavailable',
            message:
              courseLoadError ||
              'The selected course map could not load. Start this session as a Free Run instead?',
            confirmLabel: 'Start Free Run',
            cancelLabel: 'Cancel',
          });
          if (!fallbackToFree || !isMountedRef.current) return;
        }
      }
      if (!isMountedRef.current) return;

      const newSession = createActiveRunSession({
        sessionId: createRecordedRunId(),
        uid: profile.uid,
        mode: courseRef ? 'course' : 'free',
        courseRef,
        homePrivacyTrimEnabled,
        routeSnapEnabled: Boolean(courseRef && routeSnapEnabled),
        calibratedAtMs: calibration.isReady ? calibration.updatedAtMs || Date.now() : undefined,
      });
      checkpointTriggerRef.current = createCheckpointTriggerState();
      setCheckpointStatuses({});

      segmentStartFloorMsRef.current = newSession.startedAtMs - 2000;
      lastRawTimestampRef.current = 0;
      updateSession(newSession);
      setNowTickMs(newSession.startedAtMs);
      if (preStartPos) {
        centerMapOn(preStartPos.lat, preStartPos.lon, 17);
      }
      setPhase('live');

      await persistSnapshotLatest(newSession);
      if (
        !isMountedRef.current ||
        sessionRef.current?.sessionId !== newSession.sessionId ||
        sessionRef.current?.status !== 'recording' ||
        phaseRef.current !== 'live'
      ) {
        return;
      }
      await startNativeTracking(newSession);
    } finally {
      transitionLockRef.current = false;
    }
  };

  const handleResumeRecoveredDraft = async () => {
    if (!recoveredDraft || transitionLockRef.current) return;
    transitionLockRef.current = true;
    try {
      geo.stopTracking();
      hasAutoCenteredRef.current = false;
      mapReadyForFreeCenterRef.current = false;
      lastNotificationAtRef.current = 0;
      prevCorridorChainageRef.current = undefined;
      drainCoordinatorRef.current.reset();
      setLiveTrackingError(null);
      setSplitsOpen(false);

      // Normalize crash downtime as paused at the last recorded timestamp so dead crash hours
      // are never counted toward active elapsed time or resting calorie expenditure.
      const crashPausedAtMs =
        recoveredDraft.updatedAtMs || recoveredDraft.lastAcceptedAtMs || Date.now();
      const normalizedPaused = pauseActiveRun(recoveredDraft, crashPausedAtMs);
      segmentStartFloorMsRef.current = crashPausedAtMs;
      lastRawTimestampRef.current = recoveredDraft.lastAcceptedAtMs || 0;

      if (normalizedPaused.courseRef) {
        setRecoveredCourseRef(normalizedPaused.courseRef);
        setSelectedCourseKey(
          buildCourseKey(
            normalizedPaused.courseRef.raceId,
            normalizedPaused.courseRef.distanceId,
          ),
        );
      } else {
        setRecoveredCourseRef(null);
        setSelectedCourseKey('');
      }

      setHomePrivacyTrimEnabled(normalizedPaused.homePrivacyTrimEnabled);
      updateSession(normalizedPaused);
      setRecoveredDraft(null);
      setNowTickMs(crashPausedAtMs);
      setPhase('live');
      await persistSnapshotLatest(normalizedPaused);
    } finally {
      transitionLockRef.current = false;
    }
  };

  const handleDiscardRecoveredDraft = async () => {
    if (transitionLockRef.current) return;
    transitionLockRef.current = true;
    try {
      const ok = await confirm({
        title: 'Discard saved run draft?',
        message:
          'This permanently deletes your interrupted GPS track and distance totals from this device.',
        confirmLabel: 'Discard draft',
        cancelLabel: 'Keep draft',
        destructive: true,
      });
      if (!ok) return;
      await RunTracking.stopTracking().catch((err) => {
        console.warn('[RunnerRecordPanel] stop tracking on draft discard failed', err);
      });
      await clearActiveSnapshotSafely(profile.uid);
      setRecoveredDraft(null);
      notify({ tone: 'info', title: 'Draft discarded' });
    } finally {
      transitionLockRef.current = false;
    }
  };

  const handlePauseRun = useCallback(
    async (options?: { notifyUser?: boolean }) => {
      if (transitionLockRef.current) return;
      if (!sessionRef.current || sessionRef.current.status === 'paused') return;
      transitionLockRef.current = true;
      try {
        const flushed = await stopAndFlushActiveSession();
        if (!flushed || flushed.status === 'paused') return;
        const nowMs = Date.now();
        const paused = pauseActiveRun(flushed, nowMs);
        updateSession(paused);
        setNowTickMs(paused.pausedAtMs ?? nowMs);
        await persistSnapshotLatest(paused);
        if (options?.notifyUser) {
          notify({ tone: 'info', title: 'Run paused' });
        }
      } finally {
        transitionLockRef.current = false;
      }
    },
    [notify, persistSnapshotLatest, stopAndFlushActiveSession, updateSession],
  );

  const handleResumeRun = useCallback(async () => {
    if (transitionLockRef.current || !isMountedRef.current) return;
    const current = sessionRef.current;
    if (!current || current.status === 'recording') return;
    transitionLockRef.current = true;
    try {
      const now = Date.now();
      const resumed = resumeActiveRun(current, now);
      segmentStartFloorMsRef.current = Math.max(current.lastAcceptedAtMs || 0, now - 2000);
      lastRawTimestampRef.current = Math.max(
        lastRawTimestampRef.current,
        current.lastAcceptedAtMs || 0,
      );
      drainCoordinatorRef.current.reset();
      autoFollowLiveRef.current = true;
      setAutoFollowLive(true);
      updateSession(resumed);
      setNowTickMs(now);
      setLiveTrackingError(null);
      await persistSnapshotLatest(resumed);
      if (
        !isMountedRef.current ||
        sessionRef.current?.sessionId !== resumed.sessionId ||
        sessionRef.current?.status !== 'recording' ||
        phaseRef.current !== 'live'
      ) {
        return;
      }
      await startNativeTracking(resumed);
    } finally {
      transitionLockRef.current = false;
    }
  }, [persistSnapshotLatest, startNativeTracking, updateSession]);

  handlePauseRunRef.current = handlePauseRun;

  const handleDiscardLiveOrSummaryRun = useCallback(async () => {
    if (transitionLockRef.current) return;
    transitionLockRef.current = true;
    try {
      const ok = await confirm({
        title: 'Discard this recorded run?',
        message:
          'Your recorded distance, splits, and GPS track for this session will be deleted and cannot be recovered.',
        confirmLabel: 'Discard run',
        cancelLabel: 'Keep run',
        destructive: true,
      });
      if (!ok) return;
      await resetToSetup();
      await clearActiveSnapshotSafely(profile.uid);
      notify({ tone: 'info', title: 'Run discarded' });
    } finally {
      transitionLockRef.current = false;
    }
  }, [clearActiveSnapshotSafely, confirm, notify, profile.uid, resetToSetup]);

  const handleFinishRun = async () => {
    if (transitionLockRef.current) return;
    let initial = sessionRef.current;
    if (!initial) return;

    transitionLockRef.current = true;
    try {
      if (initial.status === 'recording' && initial.movingTimeMs < MIN_SERVER_MOVING_TIME_MS) {
        let preCheck: { bufferedFixes: NativeRunFix[]; minLastTimestampMs: number } = {
          bufferedFixes: [],
          minLastTimestampMs: lastRawTimestampRef.current,
        };
        let preCheckFixes: NativeRunFix[] = [];
        try {
          preCheck = await drainCoordinatorRef.current.beginStopDrain(
            fetchNativeBufferedFixes,
            () => lastRawTimestampRef.current,
            (err) => console.warn('[RunnerRecordPanel] pre-finish buffered fix drain failed', err),
          );
        } finally {
          preCheckFixes = drainCoordinatorRef.current.completeDrainAndTakeFixes(
            preCheck.bufferedFixes,
          );
        }
        const refreshed = sessionRef.current;
        if (refreshed) {
          initial = flushQueuedFixesIntoSession(
            refreshed,
            preCheckFixes,
            preCheck.minLastTimestampMs,
          );
        }
      }

      if (initial.movingTimeMs < MIN_SERVER_MOVING_TIME_MS) {
        const discardShort = await confirm({
          title: 'Run is under 10 seconds',
          message:
            'Verified runs require at least 10 seconds of active moving time. Keep recording to reach 10 seconds, or discard this short session.',
          confirmLabel: 'Discard session',
          cancelLabel: 'Keep recording',
          destructive: true,
        });
        if (discardShort) {
          await resetToSetup();
          await clearActiveSnapshotSafely(profile.uid);
          notify({ tone: 'info', title: 'Short session discarded' });
        }
        return;
      }

      const flushed = await stopAndFlushActiveSession();
      if (!flushed) return;
      const nowMs = Date.now();
      const paused = pauseActiveRun(flushed, nowMs);
      updateSession(paused);
      await persistSnapshotLatest(paused);

      const elapsedTimeMs = computeActiveElapsedTimeMs(paused, nowMs);
      const initialSummary = buildSummaryComputation({
        runId: paused.sessionId,
        mode: paused.mode,
        courseRef: paused.courseRef,
        startedAtMs: paused.startedAtMs,
        finishedAtMs: nowMs,
        elapsedTimeMs,
        movingTimeMs: paused.movingTimeMs,
        clientDistanceM: paused.distanceM,
        homePrivacyTrimEnabled: paused.homePrivacyTrimEnabled,
        points: paused.points,
        elevationSource: 'gps',
        fallbackElevationGainM: paused.elevationGainM,
        fallbackElevationLossM: paused.elevationLossM,
        weightKg: profile.weightKg,
      });

      const myEnrichGen = ++enrichmentGenRef.current;
      setSummaryTitle(
        buildDefaultRunTitle(paused.mode, paused.courseRef, new Date(paused.startedAtMs)),
      );
      setSummaryPrivacy('private');
      setSummaryTitleError(null);
      setSaveError(null);
      setSummaryData(initialSummary);
      setEnrichingSummary(true);
      setPhase('summary');

      void (async () => {
        let timeoutId: number | undefined;
        try {
          const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
          const offlineFallbackSampler = () =>
            Promise.resolve(new Array<number | null>(paused.points.length).fill(null));
          const timed = await Promise.race([
            enrichRunTrackElevation(paused.points, isOffline ? offlineFallbackSampler : undefined),
            new Promise<null>((resolve) => {
              timeoutId = window.setTimeout(() => resolve(null), 3500);
            }),
          ]);
          const enriched =
            timed ?? (await enrichRunTrackElevation(paused.points, offlineFallbackSampler));
          if (enrichmentGenRef.current !== myEnrichGen || phaseRef.current !== 'summary') return;

          setSummaryData((prev) =>
            prev
              ? buildSummaryComputation({
                  runId: prev.runId,
                  requestId: prev.requestId,
                  mode: prev.mode,
                  courseRef: prev.courseRef,
                  startedAtMs: Date.parse(prev.startedAt),
                  finishedAtMs: Date.parse(prev.finishedAt),
                  elapsedTimeMs: prev.elapsedTimeMs,
                  movingTimeMs: prev.movingTimeMs,
                  clientDistanceM: prev.clientDistanceM,
                  homePrivacyTrimEnabled: prev.homePrivacyTrimEnabled,
                  points: enriched.points,
                  elevationSource: enriched.elevationSource,
                  fallbackElevationGainM: enriched.elevationGainM,
                  fallbackElevationLossM: enriched.elevationLossM,
                  weightKg: profileWeightRef.current,
                })
              : prev,
          );
        } catch (err) {
          console.warn('[RunnerRecordPanel] summary elevation enrichment failed', err);
        } finally {
          if (timeoutId !== undefined) {
            window.clearTimeout(timeoutId);
          }
          if (enrichmentGenRef.current === myEnrichGen) {
            setEnrichingSummary(false);
          }
        }
      })();
    } finally {
      transitionLockRef.current = false;
    }
  };
  handleFinishRunRef.current = handleFinishRun;

  const handleResumeFromSummary = useCallback(() => {
    if (!sessionRef.current || savingRun) return;
    enrichmentGenRef.current += 1;
    setEnrichingSummary(false);
    hasAutoCenteredRef.current = false;
    mapReadyForFreeCenterRef.current = false;
    setSummaryData(null);
    setSaveError(null);
    setSummaryTitleError(null);
    setPhase('live');
  }, [savingRun]);

  const handleExportGpx = () => {
    if (!summaryData) return;
    if (summaryData.trimmedPoints.length === 0) {
      notify({
        tone: 'info',
        title: 'No GPX points to export',
        message: summaryData.homePrivacyTrimEnabled
          ? 'Runs under 450 m are fully inside the 200 m privacy zone, so GPS coordinates are omitted.'
          : 'No GPS track points were captured for this session.',
      });
      return;
    }

    const title = summaryTitle.trim() || 'RacePulsePH Recorded Run';
    const xml = buildRunGpxXml({
      title,
      startedAt: summaryData.startedAt,
      points: summaryData.trimmedPoints,
      privacyTrimApplied: summaryData.homePrivacyTrimEnabled,
    });
    const blob = new Blob([xml], { type: 'application/gpx+xml' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${slugifyFilename(title)}.gpx`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    notify({ tone: 'success', title: 'GPX track exported' });
  };

  const handleSaveRun = async () => {
    if (!summaryData || savingRun) return;
    const trimmedTitle = summaryTitle.trim();
    if (!trimmedTitle || trimmedTitle.length > 120) {
      setSummaryTitleError('Enter a run title between 1 and 120 characters.');
      return;
    }
    if (
      summaryData.trimmedPoints.length === 0 &&
      (!summaryData.homePrivacyTrimEnabled || summaryData.clientDistanceM > 500)
    ) {
      setSaveError(
        'Cannot save run without at least 2 GPS track points unless short privacy trim (<= 500 m) applies.',
      );
      return;
    }

    setSummaryTitleError(null);
    setSaveError(null);
    setSavingRun(true);

    const completeInput: CompleteRecordedRunInput = {
      requestId: summaryData.requestId,
      runId: summaryData.runId,
      mode: summaryData.mode,
      privacy: summaryPrivacy,
      title: trimmedTitle,
      startedAt: summaryData.startedAt,
      finishedAt: summaryData.finishedAt,
      movingTimeMs: summaryData.movingTimeMs,
      clientDistanceM: summaryData.clientDistanceM,
      trimmedHeadM: summaryData.trimmedHeadM,
      trimmedTailM: summaryData.trimmedTailM,
      homePrivacyTrimEnabled: summaryData.homePrivacyTrimEnabled,
      ...(summaryData.courseRef ? { courseRef: summaryData.courseRef } : {}),
      trackPoints: summaryData.trimmedPoints,
    };

    try {
      const preparedInput = await prepareCompleteRecordedRunInput(completeInput);
      try {
        const outcome = await completeRecordedRunWithOutcome(preparedInput);
        const savedRun = outcome.run;
        await clearActiveSnapshotSafely(profile.uid);
        const xpSummary =
          typeof outcome.xpEarned === 'number' && outcome.xpEarned > 0
            ? outcome.xpBreakdown && outcome.xpBreakdown.speedBonusXp > 0
              ? ` · +${outcome.xpEarned} XP (+${outcome.xpBreakdown.baseDistanceXp} dist, +${outcome.xpBreakdown.speedBonusXp} pace)`
              : ` · +${outcome.xpEarned} XP`
            : '';
        notify({
          tone: 'success',
          title: 'Run saved',
          message: `${(savedRun.distanceM / 1000).toFixed(2)} km logged to your activity feed${xpSummary}.`,
        });
        onRunSaved?.(savedRun, outcome);
        await resetToSetup();
      } catch (err) {
        const apiErr =
          err instanceof CommunityRunApiError
            ? err
            : new CommunityRunApiError(
                err instanceof Error && err.message ? err.message : 'Unable to save run.',
                0,
                { retryable: true },
              );

        if (apiErr.retryable) {
          const { trackPoints: _omitPoints, ...payloadMeta } = preparedInput;
          const pendingEntry: PendingRunUpload = {
            requestId: preparedInput.requestId ?? summaryData.requestId,
            runId: preparedInput.runId,
            uid: profile.uid,
            payload: { ...payloadMeta, storageUploadSettled: true } as Record<string, unknown>,
            trimmedTrackPoints: preparedInput.trackPoints,
            createdAt: new Date().toISOString(),
            attempts: 1,
            lastError: apiErr.message,
          };
          await savePendingRunUpload(pendingEntry);
          await clearActiveSnapshotSafely(profile.uid);
          notify({
            tone: 'info',
            title: 'Saved offline to pending queue',
            message: 'Your run is stored safely on this device and ready to sync when online.',
          });
          await resetToSetup();
        } else {
          setSaveError(apiErr.message);
        }
      }
    } catch (prepErr) {
      setSaveError(
        prepErr instanceof Error && prepErr.message ? prepErr.message : 'Unable to save run.',
      );
    } finally {
      setSavingRun(false);
    }
  };

  const handleRetryPendingSync = async () => {
    if (syncingPending || pendingUploads.length === 0) return;
    setSyncingPending(true);
    setPendingError(null);
    let syncedCount = 0;

    try {
      for (const item of pendingUploads) {
        const rawPayload = item.payload as Partial<CompleteRecordedRunInput>;
        const trackPoints =
          item.trimmedTrackPoints.length > 0
            ? item.trimmedTrackPoints
            : (rawPayload.trackPoints ?? []);
        const input: CompleteRecordedRunInput = {
          requestId: item.requestId,
          runId: item.runId,
          mode: rawPayload.mode ?? 'free',
          privacy: rawPayload.privacy ?? 'private',
          title: rawPayload.title || 'Recorded Run',
          startedAt: rawPayload.startedAt || item.createdAt,
          finishedAt: rawPayload.finishedAt || new Date().toISOString(),
          movingTimeMs: Number(rawPayload.movingTimeMs ?? MIN_SERVER_MOVING_TIME_MS),
          clientDistanceM: Number(rawPayload.clientDistanceM ?? 0),
          trimmedHeadM: Number(rawPayload.trimmedHeadM ?? 0),
          trimmedTailM: Number(rawPayload.trimmedTailM ?? 0),
          homePrivacyTrimEnabled: Boolean(rawPayload.homePrivacyTrimEnabled ?? true),
          ...(rawPayload.courseRef ? { courseRef: rawPayload.courseRef } : {}),
          ...(rawPayload.trackStoragePath ? { trackStoragePath: rawPayload.trackStoragePath } : {}),
          storageUploadSettled: true,
          trackPoints,
        };

        try {
          const outcome = await completeRecordedRunWithOutcome(input);
          await removePendingRunUpload(profile.uid, item.requestId);
          syncedCount += 1;
          onRunSaved?.(outcome.run, outcome);
        } catch (err) {
          const apiErr =
            err instanceof CommunityRunApiError
              ? err
              : new CommunityRunApiError(
                  err instanceof Error && err.message ? err.message : 'Pending sync failed.',
                  0,
                  { retryable: true },
                );

          await savePendingRunUpload({
            ...item,
            attempts: item.attempts + 1,
            lastError: apiErr.message,
          });
          setPendingError(apiErr.message);
          notify({
            tone: 'error',
            title: apiErr.retryable ? 'Sync paused' : 'Run upload rejected',
            message: apiErr.message,
          });
          if (!apiErr.retryable) {
            continue;
          }
          break;
        }
      }

      const remaining = await listPendingRunUploads(profile.uid);
      setPendingUploads(remaining);
      if (syncedCount > 0 && remaining.length === 0) {
        notify({
          tone: 'success',
          title: syncedCount === 1 ? 'Pending run synced' : `${syncedCount} pending runs synced`,
        });
      }
    } finally {
      setSyncingPending(false);
    }
  };

  const handleDeletePendingUpload = async (item: PendingRunUpload) => {
    const runTitle =
      typeof item.payload.title === 'string' && item.payload.title.trim()
        ? item.payload.title.trim()
        : 'this queued run';
    const ok = await confirm({
      title: 'Remove queued upload?',
      message: `Remove "${runTitle}" from the local upload queue? It has not been saved to the cloud yet.`,
      confirmLabel: 'Remove upload',
      cancelLabel: 'Keep in queue',
      destructive: true,
    });
    if (!ok) return;
    await removePendingRunUpload(profile.uid, item.requestId);
    setPendingUploads((prev) => prev.filter((p) => p.requestId !== item.requestId));
    setPendingError(null);
    notify({ tone: 'info', title: 'Removed from upload queue' });
  };

  useAndroidBackHandler(phase === 'live' || phase === 'summary', () => {
    if (savingRun || enrichingSummary) {
      return true;
    }
    if (phase === 'live') {
      if (transitionLockRef.current) {
        return true;
      }
      if (sessionRef.current?.status === 'recording') {
        void handlePauseRun({ notifyUser: true });
        return true;
      }
      void handleDiscardLiveOrSummaryRun();
      return true;
    }
    if (phase === 'summary') {
      handleResumeFromSummary();
      return true;
    }
    return false;
  });

  // Live telemetry derived values (primitive deps avoid 1 Hz GeoJSON churn)
  const liveElapsedMs = session ? computeActiveElapsedTimeMs(session, nowTickMs) : 0;
  const liveAvgPaceSecPerKm =
    session && session.distanceM >= 10 && session.movingTimeMs > 0
      ? (session.movingTimeMs / 1000 / session.distanceM) * 1000
      : null;
  const gpsCur = session?.gpsFilter.current;
  const gpsCurLat = gpsCur?.lat;
  const gpsCurLon = gpsCur?.lon;
  const gpsCurAcc = gpsCur?.accuracyM;
  const gpsCurHeading = gpsCur?.headingDeg;
  const gpsCurUpdatedAt = gpsCur?.updatedAtMs ?? 0;
  const liveCurrentSpeed = gpsCur?.speedMps ?? null;
  const liveCurrentPaceSecPerKm =
    liveCurrentSpeed !== null && liveCurrentSpeed >= 0.45 ? 1000 / liveCurrentSpeed : null;
  const isGpsStale =
    session?.status === 'recording' && gpsCurUpdatedAt > 0 && nowTickMs - gpsCurUpdatedAt > 15_000;

  const liveSplits = useMemo(
    () => (session?.points ? computePerKmSplits(session.points, profile.weightKg) : []),
    [session?.points, profile.weightKg],
  );
  const liveBreadcrumbPoints = useMemo(
    () => (session?.points ? session.points.map((pt) => ({ lat: pt.lat, lon: pt.lon })) : []),
    [session?.points],
  );
  const sessionMode = session?.mode;
  const sessionWasOnCourse = session?.wasOnCourse;
  const effectiveLiveHeadingDeg = fusedHeading.headingDeg ?? gpsCurHeading ?? null;

  const liveCorridor = useMemo(() => {
    if (sessionMode !== 'course' || !courseRoute || gpsCurLat === undefined || gpsCurLon === undefined) {
      return null;
    }
    return computeRunnerLocationRelativeToRoute(
      courseRoute,
      gpsCurLat,
      gpsCurLon,
      courseMarkers,
      undefined,
      {
        accuracyM: gpsCurAcc,
        previousChainageM: prevCorridorChainageRef.current,
        headingDeg: effectiveLiveHeadingDeg,
        wasOnCourse: sessionWasOnCourse,
      },
    );
  }, [
    sessionMode,
    courseRoute,
    courseMarkers,
    gpsCurLat,
    gpsCurLon,
    gpsCurAcc,
    effectiveLiveHeadingDeg,
    sessionWasOnCourse,
  ]);

  useEffect(() => {
    prevCorridorChainageRef.current = liveCorridor?.chainageM;
  }, [liveCorridor?.chainageM]);

  const liveGpsPosition = useMemo(() => {
    if (gpsCurLat === undefined || gpsCurLon === undefined || gpsCurAcc === undefined) {
      return null;
    }
    const isSnapped = Boolean(
      sessionMode === 'course' && routeSnapEnabled && liveCorridor?.onCourse,
    );
    const isOffRoute = Boolean(
      sessionMode === 'course' && liveCorridor && !liveCorridor.onCourse,
    );
    return {
      lat: isSnapped ? liveCorridor!.snappedLat : gpsCurLat,
      lon: isSnapped ? liveCorridor!.snappedLon : gpsCurLon,
      accuracyM: gpsCurAcc,
      headingDeg:
        effectiveLiveHeadingDeg ?? (isSnapped ? liveCorridor?.routeTangentDeg ?? null : null),
      isStale: isGpsStale,
      routeSnapped: isSnapped,
      offRoute: isOffRoute,
      headingSource: fusedHeading.source,
    };
  }, [
    gpsCurLat,
    gpsCurLon,
    gpsCurAcc,
    sessionMode,
    routeSnapEnabled,
    liveCorridor,
    effectiveLiveHeadingDeg,
    isGpsStale,
    fusedHeading.source,
  ]);

  const liveTrailSegments = useMemo(
    () => buildLiveTrailSegments(session?.points ?? [], liveGpsPosition),
    [session?.points, liveGpsPosition],
  );

  const liveCheckpoints = useMemo<LiveCheckpointStatusItem[]>(() => {
    if (sessionMode !== 'course') return [];
    const seen = new Set<string>();
    return [...courseMarkers]
      .filter((m) => Boolean(m.timingCheckpointId))
      .sort((a, b) => a.chainageM - b.chainageM)
      .filter((m) => {
        const id = m.timingCheckpointId!;
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      })
      .map((m) => {
        const id = m.timingCheckpointId!;
        const rec = checkpointStatuses[id];
        return {
          checkpointId: id,
          label: m.name,
          chainageM: m.chainageM,
          status: rec ? rec.status : 'upcoming',
          passedAtMs: rec?.passedAtMs,
        };
      });
  }, [sessionMode, courseMarkers, checkpointStatuses]);

  const compassHudProps = useMemo(
    () => ({
      headingDeg: fusedHeading.headingDeg ?? (phase === 'live' ? gpsCurHeading ?? null : geo.position?.headingDeg ?? null),
      source: fusedHeading.source,
      needsCalibration: fusedHeading.needsCalibration,
      permissionState: deviceCompass.permissionState,
      onRequestPermission:
        deviceCompass.permissionState === 'prompt'
          ? () => {
              void deviceCompass.requestPermission();
            }
          : undefined,
    }),
    [
      fusedHeading.headingDeg,
      fusedHeading.source,
      fusedHeading.needsCalibration,
      phase,
      gpsCurHeading,
      geo.position?.headingDeg,
      deviceCompass,
    ],
  );

  const setupGpsPosition = useMemo(() => {
    if (!geo.position) return null;
    const snapPreview = Boolean(
      courseRoute && routeSnapEnabled && calibration.routeAligned && calibration.snappedLat !== null && calibration.snappedLon !== null,
    );
    return {
      lat: snapPreview ? calibration.snappedLat! : geo.position.lat,
      lon: snapPreview ? calibration.snappedLon! : geo.position.lon,
      accuracyM: geo.position.accuracyM,
      headingDeg: fusedHeading.headingDeg ?? geo.position.headingDeg ?? null,
      isStale: geo.position.isStale,
      routeSnapped: snapPreview,
      offRoute: Boolean(courseRoute && calibration.offRouteMeters !== null && !calibration.routeAligned),
      headingSource: fusedHeading.source,
    };
  }, [geo.position, courseRoute, routeSnapEnabled, calibration, fusedHeading]);

  // Push throttled live status snapshots to paired Wear OS watches while recording.
  useEffect(() => {
    if (!wearConnected || phase !== 'live' || !session) return;
    const now = Date.now();
    if (now - lastWearSyncAtRef.current < 1500) return;
    lastWearSyncAtRef.current = now;
    void WearSync.syncLiveState({
      status: session.status,
      elapsedMs: liveElapsedMs,
      distanceM: session.distanceM,
      paceSecPerKm: liveCurrentPaceSecPerKm ?? liveAvgPaceSecPerKm,
      headingDeg: liveGpsPosition?.headingDeg ?? null,
      onCourse: liveCorridor?.onCourse ?? true,
      offRouteMeters: liveCorridor?.offRouteMeters ?? null,
      calibrated: calibration.isReady,
      nextCheckpointLabel: liveCorridor?.nextMarker?.name ?? null,
      nextCheckpointDistM: liveCorridor?.nextMarkerDistanceAlongM ?? null,
      passedCheckpointIds: Object.keys(checkpointStatuses),
    }).catch(() => {});
  }, [
    wearConnected,
    phase,
    session,
    liveElapsedMs,
    liveCurrentPaceSecPerKm,
    liveAvgPaceSecPerKm,
    liveGpsPosition?.headingDeg,
    liveCorridor,
    calibration.isReady,
    checkpointStatuses,
  ]);

  const mapSelection = useMemo<RouteSelectionState>(() => {
    if (liveCorridor && courseRoute) {
      return {
        chainageM: liveCorridor.chainageM,
        passNumber: liveCorridor.passNumber,
        segmentIndex: 0,
        pointIndex: 0,
        latitude: liveGpsPosition?.lat ?? courseRoute.points[0]?.latitude ?? 14.55,
        longitude: liveGpsPosition?.lon ?? courseRoute.points[0]?.longitude ?? 121.05,
        elevation: liveCorridor.nearestElevationM,
        gradePct: liveCorridor.nearestGradePct,
      };
    }
    const first = courseRoute?.points[0];
    return {
      chainageM: 0,
      passNumber: 1,
      segmentIndex: 0,
      pointIndex: 0,
      latitude: first?.latitude ?? liveGpsPosition?.lat ?? 14.55,
      longitude: first?.longitude ?? liveGpsPosition?.lon ?? 121.05,
    };
  }, [liveCorridor, courseRoute, liveGpsPosition]);

  const gnssBadge = classifyRecordGnssStatus(geo.status, geo.position);
  const isCheckingGnss = geo.status === 'locating' || geo.status === 'active';

  const pillClasses =
    gnssBadge.tone === 'emerald'
      ? 'border-emerald-600/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
      : gnssBadge.tone === 'amber'
        ? 'border-amber-600/35 bg-amber-500/10 text-amber-900 dark:text-amber-300'
        : gnssBadge.tone === 'red'
          ? 'border-red-600/35 bg-red-500/10 text-red-800 dark:text-red-300'
          : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)]';

  const sortedMapRoutes = useMemo(
    () => sortRunnerMapCourses(publishedRoutes, registeredRaceIds),
    [publishedRoutes, registeredRaceIds],
  );

  const courseOptions = useMemo<SelectOption[]>(() => {
    const opts: SelectOption[] = [
      {
        value: '',
        label: 'Free Run (anywhere)',
        sublabel: 'Open map tracking without a fixed race route',
      },
    ];

    const seenKeys = new Set<string>(['']);
    for (const entry of sortedMapRoutes) {
      const key = buildCourseKey(entry.raceId, entry.distanceId);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const km = (
        (entry.measuredDistanceM > 0 ? entry.measuredDistanceM : entry.advertisedKm * 1000) / 1000
      ).toFixed(2);
      opts.push({
        value: key,
        label: `${entry.raceName} (${entry.distanceLabel})`,
        sublabel: `${entry.region} · ${km} km`,
        badge:
          entry.elevationStatus === 'unavailable'
            ? undefined
            : `+${Math.round(entry.elevationGainM)} m`,
      });
    }

    if (preselectedCourse) {
      const preKey = buildCourseKey(preselectedCourse.raceId, preselectedCourse.distanceId);
      if (!seenKeys.has(preKey)) {
        opts.push({
          value: preKey,
          label: preselectedCourse.label,
          sublabel: 'Selected route',
        });
      }
    }

    return opts;
  }, [sortedMapRoutes, preselectedCourse]);

  const { weightKgUsed, usedReferenceWeight } = resolveCalorieWeightKg(profile.weightKg);
  const hasWeight = !usedReferenceWeight;
  const weightLabel = hasWeight ? `${weightKgUsed} kg` : '65 kg reference';

  const handleUserPanMap = useCallback(() => {
    if (autoFollowLiveRef.current) {
      autoFollowLiveRef.current = false;
      setAutoFollowLive(false);
    }
  }, []);

  const handleToggleSplits = useCallback(() => {
    setSplitsOpen((open) => !open);
  }, []);

  const handleMapFirstCameraReady = useCallback(() => {
    if (!mapReadyForFreeCenterRef.current) {
      mapReadyForFreeCenterRef.current = true;
      const cur = sessionRef.current;
      if (cur?.gpsFilter.current && (autoFollowLiveRef.current || !hasAutoCenteredRef.current)) {
        hasAutoCenteredRef.current = true;
        centerMapOn(cur.gpsFilter.current.lat, cur.gpsFilter.current.lon, 17);
      }
    }
  }, [centerMapOn]);

  const handleLiveLocateMe = useCallback(() => {
    autoFollowLiveRef.current = true;
    setAutoFollowLive(true);
    if (liveGpsPosition) {
      centerMapOn(liveGpsPosition.lat, liveGpsPosition.lon, 17);
    } else if (sessionRef.current?.status === 'paused') {
      notify({
        tone: 'info',
        title: 'Run is paused',
        message: 'Tap Resume to keep updating your location on the map.',
      });
    } else {
      notify({
        tone: 'info',
        title: 'Finding your location',
        message: 'Waiting for your device location to center the map.',
      });
    }
  }, [centerMapOn, liveGpsPosition, notify]);

  const handleLiveCenterOnUser = useCallback(() => {
    autoFollowLiveRef.current = true;
    setAutoFollowLive(true);
    if (!liveGpsPosition) return;
    centerMapOn(liveGpsPosition.lat, liveGpsPosition.lon, 17);
  }, [centerMapOn, liveGpsPosition]);

  const handleEnableLocationLive = useCallback(() => {
    void handleEnableLocation('live');
  }, [handleEnableLocation]);

  const handlePauseRunClick = useCallback(() => {
    void handlePauseRun();
  }, [handlePauseRun]);

  const handleResumeRunClick = useCallback(() => {
    void handleResumeRun();
  }, [handleResumeRun]);

  const handleFinishRunClick = useCallback(() => {
    void handleFinishRunRef.current?.();
  }, []);

  const handleDiscardRunClick = useCallback(() => {
    void handleDiscardLiveOrSummaryRun();
  }, [handleDiscardLiveOrSummaryRun]);

  if (phase === 'live' && session) {
    return (
      <RecordLiveView
        session={session}
        theme={mapStyleTheme}
        onToggleMapTheme={setMapStyleTheme}
        mapRoute={session.mode === 'course' && courseRoute ? courseRoute : emptyFreeRunRoute}
        routeIdentityKey={
          session.mode === 'course' && loadedCourse
            ? loadedCourse.id
            : `free-run-${session.sessionId}`
        }
        markers={session.mode === 'course' ? courseMarkers : []}
        selection={mapSelection}
        provenance={session.mode === 'course' ? loadedCourse?.mapLayerProvenance : undefined}
        courseScopeId={
          session.mode === 'course' && loadedCourse
            ? `${loadedCourse.raceId}_${loadedCourse.distanceId}`
            : undefined
        }
        liveGpsPosition={liveGpsPosition}
        headingUpMode={headingUpMode}
        onToggleHeadingUp={setHeadingUpMode}
        compassHud={compassHudProps}
        routeSnapEnabled={routeSnapEnabled}
        onToggleRouteSnap={setRouteSnapEnabled}
        liveCheckpoints={liveCheckpoints}
        pendingCheckpointCount={pendingCheckpointCount}
        wearConnected={wearConnected}
        onRecalibrateLive={handleRecalibrateLive}
        liveBreadcrumbPoints={liveBreadcrumbPoints}
        liveTrailSegments={liveTrailSegments}
        isAutoFollowing={autoFollowLive}
        is3DEnabled={is3DEnabled}
        onToggle3D={setIs3DEnabled}
        onUserPanMap={handleUserPanMap}
        liveCorridor={liveCorridor}
        liveTrackingError={liveTrackingError}
        liveElapsedMs={liveElapsedMs}
        liveAvgPaceSecPerKm={liveAvgPaceSecPerKm}
        liveCurrentPaceSecPerKm={liveCurrentPaceSecPerKm}
        liveSplits={liveSplits}
        splitsOpen={splitsOpen}
        onToggleSplits={handleToggleSplits}
        flyToTrigger={flyToTrigger}
        onMapFirstCameraReady={handleMapFirstCameraReady}
        onLocateMe={handleLiveLocateMe}
        onCenterOnUser={handleLiveCenterOnUser}
        onEnableLocation={handleEnableLocationLive}
        onPauseRun={handlePauseRunClick}
        onResumeRun={handleResumeRunClick}
        onFinishRun={handleFinishRunClick}
        onDiscardRun={handleDiscardRunClick}
      />
    );
  }

  if (phase === 'summary' && summaryData) {
    return (
      <RecordSummaryView
        baseId={baseId}
        summaryData={summaryData}
        summaryTitleId={summaryTitleId}
        summaryTitleErrorId={summaryTitleErrorId}
        summaryTitle={summaryTitle}
        summaryTitleError={summaryTitleError}
        summaryPrivacy={summaryPrivacy}
        enrichingSummary={enrichingSummary}
        savingRun={savingRun}
        saveError={saveError}
        onChangeTitle={(next) => {
          setSummaryTitle(next);
          if (summaryTitleError) setSummaryTitleError(null);
        }}
        onChangePrivacy={setSummaryPrivacy}
        onExportGpx={handleExportGpx}
        onResumeRun={handleResumeFromSummary}
        onDiscardRun={() => void handleDiscardLiveOrSummaryRun()}
        onSaveRun={() => void handleSaveRun()}
      />
    );
  }

  const setupGpsDotClass =
    readiness && (!readiness.locationEnabled || readiness.locationPermission === 'denied')
      ? 'bg-red-600 dark:bg-red-400'
      : geo.position
        ? 'bg-emerald-600 dark:bg-emerald-400'
        : geo.status === 'locating'
          ? 'bg-amber-500 dark:bg-amber-400'
          : 'bg-zinc-400 dark:bg-zinc-500';

  const setupNeedsLocationEnable = Boolean(
    (readiness && (!readiness.locationEnabled || readiness.locationPermission !== 'granted')) ||
      (!readiness && !geo.position && geo.status !== 'locating'),
  );

  const activeRunTitle = selectedCatalogEntry
    ? selectedCatalogEntry.raceName
    : selectedCourseKey
      ? 'Selected Race Run'
      : 'Free Run';

  const activeRunDistanceKm = selectedCatalogEntry
    ? (
        (selectedCatalogEntry.measuredDistanceM > 0
          ? selectedCatalogEntry.measuredDistanceM
          : selectedCatalogEntry.advertisedKm * 1000) / 1000
      ).toFixed(2)
    : null;

  const activeRunSubtitle = selectedCatalogEntry
    ? `${selectedCatalogEntry.distanceLabel} · ${activeRunDistanceKm} km`
    : 'Run anywhere from here';

  const setupOverlayText =
    readiness && !readiness.locationEnabled
      ? 'Location off'
      : readiness?.locationPermission === 'denied'
        ? 'Allow location'
        : geo.status === 'locating' && !geo.position
          ? 'Finding you...'
          : selectedCatalogEntry
            ? `${selectedCatalogEntry.raceName} · ${selectedCatalogEntry.distanceLabel}`
            : 'Free Run';

  const setupMapTopOverlay = (
    <div className="rounded-full border border-[var(--border-default)] bg-[var(--surface-card)]/95 pl-3 pr-2 py-1.5 shadow-sm flex items-center gap-2 max-w-[calc(100vw-5.5rem)]">
      <span className={`size-2.5 rounded-full shrink-0 ${setupGpsDotClass}`} aria-hidden="true" />
      <button
        type="button"
        onClick={() => setSheetExpanded(true)}
        className="min-h-8 min-w-0 text-left text-xs font-semibold text-[var(--text-primary)] truncate cursor-pointer"
      >
        {setupOverlayText}
      </button>
      {setupNeedsLocationEnable && (
        <button
          type="button"
          onClick={() => void handleEnableLocation('setup')}
          disabled={readinessLoading}
          className="min-h-8 shrink-0 rounded-full bg-red-700 hover:bg-red-600 px-3 text-xs font-semibold text-white cursor-pointer disabled:opacity-60 transition-colors"
        >
          {readinessLoading
            ? 'Checking...'
            : readiness && !readiness.locationEnabled
              ? 'Turn on'
              : 'Allow'}
        </button>
      )}
    </div>
  );

  const inlineMapRoutes = sortedMapRoutes.slice(0, 12);

  const handleSheetHandlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    sheetDragStartYRef.current = e.clientY;
  };

  const handleSheetHandlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const startY = sheetDragStartYRef.current;
    sheetDragStartYRef.current = null;
    if (startY === null) return;
    const dy = e.clientY - startY;
    if (dy > 28) {
      setSheetExpanded(false);
    } else if (dy < -28) {
      setSheetExpanded(true);
    } else {
      setSheetExpanded((prev) => !prev);
    }
  };

  return (
    <div className="relative flex-1 min-h-0 h-full w-full overflow-hidden bg-[var(--surface-page)]">
      {/* Unobstructed Full-Bleed Map Canvas (Light map by default in light & dark UI modes) */}
      <div className="absolute inset-0">
        <React.Suspense
          fallback={
            <div
              role="status"
              className="grid h-full w-full place-items-center bg-[var(--surface-inset)] text-sm text-[var(--text-secondary)]"
            >
              Loading map...
            </div>
          }
        >
          <RouteMapCanvas
            route={courseRoute ?? emptyFreeRunRoute}
            routeIdentityKey={loadedCourse?.id ?? 'free-run-preview'}
            markers={courseMarkers}
            selection={mapSelection}
            theme={mapStyleTheme}
            onToggleMapTheme={setMapStyleTheme}
            heightClassName="h-full rounded-none! border-0!"
            cursorVisible={false}
            hideHud
            is3DEnabled={is3DEnabled}
            onToggle3D={setIs3DEnabled}
            gpsLivePosition={setupGpsPosition}
            headingUpMode={headingUpMode}
            onToggleHeadingUp={setHeadingUpMode}
            compassHud={compassHudProps}
            locateStatus={geo.status}
            compactControls
            topLeftOverlay={setupMapTopOverlay}
            flyToTrigger={geo.position ? flyToTrigger : null}
            onLocateMe={() => {
              if (geo.position) {
                centerMapOn(geo.position.lat, geo.position.lon, 17);
              } else {
                pendingSetupLocateRef.current = true;
                geo.startTracking();
              }
            }}
            onCenterOnUser={
              geo.position
                ? () => centerMapOn(geo.position!.lat, geo.position!.lon, 17)
                : undefined
            }
            provenance={loadedCourse?.mapLayerProvenance}
            courseScopeId={
              loadedCourse ? `${loadedCourse.raceId}_${loadedCourse.distanceId}` : undefined
            }
          />
        </React.Suspense>
      </div>

      {/* Collapsible Run Sheet Anchored Below the Map */}
      <section
        aria-label="Choose and start a run"
        className="absolute inset-x-0 bottom-0 z-20 md:left-4 md:bottom-4 md:right-auto md:w-[400px] rounded-t-[24px] md:rounded-[24px] border-t md:border border-[var(--border-default)] bg-[var(--surface-card)] shadow-xl pb-[max(0.75rem,var(--rp-safe-bottom))]"
      >
        {/* Drag Handle + Always-Visible Compact Sheet Header */}
        <div
          onPointerDown={handleSheetHandlePointerDown}
          onPointerUp={handleSheetHandlePointerUp}
          className="pt-2 pb-1 px-4 flex justify-center cursor-pointer touch-none select-none"
        >
          <span className="w-10 h-1 rounded-full bg-[var(--border-control)]" aria-hidden="true" />
        </div>

        <div className="px-4 pb-2.5 flex items-center justify-between gap-2.5">
          <div className="min-w-0 flex items-center gap-2.5 flex-1">
            <span
              aria-hidden="true"
              className="size-10 shrink-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] flex items-center justify-center text-red-700 dark:text-red-400"
            >
              {selectedCourseKey ? (
                <Flag className="w-4 h-4" />
              ) : (
                <Navigation className="w-4 h-4" />
              )}
            </span>
            <div className="min-w-0">
              <h2 className="font-display font-semibold text-base leading-tight text-[var(--text-primary)] truncate">
                {activeRunTitle}
              </h2>
              <p className="text-xs text-[var(--text-secondary)] truncate tabular-nums">
                {activeRunSubtitle}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {!sheetExpanded ? (
              <button
                type="button"
                onClick={() => void handleStartRun()}
                disabled={Boolean(selectedCourseKey && courseLoading)}
                className="min-h-11 px-4 rounded-full bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60 transition-colors"
              >
                <Play className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Start</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setSettingsSheetOpen(true)}
                aria-label="Run options and saved maps"
                title="Run options"
                className="min-h-11 min-w-11 rounded-full border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)] inline-flex items-center justify-center cursor-pointer transition-colors"
              >
                <SlidersHorizontal className="w-4 h-4" aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setSheetExpanded((prev) => !prev)}
              aria-expanded={sheetExpanded}
              aria-label={sheetExpanded ? 'Hide run panel to view map' : 'Show run panel'}
              title={sheetExpanded ? 'Minimize sheet' : 'Expand sheet'}
              className="min-h-11 min-w-11 rounded-full border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)] inline-flex items-center justify-center cursor-pointer transition-colors"
            >
              {sheetExpanded ? (
                <ChevronDown className="w-4 h-4" aria-hidden="true" />
              ) : (
                <ChevronUp className="w-4 h-4" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        {/* Collapsible Sheet Body (leaves ~45-55% of map unobstructed even when open) */}
        {sheetExpanded && (
          <div className="max-h-[54dvh] md:max-h-[68dvh] overflow-y-auto overscroll-y-contain rp-runner-scroll px-4 pb-1 space-y-3 border-t border-[var(--border-subtle)] pt-3">
            {recoveryLoaded && recoveredDraft && (
              <section
                aria-labelledby={`${baseId}-recovery-heading`}
                className="rounded-2xl border border-amber-600/45 bg-amber-500/12 p-3 space-y-2"
              >
                <div className="space-y-0.5">
                  <h3
                    id={`${baseId}-recovery-heading`}
                    className="font-display font-semibold text-sm text-amber-950 dark:text-amber-200"
                  >
                    Unfinished Run Found
                  </h3>
                  <p className="text-xs text-amber-900 dark:text-amber-200/90 font-mono tabular-nums">
                    {recoveredDraft.mode === 'course' && recoveredDraft.courseRef
                      ? `${recoveredDraft.courseRef.raceName} (${recoveredDraft.courseRef.distanceLabel})`
                      : 'Free Run'}{' '}
                    · {(recoveredDraft.distanceM / 1000).toFixed(2)} km ·{' '}
                    {formatDuration(recoveredDraft.movingTimeMs)}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleDiscardRecoveredDraft()}
                    className="min-h-11 px-3 rounded-full border border-amber-700/35 bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Discard</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleResumeRecoveredDraft()}
                    className="min-h-11 flex-1 px-4 rounded-full bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <Play className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Continue Run</span>
                  </button>
                </div>
              </section>
            )}

            {recoveryLoaded && pendingUploads.length > 0 && (
              <section
                aria-labelledby={`${baseId}-pending-heading`}
                className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 space-y-0.5">
                    <h3
                      id={`${baseId}-pending-heading`}
                      className="font-display font-semibold text-sm text-[var(--text-primary)] flex items-center gap-2"
                    >
                      <UploadCloud
                        className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0"
                        aria-hidden="true"
                      />
                      <span className="truncate">
                        {pendingUploads.length === 1
                          ? '1 Saved Run Waiting to Upload'
                          : `${pendingUploads.length} Saved Runs Waiting to Upload`}
                      </span>
                    </h3>
                    <p className="text-xs text-[var(--text-secondary)]">
                      {pendingError || 'Runs recorded offline upload once connected.'}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleRetryPendingSync()}
                    disabled={syncingPending}
                    className="min-h-11 px-3.5 rounded-full bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-60 transition-colors"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 shrink-0 ${syncingPending ? 'motion-safe:animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    <span>{syncingPending ? 'Uploading...' : 'Upload'}</span>
                  </button>
                </div>

                <ul className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)]">
                  {pendingUploads.map((item) => {
                    const itemTitle =
                      typeof item.payload.title === 'string' && item.payload.title.trim()
                        ? item.payload.title.trim()
                        : 'Saved Run';
                    const distKm = (Number(item.payload.clientDistanceM ?? 0) / 1000).toFixed(2);
                    return (
                      <li
                        key={item.requestId}
                        className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="font-semibold text-[var(--text-primary)] truncate">{itemTitle}</p>
                          <p className="font-mono tabular-nums text-[var(--text-secondary)]">
                            {distKm} km
                            {item.lastError ? ` · ${item.lastError}` : ''}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleDeletePendingUpload(item)}
                          disabled={syncingPending}
                          aria-label={`Remove ${itemTitle}`}
                          className="min-h-11 min-w-11 px-2.5 rounded-lg text-[var(--text-secondary)] hover:text-red-700 dark:hover:text-red-400 hover:bg-[var(--surface-hover)] inline-flex items-center justify-center cursor-pointer disabled:opacity-50"
                        >
                          <Trash2 className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            {/* Visible Run Selector right on the Map Page */}
            <div className="space-y-2" role="region" aria-label="Choose a run">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--text-primary)]">
                  Choose a run
                </span>
                {routesLoaded && publishedRoutes.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setRunPickerOpen(true)}
                    className="min-h-8 px-2.5 rounded-lg text-xs font-semibold text-red-700 dark:text-red-400 hover:bg-red-600/10 cursor-pointer transition-colors"
                  >
                    All runs ({publishedRoutes.length})
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2 overflow-x-auto pb-1 racepulse-horizontal-scroll">
                <button
                  type="button"
                  aria-pressed={!selectedCourseKey}
                  onClick={() => handleCourseChange('')}
                  className={`min-h-10 shrink-0 rounded-full border px-3.5 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                    !selectedCourseKey
                      ? 'border-red-700 bg-red-700 text-white'
                      : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:border-red-600/50'
                  }`}
                >
                  <Navigation className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Free Run</span>
                </button>

                {inlineMapRoutes.map((entry) => {
                  const key = buildCourseKey(entry.raceId, entry.distanceId);
                  const active = selectedCourseKey === key;
                  const isJoined = registeredRaceIds?.has(entry.raceId);
                  return (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => handleCourseChange(key)}
                      className={`min-h-10 shrink-0 rounded-full border px-3.5 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors max-w-[240px] ${
                        active
                          ? 'border-red-700 bg-red-700 text-white'
                          : 'border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-primary)] hover:border-red-600/50'
                      }`}
                    >
                      {isJoined && (
                        <span
                          className={`size-1.5 rounded-full shrink-0 ${
                            active ? 'bg-white' : 'bg-emerald-600 dark:bg-emerald-400'
                          }`}
                          aria-hidden="true"
                        />
                      )}
                      <span className="truncate">{entry.raceName}</span>
                      <span
                        className={`font-mono shrink-0 ${
                          active ? 'text-white/90' : 'text-[var(--text-secondary)]'
                        }`}
                      >
                        {entry.distanceLabel}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Active Run Summary / Location Prompt */}
            {(readinessError || setupNeedsLocationEnable || selectedCatalogEntry || courseLoadError || offlineError) && (
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] px-3 py-2.5 text-xs space-y-2">
                {readinessError || setupNeedsLocationEnable ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-red-800 dark:text-red-300 font-semibold min-w-0 flex-1">
                      {readinessError || 'Turn on device Location to see yourself on the map.'}
                    </p>
                    <button
                      type="button"
                      onClick={() => void handleEnableLocation('setup')}
                      disabled={readinessLoading}
                      className="min-h-10 shrink-0 rounded-xl bg-red-700 hover:bg-red-600 px-3 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60 transition-colors"
                    >
                      <LocateFixed className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>
                        {readinessLoading
                          ? 'Checking...'
                          : readiness && !readiness.locationEnabled
                            ? 'Turn on'
                            : 'Allow'}
                      </span>
                    </button>
                  </div>
                ) : selectedCatalogEntry ? (
                  <div className="space-y-2">
                    <dl className="grid grid-cols-3 divide-x divide-[var(--border-subtle)] text-center font-mono tabular-nums">
                      <div className="px-1">
                        <dt className="font-sans text-[11px] text-[var(--text-secondary)]">Distance</dt>
                        <dd className="text-xs font-semibold text-[var(--text-primary)]">
                          {activeRunDistanceKm} km
                        </dd>
                      </div>
                      <div className="px-1">
                        <dt className="font-sans text-[11px] text-[var(--text-secondary)]">Climb</dt>
                        <dd className="text-xs font-semibold text-[var(--text-primary)]">
                          {selectedCatalogEntry.elevationStatus === 'unavailable'
                            ? 'N/A'
                            : `+${Math.round(selectedCatalogEntry.elevationGainM)} m`}
                        </dd>
                      </div>
                      <div className="px-1">
                        <dt className="font-sans text-[11px] text-[var(--text-secondary)]">
                          Checkpoints
                        </dt>
                        <dd className="text-xs font-semibold text-[var(--text-primary)]">
                          {selectedCatalogEntry.checkpointCount}
                        </dd>
                      </div>
                    </dl>
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2">
                      <span className="text-[var(--text-secondary)] truncate">
                        {selectedCatalogEntry.raceDate}
                      </span>
                      <div className="flex items-center gap-3 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleDownloadOfflineMap()}
                          disabled={!offlineDownloading && !offlineTarget}
                          className="min-h-8 text-xs font-semibold text-[var(--text-primary)] hover:text-red-700 dark:hover:text-red-400 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          {offlineDownloading ? (
                            <>
                              <X className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              <span>
                                Cancel
                                {offlineProgress ? ` (${offlineProgress.completed}/${offlineProgress.total})` : ''}
                              </span>
                            </>
                          ) : offlinePack ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" aria-hidden="true" />
                              <span>Saved offline</span>
                            </>
                          ) : (
                            <>
                              <Download className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                              <span>Save offline</span>
                            </>
                          )}
                        </button>
                        <a
                          href={buildRaceCoursePath(
                            selectedCatalogEntry.raceId,
                            selectedCatalogEntry.distanceId,
                            selectedCatalogEntry.currentPublicationId,
                          )}
                          onClick={(e) => {
                            const targetUrl = buildRaceCoursePath(
                              selectedCatalogEntry.raceId,
                              selectedCatalogEntry.distanceId,
                              selectedCatalogEntry.currentPublicationId,
                            );
                            if (isClientNavigationClick(e)) {
                              e.preventDefault();
                              dispatchAppNavigate(targetUrl);
                            }
                          }}
                          className="inline-flex items-center gap-1 font-semibold text-red-700 hover:text-red-600 dark:text-red-400 shrink-0"
                        >
                          <span>Full route</span>
                          <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                        </a>
                      </div>
                    </div>
                  </div>
                ) : null}

                {courseLoadError && (
                  <p
                    role="alert"
                    className="font-semibold text-amber-900 dark:text-amber-300 flex items-start gap-1.5"
                  >
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{courseLoadError}</span>
                  </p>
                )}

                {offlineError && (
                  <p role="alert" className="font-semibold text-red-700 dark:text-red-300">
                    {offlineError}
                  </p>
                )}
              </div>
            )}

            {/* Pre-Start Recalibration, Compass & GPX Route Alignment Gate */}
            <div
              role="region"
              aria-label="Pre-start GPS calibration and route alignment"
              className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3 space-y-2.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`size-2 rounded-full shrink-0 ${
                        calibration.phase === 'calibrated'
                          ? 'bg-emerald-600 dark:bg-emerald-400'
                          : calibration.phase === 'canopy-ready'
                            ? 'bg-amber-500 dark:bg-amber-400'
                            : 'bg-red-600 dark:bg-red-400'
                      }`}
                      aria-hidden="true"
                    />
                    <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                      {calibration.phase === 'calibrated'
                        ? 'GPS & Route Calibrated'
                        : calibration.phase === 'canopy-ready'
                          ? 'Canopy GPS Lock Ready'
                          : calibration.phase === 'stabilizing'
                            ? `Calibrating (${calibration.sampleCount}/${calibration.requiredSamples})`
                            : 'Recalibrate Before Starting'}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--text-secondary)]">
                    {calibration.statusMessage}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={handleRecalibrateSetup}
                  className="min-h-10 shrink-0 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:border-red-600/60 px-3 text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" aria-hidden="true" />
                  <span>Recalibrate</span>
                </button>
              </div>

              {selectedCourseKey && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2">
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={routeSnapEnabled}
                      onChange={(e) => setRouteSnapEnabled(e.target.checked)}
                      className="rp-checkbox shrink-0"
                    />
                    <span>Snap trail to GPX route</span>
                  </label>
                  <span className="font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                    {calibration.routeAligned
                      ? `Aligned · ${Math.round(calibration.offRouteMeters ?? 0)} m`
                      : calibration.offRouteMeters !== null
                        ? `${Math.round(calibration.offRouteMeters)} m from course`
                        : 'Waiting for fix'}
                  </span>
                </div>
              )}
            </div>

            {/* Slide to Start Run Pill */}
            <SlideToStartControl
              label={
                calibration.isReady
                  ? 'Slide to start run'
                  : 'Slide to start (calibrating...)'
              }
              loadingLabel="Loading route..."
              loading={Boolean(selectedCourseKey && courseLoading)}
              disabled={Boolean(selectedCourseKey && courseLoading)}
              onComplete={() => void handleStartRun()}
            />
          </div>
        )}
      </section>

      {/* Focused Run Selector Bottom Sheet */}
      {runPickerOpen && (
        <DialogSurface
          variant="sheet"
          maxWidthCss="34rem"
          titleId={runPickerTitleId}
          onRequestClose={() => setRunPickerOpen(false)}
          dismissOnBackdropClick
          bodyClassName="p-4 sm:p-5 space-y-4"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2
                id={runPickerTitleId}
                className="font-display font-semibold text-lg text-[var(--text-primary)]"
              >
                Choose a Run
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                Pick Free Run or select any published race route to show on your map.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setRunPickerOpen(false)}
              aria-label="Close run picker"
              className="min-h-11 min-w-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center justify-center cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          <Select
            id={`${courseSelectId}-quick`}
            ariaLabelledBy={runPickerTitleId}
            value={selectedCourseKey}
            options={courseOptions}
            onChange={(nextKey) => {
              handleCourseChange(nextKey);
              setRunPickerOpen(false);
            }}
            searchable
            searchPlaceholder="Search race routes..."
            leadingIcon={<Flag className="w-4 h-4" />}
            showSublabelInTrigger
          />

          {onBrowseRoutes && (
            <button
              type="button"
              onClick={() => {
                setRunPickerOpen(false);
                onBrowseRoutes();
              }}
              className="min-h-11 w-full px-4 rounded-xl border border-[var(--border-button)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
            >
              <Compass
                className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0"
                aria-hidden="true"
              />
              <span>Browse All Routes</span>
            </button>
          )}
        </DialogSurface>
      )}

      {/* Run Options & Offline Map Sheet */}
      {settingsSheetOpen && (
        <DialogSurface
          variant="sheet"
          maxWidthCss="38rem"
          titleId={settingsSheetTitleId}
          onRequestClose={() => setSettingsSheetOpen(false)}
          dismissOnBackdropClick
          bodyClassName="p-4 sm:p-5 space-y-4"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2
                id={settingsSheetTitleId}
                className="font-display font-semibold text-lg text-[var(--text-primary)]"
              >
                Run Options
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                Choose your route, save offline maps, check location signal, and adjust privacy.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSettingsSheetOpen(false)}
              aria-label="Close run options"
              className="min-h-11 min-w-11 rounded-xl border border-[var(--border-default)] bg-[var(--surface-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center justify-center cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          <section aria-labelledby={courseLabelId} className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3
                  id={courseLabelId}
                  className="font-display font-semibold text-sm text-[var(--text-primary)]"
                >
                  Selected Run
                </h3>
                <p className="text-xs text-[var(--text-secondary)]">
                  {routesLoaded
                    ? `${publishedRoutes.length} Philippine race ${
                        publishedRoutes.length === 1 ? 'route' : 'routes'
                      } ready.`
                    : 'Loading race routes...'}
                </p>
              </div>

              {onBrowseRoutes && (
                <button
                  type="button"
                  onClick={() => {
                    setSettingsSheetOpen(false);
                    onBrowseRoutes();
                  }}
                  className="min-h-11 px-3 rounded-xl border border-[var(--border-button)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                >
                  <Compass
                    className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0"
                    aria-hidden="true"
                  />
                  <span>Browse Routes</span>
                </button>
              )}
            </div>

            <Select
              id={courseSelectId}
              ariaLabelledBy={courseLabelId}
              value={selectedCourseKey}
              options={courseOptions}
              onChange={handleCourseChange}
              searchable
              searchPlaceholder="Search race routes..."
              leadingIcon={<Flag className="w-4 h-4" />}
              showSublabelInTrigger
            />

            {courseLoading && (
              <p className="text-xs font-semibold text-[var(--text-secondary)]">
                Loading route map and checkpoints...
              </p>
            )}

            {courseLoadError && (
              <div
                role="alert"
                className="rounded-xl border border-amber-600/40 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-900 dark:text-amber-300 flex items-start gap-2"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{courseLoadError}</span>
              </div>
            )}
          </section>

          <section
            aria-labelledby={`${baseId}-offline-heading`}
            className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3.5 flex items-center justify-between gap-3"
          >
            <div className="min-w-0 space-y-0.5">
              <h3
                id={`${baseId}-offline-heading`}
                className="font-display font-semibold text-sm text-[var(--text-primary)]"
              >
                Offline Map Download
              </h3>
              <p className="text-xs text-[var(--text-secondary)]">
                {offlineDownloading && offlineProgress
                  ? `Saving map tiles (${offlineProgress.completed}/${offlineProgress.total})...`
                  : offlinePack
                    ? `Saved (${Math.max(0.1, offlinePack.cachedBytes / (1024 * 1024)).toFixed(1)} MB) for no-signal trails.`
                    : 'Save this map area before heading out to weak-signal areas.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleDownloadOfflineMap()}
              disabled={!offlineDownloading && !offlineTarget}
              className="min-h-11 px-3.5 rounded-xl border border-[var(--border-button)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {offlineDownloading ? (
                <>
                  <X className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Cancel</span>
                </>
              ) : (
                <>
                  <Download
                    className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0"
                    aria-hidden="true"
                  />
                  <span>{offlinePack ? 'Refresh' : 'Save Map'}</span>
                </>
              )}
            </button>
          </section>

          <section
            aria-labelledby={`${baseId}-gnss-heading`}
            className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3.5 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3
                    id={`${baseId}-gnss-heading`}
                    className="font-display font-semibold text-sm text-[var(--text-primary)]"
                  >
                    Location Check
                  </h3>
                  <span
                    role="status"
                    aria-live="polite"
                    className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-xs font-semibold tabular-nums ${pillClasses}`}
                  >
                    <Radio className="w-3 h-3 shrink-0" aria-hidden="true" />
                    <span>{gnssBadge.label}</span>
                  </span>
                </div>
                <p className="text-xs text-[var(--text-secondary)]">
                  Checks your location signal when permission is allowed.
                </p>
              </div>

              <button
                type="button"
                onClick={isCheckingGnss ? geo.stopTracking : geo.startTracking}
                aria-pressed={isCheckingGnss}
                className="min-h-11 px-3.5 rounded-xl border border-[var(--border-button)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer transition-colors"
              >
                {isCheckingGnss ? (
                  <>
                    <Square className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Stop Check</span>
                  </>
                ) : (
                  <>
                    <LocateFixed
                      className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0"
                      aria-hidden="true"
                    />
                    <span>Check Location</span>
                  </>
                )}
              </button>
            </div>

            {geo.error && (
              <div
                role="alert"
                className="rounded-xl border border-red-600/35 bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-800 dark:text-red-300 flex items-start gap-2"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{geo.error}</span>
              </div>
            )}

            {!geo.error && geo.notice && (
              <div
                role="status"
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] px-3 py-2 text-xs text-[var(--text-secondary)]"
              >
                {geo.notice}
              </div>
            )}

            {geo.position && (
              <dl className="grid grid-cols-2 gap-2">
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-2">
                  <dt className="text-[11px] text-[var(--text-secondary)]">Accuracy</dt>
                  <dd className="font-mono text-xs font-semibold tabular-nums text-[var(--text-primary)]">
                    ±{geo.position.accuracyM} m
                  </dd>
                </div>
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-2">
                  <dt className="text-[11px] text-[var(--text-secondary)]">Map Area</dt>
                  <dd className="text-xs font-semibold text-[var(--text-primary)]">
                    {geo.position.insidePhilippines === false
                      ? 'Outside Philippines'
                      : 'Inside Philippines'}
                  </dd>
                </div>
              </dl>
            )}

            <p className="text-xs text-[var(--text-secondary)] flex items-start gap-2">
              <Info className="w-4 h-4 text-[var(--text-secondary)] shrink-0 mt-0.5" aria-hidden="true" />
              <span>Laptops and desktops use Wi-Fi location instead of phone GPS.</span>
            </p>
          </section>

          <section
            aria-labelledby={`${baseId}-privacy-trim-sheet-label`}
            className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3.5 flex items-start justify-between gap-3"
          >
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-1.5">
                <Lock
                  className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0"
                  aria-hidden="true"
                />
                <span
                  id={`${baseId}-privacy-trim-sheet-label`}
                  className="text-xs font-semibold text-[var(--text-primary)]"
                >
                  Hide Start &amp; Finish (200 m)
                </span>
              </div>
              <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                Hides the first and last 200 m of your saved run so your home or start spot stays
                private.
              </p>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={homePrivacyTrimEnabled}
              aria-labelledby={`${baseId}-privacy-trim-sheet-label`}
              onClick={() => setHomePrivacyTrimEnabled((v) => !v)}
              className={`min-h-11 min-w-14 px-1 rounded-full border inline-flex items-center shrink-0 cursor-pointer transition-colors ${
                homePrivacyTrimEnabled
                  ? 'border-red-700 bg-red-700 justify-end'
                  : 'border-[var(--border-control)] bg-[var(--surface-card)] justify-start'
              }`}
            >
              <span
                className={`w-6 h-6 rounded-full shadow-sm transition-transform ${
                  homePrivacyTrimEnabled ? 'bg-white' : 'bg-[var(--text-secondary)]'
                }`}
                aria-hidden="true"
              />
            </button>
          </section>

          <section
            aria-labelledby={`${baseId}-weight-heading`}
            className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-inset)] p-3.5 space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <h3
                id={`${baseId}-weight-heading`}
                className="font-display font-semibold text-sm text-[var(--text-primary)]"
              >
                Body Weight for Calories
              </h3>
              <span className="font-mono text-xs font-semibold tabular-nums text-[var(--text-primary)] inline-flex items-center gap-1.5">
                <Scale
                  className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0"
                  aria-hidden="true"
                />
                {weightLabel}
              </span>
            </div>
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              {hasWeight
                ? 'Your saved weight helps estimate calories burned on hills and flat runs.'
                : 'Add your weight in Profile to improve calorie estimates instead of using the 65 kg default.'}
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setSettingsSheetOpen(false);
                  onOpenProfile();
                }}
                className="min-h-11 w-full px-3 rounded-xl border border-[var(--border-button)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
              >
                <Scale
                  className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0"
                  aria-hidden="true"
                />
                <span>Edit Weight in Profile</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setSettingsSheetOpen(false);
                  setCalorieInfoOpen(true);
                }}
                className="min-h-11 w-full px-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
              >
                <Info className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>How Calories Work</span>
              </button>
            </div>
          </section>

          <div className="pt-1">
            <button
              type="button"
              onClick={() => setSettingsSheetOpen(false)}
              className="min-h-11 w-full rounded-full bg-red-700 hover:bg-red-600 text-white text-xs font-semibold cursor-pointer transition-colors"
            >
              Done
            </button>
          </div>
        </DialogSurface>
      )}

      {calorieInfoOpen && (
        <RecordCalorieInfoDialog
          titleId={calorieDialogTitleId}
          descriptionId={calorieDialogDescId}
          weightLabel={weightLabel}
          onClose={() => setCalorieInfoOpen(false)}
        />
      )}
    </div>
  );
}
