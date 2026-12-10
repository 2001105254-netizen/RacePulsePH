import type {
  Checkpoint,
  ChipRead,
  LiveRunnerPresence,
  LiveTrackingTransport,
  RunnerProfile,
} from '../../types';
import type { PublishedRaceRoute, RouteMarker } from '../routes/types';
import { classifyLivePosition } from './livePositionSync';

export type FusedTrackingMode =
  | 'live'
  | 'off-course'
  | 'last-known'
  | 'rfid-checkpoint'
  | 'finished';

export type VerificationSource = 'rfid-verified' | 'manual-verified' | 'gps-only';

export interface CheckpointTimingDiscrepancy {
  checkpointId: string;
  checkpointLabel: string;
  deltaSeconds: number;
  rfidTimestamp: string;
  gpsTimestamp: string;
}

export interface FusedParticipantPresence extends LiveRunnerPresence {
  trackingMode: FusedTrackingMode;
  verificationSource: VerificationSource;
  rfidVerifiedCheckpointIds: string[];
  gpsOnlyCheckpointIds: string[];
  timingDiscrepancies: CheckpointTimingDiscrepancy[];
  latestRfidCheckpointLabel?: string;
  latestRfidTimestamp?: string;
}

export interface LiveTrackingFusionInput {
  raceId: string;
  cloudPositions: ReadonlyArray<LiveRunnerPresence>;
  lanPositions: ReadonlyArray<LiveRunnerPresence>;
  chipReads?: ReadonlyArray<ChipRead>;
  checkpoints?: ReadonlyArray<Checkpoint>;
  courses?: ReadonlyArray<PublishedRaceRoute>;
  runners?: ReadonlyArray<RunnerProfile>;
  nowMs: number;
  cloudConnected?: boolean;
  lanConnected?: boolean;
  includeRfidOnlyParticipants?: boolean;
}

const DISCREPANCY_THRESHOLD_MS = 60_000;

function normalizeBibKey(bib: string | undefined): string {
  return String(bib || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]+/g, '-');
}

function isValidCoord(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat)
    && Number.isFinite(lon)
    && Math.abs(lat) <= 90
    && Math.abs(lon) <= 180
  );
}

function validGpsPresence(entry: LiveRunnerPresence): boolean {
  return (
    entry.shareLive === true
    && Boolean(entry.publicationId)
    && isValidCoord(entry.lat, entry.lon)
  );
}

function mergePresenceTrails(
  a: Array<{ lat: number; lon: number; fixAt?: string }> | undefined,
  b: Array<{ lat: number; lon: number; fixAt?: string }> | undefined,
): Array<{ lat: number; lon: number; fixAt?: string }> {
  const combined = [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])];
  const untimed: Array<{ lat: number; lon: number; fixAt?: string }> = [];
  const timed = new Map<number, { lat: number; lon: number; fixAt?: string }>();
  for (const pt of combined) {
    if (!isValidCoord(pt.lat, pt.lon)) continue;
    const ms = pt.fixAt ? Date.parse(pt.fixAt) : NaN;
    if (Number.isFinite(ms)) {
      timed.set(ms, pt);
    } else {
      untimed.push(pt);
    }
  }
  const sortedTimed = Array.from(timed.entries())
    .sort(([x], [y]) => x - y)
    .map(([, pt]) => pt);
  const merged = [...untimed, ...sortedTimed];
  return merged.length <= 500 ? merged : merged.slice(-500);
}

function mergeTwoGpsPresences(
  primary: LiveRunnerPresence,
  secondary: LiveRunnerPresence,
): LiveRunnerPresence {
  const pMs = Date.parse(primary.fixAt || primary.updatedAt || '');
  const sMs = Date.parse(secondary.fixAt || secondary.updatedAt || '');
  const newer = Number.isFinite(sMs) && (!Number.isFinite(pMs) || sMs > pMs) ? secondary : primary;
  const older = newer === primary ? secondary : primary;
  const passedCheckpointIds = [
    ...new Set([...(older.passedCheckpointIds || []), ...(newer.passedCheckpointIds || [])]),
  ];
  return {
    ...older,
    ...newer,
    finished: Boolean(older.finished || newer.finished),
    passedCheckpointIds,
    trail: mergePresenceTrails(older.trail, newer.trail),
  };
}

