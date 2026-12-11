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

// Real OpenStreetMap foot-routed Malaybalay City loop (Sawaga Bridge -> Fortich St -> Brgy 9 -> Capitol Grounds -> Bonifacio Dr)
const TRAIL_POINTS = [
  { latitude: 8.151833, longitude: 125.124888, elevationM: 622 },
  { latitude: 8.151325, longitude: 125.124389, elevationM: 625 },
  { latitude: 8.150985, longitude: 125.124363, elevationM: 626 },
  { latitude: 8.150712, longitude: 125.124466, elevationM: 628 },
  { latitude: 8.150436, longitude: 125.124815, elevationM: 629 },
  { latitude: 8.150023, longitude: 125.125366, elevationM: 632 },
  { latitude: 8.150305, longitude: 125.125684, elevationM: 633 },
  { latitude: 8.150526, longitude: 125.126016, elevationM: 635 },
  { latitude: 8.150723, longitude: 125.126314, elevationM: 636 },
  { latitude: 8.151491, longitude: 125.127436, elevationM: 641 },
  { latitude: 8.151716, longitude: 125.127628, elevationM: 642 },
  { latitude: 8.152003, longitude: 125.127721, elevationM: 643 },
  { latitude: 8.152311, longitude: 125.127740, elevationM: 644 },
  { latitude: 8.152679, longitude: 125.127435, elevationM: 645 },
  { latitude: 8.152936, longitude: 125.127137, elevationM: 646 },
  { latitude: 8.153240, longitude: 125.127058, elevationM: 647 },
  { latitude: 8.153532, longitude: 125.127506, elevationM: 649 },
  { latitude: 8.153723, longitude: 125.127904, elevationM: 650 },
  { latitude: 8.154011, longitude: 125.128399, elevationM: 651 },
  { latitude: 8.154346, longitude: 125.128335, elevationM: 653 },
  { latitude: 8.154768, longitude: 125.128003, elevationM: 654 },
  { latitude: 8.155065, longitude: 125.128337, elevationM: 655 },
  { latitude: 8.155324, longitude: 125.128758, elevationM: 656 },
  { latitude: 8.155630, longitude: 125.128580, elevationM: 657 },
  { latitude: 8.155930, longitude: 125.129028, elevationM: 658 },
  { latitude: 8.155612, longitude: 125.129221, elevationM: 658 },
  { latitude: 8.155668, longitude: 125.129507, elevationM: 659 },
  { latitude: 8.155751, longitude: 125.129788, elevationM: 659 },
  { latitude: 8.156101, longitude: 125.130038, elevationM: 660 },
  { latitude: 8.156337, longitude: 125.130271, elevationM: 660 },
  { latitude: 8.156415, longitude: 125.130603, elevationM: 660 },
  { latitude: 8.156698, longitude: 125.130361, elevationM: 661 },
  { latitude: 8.157060, longitude: 125.130085, elevationM: 661 },
  { latitude: 8.157306, longitude: 125.130359, elevationM: 661 },
  { latitude: 8.157550, longitude: 125.130631, elevationM: 661 },
  { latitude: 8.157849, longitude: 125.130683, elevationM: 661 },
  { latitude: 8.158127, longitude: 125.130559, elevationM: 662 },
  { latitude: 8.158447, longitude: 125.130540, elevationM: 662 },
  { latitude: 8.158799, longitude: 125.130621, elevationM: 662 },
  { latitude: 8.159183, longitude: 125.130540, elevationM: 662 },
  { latitude: 8.159779, longitude: 125.131005, elevationM: 661 },
  { latitude: 8.160189, longitude: 125.130931, elevationM: 661 },
  { latitude: 8.160759, longitude: 125.131149, elevationM: 660 },
  { latitude: 8.161276, longitude: 125.130851, elevationM: 660 },
  { latitude: 8.161478, longitude: 125.130632, elevationM: 659 },
  { latitude: 8.161887, longitude: 125.130156, elevationM: 658 },
  { latitude: 8.162173, longitude: 125.129832, elevationM: 658 },
  { latitude: 8.162472, longitude: 125.129503, elevationM: 657 },
  { latitude: 8.162735, longitude: 125.129223, elevationM: 656 },
  { latitude: 8.163148, longitude: 125.129500, elevationM: 655 },
  { latitude: 8.163365, longitude: 125.129226, elevationM: 655 },
  { latitude: 8.163884, longitude: 125.129426, elevationM: 653 },
  { latitude: 8.164230, longitude: 125.129765, elevationM: 652 },
  { latitude: 8.164802, longitude: 125.129335, elevationM: 650 },
  { latitude: 8.164611, longitude: 125.128994, elevationM: 649 },
  { latitude: 8.164156, longitude: 125.128526, elevationM: 648 },
  { latitude: 8.163620, longitude: 125.127998, elevationM: 646 },
  { latitude: 8.163374, longitude: 125.127756, elevationM: 645 },
  { latitude: 8.163009, longitude: 125.127416, elevationM: 643 },
  { latitude: 8.162660, longitude: 125.127802, elevationM: 642 },
  { latitude: 8.162303, longitude: 125.128194, elevationM: 640 },
  { latitude: 8.161555, longitude: 125.127534, elevationM: 637 },
  { latitude: 8.160953, longitude: 125.126979, elevationM: 635 },
  { latitude: 8.160731, longitude: 125.126754, elevationM: 634 },
  { latitude: 8.160494, longitude: 125.126589, elevationM: 633 },
  { latitude: 8.160071, longitude: 125.126357, elevationM: 631 },
  { latitude: 8.159281, longitude: 125.125908, elevationM: 628 },
  { latitude: 8.158728, longitude: 125.125781, elevationM: 626 },
  { latitude: 8.157616, longitude: 125.124834, elevationM: 622 },
  { latitude: 8.157180, longitude: 125.125301, elevationM: 620 },
  { latitude: 8.156990, longitude: 125.125529, elevationM: 619 },
  { latitude: 8.156714, longitude: 125.125872, elevationM: 618 },
  { latitude: 8.156514, longitude: 125.126122, elevationM: 617 },
  { latitude: 8.156148, longitude: 125.126592, elevationM: 616 },
  { latitude: 8.155829, longitude: 125.127013, elevationM: 615 },
  { latitude: 8.155598, longitude: 125.126793, elevationM: 614 },
  { latitude: 8.155005, longitude: 125.126228, elevationM: 612 },
  { latitude: 8.154590, longitude: 125.126626, elevationM: 611 },
  { latitude: 8.154975, longitude: 125.127098, elevationM: 610 },
  { latitude: 8.155213, longitude: 125.127389, elevationM: 609 },
  { latitude: 8.155069, longitude: 125.127767, elevationM: 608 },
  { latitude: 8.154831, longitude: 125.127954, elevationM: 608 },
  { latitude: 8.154417, longitude: 125.128279, elevationM: 607 },
  { latitude: 8.154075, longitude: 125.128506, elevationM: 606 },
  { latitude: 8.153775, longitude: 125.128003, elevationM: 606 },
  { latitude: 8.153532, longitude: 125.127506, elevationM: 605 },
  { latitude: 8.153412, longitude: 125.127210, elevationM: 605 },
  { latitude: 8.153162, longitude: 125.127057, elevationM: 605 },
  { latitude: 8.152849, longitude: 125.127221, elevationM: 604 },
  { latitude: 8.152557, longitude: 125.127623, elevationM: 604 },
  { latitude: 8.152234, longitude: 125.127741, elevationM: 604 },
  { latitude: 8.151901, longitude: 125.127697, elevationM: 604 },
  { latitude: 8.151564, longitude: 125.127516, elevationM: 604 },
  { latitude: 8.150758, longitude: 125.126365, elevationM: 604 },
  { latitude: 8.150526, longitude: 125.126016, elevationM: 605 },
  { latitude: 8.150305, longitude: 125.125684, elevationM: 605 },
  { latitude: 8.150104, longitude: 125.125422, elevationM: 605 },
  { latitude: 8.150436, longitude: 125.124815, elevationM: 606 },
  { latitude: 8.150682, longitude: 125.124505, elevationM: 606 },
  { latitude: 8.150866, longitude: 125.124272, elevationM: 607 },
  { latitude: 8.151201, longitude: 125.124332, elevationM: 607 },
  { latitude: 8.151675, longitude: 125.124744, elevationM: 608 },
  { latitude: 8.152118, longitude: 125.124922, elevationM: 609 },
  { latitude: 8.152217, longitude: 125.125238, elevationM: 610 },
  { latitude: 8.152207, longitude: 125.125309, elevationM: 611 },
];

