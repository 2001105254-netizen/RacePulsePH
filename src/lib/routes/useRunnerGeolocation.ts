import { useCallback, useEffect, useRef, useState } from 'react';
import { locateAtChainage, projectCoordinateToRoute } from './anchoring';
import { geodesicDistanceM, type ProcessedRoute } from './geometry';
import {
  angularDiffDeg,
  computeBearingDeg,
  createGpsFilterState,
  ingestGpsFix,
  type GpsFilterState,
  type GpsSignalQuality,
} from './gpsFilter';
import {
  isGeolocationAvailable,
  watchDeviceLocation,
  type DeviceRawFix,
} from './deviceGeolocation';
import type { RouteMarker } from './types';

export type RunnerGeolocationStatus =
  | 'idle'
  | 'locating'
  | 'active'
  | 'denied'
  | 'unavailable'
  | 'error';

export type GeolocationProfile = 'viewer' | 'tracking';

export function resolveGeolocationFilterConfig(profile: GeolocationProfile = 'viewer'): {
  maxAccuracyM: number;
  initialCoarseLimitM: number;
} {
  if (profile === 'tracking') {
    return { maxAccuracyM: 35, initialCoarseLimitM: 100 };
  }
  return { maxAccuracyM: 35, initialCoarseLimitM: 5000 };
}

export function formatAccuracy(meters: number): string {
  const safe = Number.isFinite(meters) && meters > 0 ? meters : 0;
  if (safe < 1000) return `±${Math.round(safe)} m`;
  return `±${(safe / 1000).toFixed(1)} km`;
}

export interface RunnerLivePosition {
  lat: number;
  lon: number;
  accuracyM: number;
  headingDeg?: number | null;
  speedMps?: number | null;
  paceMinPerKm?: number | null;
  quality?: GpsSignalQuality;
  isStale?: boolean;
  insidePhilippines?: boolean;
  rejectedCount?: number;
  lastRejectReason?: string | null;
  updatedAtMs: number;
}

export interface RunnerLocationProjection {
  chainageM: number;
  passNumber: number;
  offRouteMeters: number;
  onCourse: boolean;
  snappedLat: number;
  snappedLon: number;
  routeTangentDeg: number | null;
  bearingToCourseDeg: number | null;
  nearestElevationM?: number;
  nearestGradePct?: number;
  nearestMarker: RouteMarker | null;
  nearestMarkerDistanceM: number | null;
  nextMarker: RouteMarker | null;
  nextMarkerDistanceAlongM: number | null;
  distanceRemainingM: number;
  progressPct: number;
}

const DEFAULT_ON_COURSE_TOLERANCE_M = 50;
const ON_COURSE_HYSTERESIS_BONUS_M = 15;
export const MAX_COURSE_FIX_ACCURACY_M = 65;
const STALE_FIX_THRESHOLD_MS = 15_000;

/**
 * Computes a runner's live projection relative to a published route, nearest landmark,
 * next upcoming trailmark ahead, and out-and-back / loop pass disambiguation.
 */
