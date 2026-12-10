import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LazyMotion, MotionConfig, domMax } from 'motion/react';
import '../../src/index.css';
import { AccessContext } from '../../src/lib/access';
import { defaults } from '../../src/lib/accessPolicy';
import { WorkspaceHeaderProvider } from '../../src/lib/workspaceHeader';
import FeedbackProvider from '../../src/components/ui/FeedbackProvider';
import RunnerRecordPanel from '../../src/components/runner/RunnerRecordPanel';
import { RecordLiveView, type LiveCheckpointStatusItem } from '../../src/components/runner/RunnerRecordViews';
import { TimingConsoleForRace } from '../../src/components/TimingConsole';
import { processCanonicalGeometry } from '../../src/lib/routes/geometry';
import { createGpsFilterState } from '../../src/lib/routes/gpsFilter';
import type { RouteMarker, RouteSelectionState } from '../../src/lib/routes/types';
import type { RunnerLocationProjection } from '../../src/lib/routes/useRunnerGeolocation';
import type { ActiveRunSession, RunSplitKm } from '../../src/lib/runs/types';
import type { ChipRead, Race, RunnerProfile, UserProfile } from '../../src/types';

const params = new URLSearchParams(window.location.search);
const initialTheme: 'light' | 'dark' = params.get('theme') === 'light' ? 'light' : 'dark';
const view = params.get('view') || 'live';
const initialCourseState = params.get('state') === 'offcourse' ? 'offcourse' : 'snapped';

const TRAIL_POINTS = [
  { latitude: 8.284, longitude: 124.946, elevationM: 710 },
  { latitude: 8.288, longitude: 124.950, elevationM: 745 },
  { latitude: 8.293, longitude: 124.955, elevationM: 790 },
  { latitude: 8.298, longitude: 124.961, elevationM: 830 },
  { latitude: 8.303, longitude: 124.966, elevationM: 810 },
  { latitude: 8.308, longitude: 124.970, elevationM: 760 },
];

const processedRoute = processCanonicalGeometry({
  version: 1,
  sourceKind: 'gpx',
  segments: [
    {
      id: 'seg-main',
      sourceKind: 'gpx',
      points: TRAIL_POINTS.map((p) => ({
        lat: p.latitude,
        lon: p.longitude,
        ele: p.elevationM,
      })),
    },
  ],
});

function makeMarker(
  id: string,
  kind: RouteMarker['kind'],
  name: string,
  pointIndex: number,
  chainageM: number,
  timingCheckpointId: string,
): RouteMarker {
  const pt = TRAIL_POINTS[pointIndex];
  return {
    id,
    kind,
    name,
    description: `${name} station`,
    latitude: pt.latitude,
    longitude: pt.longitude,
    chainageM,
    segmentIndex: 0,
    pointIndex,
    passNumber: 1,
    offsetMeters: 0,
    needsReview: false,
    offCourseBlocked: false,
    offCourseConfirmed: false,
    timingCheckpointId,
    services: ['Water', 'Timing'],
    photos: [],
    visibility: 'public',
  };
}

const markers: RouteMarker[] = [
  makeMarker('mk-start', 'start', 'Start Arch', 0, 0, 'cp-start'),
  makeMarker('mk-5k', 'timing', '5K Aid', 2, 1450, 'cp-5k'),
  makeMarker('mk-ridge', 'timing', 'Ridge View', 3, 2250, 'cp-ridge'),
  makeMarker('mk-finish', 'finish', 'Finish', 5, processedRoute.distanceM, 'cp-finish'),
];