const CP1_POINT_INDEX = 28;
const RUNNER_POINT_INDEX = 44;
const CP2_POINT_INDEX = 56;
const FINISH_POINT_INDEX = TRAIL_POINTS.length - 1;
const RUNNER_CHAINAGE_M = 2255;
const OFF_COURSE_LAT = 8.16180;
const OFF_COURSE_LON = 125.13132;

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
  makeMarker('mk-5k', 'timing', 'Brgy 9 Aid', CP1_POINT_INDEX, 1455, 'cp-5k'),
  makeMarker('mk-ridge', 'timing', 'Capitol Grounds', CP2_POINT_INDEX, 2981, 'cp-ridge'),
  makeMarker('mk-finish', 'finish', 'Finish', FINISH_POINT_INDEX, processedRoute.distanceM, 'cp-finish'),
];

const nowMs = Date.now();
const fixtureSession: ActiveRunSession = {
  sessionId: 'sess-trail-audit-1',
  uid: 'runner-fixture-1',
  mode: 'course',
  status: 'recording',
  courseRef: {
    raceId: 'race-malaybalay-loop',
    distanceId: 'd-5k',
    raceName: 'Malaybalay Capitol Loop',
    distanceLabel: '5K',
    advertisedKm: 5,
    region: 'Mindanao',
  },
  startedAtMs: nowMs - (12 * 60_000 + 10_000),
  pausedAtMs: null,
  accumulatedPausedMs: 0,
  movingTimeMs: 12 * 60_000 + 10_000,
  distanceM: RUNNER_CHAINAGE_M,
  elevationGainM: 48,
  elevationLossM: 12,
  netKcal: 152,
  restingKcal: 16,
  totalKcal: 168,
  maxSpeedMps: 3.6,
  homePrivacyTrimEnabled: false,
  gpsFilter: createGpsFilterState(),
  points: TRAIL_POINTS.slice(0, RUNNER_POINT_INDEX + 1).map((pt, idx) => ({
    lat: pt.latitude,
    lon: pt.longitude,
    ele: pt.elevationM,
    timestampMs: nowMs - Math.round(((RUNNER_POINT_INDEX - idx) / RUNNER_POINT_INDEX) * (12 * 60_000 + 10_000)),
    accuracyM: 4,
    speedMps: 3.09,
    snappedToRoute: true,
    chainageM: Math.round((idx / RUNNER_POINT_INDEX) * RUNNER_CHAINAGE_M),
    offRouteMeters: 3,
  })),
  lastAcceptedAtMs: nowMs - 1500,
  lastElevationAnchorM: 659,
  routeSnapEnabled: true,
  lastSnappedChainageM: RUNNER_CHAINAGE_M,
  wasOnCourse: true,
  calibratedAtMs: nowMs - 13 * 60_000,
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
      { checkpointId: 'cp-start', label: 'Start Arch', chainageM: 0, status: 'synced', passedAtMs: nowMs - (12 * 60_000 + 10_000) },
      { checkpointId: 'cp-5k', label: 'Brgy 9 Aid', chainageM: 1455, status: 'queued', passedAtMs: nowMs - 4 * 60_000 },
      { checkpointId: 'cp-ridge', label: 'Capitol Grounds', chainageM: 2981, status: 'upcoming' },
      { checkpointId: 'cp-finish', label: 'Finish', chainageM: processedRoute.distanceM, status: 'upcoming' },
    ],
    [],
  );

  const liveCorridor: RunnerLocationProjection = useMemo(
    () => ({
      chainageM: RUNNER_CHAINAGE_M,
      passNumber: 1,
      offRouteMeters: offCourse ? 84 : 4,
      onCourse: !offCourse,
      snappedLat: TRAIL_POINTS[RUNNER_POINT_INDEX].latitude,
      snappedLon: TRAIL_POINTS[RUNNER_POINT_INDEX].longitude,
      routeTangentDeg: 311,
      bearingToCourseDeg: 245,
      nearestElevationM: 659,
      nearestGradePct: 2.1,
      nearestMarker: markers[1],
      nearestMarkerDistanceM: offCourse ? 84 : 4,
      nextMarker: markers[2],
      nextMarkerDistanceAlongM: 726,
      distanceRemainingM: Math.max(0, processedRoute.distanceM - RUNNER_CHAINAGE_M),
      progressPct: Math.min(100, (RUNNER_CHAINAGE_M / Math.max(1, processedRoute.distanceM)) * 100),
    }),
    [offCourse],
  );

  const selection: RouteSelectionState = useMemo(
    () => ({
      chainageM: RUNNER_CHAINAGE_M,
      passNumber: 1,
      segmentIndex: 0,
      pointIndex: RUNNER_POINT_INDEX,
      latitude: TRAIL_POINTS[RUNNER_POINT_INDEX].latitude,
      longitude: TRAIL_POINTS[RUNNER_POINT_INDEX].longitude,
      elevation: 659,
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
          routeIdentityKey="malaybalay-capitol-5k"
          markers={markers}
          selection={selection}
          liveGpsPosition={{
            lat: offCourse ? OFF_COURSE_LAT : TRAIL_POINTS[RUNNER_POINT_INDEX].latitude,
            lon: offCourse ? OFF_COURSE_LON : TRAIL_POINTS[RUNNER_POINT_INDEX].longitude,
            accuracyM: 4,
            headingDeg: 311,
            isStale: false,
            routeSnapped: !offCourse && routeSnapEnabled,
            offRoute: offCourse,
            headingSource: 'fused',
          }}
          headingUpMode={headingUpMode}
          onToggleHeadingUp={setHeadingUpMode}
          locationState={params.get('location') === 'off' ? 'off' : 'active'}
          compassHud={{
            headingDeg: 311,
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
          liveBreadcrumbPoints={TRAIL_POINTS.slice(0, RUNNER_POINT_INDEX + 1).map((p) => ({ lat: p.latitude, lon: p.longitude }))}
          liveTrailSegments={[]}
          matchedCourseSegments={[TRAIL_POINTS.slice(0, RUNNER_POINT_INDEX + 1).map((point) => [point.longitude, point.latitude] as [number, number])]}
          isAutoFollowing
          is3DEnabled={false}
          onToggle3D={() => {}}
          onUserPanMap={() => {}}
          liveCorridor={liveCorridor}
          liveTrackingError={null}
          liveElapsedMs={12 * 60_000 + 10_000}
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