function buildMarkerLookup(
  courses: ReadonlyArray<PublishedRaceRoute>,
): {
  byDistanceAndCheckpoint: Map<string, { marker: RouteMarker; course: PublishedRaceRoute }>;
  byCheckpoint: Map<string, { marker: RouteMarker; course: PublishedRaceRoute }>;
} {
  const byDistanceAndCheckpoint = new Map<string, { marker: RouteMarker; course: PublishedRaceRoute }>();
  const byCheckpoint = new Map<string, { marker: RouteMarker; course: PublishedRaceRoute }>();

  for (const course of courses) {
    const distKey = course.distanceLabel.trim().toLowerCase();
    for (const marker of course.markers || []) {
      if (!isValidCoord(marker.latitude, marker.longitude)) continue;
      const cpIds = [marker.timingCheckpointId, marker.id].filter(
        (v): v is string => typeof v === 'string' && v.trim().length > 0,
      );
      for (const cpId of cpIds) {
        const entry = { marker, course };
        byDistanceAndCheckpoint.set(`${distKey}::${cpId}`, entry);
        if (!byCheckpoint.has(cpId)) {
          byCheckpoint.set(cpId, entry);
        }
      }
    }
  }
  return { byDistanceAndCheckpoint, byCheckpoint };
}

function resolveCheckpointType(
  cp: Checkpoint | undefined,
  index: number,
  total: number,
): 'checkin' | 'start' | 'intermediate' | 'finish' {
  if (cp?.type) return cp.type;
  if (index === 0) return 'start';
  if (index === total - 1) return 'finish';
  return 'intermediate';
}

/**
 * Fuses Cloud GPS presence, on-site Local LAN GPS presence, and independent
 * UHF RFID / manual checkpoint scans into an honest, provenance-tagged view.
 *
 * Guarantees:
 * - Never fabricates or extrapolates coordinates between observations.
 * - Preserves strict consent gating (`includeRfidOnlyParticipants` must be false on public hubs).
 * - Elevates independent RFID/manual reads for checkpoint verification and offline-runner visibility.
 * - Flags >60s discrepancies between GPS geofence passes and independent RFID reads.
 */
