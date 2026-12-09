import { projectCoordinateToRoute } from './anchoring';
import { geodesicDistanceM, type ProcessedRoute } from './geometry';
import { computeBearingDeg } from './gpsFilter';
import type { CompassAccuracyLevel } from './compassFusion';

export type CalibrationPhase =
  | 'acquiring'
  | 'stabilizing'
  | 'calibrated'
  | 'canopy-ready';

export interface CalibrationSample {
  lat: number;
  lon: number;
  accuracyM: number;
  compassAccuracy?: CompassAccuracyLevel;
  timestampMs: number;
}

export interface RouteCalibrationState {
  phase: CalibrationPhase;
  route: ProcessedRoute | null;
  corridorToleranceM: number;
  targetAccuracyM: number;
  canopyAccuracyM: number;
  requiredSamples: number;
  samples: CalibrationSample[];
  sampleCount: number;
  bestAccuracyM: number | null;
  latestAccuracyM: number | null;
  clusterSpreadM: number | null;
  centroidLat: number | null;
  centroidLon: number | null;
  snappedLat: number | null;
  snappedLon: number | null;
  snappedChainageM: number | null;
  offRouteMeters: number | null;
  bearingToCourseDeg: number | null;
  routeAligned: boolean;
  compassAccuracy: CompassAccuracyLevel;
  isReady: boolean;
  statusMessage: string;
  updatedAtMs: number;
}

const DEFAULT_CORRIDOR_M = 50;
const DEFAULT_TARGET_ACCURACY_M = 15;
const DEFAULT_CANOPY_ACCURACY_M = 35;
const DEFAULT_REQUIRED_SAMPLES = 3;
const MAX_SAMPLE_WINDOW = 6;
const MAX_IDEAL_SPREAD_M = 14;
const MAX_CANOPY_SPREAD_M = 24;

export function createCalibrationState(options?: {
  route?: ProcessedRoute | null;
  corridorToleranceM?: number;
  targetAccuracyM?: number;
  canopyAccuracyM?: number;
  requiredSamples?: number;
}): RouteCalibrationState {
  return {
    phase: 'acquiring',
    route: options?.route ?? null,
    corridorToleranceM: options?.corridorToleranceM ?? DEFAULT_CORRIDOR_M,
    targetAccuracyM: options?.targetAccuracyM ?? DEFAULT_TARGET_ACCURACY_M,
    canopyAccuracyM: options?.canopyAccuracyM ?? DEFAULT_CANOPY_ACCURACY_M,
    requiredSamples: options?.requiredSamples ?? DEFAULT_REQUIRED_SAMPLES,
    samples: [],
    sampleCount: 0,
    bestAccuracyM: null,
    latestAccuracyM: null,
    clusterSpreadM: null,
    centroidLat: null,
    centroidLon: null,
    snappedLat: null,
    snappedLon: null,
    snappedChainageM: null,
    offRouteMeters: null,
    bearingToCourseDeg: null,
    routeAligned: false,
    compassAccuracy: 'unavailable',
    isReady: false,
    statusMessage: 'Waiting for GNSS satellite fixes to calibrate your start lock.',
    updatedAtMs: 0,
  };
}

export function resetCalibrationState(
  state: RouteCalibrationState,
  nextRoute?: ProcessedRoute | null,
): RouteCalibrationState {
  return createCalibrationState({
    route: nextRoute !== undefined ? nextRoute : state.route,
    corridorToleranceM: state.corridorToleranceM,
    targetAccuracyM: state.targetAccuracyM,
    canopyAccuracyM: state.canopyAccuracyM,
    requiredSamples: state.requiredSamples,
  });
}

function computeWeightedCentroid(samples: CalibrationSample[]): { lat: number; lon: number } {
  let wSum = 0;
  let latSum = 0;
  let lonSum = 0;
  for (const s of samples) {
    const acc = Math.max(2, s.accuracyM);
    const w = 1 / (acc * acc);
    wSum += w;
    latSum += s.lat * w;
    lonSum += s.lon * w;
  }
  return {
    lat: Number((latSum / wSum).toFixed(6)),
    lon: Number((lonSum / wSum).toFixed(6)),
  };
}

function computeClusterSpreadM(
  samples: CalibrationSample[],
  centroid: { lat: number; lon: number },
): number {
  let maxDist = 0;
  for (const s of samples) {
    const d = geodesicDistanceM(
      { latitude: centroid.lat, longitude: centroid.lon },
      { latitude: s.lat, longitude: s.lon },
    );
    if (d > maxDist) maxDist = d;
  }
  return Number(maxDist.toFixed(1));
}