export function computeRunnerLocationRelativeToRoute(
  route: ProcessedRoute,
  latitude: number,
  longitude: number,
  markers: RouteMarker[] = [],
  preferredPass?: number,
  options?: {
    accuracyM?: number;
    previousChainageM?: number;
    headingDeg?: number | null;
    wasOnCourse?: boolean;
  },
): RunnerLocationProjection | null {
  if (!route || !Array.isArray(route.points) || route.points.length === 0) return null;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;

  const projection = projectCoordinateToRoute(route, latitude, longitude, preferredPass);
  let best = projection.best;

  // Disambiguate shared outbound/inbound corridors using previous chainage + heading alignment
  if (
    preferredPass === undefined &&
    projection.candidates.length > 1 &&
    (options?.previousChainageM !== undefined ||
      (options?.headingDeg !== undefined && options.headingDeg !== null))
  ) {
    let bestScore = Infinity;
    for (const cand of projection.candidates) {
      let penalty = cand.offsetMeters;
      if (options?.previousChainageM !== undefined) {
        const deltaM = cand.chainageM - options.previousChainageM;
        if (deltaM >= -30 && deltaM <= 600) {
          penalty -= 25;
        } else if (deltaM < -120) {
          penalty += 80;
        } else if (deltaM > 1500) {
          penalty += 60;
        }
      }
      if (
        options?.headingDeg !== undefined &&
        options.headingDeg !== null &&
        Number.isFinite(options.headingDeg)
      ) {
        const ahead = locateAtChainage(route, Math.min(route.distanceM, cand.chainageM + 25), cand.passNumber);
        const behind = locateAtChainage(route, Math.max(0, cand.chainageM - 25), cand.passNumber);
        if (ahead.chainageM > behind.chainageM) {
          const tangent = computeBearingDeg(
            { lat: behind.latitude, lon: behind.longitude },
            { lat: ahead.latitude, lon: ahead.longitude },
          );
          const angle = angularDiffDeg(options.headingDeg, tangent);
          if (angle <= 45) penalty -= 30;
          else if (angle >= 135) penalty += 45;
        }
      }
      if (penalty < bestScore) {
        bestScore = penalty;
        best = cand;
      }
    }
  }

  const cursor = locateAtChainage(route, best.chainageM, best.passNumber);

  let nearestMarker: RouteMarker | null = null;
  let nearestMarkerDistanceM: number | null = null;

  for (const marker of markers) {
    const distM = geodesicDistanceM(
      { latitude, longitude },
      { latitude: marker.latitude, longitude: marker.longitude },
    );
    if (nearestMarkerDistanceM === null || distM < nearestMarkerDistanceM) {
      nearestMarker = marker;
      nearestMarkerDistanceM = Math.round(distM);
    }
  }

  const samePassAhead = markers
    .filter((m) => m.passNumber === best.passNumber && m.chainageM >= best.chainageM - 5)
    .sort((a, b) => a.chainageM - b.chainageM);
  const anyAhead = markers
    .filter((m) => m.chainageM >= best.chainageM - 5)
    .sort((a, b) => a.chainageM - b.chainageM);
  const nextMarker = samePassAhead[0] || anyAhead[0] || null;
  const nextMarkerDistanceAlongM = nextMarker
    ? Math.max(0, Math.round(nextMarker.chainageM - best.chainageM))
    : null;

  const distanceRemainingM = Math.max(0, Math.round(route.distanceM - best.chainageM));
  const progressPct =
    route.distanceM > 0
      ? Number(Math.min(100, Math.max(0, (best.chainageM / route.distanceM) * 100)).toFixed(1))
      : 0;

  const baseToleranceM =
    options?.accuracyM !== undefined && Number.isFinite(options.accuracyM)
      ? Math.max(45, Math.min(55, 35 + options.accuracyM * 0.5))
      : DEFAULT_ON_COURSE_TOLERANCE_M;
  const onCourseToleranceM =
    options?.wasOnCourse === true
      ? Math.min(68, baseToleranceM + ON_COURSE_HYSTERESIS_BONUS_M + 3)
      : baseToleranceM;
  const onCourse = best.offsetMeters <= onCourseToleranceM &&
    (options?.accuracyM === undefined || (Number.isFinite(options.accuracyM) && options.accuracyM > 0 && options.accuracyM <= MAX_COURSE_FIX_ACCURACY_M));

  const aheadTangent = locateAtChainage(route, Math.min(route.distanceM, best.chainageM + 20), best.passNumber);
  const behindTangent = locateAtChainage(route, Math.max(0, best.chainageM - 20), best.passNumber);
  const routeTangentDeg =
    aheadTangent.chainageM > behindTangent.chainageM
      ? Math.round(
          computeBearingDeg(
            { lat: behindTangent.latitude, lon: behindTangent.longitude },
            { lat: aheadTangent.latitude, lon: aheadTangent.longitude },
          ),
        )
      : null;

  const bearingToCourseDeg = !onCourse
    ? Math.round(
        computeBearingDeg(
          { lat: latitude, lon: longitude },
          { lat: best.latitude, lon: best.longitude },
        ),
      )
    : null;

  return {
    chainageM: best.chainageM,
    passNumber: best.passNumber,
    offRouteMeters: best.offsetMeters,
    onCourse,
    snappedLat: Number(best.latitude.toFixed(6)),
    snappedLon: Number(best.longitude.toFixed(6)),
    routeTangentDeg,
    bearingToCourseDeg,
    nearestElevationM: best.elevation ?? cursor.elevation,
    nearestGradePct: cursor.gradePct,
    nearestMarker,
    nearestMarkerDistanceM,
    nextMarker,
    nextMarkerDistanceAlongM,
    distanceRemainingM,
    progressPct,
  };
}