export function fuseLiveParticipantTracking(
  input: LiveTrackingFusionInput,
): FusedParticipantPresence[] {
  const {
    raceId,
    cloudPositions,
    lanPositions,
    chipReads = [],
    checkpoints = [],
    courses = [],
    runners = [],
    nowMs,
    cloudConnected = true,
    lanConnected = true,
    includeRfidOnlyParticipants = false,
  } = input;

  const sortedCheckpoints = [...checkpoints].sort((a, b) => a.order - b.order);
  const checkpointById = new Map<string, { cp: Checkpoint; kind: string }>();
  sortedCheckpoints.forEach((cp, idx) => {
    checkpointById.set(cp.id, {
      cp,
      kind: resolveCheckpointType(cp, idx, sortedCheckpoints.length),
    });
  });

  const runnerByBib = new Map<string, RunnerProfile>();
  for (const r of runners) {
    if (r.raceId && r.raceId !== raceId) continue;
    const key = normalizeBibKey(r.bibNumber);
    if (key && !runnerByBib.has(key)) runnerByBib.set(key, r);
  }

  const markerLookup = buildMarkerLookup(courses);
  const resolveMarker = (distanceLabel: string, checkpointId: string) =>
    markerLookup.byDistanceAndCheckpoint.get(`${distanceLabel.trim().toLowerCase()}::${checkpointId}`)
    || markerLookup.byCheckpoint.get(checkpointId)
    || null;

  // 1. Merge Cloud and Local LAN GPS presences by bib
  const gpsByBib = new Map<string, LiveRunnerPresence>();
  for (const entry of cloudPositions) {
    if (!validGpsPresence(entry)) continue;
    const key = normalizeBibKey(entry.bibNumber || entry.id);
    if (!key) continue;
    const normalized: LiveRunnerPresence = {
      ...entry,
      transport: entry.transport ?? 'cloud',
    };
    const prev = gpsByBib.get(key);
    gpsByBib.set(key, prev ? mergeTwoGpsPresences(prev, normalized) : normalized);
  }
  for (const entry of lanPositions) {
    if (!validGpsPresence(entry)) continue;
    const key = normalizeBibKey(entry.bibNumber || entry.id);
    if (!key) continue;
    const normalized: LiveRunnerPresence = {
      ...entry,
      transport: entry.transport ?? 'lan-relay',
    };
    const prev = gpsByBib.get(key);
    gpsByBib.set(key, prev ? mergeTwoGpsPresences(prev, normalized) : normalized);
  }

  // 2. Group chipReads by bib
  const readsByBib = new Map<string, ChipRead[]>();
  for (const read of chipReads) {
    if (read.raceId && read.raceId !== raceId) continue;
    const key = normalizeBibKey(read.bibNumber);
    if (!key) continue;
    const list = readsByBib.get(key) ?? [];
    list.push(read);
    readsByBib.set(key, list);
  }

  const candidateBibs = new Set<string>(gpsByBib.keys());
  if (includeRfidOnlyParticipants) {
    for (const bibKey of readsByBib.keys()) {
      candidateBibs.add(bibKey);
    }
  }

  const fused: FusedParticipantPresence[] = [];

  for (const bibKey of candidateBibs) {
    const gps = gpsByBib.get(bibKey) ?? null;
    const reads = readsByBib.get(bibKey) ?? [];
    const profile = runnerByBib.get(bibKey);

    const officialByCp = new Map<string, ChipRead>();
    const gpsReadByCp = new Map<string, ChipRead>();
    let latestOfficial: ChipRead | null = null;
    let latestOfficialMs = -Infinity;
    let hasOfficialFinish = false;
    let hasRfidRead = false;
    let hasManualRead = false;

    for (const read of reads) {
      const tsMs = Date.parse(read.timestamp);
      const cpMeta = checkpointById.get(read.checkpointId);
      const markerMeta = resolveMarker(gps?.distance || profile?.distance || '', read.checkpointId);
      const cpKind = cpMeta?.kind || (markerMeta?.marker.kind === 'start' || markerMeta?.marker.kind === 'finish' ? markerMeta.marker.kind : 'intermediate');
      const isStartOrFinish = cpKind === 'start' || cpKind === 'finish';
      const isOfficial = read.source !== 'gps-checkpoint';

      // Start & Finish are strictly RFID scanner / timing station; intermediate checkpoints are strictly GPS/GPX.
      if (isOfficial) {
        if (!isStartOrFinish && read.source === 'rfid-bridge') continue;
        if (!isStartOrFinish) continue;
        if (read.source === 'rfid-bridge') hasRfidRead = true;
        else hasManualRead = true;
        const prevCpRead = officialByCp.get(read.checkpointId);
        if (!prevCpRead || (Number.isFinite(tsMs) && tsMs < Date.parse(prevCpRead.timestamp))) {
          officialByCp.set(read.checkpointId, read);
        }
        if (Number.isFinite(tsMs) && tsMs >= latestOfficialMs) {
          latestOfficialMs = tsMs;
          latestOfficial = read;
        }
        if (cpKind === 'finish') {
          hasOfficialFinish = true;
        }
      } else {
        if (isStartOrFinish) continue;
        const prevGpsRead = gpsReadByCp.get(read.checkpointId);
        if (!prevGpsRead || (Number.isFinite(tsMs) && tsMs < Date.parse(prevGpsRead.timestamp))) {
          gpsReadByCp.set(read.checkpointId, read);
        }
      }
    }

    const rfidVerifiedCheckpointIds = Array.from(officialByCp.keys());
    const allPassed = new Set<string>([
      ...(gps?.passedCheckpointIds || []),
      ...rfidVerifiedCheckpointIds,
      ...Array.from(gpsReadByCp.keys()),
    ]);
    const gpsOnlyCheckpointIds = Array.from(allPassed).filter((id) => !officialByCp.has(id));

    const timingDiscrepancies: CheckpointTimingDiscrepancy[] = [];
    for (const [cpId, offRead] of officialByCp.entries()) {
      const gpsRead = gpsReadByCp.get(cpId);
      if (!gpsRead) continue;
      const offMs = Date.parse(offRead.timestamp);
      const gpsMs = Date.parse(gpsRead.timestamp);
      if (Number.isFinite(offMs) && Number.isFinite(gpsMs) && Math.abs(offMs - gpsMs) > DISCREPANCY_THRESHOLD_MS) {
        timingDiscrepancies.push({
          checkpointId: cpId,
          checkpointLabel: checkpointById.get(cpId)?.cp.label || cpId,
          deltaSeconds: Math.round(Math.abs(offMs - gpsMs) / 1000),
          rfidTimestamp: offRead.timestamp,
          gpsTimestamp: gpsRead.timestamp,
        });
      }
    }

    const verificationSource: VerificationSource = hasRfidRead
      ? 'rfid-verified'
      : hasManualRead
        ? 'manual-verified'
        : 'gps-only';

    const latestOfficialLabel = latestOfficial
      ? (checkpointById.get(latestOfficial.checkpointId)?.cp.label
        || resolveMarker(gps?.distance || profile?.distance || '', latestOfficial.checkpointId)?.marker.name
        || latestOfficial.checkpointId)
      : undefined;

    if (gps) {
      const gpsFixMs = Date.parse(gps.fixAt || '');
      const officialMarker = latestOfficial
        ? resolveMarker(gps.distance || profile?.distance || '', latestOfficial.checkpointId)
        : null;
      const officialIsNewer =
        latestOfficial !== null
        && officialMarker !== null
        && Number.isFinite(latestOfficialMs)
        && (!Number.isFinite(gpsFixMs) || latestOfficialMs > gpsFixMs);

      const finished = Boolean(gps.finished || hasOfficialFinish);
      const effectiveLat = officialIsNewer ? officialMarker!.marker.latitude : gps.lat;
      const effectiveLon = officialIsNewer ? officialMarker!.marker.longitude : gps.lon;
      const effectiveChainageM = officialIsNewer ? officialMarker!.marker.chainageM : gps.chainageM;
      const effectiveFixAt = officialIsNewer ? latestOfficial!.timestamp : gps.fixAt;
      const effectiveTransport: LiveTrackingTransport = officialIsNewer
        ? 'rfid-checkpoint'
        : (gps.transport ?? 'cloud');
      const effectiveSource = officialIsNewer ? latestOfficial!.source : gps.source;

      let trackingMode: FusedTrackingMode;
      if (finished) {
        trackingMode = 'finished';
      } else if (officialIsNewer) {
        trackingMode = 'rfid-checkpoint';
      } else {
        const transportAlive =
          effectiveTransport === 'lan-relay' ? lanConnected : cloudConnected;
        const baseStatus = classifyLivePosition(gps, nowMs);
        if (baseStatus === 'live' && transportAlive) {
          trackingMode = gps.onCourse === false ? 'off-course' : 'live';
        } else {
          trackingMode = 'last-known';
        }
      }

      fused.push({
        ...gps,
        lat: effectiveLat,
        lon: effectiveLon,
        chainageM: effectiveChainageM,
        fixAt: effectiveFixAt,
        source: effectiveSource,
        transport: effectiveTransport,
        finished,
        passedCheckpointIds: Array.from(allPassed),
        ...(officialIsNewer
          ? {
              lastCheckpointId: latestOfficial!.checkpointId,
              lastCheckpointLabel: latestOfficialLabel,
              lastCheckpointCrossedAt: latestOfficial!.timestamp,
              onCourse: true,
            }
          : {}),
        trackingMode,
        verificationSource,
        rfidVerifiedCheckpointIds,
        gpsOnlyCheckpointIds,
        timingDiscrepancies,
        ...(latestOfficialLabel ? { latestRfidCheckpointLabel: latestOfficialLabel } : {}),
        ...(latestOfficial ? { latestRfidTimestamp: latestOfficial.timestamp } : {}),
      });
      continue;
    }

    // RFID/manual-only participant (organizer console mode only)
    if (!includeRfidOnlyParticipants || !latestOfficial) continue;
    const distance = profile?.distance || '';
    const markerMatch = resolveMarker(distance, latestOfficial.checkpointId);
    if (!markerMatch) continue;

    const bibNumber = profile?.bibNumber || latestOfficial.bibNumber;
    fused.push({
      id: `${raceId}_${bibKey}`,
      raceId,
      bibNumber,
      displayName: profile?.fullName || `Bib ${bibNumber}`,
      distance: distance || markerMatch.course.distanceLabel,
      publicationId: markerMatch.course.id,
      lat: markerMatch.marker.latitude,
      lon: markerMatch.marker.longitude,
      chainageM: markerMatch.marker.chainageM,
      lastCheckpointId: latestOfficial.checkpointId,
      lastCheckpointLabel: latestOfficialLabel,
      lastCheckpointCrossedAt: latestOfficial.timestamp,
      source: latestOfficial.source,
      transport: 'rfid-checkpoint',
      updatedAt: latestOfficial.createdAt || latestOfficial.timestamp,
      fixAt: latestOfficial.timestamp,
      onCourse: true,
      shareLive: false,
      finished: hasOfficialFinish,
      passedCheckpointIds: Array.from(allPassed),
      trail: [],
      trackingMode: hasOfficialFinish ? 'finished' : 'rfid-checkpoint',
      verificationSource,
      rfidVerifiedCheckpointIds,
      gpsOnlyCheckpointIds,
      timingDiscrepancies,
      latestRfidCheckpointLabel: latestOfficialLabel,
      latestRfidTimestamp: latestOfficial.timestamp,
    });
  }

  return fused.sort((a, b) =>
    a.bibNumber.localeCompare(b.bibNumber, undefined, { numeric: true }),
  );
}