const nowMs = Date.now();
const fixtureSession: ActiveRunSession = {
  sessionId: 'sess-trail-audit-1',
  uid: 'runner-fixture-1',
  mode: 'course',
  status: 'recording',
  courseRef: {
    raceId: 'race-sumilao-trail',
    distanceId: 'd-10k',
    raceName: 'Sumilao Trail 10K',
    distanceLabel: '10K',
    advertisedKm: 10,
    region: 'Mindanao',
  },
  startedAtMs: nowMs - 18 * 60_000,
  pausedAtMs: null,
  accumulatedPausedMs: 0,
  movingTimeMs: 18 * 60_000,
  distanceM: 1820,
  elevationGainM: 112,
  elevationLossM: 18,
  netKcal: 138,
  restingKcal: 22,
  totalKcal: 160,
  maxSpeedMps: 3.6,
  homePrivacyTrimEnabled: false,
  gpsFilter: createGpsFilterState(),
  points: [
    { lat: TRAIL_POINTS[0].latitude, lon: TRAIL_POINTS[0].longitude, ele: 710, timestampMs: nowMs - 18 * 60_000, accuracyM: 5, speedMps: 3.1, snappedToRoute: true, chainageM: 0, offRouteMeters: 2 },
    { lat: TRAIL_POINTS[1].latitude, lon: TRAIL_POINTS[1].longitude, ele: 745, timestampMs: nowMs - 11 * 60_000, accuracyM: 6, speedMps: 3.0, snappedToRoute: true, chainageM: 640, offRouteMeters: 3 },
    { lat: TRAIL_POINTS[2].latitude, lon: TRAIL_POINTS[2].longitude, ele: 790, timestampMs: nowMs - 4 * 60_000, accuracyM: 6, speedMps: 2.9, snappedToRoute: true, chainageM: 1450, offRouteMeters: 4 },
  ],
  lastAcceptedAtMs: nowMs - 1500,
  lastElevationAnchorM: 790,
  routeSnapEnabled: true,
  lastSnappedChainageM: 1450,
  wasOnCourse: true,
  calibratedAtMs: nowMs - 19 * 60_000,
  updatedAtMs: nowMs,
};

const fixtureSplits: RunSplitKm[] = [
  {
    kmIndex: 1,
    distanceM: 1000,
    elapsedSec: 324,
    movingSec: 324,
    paceSecPerKm: 324,
    elevationGainM: 54,
    elevationLossM: 6,
    avgGradePct: 4.8,
    caloriesKcal: 86.4,
  },
];

const timingRace: Race = {
  id: 'race-sumilao-trail',
  name: 'SUMILAO TRAIL 10K 2026',
  date: '2026-12-09',
  createdBy: 'fixture-admin',
  createdAt: '2026-11-01T00:00:00Z',
  gunStartTime: '2026-12-09T06:00:00.000Z',
  waveStartTimes: { '10K': '2026-12-09T06:00:00.000Z' },
  distances: [{ id: 'd-10k', km: 10, label: '10K', price: 950, cutoffMinutes: 150 }],
  entryCategories: ['solo'],
  inclusions: ['Bib', 'Timing Chip', 'Finisher Medal'],
  checkpoints: [
    { id: 'cp-checkin', label: 'Check-In', order: 0, type: 'checkin', mandatory: false },
    { id: 'cp-start', label: 'Start', order: 1, type: 'start', mandatory: true },
    { id: 'cp-5k', label: '5K Aid', order: 2, type: 'intermediate', mandatory: true },
    { id: 'cp-ridge', label: 'Ridge View', order: 3, type: 'intermediate', mandatory: false },
    { id: 'cp-finish', label: 'Finish', order: 4, type: 'finish', mandatory: true },
  ],
  ageCategories: [
    { id: 'm-open', label: 'Male 18-29', gender: 'male', minAge: 18, maxAge: 29 },
  ],
};

const timingRunners: RunnerProfile[] = [
  {
    uid: 'runner-1',
    raceId: timingRace.id,
    fullName: 'JUAN DELA CRUZ',
    bibNumber: '10-101',
    chipId: 'E28068940000401A7B3C1001',
    distance: '10K',
    entryCategory: 'solo',
    gender: 'male',
    age: 28,
    paymentStatus: 'paid',
    createdAt: '2026-11-10T08:00:00.000Z',
  },
  {
    uid: 'runner-2',
    raceId: timingRace.id,
    fullName: 'MARIA CLARA SANTOS',
    bibNumber: '10-102',
    chipId: 'E28068940000401A7B3C1002',
    distance: '10K',
    entryCategory: 'solo',
    gender: 'female',
    age: 26,
    paymentStatus: 'paid',
    createdAt: '2026-11-11T08:00:00.000Z',
  },
];

