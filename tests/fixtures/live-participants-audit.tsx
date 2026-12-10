import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/index.css';
import LiveRunnerMap from '../../src/components/routes/LiveRunnerMap';
import { processCanonicalGeometry } from '../../src/lib/routes/geometry';
import type { PublishedRaceRoute, CanonicalRouteGeometry, RouteMarker } from '../../src/lib/routes/types';
import type { ChipRead, LiveRunnerPresence, Race, RunnerProfile } from '../../src/types';

const now = Date.now();
const timestamp = (offset = 0) => new Date(now + offset).toISOString();
const theme = new URLSearchParams(location.search).get('theme') === 'dark' ? 'dark' : 'light';
document.documentElement.classList.toggle('dark', theme === 'dark');
const race: Race = {
  id: 'simulation',
  name: 'Trail GPS simulation',
  date: '2026-12-09',
  createdAt: timestamp(),
  createdBy: 'simulation',
  distances: [
    { id: 'd5', label: '5K', km: 5, price: 0 },
    { id: 'd10', label: '10K', km: 10, price: 0 },
  ],
  checkpoints: [
    { id: 'start', label: 'Start', order: 0, type: 'start', mandatory: true },
    { id: 'aid', label: 'Aid station', order: 1, type: 'intermediate', mandatory: true },
    { id: 'finish', label: 'Finish', order: 2, type: 'finish', mandatory: true },
  ],
  ageCategories: [],
  inclusions: [],
};
const makeCourse = (distanceId: string, label: string, km: number, shift: number): PublishedRaceRoute => {
  const geometry: CanonicalRouteGeometry = {
    version: 1,
    sourceKind: 'gpx',
    segments: [
      {
        id: 'sim-route',
        sourceKind: 'gpx',
        points: Array.from({ length: 22 }, (_, i) => ({
          lat: 8.15 + i * 0.0005 + Math.sin(i / 4) * 0.0015 + shift,
          lon: 125.12 + i * 0.0005,
          ele: 450 + i * 3,
        })),
      },
    ],
  };
  const route = processCanonicalGeometry(geometry);
  const markers: RouteMarker[] = [0, 10, 21].map((index, i) => ({
    id: `marker-${i}`,
    kind: i === 0 ? 'start' : i === 2 ? 'finish' : 'timing',
    name: ['Start', 'Aid station', 'Finish'][i],
    description: '',
    latitude: route.points[index].latitude,
    longitude: route.points[index].longitude,
    chainageM: route.points[index].chainageM,
    segmentIndex: 0,
    pointIndex: index,
    passNumber: 1,
    offsetMeters: 0,
    needsReview: false,
    offCourseBlocked: false,
    offCourseConfirmed: false,
    timingCheckpointId: ['start', 'aid', 'finish'][i],
    services: [],
    photos: [],
    visibility: 'public',
  }));
  return {
    id: `pub-${distanceId}`,
    raceId: race.id,
    raceName: race.name,
    raceDate: race.date,
    distanceId,
    distanceLabel: label,
    advertisedKm: km,
    measuredDistanceM: route.distanceM,
    elevationGainM: route.elevationGainM,
    elevationLossM: route.elevationLossM,
    presetId: `preset-${distanceId}`,
    versionId: `version-${distanceId}`,
    versionNumber: 1,
    geometryHash: distanceId,
    canonicalGeometry: geometry,
    elevationProvenance: route.elevationProvenance,
    markers,
    chapters: [],
    status: 'published',
    publishedAt: timestamp(),
    publishedBy: 'simulation',
    reviewedAt: timestamp(),
  };
};
const courses = [makeCourse('d5', '5K', 5, 0), makeCourse('d10', '10K', 10, 0.002)];
const base: LiveRunnerPresence = {
  id: 'a',
  raceId: race.id,
  bibNumber: '501',
  displayName: 'Runner A',
  distance: '5K',
  publicationId: courses[0].id,
  lat: 8.155,
  lon: 125.124,
  source: 'gps-checkpoint',
  transport: 'cloud',
  fixAt: timestamp(),
  updatedAt: timestamp(),
  shareLive: true,
  accuracyM: 6,
  onCourse: true,
  lastCheckpointLabel: 'Start',
  passedCheckpointIds: ['start'],
  trail: [
    { lat: 8.15, lon: 125.12, fixAt: timestamp(-15_000) },
    { lat: 8.1525, lon: 125.122, fixAt: timestamp(-8_000) },
    { lat: 8.155, lon: 125.124, fixAt: timestamp() },
  ],
};
const runners: LiveRunnerPresence[] = [
  base,
  { ...base, id: 'b', bibNumber: '502', displayName: 'Runner B', lat: 8.1555, lon: 125.126, onCourse: false, trail: [] },
  { ...base, id: 'c', bibNumber: '503', displayName: 'Runner C', lat: 8.158, lon: 125.127, fixAt: timestamp(-60_000), transport: 'dtn-backfill', trail: [] },
  { ...base, id: 'd', bibNumber: '1001', displayName: 'Runner D', distance: '10K', publicationId: courses[1].id, lat: 8.162, lon: 125.13, finished: true, lastCheckpointLabel: 'Finish', trail: [] },
  { ...base, id: 'private', bibNumber: '504', displayName: 'Private runner', shareLive: false },
];
const lanRunners: LiveRunnerPresence[] = [
  { ...base, id: 'e', bibNumber: '505', displayName: 'Runner E (Mesh)', lat: 8.1562, lon: 125.1255, transport: 'peer-mesh-relay', relayHopCount: 2, originSource: 'watch-gps', fixAt: timestamp(-4_000), trail: [] },
];
const rfidReads: ChipRead[] = [
  { id: 'rfid_a_start', raceId: race.id, bibNumber: '501', checkpointId: 'start', timestamp: timestamp(-300_000), source: 'rfid-bridge', recordedBy: 'system', createdAt: timestamp(-300_000) },
  { id: 'gps_a_aid', raceId: race.id, bibNumber: '501', checkpointId: 'aid', timestamp: timestamp(-120_000), source: 'gps-checkpoint', recordedBy: 'u_501', createdAt: timestamp(-120_000) },
  { id: 'rfid_f_start', raceId: race.id, bibNumber: '506', checkpointId: 'start', timestamp: timestamp(-15_000), source: 'rfid-bridge', recordedBy: 'system', createdAt: timestamp(-15_000) },
];
const roster: RunnerProfile[] = [
  { uid: 'u_506', raceId: race.id, bibNumber: '506', fullName: 'Runner F (RFID Start)', distance: '5K', gender: 'male', age: 32, createdAt: timestamp(-86400_000) },
];

createRoot(document.getElementById('root')!).render(
  <main className="min-h-screen bg-[var(--surface-page)] text-[var(--text-primary)] p-4 sm:p-6">
    <div className="max-w-6xl mx-auto">
      <LiveRunnerMap
        race={race}
        includeRfidOnlyParticipants
        fixturePositions={runners}
        fixtureLanPositions={lanRunners}
        fixtureCourses={courses}
        fixtureChipReads={rfidReads}
        fixtureRunners={roster}
      />
    </div>
  </main>,
);