export function ingestCalibrationSample(
  state: RouteCalibrationState,
  sample: CalibrationSample,
): RouteCalibrationState {
  if (
    !Number.isFinite(sample.lat) ||
    !Number.isFinite(sample.lon) ||
    !Number.isFinite(sample.accuracyM) ||
    sample.accuracyM <= 0
  ) {
    return state;
  }

  const compassAccuracy = sample.compassAccuracy ?? state.compassAccuracy;
  const accuracyM = Math.max(1, Math.round(sample.accuracyM));

  // Ignore extreme cell-tower/IP fixes (> 80m) for calibration convergence, but surface latest accuracy
  if (accuracyM > 80) {
    return {
      ...state,
      latestAccuracyM: accuracyM,
      compassAccuracy,
      updatedAtMs: sample.timestampMs,
      statusMessage: `Signal too wide (±${accuracyM} m). Move to clearer sky to calibrate.`,
    };
  }

  const nextSamples = [...state.samples, { ...sample, accuracyM }].slice(-MAX_SAMPLE_WINDOW);
  const centroid = computeWeightedCentroid(nextSamples);
  const spreadM = computeClusterSpreadM(nextSamples, centroid);
  const bestAcc = nextSamples.reduce((min, s) => Math.min(min, s.accuracyM), Infinity);
  const avgAcc =
    nextSamples.reduce((sum, s) => sum + s.accuracyM, 0) / nextSamples.length;

  let snappedLat: number | null = null;
  let snappedLon: number | null = null;
  let snappedChainageM: number | null = null;
  let offRouteMeters: number | null = null;
  let bearingToCourseDeg: number | null = null;
  let routeAligned = false;

  if (state.route && state.route.points.length >= 2) {
    const proj = projectCoordinateToRoute(state.route, centroid.lat, centroid.lon);
    offRouteMeters = proj.best.offsetMeters;
    snappedLat = Number(proj.best.latitude.toFixed(6));
    snappedLon = Number(proj.best.longitude.toFixed(6));
    snappedChainageM = proj.best.chainageM;
    routeAligned = offRouteMeters <= state.corridorToleranceM;
    if (!routeAligned) {
      bearingToCourseDeg = Math.round(
        computeBearingDeg(
          { lat: centroid.lat, lon: centroid.lon },
          { lat: proj.best.latitude, lon: proj.best.longitude },
        ),
      );
    }
  }

  const hasEnough = nextSamples.length >= state.requiredSamples;
  const idealLocked =
    hasEnough && avgAcc <= state.targetAccuracyM && spreadM <= MAX_IDEAL_SPREAD_M;
  const canopyLocked =
    hasEnough && avgAcc <= state.canopyAccuracyM && spreadM <= MAX_CANOPY_SPREAD_M;

  let phase: CalibrationPhase = 'stabilizing';
  let isReady = false;
  if (idealLocked) {
    phase = 'calibrated';
    isReady = true;
  } else if (canopyLocked) {
    phase = 'canopy-ready';
    isReady = true;
  }

  let statusMessage: string;
  if (phase === 'calibrated') {
    if (state.route) {
      statusMessage = routeAligned
        ? `Calibrated (±${Math.round(avgAcc)} m) · Aligned to GPX route (${Math.round(offRouteMeters ?? 0)} m snap)`
        : `Calibrated (±${Math.round(avgAcc)} m) · ${Math.round(offRouteMeters ?? 0)} m from course`;
    } else {
      statusMessage = `GPS calibrated (±${Math.round(avgAcc)} m). Ready to track.`;
    }
  } else if (phase === 'canopy-ready') {
    statusMessage = state.route && routeAligned
      ? `Canopy lock (±${Math.round(avgAcc)} m) · Aligned to GPX route. Ready or wait for sharper lock.`
      : `Canopy lock (±${Math.round(avgAcc)} m). Ready to start or step into clearer sky.`;
  } else {
    const remaining = Math.max(0, state.requiredSamples - nextSamples.length);
    statusMessage =
      remaining > 0
        ? `Stabilizing GNSS lock (${nextSamples.length}/${state.requiredSamples} fixes · ±${accuracyM} m)...`
        : `Refining lock (±${Math.round(avgAcc)} m, spread ${spreadM} m)...`;
  }

  return {
    ...state,
    phase,
    samples: nextSamples,
    sampleCount: nextSamples.length,
    bestAccuracyM: Number.isFinite(bestAcc) ? bestAcc : null,
    latestAccuracyM: accuracyM,
    clusterSpreadM: spreadM,
    centroidLat: centroid.lat,
    centroidLon: centroid.lon,
    snappedLat,
    snappedLon,
    snappedChainageM,
    offRouteMeters,
    bearingToCourseDeg,
    routeAligned,
    compassAccuracy,
    isReady,
    statusMessage,
    updatedAtMs: sample.timestampMs,
  };
}