/**
 * Matches an advertised distance key (such as "21K", "21km", or normalized id)
 * against available published courses for an event.
 */
export function selectPublishedCourseForDistance<
  T extends { distanceId: string; distanceLabel: string; advertisedKm: number },
>(courses: T[], preferredDistance?: string | null): T | null {
  if (!courses || courses.length === 0) return null;
  const raw = (preferredDistance || '').trim();
  if (!raw) return courses[0];

  const exactId = courses.find((c) => c.distanceId === raw);
  if (exactId) return exactId;

  const lowered = raw.toLowerCase();
  const labelOrId = courses.find(
    (c) => c.distanceId.toLowerCase() === lowered || c.distanceLabel.toLowerCase() === lowered,
  );
  if (labelOrId) return labelOrId;

  const kmMatch = lowered.match(/(\d+(?:\.\d+)?)/);
  if (kmMatch) {
    const targetKm = Number(kmMatch[1]);
    if (Number.isFinite(targetKm) && targetKm > 0) {
      const numeric = courses.find((c) => Math.abs(c.advertisedKm - targetKm) < 0.6);
      if (numeric) return numeric;
    }
  }

  return courses[0];
}

/**
 * Manages live browser/Capacitor runner geolocation with accuracy gating,
 * Kalman/EMA jitter suppression, continuous high-accuracy GNSS lock, and stale-fix tracking.
 */
