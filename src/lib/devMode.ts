import type { Race } from '../types';
import { locateAtChainage } from './routes/anchoring';
import type { ProcessedRoute } from './routes/geometry';
import { isTestRace } from './raceModes';

export const APP_VERSION: string = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.0.0';
export const DEV_MODE_TAP_TARGET = 3;
export const DEV_MODE_TAP_WINDOW_MS = 2500;
export const DEV_MODE_CHANGED_EVENT = 'racepulse:dev-mode-changed';
const DEV_MODE_PIN_RE = /^[a-zA-Z0-9]{4,12}$/;

export interface RunnerDevModeState {
  enabled: boolean;
  unlockedAt?: string;
}

export interface DevModeStorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface VersionTapCounterState {
  count: number;
  lastTapAtMs: number;
}

export function isValidDevModePin(pin: string): boolean {
  return DEV_MODE_PIN_RE.test(pin.trim());
}

export function advanceVersionTapCounter(
  prev: VersionTapCounterState,
  nowMs: number = Date.now(),
): {
  nextState: VersionTapCounterState;
  triggered: boolean;
  remaining: number;
} {
  const withinWindow = prev.lastTapAtMs > 0 && nowMs - prev.lastTapAtMs <= DEV_MODE_TAP_WINDOW_MS;
  const count = withinWindow ? prev.count + 1 : 1;
  if (count >= DEV_MODE_TAP_TARGET) {
    return {
      nextState: { count: 0, lastTapAtMs: 0 },
      triggered: true,
      remaining: 0,
    };
  }
  return {
    nextState: { count, lastTapAtMs: nowMs },
    triggered: false,
    remaining: Math.max(0, DEV_MODE_TAP_TARGET - count),
  };
}

export function runnerDevModeStorageKey(uid: string): string {
  return `racepulse_runner_dev_mode_v1:${uid}`;
}

export function readRunnerDevModeState(
  uid: string,
  storage: DevModeStorageAdapter | null = typeof localStorage !== 'undefined' ? localStorage : null,
): RunnerDevModeState {
  if (!uid || !storage) return { enabled: false };
  try {
    const raw = storage.getItem(runnerDevModeStorageKey(uid));
    if (!raw) return { enabled: false };
    const parsed = JSON.parse(raw) as Partial<RunnerDevModeState> | null;
    if (!parsed || parsed.enabled !== true) return { enabled: false };
    return {
      enabled: true,
      ...(typeof parsed.unlockedAt === 'string' && parsed.unlockedAt.trim()
        ? { unlockedAt: parsed.unlockedAt.trim() }
        : {}),
    };
  } catch {
    return { enabled: false };
  }
}

export function writeRunnerDevModeState(
  uid: string,
  state: RunnerDevModeState,
  storage: DevModeStorageAdapter | null = typeof localStorage !== 'undefined' ? localStorage : null,
): void {
  if (!uid || !storage) return;
  try {
    if (!state.enabled) {
      storage.removeItem(runnerDevModeStorageKey(uid));
      return;
    }
    storage.setItem(
      runnerDevModeStorageKey(uid),
      JSON.stringify({
        enabled: true,
        ...(state.unlockedAt ? { unlockedAt: state.unlockedAt } : {}),
      }),
    );
  } catch {
    // Ignore storage quota or restricted-mode failures.
  }
}

export function clearRunnerDevModeState(
  uid: string,
  storage: DevModeStorageAdapter | null = typeof localStorage !== 'undefined' ? localStorage : null,
): void {
  if (!uid || !storage) return;
  try {
    storage.removeItem(runnerDevModeStorageKey(uid));
  } catch {
    // Ignore storage failures.
  }
}

export function notifyRunnerDevModeChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(DEV_MODE_CHANGED_EVENT));
  }
}

/**
 * Simulated GPS running is strictly restricted to Free Runs and explicit Test Races
 * (`isTestRace === true`). Official live races always require genuine device GNSS fixes.
 */
export function canUseSimulatedGpsForSession(params: {
  devModeEnabled: boolean;
  mode: 'free' | 'course';
  race?: Pick<Race, 'isTestRace'> | null;
}): boolean {
  if (!params.devModeEnabled) return false;
  if (params.mode === 'free') return true;
  return isTestRace(params.race);
}

function computeBearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const toDeg = (rad: number) => (rad * 180) / Math.PI;
  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const dLambda = toRad(lon2 - lon1);
  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  const bearing = (toDeg(Math.atan2(y, x)) + 360) % 360;
  return Number.isFinite(bearing) ? Math.round(bearing) : 0;
}

export function interpolateRoutePositionAtChainage(
  route: ProcessedRoute,
  targetChainageM: number,
): { lat: number; lon: number; chainageM: number; headingDeg: number } {
  const maxDistance = Math.max(0, route.distanceM || 0);
  const clamped = Math.max(0, Math.min(maxDistance, targetChainageM));
  const current = locateAtChainage(route, clamped);
  const aheadChainage = clamped + 5 <= maxDistance ? clamped + 5 : Math.max(0, clamped - 5);
  const ahead = locateAtChainage(route, aheadChainage);
  const headingDeg =
    aheadChainage >= clamped
      ? computeBearingDeg(current.latitude, current.longitude, ahead.latitude, ahead.longitude)
      : computeBearingDeg(ahead.latitude, ahead.longitude, current.latitude, current.longitude);
  return {
    lat: current.latitude,
    lon: current.longitude,
    chainageM: Number(current.chainageM.toFixed(1)),
    headingDeg,
  };
}

export function offsetCoordMeters(
  lat: number,
  lon: number,
  northM: number,
  eastM: number,
): { lat: number; lon: number } {
  const dLat = northM / 111_132;
  const cosLat = Math.max(0.1, Math.cos((lat * Math.PI) / 180));
  const dLon = eastM / (111_320 * cosLat);
  return {
    lat: lat + dLat,
    lon: lon + dLon,
  };
}
