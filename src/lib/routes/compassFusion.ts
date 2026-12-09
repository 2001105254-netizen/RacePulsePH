export type CompassAccuracyLevel = 'high' | 'medium' | 'low' | 'unreliable' | 'unavailable';
export type FusedHeadingSource = 'compass' | 'gps' | 'fused' | 'route-tangent' | 'none';

export interface HeadingFusionState {
  headingDeg: number | null;
  compassHeadingDeg: number | null;
  gpsHeadingDeg: number | null;
  compassAccuracy: CompassAccuracyLevel;
  source: FusedHeadingSource;
  needsCalibration: boolean;
  updatedAtMs: number;
}

export interface HeadingFusionInput {
  compassHeadingDeg?: number | null;
  compassAccuracy?: CompassAccuracyLevel;
  gpsHeadingDeg?: number | null;
  gpsAccuracyM?: number | null;
  speedMps?: number | null;
  routeTangentDeg?: number | null;
  timestampMs?: number;
}

const COMPASS_ONLY_MAX_SPEED_MPS = 0.8;
const FULL_GPS_BLEND_SPEED_MPS = 2.6;
const MAX_GPS_WEIGHT = 0.88;
const COMPASS_EMA_ALPHA = 0.28;
const MOVING_EMA_ALPHA = 0.36;

export function normalizeAngleDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  const wrapped = ((deg % 360) + 360) % 360;
  return wrapped === 360 ? 0 : wrapped;
}

/** Signed shortest angular difference (target - from) in degrees within (-180, 180]. */
export function shortestAngleDeltaDeg(fromDeg: number, toDeg: number): number {
  const a = normalizeAngleDeg(fromDeg);
  const b = normalizeAngleDeg(toDeg);
  let delta = b - a;
  if (delta > 180) delta -= 360;
  if (delta <= -180) delta += 360;
  return delta;
}

/** Circular linear interpolation across the 0/360 degree boundary. */
export function circularLerpDeg(fromDeg: number, toDeg: number, weight: number): number {
  const w = Math.max(0, Math.min(1, weight));
  const delta = shortestAngleDeltaDeg(fromDeg, toDeg);
  return normalizeAngleDeg(fromDeg + delta * w);
}

/** Compensates a device azimuth for portrait/landscape screen rotation angle (0, 90, 180, 270). */
export function compensateHeadingForScreenOrientation(
  headingDeg: number,
  screenOrientationAngleDeg: number,
): number {
  return normalizeAngleDeg(headingDeg + (Number.isFinite(screenOrientationAngleDeg) ? screenOrientationAngleDeg : 0));
}

const CARDINAL_LABELS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

export function cardinalDirectionLabel(headingDeg: number | null | undefined): string {
  if (headingDeg === undefined || headingDeg === null || !Number.isFinite(headingDeg)) {
    return '--';
  }
  const normalized = normalizeAngleDeg(headingDeg);
  const idx = Math.round(normalized / 45) % 8;
  return CARDINAL_LABELS[idx];
}

export function createHeadingFusionState(): HeadingFusionState {
  return {
    headingDeg: null,
    compassHeadingDeg: null,
    gpsHeadingDeg: null,
    compassAccuracy: 'unavailable',
    source: 'none',
    needsCalibration: false,
    updatedAtMs: 0,
  };
}

/**
 * Speed-adaptive complementary circular filter fusing magnetometer/rotation-vector compass
 * with GNSS Course-Over-Ground (COG).
 *
 * - Stationary / slow walking (< 0.8 m/s): trusts tilt-compensated compass with circular smoothing.
 * - Jogging / running (0.8..2.6+ m/s): smoothly ramps weight onto GNSS COG to suppress magnetic
 *   distortion near ferrous structures and urban corridors.
 * - Unreliable magnetometer: falls back to GNSS COG (or route tangent) and raises needsCalibration.
 */