const timingReads: ChipRead[] = [
  {
    id: 'r-st-101',
    raceId: timingRace.id,
    bibNumber: '10-101',
    checkpointId: 'cp-start',
    timestamp: '2026-12-09T06:00:05.0000000Z',
    source: 'rfid-bridge',
    recordedBy: 'system',
    createdAt: '2026-12-09T06:00:05.000Z',
  },
  {
    id: 'gps_race-sumilao-trail_10-101_cp-5k',
    raceId: timingRace.id,
    bibNumber: '10-101',
    checkpointId: 'cp-5k',
    timestamp: '2026-12-09T06:24:12.0000000Z',
    source: 'gps-checkpoint',
    gpsAccuracyM: 6,
    gpsDistanceM: 9,
    snappedChainageM: 5002,
    recordedBy: 'runner-1',
    createdAt: '2026-12-09T06:24:12.000Z',
  },
  {
    id: 'r-fn-101',
    raceId: timingRace.id,
    bibNumber: '10-101',
    checkpointId: 'cp-finish',
    timestamp: '2026-12-09T06:51:40.0000000Z',
    source: 'rfid-bridge',
    recordedBy: 'system',
    createdAt: '2026-12-09T06:51:40.000Z',
  },
];

const setupFixtureUser: UserProfile = {
  uid: 'runner-fixture-1',
  email: 'runner@racepulse.ph',
  displayName: 'Juan Dela Cruz',
  role: 'runner',
  approved: true,
  createdAt: '2026-11-01T00:00:00.000Z',
  weightKg: 65,
};

