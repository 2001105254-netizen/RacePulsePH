import {
  circularLerpDeg,
  normalizeAngleDeg,
  shortestAngleDeltaDeg,
} from './compassFusion';

export type MapLocationButtonState = 'off' | 'locating' | 'active';

export interface MapLocationButtonStateParams {
  readinessEnabled?: boolean | null;
  readinessPermission?: 'granted' | 'prompt' | 'denied' | null;
  readinessLoading?: boolean;
  geoStatus: 'idle' | 'locating' | 'active' | 'denied' | 'unavailable' | 'error';
  hasPosition: boolean;
}

/**
 * Resolves the unified right-rail Location button state across native readiness,
 * browser permissions, and live geolocation tracking.
 */
export function resolveMapLocationButtonState({
  readinessEnabled,
  readinessPermission,
  readinessLoading = false,
  geoStatus,
  hasPosition,
}: MapLocationButtonStateParams): MapLocationButtonState {
  if (readinessLoading) {
    return 'locating';
  }
  if (
    readinessEnabled === false ||
    readinessPermission === 'denied' ||
    geoStatus === 'denied' ||
    geoStatus === 'unavailable' ||
    geoStatus === 'error'
  ) {
    return 'off';
  }
  if (readinessPermission === 'prompt' && !hasPosition && geoStatus !== 'locating') {
    return 'off';
  }
  if (hasPosition || geoStatus === 'active') {
    return 'active';
  }
  if (geoStatus === 'locating') {
    return 'locating';
  }
  return 'off';
}

export interface CircularOneEuroOptions {
  minCutoffHz?: number;
  beta?: number;
  dCutoffHz?: number;
}

function smoothingAlpha(cutoffHz: number, dtSec: number): number {
  const safeCutoff = Math.max(0.01, cutoffHz);
  const tau = 1 / (2 * Math.PI * safeCutoff);
  return 1 / (1 + tau / dtSec);
}

/**
 * Circular 1-Euro low-pass filter (Casiez, Roussel & Vogel, CHI 2012) adapted to S^1
 * so angles wrap smoothly across 0/360 degrees with minimal stationary jitter and fast turn response.
 */
export class CircularOneEuroFilter {
  private readonly minCutoffHz: number;
  private readonly beta: number;
  private readonly dCutoffHz: number;
  private lastFilteredDeg: number | null = null;
  private lastDerivDegPerSec = 0;
  private lastTimestampMs: number | null = null;

  constructor(options: CircularOneEuroOptions = {}) {
    this.minCutoffHz = options.minCutoffHz ?? 0.65;
    this.beta = options.beta ?? 0.035;
    this.dCutoffHz = options.dCutoffHz ?? 1.0;
  }

  reset(): void {
    this.lastFilteredDeg = null;
    this.lastDerivDegPerSec = 0;
    this.lastTimestampMs = null;
  }

  filter(rawDeg: number, timestampMs: number): number {
    const normalized = normalizeAngleDeg(rawDeg);
    if (this.lastFilteredDeg === null || this.lastTimestampMs === null) {
      this.lastFilteredDeg = normalized;
      this.lastDerivDegPerSec = 0;
      this.lastTimestampMs = timestampMs;
      return normalized;
    }

    const rawDtSec = (timestampMs - this.lastTimestampMs) / 1000;
    const dtSec = Math.max(1 / 240, Math.min(0.25, Number.isFinite(rawDtSec) && rawDtSec > 0 ? rawDtSec : 1 / 60));
    this.lastTimestampMs = timestampMs;

    const deltaDeg = shortestAngleDeltaDeg(this.lastFilteredDeg, normalized);
    const rawDeriv = deltaDeg / dtSec;
    const dAlpha = smoothingAlpha(this.dCutoffHz, dtSec);
    const filteredDeriv = this.lastDerivDegPerSec + (rawDeriv - this.lastDerivDegPerSec) * dAlpha;
    this.lastDerivDegPerSec = filteredDeriv;

    const cutoff = this.minCutoffHz + this.beta * Math.abs(filteredDeriv);
    const alpha = smoothingAlpha(cutoff, dtSec);
    const nextAngle = circularLerpDeg(this.lastFilteredDeg, normalized, alpha);
    this.lastFilteredDeg = nextAngle;
    return nextAngle;
  }
}

export interface AngularSpringState {
  angleDeg: number;
  velocityDegPerSec: number;
}

/**
 * Exact closed-form critically-damped angular spring on S^1.
 * Unconditionally stable for any frame delta (dt clamped to 1..100 ms) without overshoot.
 */
export function stepAngularSpring(
  state: AngularSpringState,
  targetDeg: number,
  dtSec: number,
  omegaRadPerSec = 12,
): AngularSpringState & { settled: boolean } {
  const dt = Math.max(0.001, Math.min(0.1, Number.isFinite(dtSec) ? dtSec : 1 / 60));
  const omega = Math.max(1, omegaRadPerSec);
  const target = normalizeAngleDeg(targetDeg);
  const current = normalizeAngleDeg(state.angleDeg);
  const error = shortestAngleDeltaDeg(target, current);

  const decay = Math.exp(-omega * dt);
  const c2 = state.velocityDegPerSec + omega * error;
  const nextError = (error + c2 * dt) * decay;
  const nextVelocity = (state.velocityDegPerSec - omega * c2 * dt) * decay;

  if (Math.abs(nextError) < 0.05 && Math.abs(nextVelocity) < 0.5) {
    return {
      angleDeg: target,
      velocityDegPerSec: 0,
      settled: true,
    };
  }

  return {
    angleDeg: normalizeAngleDeg(target + nextError),
    velocityDegPerSec: nextVelocity,
    settled: false,
  };
}

/**
 * Computes continuous gimbal-lock-free horizontal compass azimuth from a 3x3 row-major
 * ENU rotation matrix across flat (0 deg), tilted (45 deg), and upright (90 deg) phone pitches.
 */
export function computeTiltCompensatedAzimuthFromMatrix(
  matrix: ArrayLike<number>,
): number | null {
  if (!matrix || matrix.length < 9) return null;
  const wFlat = Math.max(0, Number(matrix[8]) || 0);
  const wUpright = Math.max(0, Number(matrix[7]) || 0);
  const hE = wFlat * Number(matrix[1]) + wUpright * -Number(matrix[2]);
  const hN = wFlat * Number(matrix[4]) + wUpright * -Number(matrix[5]);
  if (!Number.isFinite(hE) || !Number.isFinite(hN) || hE * hE + hN * hN < 1e-8) {
    return null;
  }
  return normalizeAngleDeg((Math.atan2(hE, hN) * 180) / Math.PI);
}