export function updateFusedHeading(
  prev: HeadingFusionState,
  input: HeadingFusionInput,
): HeadingFusionState {
  const timestampMs =
    typeof input.timestampMs === 'number' && Number.isFinite(input.timestampMs) && input.timestampMs > 0
      ? input.timestampMs
      : Date.now();
  const compassAccuracy = input.compassAccuracy ?? prev.compassAccuracy;
  const hasRawCompass =
    typeof input.compassHeadingDeg === 'number' && Number.isFinite(input.compassHeadingDeg);
  const compassUsable =
    hasRawCompass && compassAccuracy !== 'unreliable' && compassAccuracy !== 'unavailable';
  const compassDeg = hasRawCompass ? normalizeAngleDeg(input.compassHeadingDeg!) : prev.compassHeadingDeg;

  const speedMps =
    typeof input.speedMps === 'number' && Number.isFinite(input.speedMps) && input.speedMps >= 0
      ? input.speedMps
      : 0;
  const gpsAcc =
    typeof input.gpsAccuracyM === 'number' && Number.isFinite(input.gpsAccuracyM) && input.gpsAccuracyM > 0
      ? input.gpsAccuracyM
      : 15;
  const hasGpsHeading =
    typeof input.gpsHeadingDeg === 'number' && Number.isFinite(input.gpsHeadingDeg);
  const gpsUsable = hasGpsHeading && speedMps >= COMPASS_ONLY_MAX_SPEED_MPS && gpsAcc <= 45;
  const gpsDeg = hasGpsHeading ? normalizeAngleDeg(input.gpsHeadingDeg!) : prev.gpsHeadingDeg;

  const needsCalibration = compassAccuracy === 'unreliable' || compassAccuracy === 'low';

  let targetDeg: number | null = null;
  let source: FusedHeadingSource = prev.source;
  let alpha = COMPASS_EMA_ALPHA;

  if (compassUsable && gpsUsable) {
    const speedRatio = Math.max(
      0,
      Math.min(1, (speedMps - COMPASS_ONLY_MAX_SPEED_MPS) / (FULL_GPS_BLEND_SPEED_MPS - COMPASS_ONLY_MAX_SPEED_MPS)),
    );
    const compassTrustScale = compassAccuracy === 'high' ? 1 : compassAccuracy === 'medium' ? 0.7 : 0.35;
    const divergenceDeg = Math.abs(shortestAngleDeltaDeg(compassDeg!, gpsDeg!));
    // Suppress local ferrous/urban magnetic anomalies when running steadily with sharp GNSS fix.
    const magneticAnomalyBoost =
      speedMps >= 1.8 && gpsAcc <= 15 && divergenceDeg >= 45
        ? Math.min(0.14, ((divergenceDeg - 45) / 90) * 0.14)
        : 0;
    const gpsWeight = Math.min(
      0.97,
      speedRatio * MAX_GPS_WEIGHT + (1 - compassTrustScale) * 0.25 + magneticAnomalyBoost,
    );
    targetDeg = circularLerpDeg(compassDeg!, gpsDeg!, gpsWeight);
    source = 'fused';
    alpha = MOVING_EMA_ALPHA;
  } else if (gpsUsable) {
    targetDeg = gpsDeg!;
    source = 'gps';
    alpha = MOVING_EMA_ALPHA;
  } else if (compassUsable) {
    targetDeg = compassDeg!;
    source = 'compass';
    alpha = COMPASS_EMA_ALPHA;
  } else if (typeof input.routeTangentDeg === 'number' && Number.isFinite(input.routeTangentDeg)) {
    targetDeg = normalizeAngleDeg(input.routeTangentDeg);
    source = 'route-tangent';
    alpha = 0.5;
  } else {
    return {
      ...prev,
      compassAccuracy,
      needsCalibration,
      updatedAtMs: timestampMs,
    };
  }

  const smoothed =
    prev.headingDeg === null || prev.source === 'none'
      ? targetDeg
      : circularLerpDeg(prev.headingDeg, targetDeg, alpha);

  return {
    headingDeg: Math.round(normalizeAngleDeg(smoothed) * 10) / 10,
    compassHeadingDeg: compassDeg,
    gpsHeadingDeg: gpsDeg,
    compassAccuracy,
    source,
    needsCalibration,
    updatedAtMs: timestampMs,
  };
}