function TrailAuditApp() {
  const [theme, setTheme] = useState<'light' | 'dark'>(initialTheme);
  const [headingUpMode, setHeadingUpMode] = useState(false);
  const [routeSnapEnabled, setRouteSnapEnabled] = useState(true);
  const [offCourse, setOffCourse] = useState(initialCourseState === 'offcourse');
  const [recalCount, setRecalCount] = useState(0);
  const [splitsOpen, setSplitsOpen] = useState(false);
  const [fixtureRunners, setFixtureRunners] = useState(timingRunners);
  const [fixtureReads, setFixtureReads] = useState(timingReads);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  const liveCheckpoints: LiveCheckpointStatusItem[] = useMemo(
    () => [
      { checkpointId: 'cp-start', label: 'Start Arch', chainageM: 0, status: 'synced', passedAtMs: nowMs - 18 * 60_000 },
      { checkpointId: 'cp-5k', label: '5K Aid', chainageM: 1450, status: 'synced', passedAtMs: nowMs - 4 * 60_000 },
      { checkpointId: 'cp-ridge', label: 'Ridge View', chainageM: 2250, status: 'queued', passedAtMs: nowMs - 30_000 },
      { checkpointId: 'cp-finish', label: 'Finish', chainageM: processedRoute.distanceM, status: 'upcoming' },
    ],
    [],
  );

  const liveCorridor: RunnerLocationProjection = useMemo(
    () => ({
      chainageM: 1450,
      passNumber: 1,
      offRouteMeters: offCourse ? 84 : 4,
      onCourse: !offCourse,
      snappedLat: TRAIL_POINTS[2].latitude,
      snappedLon: TRAIL_POINTS[2].longitude,
      routeTangentDeg: 46,
      bearingToCourseDeg: 112,
      nearestElevationM: 790,
      nearestGradePct: 4.5,
      nearestMarker: markers[1],
      nearestMarkerDistanceM: offCourse ? 84 : 4,
      nextMarker: markers[2],
      nextMarkerDistanceAlongM: 800,
      distanceRemainingM: Math.max(0, processedRoute.distanceM - 1450),
      progressPct: Math.min(100, (1450 / Math.max(1, processedRoute.distanceM)) * 100),
    }),
    [offCourse],
  );

  const selection: RouteSelectionState = useMemo(
    () => ({
      chainageM: 1450,
      passNumber: 1,
      segmentIndex: 0,
      pointIndex: 2,
      latitude: TRAIL_POINTS[2].latitude,
      longitude: TRAIL_POINTS[2].longitude,
      elevation: 790,
      markerId: 'mk-5k',
    }),
    [],
  );

  if (view === 'setup') {
    return (
      <div className="h-dvh bg-[var(--surface-page)] text-[var(--text-primary)] flex flex-col overflow-hidden">
        <RunnerRecordPanel
          profile={setupFixtureUser}
          theme={theme}
          onOpenProfile={() => {}}
        />
      </div>
    );
  }

  if (view === 'timing') {
    return (
      <div className="min-h-dvh bg-[var(--surface-page)] text-[var(--text-primary)] p-2 sm:p-4">
        <TimingConsoleForRace
          race={timingRace}
          races={[timingRace]}
          onSelectRace={() => {}}
          uid="fixture-admin"
          initialMode="record"
          initialModeNonce={1}
          fixtureRunners={fixtureRunners}
          fixtureChipReads={fixtureReads}
          onFixtureRunnersChange={setFixtureRunners}
          onFixtureChipReadsChange={setFixtureReads}
        />
      </div>
    );
  }

  return (
    <div className="h-dvh bg-[var(--surface-page)] text-[var(--text-primary)] flex flex-col overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs px-3 py-2 border-b border-[var(--border-default)] bg-[var(--surface-card)] shrink-0">
        <span className="font-semibold text-[var(--text-primary)]" data-testid="audit-state-summary">
          Trail HUD Audit | Snap: {routeSnapEnabled ? 'ON' : 'OFF'} | Heading-Up: {headingUpMode ? 'ON' : 'OFF'} | Recalibrated: {recalCount}
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setOffCourse((v) => !v)}
            className="px-2.5 py-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-page)] font-semibold"
            data-testid="toggle-offcourse-btn"
          >
            {offCourse ? 'Simulate On-Course' : 'Simulate Off-Course'}
          </button>
          <button
            type="button"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            className="px-2.5 py-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-page)] font-semibold"
          >
            Theme: {theme}
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 flex flex-col">
        <RecordLiveView
          session={fixtureSession}
          theme={theme}
          onToggleMapTheme={setTheme}
          mapRoute={processedRoute}
          routeIdentityKey="sumilao-trail-10k"
          markers={markers}
          selection={selection}
          liveGpsPosition={{
            lat: offCourse ? 8.2944 : TRAIL_POINTS[2].latitude,
            lon: offCourse ? 124.9532 : TRAIL_POINTS[2].longitude,
            accuracyM: 6,
            headingDeg: 48,
            isStale: false,
            routeSnapped: !offCourse && routeSnapEnabled,
            offRoute: offCourse,
            headingSource: 'fused',
          }}
          headingUpMode={headingUpMode}
          onToggleHeadingUp={setHeadingUpMode}
          locationState={params.get('location') === 'off' ? 'off' : 'active'}
          compassHud={{
            headingDeg: 48,
            source: 'fused',
            needsCalibration: false,
            permissionState: 'granted',
          }}
          routeSnapEnabled={routeSnapEnabled}
          onToggleRouteSnap={setRouteSnapEnabled}
          liveCheckpoints={liveCheckpoints}
          pendingCheckpointCount={1}
          liveShareStatus="Recording offline · waiting to sync"
          wearConnected
          onRecalibrateLive={() => setRecalCount((c) => c + 1)}
          liveBreadcrumbPoints={TRAIL_POINTS.slice(0, 3).map((p) => ({ lat: p.latitude, lon: p.longitude }))}
          liveTrailSegments={[]}
          matchedCourseSegments={[TRAIL_POINTS.slice(0, 3).map((point) => [point.longitude, point.latitude] as [number, number])]}
          isAutoFollowing
          is3DEnabled={false}
          onToggle3D={() => {}}
          onUserPanMap={() => {}}
          liveCorridor={liveCorridor}
          liveTrackingError={null}
          liveElapsedMs={18 * 60_000}
          liveAvgPaceSecPerKm={324}
          liveCurrentPaceSecPerKm={318}
          liveSplits={fixtureSplits}
          splitsOpen={splitsOpen}
          onToggleSplits={() => setSplitsOpen((s) => !s)}
          flyToTrigger={null}
          onMapFirstCameraReady={() => {}}
          onLocateMe={() => {}}
          onCenterOnUser={() => {}}
          onPauseRun={() => {}}
          onResumeRun={() => {}}
          onFinishRun={() => {}}
          onDiscardRun={() => {}}
        />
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
              <TrailAuditApp />
            </WorkspaceHeaderProvider>
          </AccessContext.Provider>
        </FeedbackProvider>
      </MotionConfig>
    </LazyMotion>
  </React.StrictMode>,
);
