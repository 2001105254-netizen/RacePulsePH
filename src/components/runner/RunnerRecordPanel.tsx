import React, { Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '../../firebase';
import { getWaveStartTime } from '../../lib/timing';
import {
  DEV_MODE_CHANGED_EVENT,
  canUseSimulatedGpsForSession,
  interpolateRoutePositionAtChainage,
  offsetCoordMeters,
  readRunnerDevModeState,
} from '../../lib/devMode';
import { isTestRace } from '../../lib/raceModes';
import type { Race, RunnerProfile, VirtualProofSubmission } from '../../types';
import { applyVirtualRunnerClock, isVirtualRace, virtualProofDocId } from '../../lib/virtualRace';
import { getRunnerDataStore } from '../../lib/runnerDataStore';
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
  FlaskConical,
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
import { authenticatedFetch } from '../../lib/access';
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
  resolveMapLocationButtonState,
} from '../../lib/routes/compassSmoothing';
import {
  createHeadingStream,
  type HeadingStreamMetadata,
} from '../../lib/routes/headingStream';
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
  postCommunityApiJson,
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
  appendLiveTrackingSample,
  LIVE_POSITION_INTERVAL_MS,
  LIVE_POSITION_STALE_MS,
  reconcileOfflineSessionWithGunStart,
} from '../../lib/runs/livePositionSync';
import {
  createHybridTransportState,
  dispatchLivePositionHybrid,
} from '../../lib/runs/livePositionTransport';
import {
  isTrustedLanApiUrl,
  loadConfiguredLanRelayUrl,
  loadOfflineRaceContext,
  saveConfiguredLanRelayUrl,
  saveOfflineRaceContext,
} from '../../lib/runs/offlineRaceContext';
import {
  computeAdaptiveBeaconIntervalMs,
  createSignedMeshBeacon,
  decodeMeshBeacon,
  encodeMeshBeacon,
  ingestPeerMeshBeacon,
  loadMeshMuleBuffer,
  markRelayBeaconsUploaded,
  selectCarriedBeaconsForRebroadcast,
  selectPendingRelayBeacons,
} from '../../lib/runs/opportunisticMeshRelay';
import { MeshRelay } from '../../lib/runs/nativeMeshRelay';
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
import { buildLiveTrailSegments, buildMatchedCourseSegments } from '../../lib/runs/liveTrailTrack';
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
const DevGpsSimulatorBar = React.lazy(() => import('./DevGpsSimulatorBar'));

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
  const [sheetExpanded, setSheetExpanded] = useState(false);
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
  const [courseRetryNonce, setCourseRetryNonce] = useState(0);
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
  const headingStream = useMemo(() => createHeadingStream(), []);
  const [compassMeta, setCompassMeta] = useState<HeadingStreamMetadata>(() =>
    headingStream.getMetadata(),
  );
  useEffect(() => headingStream.subscribeMetadata(setCompassMeta), [headingStream]);
  const [checkpointStatuses, setCheckpointStatuses] = useState<
    Record<string, { status: 'detected' | 'synced' | 'queued' | 'review'; passedAtMs: number }>
  >({});
  const [pendingCheckpointCount, setPendingCheckpointCount] = useState<number>(() =>
    loadPendingCheckpointQueue(profile.uid).length,
  );
  const [wearConnected, setWearConnected] = useState(false);
  const deviceCompass = useDeviceCompass(phase === 'setup' || phase === 'live', {
    onHeadingSample: (sample) => {
      headingStream.pushCompass(sample.headingDeg, sample.accuracy, sample.timestampMs);
    },
  });
  const routeSnapEnabledRef = useRef(routeSnapEnabled);
  routeSnapEnabledRef.current = routeSnapEnabled;
  const checkpointTriggerRef = useRef<CheckpointTriggerState>(createCheckpointTriggerState());
  const raceTimingRef = useRef<Race | null>(null);
  const raceRegistrationRef = useRef<RunnerProfile | null>(null);
  const [courseRegistration, setCourseRegistration] = useState<{ courseId: string; registration: RunnerProfile | null } | null>(null);
  const [courseRace, setCourseRace] = useState<{ raceId: string; race: Race | null } | null>(null);
  const shareLiveRef = useRef(false);
  const liveUploadRef = useRef(createHybridTransportState(''));
  const beaconKeyRef = useRef<string | null>(null);
  const lastMeshBroadcastAtRef = useRef(0);
  const lastOwnMeshWireRef = useRef<string | null>(null);
  const lastOwnMeshIntervalRef = useRef<number>(15_000);
  const meshRotateIdxRef = useRef(0);
  const [carriedMeshCount, setCarriedMeshCount] = useState<number>(() =>
    loadMeshMuleBuffer(profile.uid).length,
  );
  const [lanRelaySavedUrl, setLanRelaySavedUrl] = useState<string | null>(() => loadConfiguredLanRelayUrl());
  const [lanRelayDraft, setLanRelayDraft] = useState<string>(() => loadConfiguredLanRelayUrl() || '');
  const [lanRelayError, setLanRelayError] = useState<string | null>(null);
  const [lanRelayNonce, setLanRelayNonce] = useState(0);
  const [liveShareStatus, setLiveShareStatus] = useState<'waiting' | 'live' | 'lan-relay' | 'buffering'>('waiting');
  const finishTriggeredRef = useRef(false);
  const autoFinishAtRef = useRef<number | null>(null);
  const gunArmedRef = useRef(false);
  const waitingForGunRef = useRef(false);
  const [waitingForGun, setWaitingForGun] = useState(false);
  const [runnerDevMode, setRunnerDevMode] = useState(() => readRunnerDevModeState(profile.uid));
  const [useSimulatedGps, setUseSimulatedGps] = useState(false);
  const [simGpsActive, setSimGpsActive] = useState(false);
  const simGpsActiveRef = useRef(false);
  simGpsActiveRef.current = simGpsActive;
  const [simChainageM, setSimChainageM] = useState(0);
  const simChainageRef = useRef(0);
  simChainageRef.current = simChainageM;
  const [simCoord, setSimCoord] = useState<{ lat: number; lon: number; headingDeg: number } | null>(null);
  const simCoordRef = useRef<{ lat: number; lon: number; headingDeg: number } | null>(null);
  simCoordRef.current = simCoord;
  const [simAutoRunning, setSimAutoRunning] = useState(false);
  const [simSpeedMultiplier, setSimSpeedMultiplier] = useState<1 | 5 | 20 | 50>(1);
  const [simOffCourse, setSimOffCourse] = useState(false);
  const [simTapToTeleport, setSimTapToTeleport] = useState(true);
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
    if (!preselectedCourse || sessionRef.current) return;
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
      session?.courseRef?.publicationId ?? recoveredPubId ?? selectedCatalogEntry?.currentPublicationId ??
      (preselectedCourse &&
      buildCourseKey(preselectedCourse.raceId, preselectedCourse.distanceId) === selectedCourseKey
        ? preselectedCourse.publicationId
        : recoveredPubId);

    let cancelled = false;
    const currentCourse = loadedCourseRef.current;
    if (currentCourse && currentCourse.id === publicationId && currentCourse.raceId === raceId && currentCourse.distanceId === distanceId) return;
    setLoadedCourse(null);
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
    session?.courseRef?.publicationId,
    courseRetryNonce,
  ]);

  const emptyFreeRunRoute = useMemo(
    () => processCanonicalGeometry(createEmptyRouteGeometry()),
    [],
  );

  const courseRoute = useMemo(
    () => (loadedCourse ? processCanonicalGeometry(loadedCourse.canonicalGeometry) : null),
    [loadedCourse],
  );
  const exactRegistration = courseRegistration?.courseId === loadedCourse?.id ? courseRegistration?.registration : null;
  const activeCourseRaceDoc = courseRace?.raceId === loadedCourse?.raceId ? courseRace?.race : null;
  const officialCourse = Boolean(exactRegistration?.bibNumber && activeCourseRaceDoc && !activeCourseRaceDoc.completedAt);
  const simGpsAllowed = canUseSimulatedGpsForSession({
    devModeEnabled: runnerDevMode.enabled,
    mode: selectedCourseKey ? 'course' : 'free',
    race: activeCourseRaceDoc,
  });

  useEffect(() => {
    setRunnerDevMode(readRunnerDevModeState(profile.uid));
    if (typeof window === 'undefined') return;
    const onDevModeChanged = () => {
      setRunnerDevMode(readRunnerDevModeState(profile.uid));
    };
    window.addEventListener(DEV_MODE_CHANGED_EVENT, onDevModeChanged);
    window.addEventListener('storage', onDevModeChanged);
    return () => {
      window.removeEventListener(DEV_MODE_CHANGED_EVENT, onDevModeChanged);
      window.removeEventListener('storage', onDevModeChanged);
    };
  }, [profile.uid]);

  useEffect(() => {
    if (!simGpsAllowed) {
      setUseSimulatedGps(false);
      return;
    }
    if (selectedCourseKey && isTestRace(activeCourseRaceDoc)) {
      setUseSimulatedGps(true);
    }
  }, [simGpsAllowed, selectedCourseKey, activeCourseRaceDoc]);
  const awaitingCourseContext = Boolean(loadedCourse && registeredRaceIds?.has(loadedCourse.raceId) && (courseRegistration?.courseId !== loadedCourse.id || (exactRegistration?.bibNumber && (courseRace?.raceId !== loadedCourse.raceId || !courseRace?.race))));
  const courseStartBlocked = Boolean(selectedCourseKey && (courseLoading || !loadedCourse || buildCourseKey(loadedCourse.raceId, loadedCourse.distanceId) !== selectedCourseKey || !courseRoute || courseRoute.points.length < 2 || awaitingCourseContext));

  const courseMarkers = useMemo(() => loadedCourse?.markers ?? [], [loadedCourse]);
  const courseRouteRef = useRef(courseRoute);
  courseRouteRef.current = courseRoute;
  const courseMarkersRef = useRef(courseMarkers);
  courseMarkersRef.current = courseMarkers;
  const loadedCourseRef = useRef(loadedCourse);
  loadedCourseRef.current = loadedCourse;
  useEffect(() => {
    if (!loadedCourse?.raceId) {
      raceTimingRef.current = null;
      return;
    }
    const cachedCtx = loadOfflineRaceContext(profile.uid, loadedCourse.raceId, loadedCourse.distanceLabel);
    if (cachedCtx?.race) {
      raceTimingRef.current = cachedCtx.race;
      setCourseRace({ raceId: loadedCourse.raceId, race: cachedCtx.race });
    } else {
      raceTimingRef.current = null;
    }
    return onSnapshot(doc(db, 'races', loadedCourse.raceId), (snapshot) => {
      if (snapshot.exists()) {
        const liveRace = snapshot.data() as Race;
        raceTimingRef.current = liveRace;
        setCourseRace({ raceId: loadedCourse.raceId, race: liveRace });
      } else if (!cachedCtx?.race) {
        raceTimingRef.current = null;
        setCourseRace({ raceId: loadedCourse.raceId, race: null });
      }
    }, () => {
      if (!raceTimingRef.current && cachedCtx?.race) {
        raceTimingRef.current = cachedCtx.race;
        setCourseRace({ raceId: loadedCourse.raceId, race: cachedCtx.race });
      } else if (!raceTimingRef.current) {
        setCourseRace({ raceId: loadedCourse.raceId, race: null });
      }
    });
  }, [profile.uid, loadedCourse?.raceId, loadedCourse?.distanceLabel]);
  // Virtual races: the runner's own timestamped Start photo acts as their gun
  // start, so GPS fixes and checkpoint pings only count from that moment.
  const [virtualStartIso, setVirtualStartIso] = useState<string | null>(null);
  const courseRaceIsVirtual = courseRace?.raceId === loadedCourse?.raceId && isVirtualRace(courseRace?.race);
  useEffect(() => {
    setVirtualStartIso(null);
    if (!loadedCourse?.raceId || !courseRaceIsVirtual) return;
    return onSnapshot(
      doc(db, 'virtualProofs', virtualProofDocId(profile.uid, loadedCourse.raceId)),
      (snapshot) => {
        const data = snapshot.exists() ? (snapshot.data() as VirtualProofSubmission) : null;
        setVirtualStartIso(data?.startTimestamp || null);
      },
      () => setVirtualStartIso(null),
    );
  }, [profile.uid, loadedCourse?.raceId, courseRaceIsVirtual]);
  useEffect(() => {
    const current = raceTimingRef.current;
    if (!current || !isVirtualRace(current)) return;
    const clocked = applyVirtualRunnerClock(current, virtualStartIso ? { startTimestamp: virtualStartIso } : null);
    if (clocked.gunStartTime === current.gunStartTime && !current.waveStartTimes) return;
    raceTimingRef.current = clocked;
    if (loadedCourse?.raceId) setCourseRace({ raceId: loadedCourse.raceId, race: clocked });
  }, [virtualStartIso, courseRace, loadedCourse?.raceId]);
  useEffect(() => {
    if (!loadedCourse?.raceId) {
      raceRegistrationRef.current = null;
      return;
    }
    const cachedCtx = loadOfflineRaceContext(profile.uid, loadedCourse.raceId, loadedCourse.distanceLabel);
    if (cachedCtx?.registration) {
      raceRegistrationRef.current = cachedCtx.registration;
      setCourseRegistration({ courseId: loadedCourse.id, registration: cachedCtx.registration });
    } else {
      raceRegistrationRef.current = null;
    }
    return getRunnerDataStore().subscribeRunnerProfiles(profile.uid, (snapshot) => {
      const matched = snapshot.profiles?.find((registration) => registration.raceId === loadedCourse.raceId && registration.distance === loadedCourse.distanceLabel) || null;
      if (matched) {
        raceRegistrationRef.current = matched;
        setCourseRegistration({ courseId: loadedCourse.id, registration: matched });
      } else if (snapshot.loaded && !cachedCtx?.registration) {
        raceRegistrationRef.current = null;
        setCourseRegistration({ courseId: loadedCourse.id, registration: null });
      }
    });
  }, [profile.uid, loadedCourse?.id, loadedCourse?.raceId, loadedCourse?.distanceLabel]);

  const resolveLanRelayEndpoint = useCallback((pathSuffix: string): string | null => {
    const configured = loadConfiguredLanRelayUrl();
    if (configured) {
      const full = `${configured}${pathSuffix}`;
      return isTrustedLanApiUrl(full) ? full : null;
    }
    if (typeof window !== 'undefined' && window.location) {
      const { protocol, hostname } = window.location;
      const isPrivateOrigin =
        protocol !== 'capacitor:'
        && protocol !== 'file:'
        && !hostname.endsWith('.web.app')
        && !hostname.endsWith('.firebaseapp.com')
        && hostname !== 'racepulseph.com'
        && hostname !== 'www.racepulseph.com';
      if (isPrivateOrigin && isTrustedLanApiUrl(pathSuffix)) {
        return pathSuffix;
      }
    }
    return null;
  }, []);

  // Persist verified race + bib registration locally and pre-fetch race-scoped mesh beacon signing key.
  useEffect(() => {
    if (!loadedCourse || !exactRegistration?.bibNumber) return;
    if (courseRace?.raceId !== loadedCourse.raceId || !courseRace.race) return;
    const saved = saveOfflineRaceContext(profile.uid, {
      race: courseRace.race,
      registration: exactRegistration,
      publicationId: loadedCourse.id,
      lanRelayUrl: loadConfiguredLanRelayUrl(),
    });
    if (saved?.beaconKey) {
      beaconKeyRef.current = saved.beaconKey;
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const res = await postCommunityApiJson(
          '/runs/beacon-key',
          { raceId: loadedCourse.raceId, requestId: createCommunityRequestId() },
          'Mesh beacon key',
        );
        if (!cancelled && typeof res.beaconKey === 'string' && res.beaconKey.length >= 16) {
          beaconKeyRef.current = res.beaconKey;
          saveOfflineRaceContext(profile.uid, {
            race: courseRace.race!,
            registration: exactRegistration,
            publicationId: loadedCourse.id,
            lanRelayUrl: loadConfiguredLanRelayUrl(),
            beaconKey: res.beaconKey,
          });
        }
      } catch {
        // Fallback to local LAN beacon-key endpoint if venue Wi-Fi is reachable without internet
        const lanKeyUrl = resolveLanRelayEndpoint('/api/live-positions/beacon-key');
        if (!lanKeyUrl) return;
        try {
          const lanRes = await authenticatedFetch(lanKeyUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              raceId: loadedCourse.raceId,
              bibNumber: exactRegistration.bibNumber,
              displayName: exactRegistration.fullName || profile.displayName || '',
              distance: exactRegistration.distance,
            }),
          });
          if (!lanRes.ok) return;
          const data = (await lanRes.json()) as { beaconKey?: unknown };
          if (!cancelled && typeof data.beaconKey === 'string' && data.beaconKey.length >= 16) {
            beaconKeyRef.current = data.beaconKey;
            saveOfflineRaceContext(profile.uid, {
              race: courseRace.race!,
              registration: exactRegistration,
              publicationId: loadedCourse.id,
              lanRelayUrl: loadConfiguredLanRelayUrl(),
              beaconKey: data.beaconKey,
            });
          }
        } catch {
          // Offline without cached key; beacon signing activates automatically once key is fetched
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [profile.uid, profile.displayName, loadedCourse, exactRegistration, courseRace, resolveLanRelayEndpoint, lanRelayNonce]);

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

  // Continuously push GNSS Course-Over-Ground updates into the imperative heading stream.
  useEffect(() => {
    if (phase !== 'setup' && phase !== 'live') return;
    const activePos = phase === 'live' ? sessionRef.current?.gpsFilter.current : geo.position;
    headingStream.pushGps({
      gpsHeadingDeg: activePos?.headingDeg ?? null,
      gpsAccuracyM: activePos?.accuracyM ?? null,
      speedMps: activePos?.speedMps ?? 0,
      timestampMs: activePos?.updatedAtMs ?? Date.now(),
    });
  }, [
    phase,
    headingStream,
    geo.position?.headingDeg,
    geo.position?.speedMps,
    geo.position?.accuracyM,
    geo.position?.updatedAtMs,
    session?.gpsFilter.current?.headingDeg,
    session?.gpsFilter.current?.speedMps,
    session?.gpsFilter.current?.accuracyM,
    session?.gpsFilter.current?.updatedAtMs,
  ]);

  const flushCheckpoints = useCallback(async () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (sessionRef.current?.provisionalOfflineStart) return;
    const outcome = await flushPendingCheckpointQueue(profile.uid, async (item) => {
      const res = await submitGpsCheckpointPass(item);
      if (sessionRef.current?.courseRef?.publicationId === item.publicationId) setCheckpointStatuses((prev) => ({ ...prev, [item.checkpointId]: { status: 'synced', passedAtMs: Date.parse(item.crossedAt) || Date.now() } }));
      if (!res.replayed) notify({ tone: 'success', title: `Checkpoint passed: ${res.checkpointLabel || item.markerName}`, message: 'GPS checkpoint synchronized with race timing.' });
    }, undefined, (item) => {
      if (sessionRef.current?.courseRef?.publicationId === item.publicationId) setCheckpointStatuses((prev) => ({ ...prev, [item.checkpointId]: { status: 'review', passedAtMs: Date.parse(item.crossedAt) || Date.now() } }));
      notify({ tone: 'error', title: `Checkpoint needs review: ${item.markerName}`, message: 'Official timing did not accept this GPS pass. Contact the race organizer.' });
    });
    if (isMountedRef.current) setPendingCheckpointCount(outcome.remaining);
  }, [notify, profile.uid]);

  const dispatchCheckpointPassPayload = useCallback(async (payload: PendingCheckpointPassPayload) => {
    const queued = enqueuePendingCheckpointPass(profile.uid, payload);
    setPendingCheckpointCount(queued.length);
    setCheckpointStatuses((prev) => ({ ...prev, [payload.checkpointId]: { status: 'queued', passedAtMs: Date.parse(payload.crossedAt) || Date.now() } }));
    await flushCheckpoints();
  }, [flushCheckpoints, profile.uid]);

  const publishLivePosition = useCallback(async (snapshot: ActiveRunSession) => {
    if (snapshot.status !== 'recording' || !snapshot.shareLiveRace || !snapshot.raceArmed) return;
    if (liveUploadRef.current.sessionId !== snapshot.sessionId) {
      liveUploadRef.current = createHybridTransportState(snapshot.sessionId);
    }
    const state = liveUploadRef.current;
    const now = Date.now();
    const online = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
    const lanEndpoint = resolveLanRelayEndpoint('/api/live-positions');
    const reg = raceRegistrationRef.current;

    const result = await dispatchLivePositionHybrid({
      session: snapshot,
      state,
      nowMs: now,
      online,
      sendCloud: (payload) =>
        postCommunityApiJson(
          '/runs/checkpoint-pass',
          { ...payload, requestId: createCommunityRequestId() },
          'Live position',
        ),
      sendLan:
        lanEndpoint && reg?.bibNumber
          ? async (payload) => {
              const response = await authenticatedFetch(lanEndpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  ...payload,
                  bibNumber: reg.bibNumber,
                  displayName: reg.fullName || profile.displayName || `Bib ${reg.bibNumber}`,
                  distance: reg.distance || snapshot.courseRef?.distanceLabel || '',
                  passedCheckpointIds: Object.keys(snapshot.passedRaceCheckpointIds || {}),
                }),
              });
              if (!response.ok) {
                throw new CommunityRunApiError(`LAN relay failed (${response.status})`, response.status);
              }
              return (await response.json()) as { recorded?: boolean; acceptedFixAt?: string };
            }
          : null,
    });

    if (isMountedRef.current && liveUploadRef.current === state) {
      if (result.mode === 'cloud') setLiveShareStatus('live');
      else if (result.mode === 'lan-relay') setLiveShareStatus('lan-relay');
      else if (result.mode === 'buffering') setLiveShareStatus('buffering');
    }
  }, [profile.displayName, resolveLanRelayEndpoint]);

  // Allow runners at no-signal mountain trailheads to start GPS-only recording immediately
  // without waiting for a cloud gun push; official gun time reconciles automatically on reconnect.
  const handleStartGpsOnlyOffline = useCallback(() => {
    const current = sessionRef.current;
    if (!current || !current.raceArmed || !waitingForGunRef.current) return;
    const startedAtMs = Date.now();
    const nextSession: ActiveRunSession = {
      ...current,
      awaitingGun: false,
      provisionalOfflineStart: true,
      startedAtMs,
      updatedAtMs: startedAtMs,
    };
    waitingForGunRef.current = false;
    setWaitingForGun(false);
    setLiveShareStatus('buffering');
    updateSession(nextSession);
    void persistSnapshotLatest(nextSession);
    notify({
      tone: 'info',
      title: 'GPS-only recording started',
      message: 'Tracking route, pace, and checkpoints offline. Official wave start and live trail sync when a connection returns.',
    });
  }, [notify, persistSnapshotLatest, updateSession]);

  // Reconcile a GPS-only offline start as soon as official wave gun time arrives via Firestore or LAN.
  useEffect(() => {
    if (phase !== 'live' || !session?.raceArmed || !session.courseRef) return;
    if (!session.provisionalOfflineStart && !waitingForGun) return;
    const timing = courseRace?.raceId === session.courseRef.raceId ? courseRace.race : raceTimingRef.current;
    const waveIso = timing
      ? getWaveStartTime(timing, session.courseRef.distanceLabel, raceRegistrationRef.current?.entryCategory || 'solo')
      : undefined;
    const observedGunMs = waveIso ? Date.parse(waveIso) : NaN;
    if (Number.isFinite(observedGunMs) && !timing?.completedAt) {
      if (session.provisionalOfflineStart) {
        const reconciled = reconcileOfflineSessionWithGunStart(sessionRef.current || session, observedGunMs);
        updateSession(reconciled);
        void persistSnapshotLatest(reconciled);
        void publishLivePosition(reconciled);
        void flushCheckpoints();
      }
      return;
    }

    // If cloud wave start is unavailable, check on-site Timing Station LAN `/api/wave-starts`
    const lanWaveUrl = resolveLanRelayEndpoint(
      `/api/wave-starts?raceId=${encodeURIComponent(session.courseRef.raceId)}`,
    );
    if (!lanWaveUrl) return;
    let active = true;
    const pollLanWave = async () => {
      try {
        const res = await authenticatedFetch(lanWaveUrl, { cache: 'no-store' });
        if (!active || !res.ok) return;
        const data = (await res.json()) as { waveStartTimes?: Record<string, string>; gunStartTime?: string };
        const lanTiming = {
          ...(raceTimingRef.current || ({} as Race)),
          waveStartTimes: data.waveStartTimes || {},
          ...(data.gunStartTime ? { gunStartTime: data.gunStartTime } : {}),
        } as Race;
        const lanGunIso = getWaveStartTime(
          lanTiming,
          session.courseRef!.distanceLabel,
          raceRegistrationRef.current?.entryCategory || 'solo',
        );
        const lanGunMs = lanGunIso ? Date.parse(lanGunIso) : NaN;
        if (active && Number.isFinite(lanGunMs)) {
          raceTimingRef.current = lanTiming;
          setCourseRace({ raceId: session.courseRef!.raceId, race: lanTiming });
        }
      } catch {
        // On-site LAN not reachable; stay in offline GPS-only mode
      }
    };
    void pollLanWave();
    const timer = window.setInterval(() => void pollLanWave(), 10_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [
    phase,
    session?.sessionId,
    session?.raceArmed,
    session?.provisionalOfflineStart,
    session?.courseRef,
    waitingForGun,
    courseRace,
    flushCheckpoints,
    persistSnapshotLatest,
    publishLivePosition,
    resolveLanRelayEndpoint,
    updateSession,
  ]);

  // A Wi-Fi network can be connected without internet; retry periodically as well as on reconnect.
  useEffect(() => {
    const flushNow = () => { void flushCheckpoints(); };
    flushNow();
    const timer = window.setInterval(flushNow, 12_000);
    window.addEventListener('online', flushNow);
    return () => { window.clearInterval(timer); window.removeEventListener('online', flushNow); };
  }, [flushCheckpoints]);

  useEffect(() => {
    if (phase !== 'live' || session?.status !== 'recording' || !session.shareLiveRace) return;
    const publish = () => { const current = sessionRef.current; if (current) void publishLivePosition(current); };
    const timer = window.setInterval(publish, LIVE_POSITION_INTERVAL_MS);
    window.addEventListener('online', publish);
    publish();
    return () => { window.clearInterval(timer); window.removeEventListener('online', publish); };
  }, [phase, session?.status, session?.shareLiveRace, publishLivePosition]);

  // Opportunistic BLE peer-mesh listener + automatic mule relay upload to Cloud and/or LAN
  const flushCarriedPeerBeacons = useCallback(async () => {
    const nowMs = Date.now();
    const online = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
    const lanRelayUrl = resolveLanRelayEndpoint('/api/live-positions/relay');

    if (online) {
      const cloudPending = selectPendingRelayBeacons(profile.uid, 'cloud', nowMs);
      if (cloudPending.length > 0) {
        try {
          await postCommunityApiJson(
            '/runs/relay-beacons',
            {
              requestId: createCommunityRequestId(),
              beacons: cloudPending.map((e) => e.beacon),
            },
            'Peer mesh relay',
          );
          const remaining = markRelayBeaconsUploaded(
            profile.uid,
            'cloud',
            cloudPending.map((e) => e.key),
          );
          if (isMountedRef.current) setCarriedMeshCount(remaining);
        } catch {
          // Keep carried peer beacons buffered until cloud connectivity returns
        }
      }
    }

    if (lanRelayUrl) {
      const lanPending = selectPendingRelayBeacons(profile.uid, 'lan', nowMs);
      if (lanPending.length > 0) {
        const byRace = new Map<string, typeof lanPending>();
        for (const entry of lanPending) {
          const list = byRace.get(entry.beacon.raceId) ?? [];
          list.push(entry);
          byRace.set(entry.beacon.raceId, list);
        }
        for (const [raceId, entries] of byRace.entries()) {
          try {
            const res = await authenticatedFetch(lanRelayUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ raceId, beacons: entries.map((e) => e.beacon) }),
            });
            if (res.ok) {
              const remaining = markRelayBeaconsUploaded(
                profile.uid,
                'lan',
                entries.map((e) => e.key),
              );
              if (isMountedRef.current) setCarriedMeshCount(remaining);
            }
          } catch {
            // Venue LAN unreachable; carried beacons stay queued
          }
        }
      }
    }
  }, [profile.uid, resolveLanRelayEndpoint]);

  const broadcastSignedMeshBeacon = useCallback(
    async (
      snapshot: ActiveRunSession,
      coords: { lat: number; lon: number; accuracyM: number; fixAtMs: number; onCourse?: boolean; chainageM?: number },
      originSource: 'phone-gps' | 'watch-gps' = 'phone-gps',
    ) => {
      const beaconKey = beaconKeyRef.current;
      const reg = raceRegistrationRef.current;
      const course = snapshot.courseRef;
      if (
        !beaconKey
        || !reg?.bibNumber
        || !course?.publicationId
        || !snapshot.raceArmed
        || !snapshot.shareLiveRace
        || snapshot.awaitingGun
      ) {
        return;
      }
      const intervalMs = computeAdaptiveBeaconIntervalMs({
        onCourse: coords.onCourse,
        watchBatterySaver: originSource === 'watch-gps',
      });
      const nowMs = Date.now();
      if (nowMs - lastMeshBroadcastAtRef.current < intervalMs) return;
      lastMeshBroadcastAtRef.current = nowMs;
      try {
        const passedIds = Object.keys(snapshot.passedRaceCheckpointIds || {});
        const signed = await createSignedMeshBeacon(
          {
            raceId: course.raceId,
            publicationId: course.publicationId,
            bibNumber: reg.bibNumber,
            lat: coords.lat,
            lon: coords.lon,
            accuracyM: coords.accuracyM,
            fixAtMs: coords.fixAtMs,
            onCourse: coords.onCourse !== false,
            chainageM: coords.chainageM,
            lastCheckpointId: passedIds[passedIds.length - 1],
            shareLive: true,
            originSource,
          },
          beaconKey,
        );
        const wire = encodeMeshBeacon(signed);
        lastOwnMeshWireRef.current = wire;
        lastOwnMeshIntervalRef.current = intervalMs;
        await MeshRelay.updateBeacon({ beaconWire: wire, intervalMs });
      } catch {
        // Mesh BLE broadcast is best-effort on web or when Bluetooth is off
      }
    },
    [],
  );

  useEffect(() => {
    if (phase !== 'live' || session?.status !== 'recording' || !session.raceArmed) return;
    let cancelled = false;
    let handle: PluginListenerHandle | null = null;
    void (async () => {
      try {
        const availability = await MeshRelay.isAvailable();
        if (cancelled) return;
        if (availability.available && !availability.permissionsGranted) {
          await MeshRelay.requestRelayPermissions().catch(() => ({ granted: false }));
          if (cancelled) return;
        }
        handle = await MeshRelay.addListener('peerBeaconReceived', (ev) => {
          if (cancelled) return;
          const decoded = decodeMeshBeacon(ev.wire);
          if (!decoded) return;
          const ownBib = raceRegistrationRef.current?.bibNumber?.trim().toUpperCase();
          if (ownBib && decoded.bibNumber.trim().toUpperCase() === ownBib) return;
          const res = ingestPeerMeshBeacon(profile.uid, decoded, ev.receivedAtMs || Date.now());
          if (res.accepted && isMountedRef.current) {
            setCarriedMeshCount(res.carriedCount);
            void flushCarriedPeerBeacons();
          }
        });
        await MeshRelay.startRelay({
          beaconWire: lastOwnMeshWireRef.current || undefined,
          intervalMs: lastOwnMeshIntervalRef.current,
        });
      } catch {
        // Web or unsupported Bluetooth device
      }
    })();
    const flushTimer = window.setInterval(() => void flushCarriedPeerBeacons(), 15_000);
    // Multi-hop BLE time-slicing: alternate broadcasting our own latest beacon with
    // un-uploaded carried peer beacons (hopCount + 1) so offline Phone B hands off to Phone C.
    const rotateTimer = window.setInterval(() => {
      if (cancelled) return;
      const ownBib = raceRegistrationRef.current?.bibNumber;
      const peers = selectCarriedBeaconsForRebroadcast(profile.uid, Date.now(), {
        excludeBibNumber: ownBib,
        limit: 8,
      });
      if (peers.length === 0) return;
      const slot = meshRotateIdxRef.current;
      meshRotateIdxRef.current = (slot + 1) % (peers.length + 1);
      if (slot === 0 && lastOwnMeshWireRef.current) {
        void MeshRelay.updateBeacon({
          beaconWire: lastOwnMeshWireRef.current,
          intervalMs: lastOwnMeshIntervalRef.current,
        }).catch(() => {});
        return;
      }
      const peerBeacon = peers[slot === 0 ? 0 : slot - 1];
      if (!peerBeacon) return;
      const peerWire = encodeMeshBeacon(peerBeacon);
      const peerInterval = peerBeacon.onCourse === false ? 5_000 : 15_000;
      void MeshRelay.updateBeacon({ beaconWire: peerWire, intervalMs: peerInterval }).catch(() => {});
    }, 8_000);
    const onOnline = () => void flushCarriedPeerBeacons();
    window.addEventListener('online', onOnline);
    return () => {
      cancelled = true;
      window.clearInterval(flushTimer);
      window.clearInterval(rotateTimer);
      window.removeEventListener('online', onOnline);
      void handle?.remove().catch(() => {});
      void MeshRelay.stopRelay().catch(() => {});
    };
  }, [phase, session?.status, session?.raceArmed, profile.uid, flushCarriedPeerBeacons]);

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
        handles.push(
          await WearSync.addListener('watchBeaconReceived', (ev) => {
            if (cancelled) return;
            const current = sessionRef.current;
            if (!current || current.status !== 'recording') return;
            void broadcastSignedMeshBeacon(
              current,
              {
                lat: ev.lat,
                lon: ev.lon,
                accuracyM: ev.accuracyM,
                fixAtMs: ev.fixAtMs || Date.now(),
                onCourse: ev.onCourse,
                chainageM: ev.chainageM,
              },
              'watch-gps',
            );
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
  }, [dispatchCheckpointPassPayload, broadcastSignedMeshBeacon]);

  // Sync active GPX course & intermediate timing checkpoints to paired Wear OS watch whenever course changes.
  // Start and Finish are strictly RFID scanner gates; intermediate checkpoints are GPS/GPX only.
  useEffect(() => {
    if (!wearConnected || !loadedCourse || !courseRoute) return;
    const timingCheckpoints = courseMarkers
      .filter((m) => m.kind !== 'start' && m.kind !== 'finish' && (Boolean(m.timingCheckpointId) || m.kind === 'timing'))
      .map((m) => ({
        id: m.timingCheckpointId || m.id,
        label: m.name,
        lat: m.latitude,
        lon: m.longitude,
        chainageM: m.chainageM,
        mandatory: true,
        kind: 'checkpoint' as const,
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
      if (gunArmedRef.current && finishTriggeredRef.current) return baseSession;
      if (gunArmedRef.current && waitingForGunRef.current && baseSession.courseRef) {
        const timing = raceTimingRef.current;
        const observedGunMs = timing ? Date.parse(getWaveStartTime(timing, baseSession.courseRef.distanceLabel, raceRegistrationRef.current?.entryCategory || 'solo') || '') : NaN;
        const gunMs = Number.isFinite(observedGunMs) ? observedGunMs : baseSession.officialGunStartAtMs ?? NaN;
        if (!Number.isFinite(gunMs) || timing?.completedAt) return null;
        fixes = fixes.filter((fix) => fix.timestamp >= gunMs);
        if (!fixes.length) return null;
        baseSession = { ...createActiveRunSession({ ...baseSession, startedAtMs: gunMs }), raceArmed: true, awaitingGun: false, officialGunStartAtMs: gunMs, shareLiveRace: shareLiveRef.current };
        waitingForGunRef.current = false;
        setWaitingForGun(false);
      }
      const weightKg = profileWeightRef.current;
      const activeCourseRoute = baseSession.mode === 'course' ? courseRouteRef.current : null;
      let nextSession = baseSession;
      const activeCourse = baseSession.courseRef;
      const raceTiming = raceTimingRef.current;
      const knownGunMs = raceTiming && activeCourse
        ? Date.parse(getWaveStartTime(raceTiming, activeCourse.distanceLabel, raceRegistrationRef.current?.entryCategory || 'solo') || '')
        : NaN;
      const gunMs = baseSession.officialGunStartAtMs ?? (Number.isFinite(knownGunMs) ? knownGunMs : baseSession.raceArmed && !baseSession.awaitingGun ? baseSession.startedAtMs : NaN);
      for (const fix of fixes) {
        const previousFixTime = nextSession.gpsFilter.current?.updatedAtMs;
        nextSession = ingestRunFix(nextSession, toGpsRawFix(fix), {
          weightKg,
          route: activeCourseRoute,
          routeSnapEnabled: gunArmedRef.current || routeSnapEnabledRef.current,
        });
        lastRawTimestampRef.current = Math.max(lastRawTimestampRef.current, fix.timestamp);
        if (
          nextSession.mode === 'course' &&
          activeCourse?.raceId && activeCourseRoute &&
          (!gunArmedRef.current || (Number.isFinite(gunMs) && !raceTiming?.completedAt && !finishTriggeredRef.current)) &&
          nextSession.gpsFilter.current &&
          nextSession.gpsFilter.current.updatedAtMs !== previousFixTime &&
          (!gunArmedRef.current || nextSession.gpsFilter.current.updatedAtMs >= gunMs)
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
            onCourse: nextSession.wasOnCourse === true,
            headingDeg: headingStream.getSnapshot().headingDeg ?? cur.headingDeg,
            timestampMs: cur.updatedAtMs,
          },
        );
        checkpointTriggerRef.current = evalRes.nextState;
        nextSession = { ...nextSession, passedRaceCheckpointIds: evalRes.nextState.triggeredCheckpointIds };
        nextSession = appendLiveTrackingSample(nextSession, { lat: cur.rawLat, lon: cur.rawLon, accuracyM: cur.accuracyM, fixAtMs: cur.updatedAtMs, onCourse: nextSession.wasOnCourse === true, ...(nextSession.wasOnCourse ? { chainageM: nextSession.lastSnappedChainageM } : {}) });
        void broadcastSignedMeshBeacon(
          nextSession,
          {
            lat: cur.rawLat,
            lon: cur.rawLon,
            accuracyM: cur.accuracyM,
            fixAtMs: cur.updatedAtMs,
            onCourse: nextSession.wasOnCourse === true,
            ...(nextSession.wasOnCourse ? { chainageM: nextSession.lastSnappedChainageM } : {}),
          },
          'phone-gps',
        );
        for (const crossed of evalRes.triggered) {
          setCheckpointStatuses((prev) => ({ ...prev, [crossed.checkpointId]: { status: 'detected', passedAtMs: crossed.crossedAtMs } }));
          if (!gunArmedRef.current) {
            notify({ tone: 'success', title: `Checkpoint passed: ${crossed.markerName}`, message: 'Recorded in this course run.' });
            continue;
          }
          void dispatchCheckpointPassPayload({
            requestId: createCommunityRequestId(),
            raceId: activeCourse.raceId,
            shareLive: shareLiveRef.current,
            distanceId: activeCourse.distanceId,
            publicationId: activeCourse.publicationId ?? loadedCourseRef.current?.id,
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
        if (finishTriggeredRef.current) break;
      }

      setLiveTrackingError(null);
      updateSession(nextSession);
      void publishLivePosition(nextSession);

      if (nextSession.points.length > baseSession.points.length || nextSession.liveTrackingSamples !== baseSession.liveTrackingSamples) {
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
    [centerMapOn, dispatchCheckpointPassPayload, persistSnapshotLatest, updateSession, publishLivePosition, broadcastSignedMeshBeacon],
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
    if (simGpsActiveRef.current) {
      setSimAutoRunning(false);
      return current;
    }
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
    if (nextKey === selectedCourseKey || sessionRef.current) return;
    setLoadedCourse(null);
    setCourseLoading(Boolean(nextKey));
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
    setSimAutoRunning(false);
    setSimGpsActive(false);
    simGpsActiveRef.current = false;
    setSimCoord(null);
    setSimChainageM(0);
    setSimOffCourse(false);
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
    if (courseStartBlocked || (selectedCourseKey && loadedCourse && buildCourseKey(loadedCourse.raceId, loadedCourse.distanceId) !== selectedCourseKey)) {
      notify({ tone: 'error', title: 'Course not ready', message: 'Wait for the published GPX course to load or select Free Run.' });
      return;
    }
    const startingSimulated = simGpsAllowed && useSimulatedGps;
    transitionLockRef.current = true;
    try {
      let preStartPos: { lat: number; lon: number; accuracyM: number; updatedAtMs: number } | null = null;
      if (startingSimulated) {
        setReadinessError(null);
        geo.stopTracking();
      } else {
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

        preStartPos =
          geo.position &&
          Date.now() - geo.position.updatedAtMs <= 15_000 &&
          geo.position.accuracyM <= 35
            ? geo.position
            : null;
        geo.stopTracking();
      }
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
        } else {
          return;
        }
      }
      if (!isMountedRef.current) return;

      let newSession = createActiveRunSession({
        sessionId: createRecordedRunId(),
        uid: profile.uid,
        mode: courseRef ? 'course' : 'free',
        courseRef,
        homePrivacyTrimEnabled,
        routeSnapEnabled: Boolean(courseRef && routeSnapEnabled),
        calibratedAtMs: calibration.isReady ? calibration.updatedAtMs || Date.now() : undefined,
      });
      checkpointTriggerRef.current = createCheckpointTriggerState();
      finishTriggeredRef.current = false;
      autoFinishAtRef.current = null;
      setLiveShareStatus('waiting');
      shareLiveRef.current = false;
      gunArmedRef.current = false;
      waitingForGunRef.current = false;
      setWaitingForGun(false);
      if (courseRef && officialCourse) {
        gunArmedRef.current = await confirm(courseRaceIsVirtual
          ? { title: 'Start your virtual race?', message: virtualStartIso ? 'GPS records your run on the course and pings each checkpoint you pass. Take your Finish photo on your race pass when you finish.' : 'Take your Start photo on your race pass first. GPS tracking counts from the moment of that photo and pings each checkpoint you pass.', confirmLabel: 'Start race tracking', cancelLabel: 'Record training run' }
          : { title: 'Start official race?', message: 'Follow your registered course and record GPS checkpoints. If your wave has not started, tracking waits for the official gun start.', confirmLabel: 'Start race', cancelLabel: 'Record training run' });
        waitingForGunRef.current = gunArmedRef.current;
        setWaitingForGun(gunArmedRef.current);
        if (gunArmedRef.current) setRouteSnapEnabled(true);
      }
      if (gunArmedRef.current) {
        shareLiveRef.current = await confirm({ title: 'Share live race location?', message: 'Organizers and enabled Live Hub viewers can see your race position and recent trail. GPS keeps recording offline; updates reach the map when a connection returns. Sharing is optional.', confirmLabel: 'Share location', cancelLabel: 'Keep private' });
      }
      newSession = { ...newSession, raceArmed: gunArmedRef.current, awaitingGun: waitingForGunRef.current, shareLiveRace: shareLiveRef.current };
      setCheckpointStatuses({});

      segmentStartFloorMsRef.current = newSession.startedAtMs - 2000;
      lastRawTimestampRef.current = 0;
      setSimGpsActive(startingSimulated);
      simGpsActiveRef.current = startingSimulated;
      setSimAutoRunning(false);
      setSimOffCourse(false);
      setSimTapToTeleport(true);
      if (startingSimulated) {
        const startSimPos =
          courseRef && courseRoute
            ? interpolateRoutePositionAtChainage(courseRoute, 0)
            : { lat: 8.3675, lon: 124.9830, chainageM: 0, headingDeg: 0 };
        setSimChainageM(startSimPos.chainageM);
        simChainageRef.current = startSimPos.chainageM;
        setSimCoord({ lat: startSimPos.lat, lon: startSimPos.lon, headingDeg: startSimPos.headingDeg });
        simCoordRef.current = { lat: startSimPos.lat, lon: startSimPos.lon, headingDeg: startSimPos.headingDeg };
        centerMapOn(startSimPos.lat, startSimPos.lon, 16);
      }
      updateSession(newSession);
      setNowTickMs(newSession.startedAtMs);
      if (!startingSimulated && preStartPos) {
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
      if (startingSimulated) {
        const startSimPos = simCoordRef.current;
        if (startSimPos && !waitingForGunRef.current) {
          const ts = Math.max(Date.now(), lastRawTimestampRef.current + 1);
          applyAcceptedFixBatch(
            [{
              latitude: startSimPos.lat,
              longitude: startSimPos.lon,
              accuracyM: 5,
              altitudeM: null,
              speedMps: 3.2,
              headingDeg: startSimPos.headingDeg,
              timestamp: ts,
              provider: 'web-geolocation',
            }],
            sessionRef.current,
          );
        }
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
      gunArmedRef.current = recoveredDraft.raceArmed === true;
      waitingForGunRef.current = recoveredDraft.awaitingGun === true;
      setWaitingForGun(waitingForGunRef.current);
      shareLiveRef.current = recoveredDraft.shareLiveRace === true;
      setLiveShareStatus('waiting');
      checkpointTriggerRef.current = createCheckpointTriggerState(recoveredDraft.passedRaceCheckpointIds);
      setCheckpointStatuses(Object.fromEntries(Object.entries(recoveredDraft.passedRaceCheckpointIds || {}).map(([id, passedAtMs]) => [id, { status: 'detected' as const, passedAtMs }])));
      finishTriggeredRef.current = false;
      autoFinishAtRef.current = null;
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
      if (simGpsActiveRef.current) {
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
      if (!simGpsActiveRef.current && initial.status === 'recording' && initial.movingTimeMs < MIN_SERVER_MOVING_TIME_MS) {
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
      const nowMs = autoFinishAtRef.current ?? Date.now();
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
    const courseWaypoints =
      summaryData.courseRef && courseMarkers.length > 0
        ? courseMarkers
            .filter((m) => m.visibility === 'public')
            .sort((a, b) => a.chainageM - b.chainageM || (a.passNumber || 1) - (b.passNumber || 1))
            .map((m) => ({
              name: m.name,
              lat: m.latitude,
              lon: m.longitude,
              description: m.description || undefined,
              comment: `KM ${(m.chainageM / 1000).toFixed(2)} | Pass ${m.passNumber || 1}`,
              type: m.kind,
            }))
        : undefined;
    const xml = buildRunGpxXml({
      title,
      startedAt: summaryData.startedAt,
      points: summaryData.trimmedPoints,
      privacyTrimApplied: summaryData.homePrivacyTrimEnabled,
      distanceM: summaryData.clientDistanceM,
      elevationGainM: summaryData.elevationGainM,
      elevationLossM: summaryData.elevationLossM,
      courseName: summaryData.courseRef
        ? `${summaryData.courseRef.raceName} ${summaryData.courseRef.distanceLabel}`.trim()
        : undefined,
      waypoints: courseWaypoints,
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
  const liveElapsedMs = session && !waitingForGun ? computeActiveElapsedTimeMs(session, nowTickMs) : 0;
  const liveAvgPaceSecPerKm =
    session && session.distanceM >= 10 && session.movingTimeMs > 0
      ? (session.movingTimeMs / 1000 / session.distanceM) * 1000
      : null;
  const gpsCur = session?.gpsFilter.current;
  const gpsCurLat = gpsCur?.lat;
  const gpsCurLon = gpsCur?.lon;
  const gpsCurAcc = gpsCur?.accuracyM;
  const gpsCurHeading = gpsCur?.headingDeg;
  const gpsRawLat = gpsCur?.rawLat;
  const gpsRawLon = gpsCur?.rawLon;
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

  const liveCorridor = useMemo(() => {
    if (sessionMode !== 'course' || !courseRoute || gpsCurLat === undefined || gpsCurLon === undefined) {
      return null;
    }
    const currentHeadingDeg = headingStream.getSnapshot().headingDeg ?? gpsCurHeading ?? null;
    return computeRunnerLocationRelativeToRoute(
      courseRoute,
      gpsRawLat ?? gpsCurLat,
      gpsRawLon ?? gpsCurLon,
      courseMarkers,
      undefined,
      {
        accuracyM: gpsCurAcc,
        previousChainageM: session?.lastSnappedChainageM ?? (session?.raceArmed ? 0 : prevCorridorChainageRef.current),
        headingDeg: currentHeadingDeg,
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
    gpsRawLat,
    gpsRawLon,
    session?.lastSnappedChainageM,
    session?.raceArmed,
    gpsCurHeading,
    headingStream,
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
      sessionMode === 'course' && (gunArmedRef.current || routeSnapEnabled) && liveCorridor?.onCourse && !isGpsStale && !waitingForGun,
    );
    const isOffRoute = Boolean(
      sessionMode === 'course' && liveCorridor && !liveCorridor.onCourse && gpsCurAcc <= 65 && !isGpsStale && !waitingForGun,
    );
    return {
      lat: isSnapped ? liveCorridor!.snappedLat : isOffRoute ? gpsRawLat ?? gpsCurLat : gpsCurLat,
      lon: isSnapped ? liveCorridor!.snappedLon : isOffRoute ? gpsRawLon ?? gpsCurLon : gpsCurLon,
      accuracyM: gpsCurAcc,
      headingDeg:
        gpsCurHeading ?? (isSnapped ? liveCorridor?.routeTangentDeg ?? null : null),
      isStale: isGpsStale,
      routeSnapped: isSnapped,
      offRoute: isOffRoute,
      headingSource: compassMeta.source,
    };
  }, [
    gpsCurLat,
    gpsCurLon,
    gpsCurAcc,
    gpsRawLat,
    gpsRawLon,
    gpsCurHeading,
    sessionMode,
    routeSnapEnabled,
    liveCorridor,
    isGpsStale,
    waitingForGun,
    compassMeta.source,
  ]);

  const liveTrailSegments = useMemo(
    () => buildLiveTrailSegments(session?.points ?? [], liveGpsPosition),
    [session?.points, liveGpsPosition],
  );
  const matchedCourseSegments = useMemo(() => buildMatchedCourseSegments(session?.points ?? []), [session?.points]);

  const liveCheckpoints = useMemo<LiveCheckpointStatusItem[]>(() => {
    if (sessionMode !== 'course') return [];
    const seen = new Set<string>();
    return [...courseMarkers]
      // Start and Finish are strictly RFID scanner gates; GPS/GPX tracks intermediate checkpoints only.
      .filter((m) => m.kind !== 'start' && m.kind !== 'finish' && (Boolean(m.timingCheckpointId) || m.kind === 'timing'))
      .sort((a, b) => a.chainageM - b.chainageM)
      .filter((m) => {
        const id = m.timingCheckpointId || m.id;
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      })
      .map((m) => {
        const id = m.timingCheckpointId || m.id;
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
      headingDeg:
        headingStream.getSnapshot().headingDeg ??
        (phase === 'live' ? gpsCurHeading ?? null : geo.position?.headingDeg ?? null),
      source: compassMeta.source,
      needsCalibration: compassMeta.needsCalibration,
      permissionState: deviceCompass.permissionState,
      onRequestPermission:
        deviceCompass.permissionState === 'prompt'
          ? () => {
              void deviceCompass.requestPermission();
            }
          : undefined,
    }),
    [
      headingStream,
      compassMeta.source,
      compassMeta.needsCalibration,
      phase,
      gpsCurHeading,
      geo.position?.headingDeg,
      deviceCompass.permissionState,
      deviceCompass.requestPermission,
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
      headingDeg: geo.position.headingDeg ?? null,
      isStale: geo.position.isStale,
      routeSnapped: snapPreview,
      offRoute: Boolean(courseRoute && calibration.offRouteMeters !== null && !calibration.routeAligned),
      headingSource: compassMeta.source,
    };
  }, [geo.position, courseRoute, routeSnapEnabled, calibration, compassMeta.source]);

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
      headingDeg: headingStream.getSnapshot().headingDeg ?? liveGpsPosition?.headingDeg ?? null,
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
    headingStream,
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

  const injectSimulatedGpsFix = useCallback(
    (lat: number, lon: number, headingDeg?: number | null, confirmJump = false) => {
      if (!simGpsActiveRef.current || phaseRef.current !== 'live') return;
      const current = sessionRef.current;
      if (!current || current.status !== 'recording') return;
      const now = Date.now();
      const safeHeading = headingDeg ?? simCoordRef.current?.headingDeg ?? 0;
      setSimCoord({ lat, lon, headingDeg: safeHeading });
      simCoordRef.current = { lat, lon, headingDeg: safeHeading };
      const buildFix = (timestamp: number): NativeRunFix => ({
        latitude: lat,
        longitude: lon,
        accuracyM: 5,
        altitudeM: null,
        speedMps: 3.2,
        headingDeg: safeHeading,
        timestamp,
        provider: 'web-geolocation',
      });
      if (confirmJump) {
        const ts1 = Math.max(lastRawTimestampRef.current + 1, now - 250);
        const ts2 = Math.max(ts1 + 100, now);
        applyAcceptedFixBatch([buildFix(ts1), buildFix(ts2)], current);
      } else {
        const ts = Math.max(lastRawTimestampRef.current + 1, now);
        applyAcceptedFixBatch([buildFix(ts)], current);
      }
      if (autoFollowLiveRef.current) {
        centerMapOn(lat, lon);
      }
    },
    [applyAcceptedFixBatch, centerMapOn],
  );

  const handleSimJumpToChainage = useCallback(
    (nextChainageM: number, options?: { clearOffCourse?: boolean; confirmJump?: boolean }) => {
      const route = courseRouteRef.current;
      if (!route || route.points.length < 2) return;
      const clamped = Math.max(0, Math.min(route.distanceM, nextChainageM));
      setSimChainageM(clamped);
      simChainageRef.current = clamped;
      const pos = interpolateRoutePositionAtChainage(route, clamped);
      const offCourseActive = options?.clearOffCourse ? false : simOffCourse;
      if (options?.clearOffCourse) setSimOffCourse(false);
      const target = offCourseActive
        ? offsetCoordMeters(pos.lat, pos.lon, 0, 60)
        : { lat: pos.lat, lon: pos.lon };
      const deltaM = Math.abs(clamped - (sessionRef.current?.lastSnappedChainageM ?? clamped));
      injectSimulatedGpsFix(target.lat, target.lon, pos.headingDeg, options?.confirmJump ?? deltaM > 35);
    },
    [injectSimulatedGpsFix, simOffCourse],
  );

  const handleSimJumpToCheckpoint = useCallback(
    (marker: { latitude: number; longitude: number; chainageM: number }) => {
      const route = courseRouteRef.current;
      setSimOffCourse(false);
      setSimAutoRunning(false);
      setSimChainageM(marker.chainageM);
      simChainageRef.current = marker.chainageM;
      const headingDeg = route ? interpolateRoutePositionAtChainage(route, marker.chainageM).headingDeg : 0;
      injectSimulatedGpsFix(marker.latitude, marker.longitude, headingDeg, true);
    },
    [injectSimulatedGpsFix],
  );

  const handleSimFreeStep = useCallback(
    (northM: number, eastM: number) => {
      const base = simCoordRef.current ?? { lat: 8.3675, lon: 124.9830, headingDeg: 0 };
      const next = offsetCoordMeters(base.lat, base.lon, northM, eastM);
      const headingDeg = eastM > 0 ? 90 : eastM < 0 ? 270 : northM < 0 ? 180 : 0;
      injectSimulatedGpsFix(next.lat, next.lon, headingDeg, Math.hypot(northM, eastM) > 35);
    },
    [injectSimulatedGpsFix],
  );

  const handleSimMapTap = useCallback(
    (lat: number, lon: number) => {
      if (!simGpsActiveRef.current || !simTapToTeleport) return;
      injectSimulatedGpsFix(lat, lon, null, true);
    },
    [injectSimulatedGpsFix, simTapToTeleport],
  );

  const handleSimForceSync = useCallback(() => {
    liveUploadRef.current.cloudRetryAtMs = 0;
    liveUploadRef.current.lanRetryAtMs = 0;
    const current = sessionRef.current;
    if (current) {
      void publishLivePosition(current);
    }
    void flushCheckpoints();
    notify({ tone: 'info', title: 'Live Hub sync triggered', message: 'Pushed latest simulated coordinates and queued checkpoints.' });
  }, [flushCheckpoints, notify, publishLivePosition]);

  useEffect(() => {
    if (phase !== 'live' || !simGpsActive || !waitingForGun || !session?.raceArmed || !session.courseRef) return;
    const timing = courseRace?.raceId === session.courseRef.raceId ? courseRace.race : raceTimingRef.current;
    const waveIso = timing
      ? getWaveStartTime(timing, session.courseRef.distanceLabel, raceRegistrationRef.current?.entryCategory || 'solo')
      : undefined;
    const observedGunMs = waveIso ? Date.parse(waveIso) : NaN;
    if (Number.isFinite(observedGunMs) && !timing?.completedAt) {
      const pos = simCoordRef.current ?? { lat: 8.3675, lon: 124.9830, headingDeg: 0 };
      const ts = Math.max(Date.now(), observedGunMs + 100, lastRawTimestampRef.current + 1);
      applyAcceptedFixBatch(
        [{
          latitude: pos.lat,
          longitude: pos.lon,
          accuracyM: 5,
          altitudeM: null,
          speedMps: 3.2,
          headingDeg: pos.headingDeg,
          timestamp: ts,
          provider: 'web-geolocation',
        }],
        session,
      );
    }
  }, [phase, simGpsActive, waitingForGun, session, courseRace, applyAcceptedFixBatch]);

  useEffect(() => {
    if (phase !== 'live' || !simGpsActive || !simAutoRunning || session?.status !== 'recording') return;
    const timer = window.setInterval(() => {
      const route = courseRouteRef.current;
      if (!route || route.distanceM <= 0) return;
      const nextChainage = Math.min(route.distanceM, simChainageRef.current + 3.2 * simSpeedMultiplier);
      handleSimJumpToChainage(nextChainage, { confirmJump: simSpeedMultiplier >= 20 });
      if (nextChainage >= route.distanceM) {
        setSimAutoRunning(false);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [phase, simGpsActive, simAutoRunning, session?.status, simSpeedMultiplier, handleSimJumpToChainage]);

  if (phase === 'live' && session) {
    const liveLocationState = resolveMapLocationButtonState({
      readinessEnabled: readiness?.locationEnabled,
      readinessPermission: readiness?.locationPermission,
      readinessLoading,
      geoStatus:
        session.status === 'paused'
          ? 'idle'
          : liveTrackingError
            ? 'error'
            : liveGpsPosition
              ? 'active'
              : 'locating',
      hasPosition: Boolean(liveGpsPosition),
    });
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
        headingStream={headingStream}
        locationState={liveLocationState}
        compassHud={compassHudProps}
        routeSnapEnabled={gunArmedRef.current || routeSnapEnabled}
        onToggleRouteSnap={gunArmedRef.current ? undefined : setRouteSnapEnabled}
        liveCheckpoints={liveCheckpoints}
        pendingCheckpointCount={pendingCheckpointCount}
        liveShareStatus={(() => {
          const meshSuffix = carriedMeshCount > 0 ? ` · ${carriedMeshCount} peer relay` : '';
          if (session.shareLiveRace) {
            if (waitingForGun) return 'Waiting for wave start (GPS ready)';
            if (session.provisionalOfflineStart) return `GPS-only offline + BLE mesh${meshSuffix}`;
            if (session.status === 'paused') return 'Sharing paused';
            if (liveShareStatus === 'lan-relay') return `On-site LAN relay active${meshSuffix}`;
            const latestAck = Math.max(liveUploadRef.current.cloudAcknowledgedAtMs, liveUploadRef.current.lanAcknowledgedAtMs);
            if (liveShareStatus === 'buffering' || (latestAck > 0 && nowTickMs - latestAck > LIVE_POSITION_STALE_MS)) {
              return `GPS-only + BLE mesh buffering${meshSuffix}`;
            }
            if (liveShareStatus === 'live') return `Cloud live + BLE mesh${meshSuffix}`;
            return `Waiting for GPS upload${meshSuffix}`;
          }
          if (session.raceArmed) {
            if (waitingForGun) return 'Waiting for wave start (GPS ready)';
            if (session.provisionalOfflineStart) return `GPS-only offline mode${meshSuffix}`;
            return `Live sharing off${meshSuffix}`;
          }
          return undefined;
        })()}
        canStartGpsOnlyOffline={Boolean(session.raceArmed && waitingForGun)}
        onStartGpsOnlyOffline={handleStartGpsOnlyOffline}
        wearConnected={wearConnected}
        onRecalibrateLive={handleRecalibrateLive}
        liveBreadcrumbPoints={liveBreadcrumbPoints}
        liveTrailSegments={liveTrailSegments}
        matchedCourseSegments={matchedCourseSegments}
        isAutoFollowing={autoFollowLive}
        is3DEnabled={is3DEnabled}
        onToggle3D={setIs3DEnabled}
        onUserPanMap={handleUserPanMap}
        liveCorridor={liveCorridor}
        liveTrackingError={waitingForGun ? 'Armed. Waiting for your official wave gun start.' : liveTrackingError}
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
        onSimulatedGpsMapTap={simGpsActive && simTapToTeleport ? handleSimMapTap : undefined}
        devGpsOverlay={
          simGpsActive ? (
            <Suspense fallback={null}>
              <DevGpsSimulatorBar
                isCourseMode={session.mode === 'course'}
                totalDistanceM={session.mode === 'course' && courseRoute ? courseRoute.distanceM : 0}
                currentChainageM={simChainageM}
                currentLat={simCoord?.lat ?? liveGpsPosition?.lat ?? null}
                currentLon={simCoord?.lon ?? liveGpsPosition?.lon ?? null}
                autoRunning={simAutoRunning}
                speedMultiplier={simSpeedMultiplier}
                offCourse={simOffCourse}
                tapToTeleport={simTapToTeleport}
                awaitingGun={Boolean(session.raceArmed && waitingForGun)}
                liveShareStatus={
                  session.shareLiveRace
                    ? liveShareStatus === 'live'
                      ? 'Cloud Live'
                      : liveShareStatus === 'lan-relay'
                        ? 'LAN Live'
                        : liveShareStatus === 'buffering'
                          ? 'Buffering'
                          : 'Waiting'
                    : 'Private'
                }
                markers={session.mode === 'course' ? courseMarkers : []}
                liveCheckpoints={liveCheckpoints}
                onToggleAutoRun={() => setSimAutoRunning((prev) => !prev)}
                onChangeSpeed={setSimSpeedMultiplier}
                onJumpToChainage={(nextChainage) => handleSimJumpToChainage(nextChainage, { confirmJump: true })}
                onJumpToCheckpoint={handleSimJumpToCheckpoint}
                onStepFreeDirection={handleSimFreeStep}
                onToggleOffCourse={() => {
                  const nextOff = !simOffCourse;
                  setSimOffCourse(nextOff);
                  const route = courseRouteRef.current;
                  if (route && route.points.length >= 2) {
                    const pos = interpolateRoutePositionAtChainage(route, simChainageRef.current);
                    const target = nextOff ? offsetCoordMeters(pos.lat, pos.lon, 0, 60) : { lat: pos.lat, lon: pos.lon };
                    injectSimulatedGpsFix(target.lat, target.lon, pos.headingDeg, true);
                  }
                }}
                onToggleTapToTeleport={() => setSimTapToTeleport((prev) => !prev)}
                onForceSyncHub={handleSimForceSync}
              />
            </Suspense>
          ) : undefined
        }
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

  const setupNeedsLocationEnable = Boolean(
    (readiness && (!readiness.locationEnabled || readiness.locationPermission !== 'granted')) ||
      (!readiness && !geo.position && geo.status !== 'locating'),
  );

  const setupLocationState = resolveMapLocationButtonState({
    readinessEnabled: readiness?.locationEnabled,
    readinessPermission: readiness?.locationPermission,
    readinessLoading,
    geoStatus: geo.status,
    hasPosition: Boolean(geo.position),
  });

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
            headingStream={headingStream}
            compassHud={compassHudProps}
            locateStatus={geo.status}
            locationState={setupLocationState}
            compactControls
            onMapCanvasTap={() => setSheetExpanded(false)}
            flyToTrigger={geo.position ? flyToTrigger : null}
            onLocateMe={() => {
              if (setupLocationState === 'off') {
                void handleEnableLocation('setup');
              } else if (geo.position) {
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
          <button
            type="button"
            onClick={() => setSheetExpanded((prev) => !prev)}
            aria-expanded={sheetExpanded}
            className="min-w-0 flex items-center gap-2.5 flex-1 text-left cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
          >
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
          </button>

          <div className="flex items-center gap-1.5 shrink-0">
            {!sheetExpanded ? (
              <button
                type="button"
                onClick={() => void handleStartRun()}
                disabled={courseStartBlocked}
                className="min-h-11 px-4 rounded-full bg-red-700 hover:bg-red-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60 transition-colors"
              >
                <Play className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{officialCourse ? 'Start race' : selectedCourseKey ? 'Start course' : 'Start'}</span>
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
              className="relative min-h-11 min-w-11 rounded-full border border-[var(--border-default)] bg-[var(--surface-inset)] hover:bg-[var(--surface-hover)] text-[var(--text-primary)] inline-flex items-center justify-center cursor-pointer transition-colors"
            >
              {sheetExpanded ? (
                <ChevronDown className="w-4 h-4" aria-hidden="true" />
              ) : (
                <ChevronUp className="w-4 h-4" aria-hidden="true" />
              )}
              {!sheetExpanded && recoveryLoaded && recoveredDraft && (
                <span
                  aria-label="Unfinished run draft waiting"
                  className="absolute top-1.5 right-1.5 size-2 rounded-full bg-amber-500 ring-2 ring-[var(--surface-card)]"
                />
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
                {selectedCourseKey && loadedCourse && <p role="status" className="text-sm font-semibold text-[var(--text-primary)]">{awaitingCourseContext ? 'Checking your race registration...' : officialCourse ? `Registered race course · Bib ${exactRegistration?.bibNumber}` : 'Course run · GPS checkpoints saved locally'}</p>}
                {selectedCourseKey && loadedCourse && <p className="text-xs text-[var(--text-secondary)]">The GPS head follows the GPX within its accuracy-adjusted corridor. Green marks the recorded route. If you leave the trail, follow the return prompt.</p>}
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
                    <button type="button" onClick={() => setCourseRetryNonce((nonce) => nonce + 1)} className="min-h-11 shrink-0 px-2 text-red-700 dark:text-red-400 font-semibold underline">Retry course</button>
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

              {selectedCourseKey && (
                <details className="border-t border-[var(--border-subtle)] pt-2">
                  <summary className="cursor-pointer list-none flex items-center justify-between gap-2 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] select-none min-h-8">
                    <span>Venue Wi-Fi LAN relay (optional)</span>
                    <span className="font-mono text-[11px] text-[var(--text-secondary)] truncate max-w-[160px]">
                      {lanRelaySavedUrl || 'Auto / Off'}
                    </span>
                  </summary>
                  <div className="mt-2 space-y-2">
                    <p className="text-xs text-[var(--text-secondary)]">
                      Connect to the organizer timing Wi-Fi when mobile data is absent. Private LAN addresses only.
                    </p>
                    <div className="flex items-center gap-2">
                      <label htmlFor={`${baseId}-lan-relay-input`} className="sr-only">
                        Venue Wi-Fi LAN relay URL
                      </label>
                      <input
                        id={`${baseId}-lan-relay-input`}
                        type="url"
                        inputMode="url"
                        value={lanRelayDraft}
                        onChange={(e) => {
                          setLanRelayDraft(e.target.value);
                          if (lanRelayError) setLanRelayError(null);
                        }}
                        placeholder="http://192.168.1.50:3000"
                        className="min-h-10 min-w-0 flex-1 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 text-xs font-mono text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const trimmed = lanRelayDraft.trim();
                          if (!trimmed) {
                            saveConfiguredLanRelayUrl(null);
                            setLanRelaySavedUrl(null);
                            setLanRelayError(null);
                            setLanRelayNonce((n) => n + 1);
                            notify({ tone: 'info', title: 'Venue LAN relay cleared' });
                            return;
                          }
                          const saved = saveConfiguredLanRelayUrl(trimmed);
                          if (!saved) {
                            setLanRelayError('Enter a private LAN URL (e.g. http://192.168.1.50:3000 or http://timing.local:3000).');
                            return;
                          }
                          setLanRelayDraft(saved);
                          setLanRelaySavedUrl(saved);
                          setLanRelayError(null);
                          setLanRelayNonce((n) => n + 1);
                          notify({ tone: 'success', title: 'Venue LAN relay saved', message: saved });
                        }}
                        className="min-h-10 shrink-0 rounded-xl bg-red-700 hover:bg-red-600 text-white px-3 text-xs font-semibold cursor-pointer transition-colors"
                      >
                        Save
                      </button>
                      {lanRelaySavedUrl && (
                        <button
                          type="button"
                          onClick={() => {
                            saveConfiguredLanRelayUrl(null);
                            setLanRelayDraft('');
                            setLanRelaySavedUrl(null);
                            setLanRelayError(null);
                            setLanRelayNonce((n) => n + 1);
                          }}
                          className="min-h-10 shrink-0 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:border-red-600/60 px-2.5 text-xs font-semibold text-[var(--text-primary)] cursor-pointer transition-colors"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    {lanRelayError && (
                      <p role="alert" className="text-xs font-semibold text-red-700 dark:text-red-400">
                        {lanRelayError}
                      </p>
                    )}
                  </div>
                </details>
              )}
            </div>

            {/* Developer Mode: Simulated GPS Option (Test Races & Free Run only) */}
            {simGpsAllowed ? (
              <div className="rounded-2xl border border-amber-600/50 bg-amber-500/12 p-3 space-y-1.5">
                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <span className="flex items-center gap-2 min-w-0">
                    <FlaskConical className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0" aria-hidden="true" />
                    <span className="text-xs font-semibold text-[var(--text-primary)]">
                      Developer Mode: Simulate GPS ({selectedCourseKey ? 'Test Race' : 'Free Run'})
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    checked={useSimulatedGps}
                    onChange={(e) => setUseSimulatedGps(e.target.checked)}
                    className="rp-checkbox shrink-0"
                  />
                </label>
                <p className="text-xs text-[var(--text-secondary)]">
                  {selectedCourseKey
                    ? officialCourse && exactRegistration?.bibNumber
                      ? `Simulates movement along checkpoints and streams Live Hub presence as bib #${exactRegistration.bibNumber}.`
                      : 'Runs simulated GPS along this Test Race route. Seed or assign a Test Runner bib to stream checkpoints to Live Hub.'
                    : 'Simulates GPS coordinates on Free Run without device location hardware.'}
                </p>
              </div>
            ) : runnerDevMode.enabled && selectedCourseKey && activeCourseRaceDoc ? (
              <div className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-inset)] px-3 py-2.5 text-xs text-[var(--text-secondary)]">
                Developer GPS simulation is disabled on live official races. Select a Test Race or Free Run to simulate GPS.
              </div>
            ) : null}

            {/* Slide to Start Run Pill */}
            <SlideToStartControl
              label={
                calibration.isReady
                  ? (officialCourse ? 'Slide to start race' : selectedCourseKey ? 'Slide to start course run' : 'Slide to start run')
                  : 'Slide to start (calibrating...)'
              }
              loadingLabel="Loading route..."
              loading={Boolean(selectedCourseKey && courseLoading)}
              disabled={courseStartBlocked}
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