export function useRunnerGeolocation(options?: { profile?: GeolocationProfile }) {
  const profile = options?.profile ?? 'viewer';
  const [status, setStatus] = useState<RunnerGeolocationStatus>('idle');
  const [position, setPosition] = useState<RunnerLivePosition | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [autoFollow, setAutoFollow] = useState(true);
  const cleanupWatchRef = useRef<(() => void) | null>(null);
  const staleIntervalRef = useRef<number | null>(null);
  const filterRef = useRef<GpsFilterState>(createGpsFilterState(resolveGeolocationFilterConfig(profile)));
  const lastRawFixMsRef = useRef<number>(0);

  const clearTimersAndWatch = useCallback(() => {
    if (cleanupWatchRef.current) {
      cleanupWatchRef.current();
      cleanupWatchRef.current = null;
    }
    if (staleIntervalRef.current !== null) {
      window.clearInterval(staleIntervalRef.current);
      staleIntervalRef.current = null;
    }
  }, []);

  const stopTracking = useCallback(() => {
    clearTimersAndWatch();
    filterRef.current = createGpsFilterState(resolveGeolocationFilterConfig(profile));
    lastRawFixMsRef.current = 0;
    setStatus('idle');
    setPosition(null);
    setError(null);
    setNotice(null);
  }, [clearTimersAndWatch, profile]);

  const applyRawFix = useCallback((fix: DeviceRawFix) => {
    const nowMs = Date.now();
    lastRawFixMsRef.current = nowMs;
    const rawAcc =
      typeof fix.accuracyM === 'number' && Number.isFinite(fix.accuracyM) && fix.accuracyM > 0
        ? fix.accuracyM
        : 999;
    const nextFilter = ingestGpsFix(filterRef.current, {
      lat: fix.latitude,
      lon: fix.longitude,
      accuracyM: rawAcc,
      altitudeM: fix.altitudeM,
      headingDeg: fix.headingDeg,
      speedMps: fix.speedMps,
      timestampMs: fix.timestamp || nowMs,
    });
    filterRef.current = nextFilter;

    if (nextFilter.current) {
      const c = nextFilter.current;
      setPosition({
        lat: c.lat,
        lon: c.lon,
        accuracyM: c.accuracyM,
        headingDeg: c.headingDeg,
        speedMps: c.speedMps,
        paceMinPerKm: c.paceMinPerKm,
        quality: c.quality,
        isStale: false,
        insidePhilippines: c.insidePhilippines,
        rejectedCount: nextFilter.rejectedCount,
        lastRejectReason: nextFilter.lastRejectReason,
        updatedAtMs: nowMs,
      });
      setStatus('active');
      setError(null);
      setNotice(c.quality === 'coarse' ? 'Approximate location. Move outdoors for a sharper GPS fix.' : null);
    } else if (nextFilter.lastRejectReason) {
      setStatus('locating');
      setNotice(nextFilter.lastRejectReason);
    }
  }, []);

  const startWatch = useCallback(() => {
    if (!isGeolocationAvailable()) {
      setStatus('unavailable');
      setError('Device location is not supported in this environment.');
      setNotice(null);
      return;
    }

    const hostname = typeof window !== 'undefined' ? window.location?.hostname || '' : '';
    const isSecure =
      typeof window !== 'undefined' &&
      (window.isSecureContext ||
        hostname === 'localhost' ||
        hostname === '127.0.0.1' ||
        window.location?.protocol === 'file:' ||
        window.location?.protocol === 'capacitor:');

    if (!isSecure) {
      setStatus('unavailable');
      setError('Live GPS requires a secure HTTPS connection or native Android.');
      setNotice(null);
      return;
    }

    clearTimersAndWatch();
    setError(null);
    setNotice(null);
    setStatus('locating');

    cleanupWatchRef.current = watchDeviceLocation({
      enableHighAccuracy: true,
      onFix: applyRawFix,
      onStatusNotice: (msg) => {
        setNotice(msg);
      },
      onError: (err) => {
        if (err.code === 1) {
          clearTimersAndWatch();
          setStatus('denied');
          setPosition(null);
          setError('Location access was denied. Enable location permission to see your spot on the map.');
          setNotice(null);
        } else if (err.code === 3) {
          if (!filterRef.current.current) {
            setStatus('locating');
          }
          setNotice('Still searching for GPS. Step outdoors or near a window.');
        } else {
          if (!filterRef.current.current) {
            setStatus('unavailable');
            setError(err.message || 'Location is unavailable right now. Turn on GPS and tap Retry.');
            setNotice(null);
          }
        }
      },
    });

    staleIntervalRef.current = window.setInterval(() => {
      if (filterRef.current.current && lastRawFixMsRef.current > 0) {
        const stale = Date.now() - lastRawFixMsRef.current > STALE_FIX_THRESHOLD_MS;
        setPosition((prev) =>
          prev && Boolean(prev.isStale) !== stale
            ? { ...prev, isStale: stale, quality: stale ? 'stale' : filterRef.current.current?.quality }
            : prev,
        );
      }
    }, 5000);
  }, [applyRawFix, clearTimersAndWatch]);

  const startTracking = useCallback(() => {
    filterRef.current = createGpsFilterState(resolveGeolocationFilterConfig(profile));
    lastRawFixMsRef.current = 0;
    startWatch();
  }, [profile, startWatch]);

  useEffect(() => clearTimersAndWatch, [clearTimersAndWatch]);

  return {
    status,
    position,
    error,
    notice,
    autoFollow,
    setAutoFollow,
    startTracking,
    stopTracking,
  };
}
