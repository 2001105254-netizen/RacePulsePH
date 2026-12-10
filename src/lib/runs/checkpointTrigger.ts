import { geodesicDistanceM } from '../routes/geometry';
import type { RouteMarker } from '../routes/types';
import type { StorageLike } from './runCrashRecovery';

export const DEFAULT_CHECKPOINT_GEOFENCE_M = 35;
const MAX_CHECKPOINT_GEOFENCE_M = 60;
const CHAINAGE_PASS_AHEAD_TOLERANCE_M = 65;
const QUEUE_STORAGE_PREFIX = 'rp_pending_cp_passes_v1:';

export interface CheckpointPassEvent {
  checkpointId: string;
  markerId: string;
  markerName: string;
  chainageM: number;
  distanceToMarkerM: number;
  lat: number;
  lon: number;
  rawLat: number;
  rawLon: number;
  accuracyM: number;
  headingDeg?: number | null;
  crossedAtMs: number;
}

export interface CheckpointTriggerState {
  triggeredCheckpointIds: Record<string, number>;
  lastChainageM: number | null;
}

export interface PendingCheckpointPassPayload {
  shareLive?: boolean;
  requestId: string;
  raceId: string;
  distanceId?: string;
  publicationId?: string;
  checkpointId: string;
  markerName: string;
  lat: number;
  lon: number;
  rawLat: number;
  rawLon: number;
  accuracyM: number;
  chainageM?: number;
  headingDeg?: number | null;
  crossedAt: string;
}

export function createCheckpointTriggerState(
  initialPassed?: Record<string, number>,
): CheckpointTriggerState {
  return {
    triggeredCheckpointIds: initialPassed ? { ...initialPassed } : {},
    lastChainageM: null,
  };
}

/**
 * Evaluates live runner position against course markers linked to race timing checkpoints.
 * Triggers once per checkpoint when either:
 *   1. Runner enters the adaptive geofence radius (35m..60m based on GPS accuracy), OR
 *   2. Runner is snapped on-course and advances across the marker's chainageM.
 */
export function evaluateCheckpointCrossings(
  state: CheckpointTriggerState,
  markers: ReadonlyArray<RouteMarker>,
  fix: {
    lat: number;
    lon: number;
    rawLat: number;
    rawLon: number;
    accuracyM: number;
    chainageM?: number | null;
    onCourse?: boolean;
    headingDeg?: number | null;
    timestampMs: number;
  },
  options?: { baseRadiusM?: number },
): {
  nextState: CheckpointTriggerState;
  triggered: CheckpointPassEvent[];
} {
  const baseRadiusM = options?.baseRadiusM ?? DEFAULT_CHECKPOINT_GEOFENCE_M;
  const effectiveRadiusM = Math.min(
    MAX_CHECKPOINT_GEOFENCE_M,
    Math.max(baseRadiusM, baseRadiusM + Math.min(20, (fix.accuracyM || 0) * 0.35)),
  );
  const triggered: CheckpointPassEvent[] = [];
  let nextTriggeredMap = state.triggeredCheckpointIds;

  const validCourseFix = fix.onCourse === true && Number.isFinite(fix.accuracyM) && fix.accuracyM > 0 && fix.accuracyM <= 65 && typeof fix.chainageM === 'number' && Number.isFinite(fix.chainageM);
  if (validCourseFix) {
    for (const marker of markers) {
      // Start and finish are recorded exclusively by RFID scanners; GPS/GPX triggers intermediate checkpoints only.
      if (marker.kind === 'start' || marker.kind === 'finish') continue;
      const cpId = marker.timingCheckpointId?.trim() || (marker.kind === 'timing' ? marker.id : '');
      if (!cpId) continue;
      if (nextTriggeredMap[cpId]) continue;

      const distM = geodesicDistanceM(
        { latitude: fix.rawLat, longitude: fix.rawLon },
        { latitude: marker.latitude, longitude: marker.longitude },
      );
      const insideGeofence = fix.onCourse === true && distM <= effectiveRadiusM &&
        typeof fix.chainageM === 'number' && Math.abs(fix.chainageM - marker.chainageM) <= effectiveRadiusM;
      const crossedAlongRoute =
        fix.onCourse === true &&
        typeof fix.chainageM === 'number' &&
        Number.isFinite(fix.chainageM) &&
        state.lastChainageM !== null &&
        state.lastChainageM < marker.chainageM &&
        fix.chainageM >= marker.chainageM &&
        fix.chainageM <= marker.chainageM + CHAINAGE_PASS_AHEAD_TOLERANCE_M &&
        distM <= Math.min(90, Math.max(45, DEFAULT_CHECKPOINT_GEOFENCE_M + fix.accuracyM));

      if (insideGeofence || crossedAlongRoute) {
        if (nextTriggeredMap === state.triggeredCheckpointIds) {
          nextTriggeredMap = { ...state.triggeredCheckpointIds };
        }
        nextTriggeredMap[cpId] = fix.timestampMs;
        triggered.push({
          checkpointId: cpId,
          markerId: marker.id,
          markerName: marker.name,
          chainageM: typeof fix.chainageM === 'number' ? fix.chainageM : marker.chainageM,
          distanceToMarkerM: Number(distM.toFixed(1)),
          lat: fix.lat,
          lon: fix.lon,
          rawLat: fix.rawLat,
          rawLon: fix.rawLon,
          accuracyM: fix.accuracyM,
          headingDeg: fix.headingDeg ?? null,
          crossedAtMs: fix.timestampMs,
        });
      }
    }
  }

  return {
    nextState: {
      triggeredCheckpointIds: nextTriggeredMap,
      lastChainageM:
        validCourseFix && typeof fix.chainageM === 'number' && Number.isFinite(fix.chainageM)
          ? fix.chainageM
          : null,
    },
    triggered,
  };
}

function resolveDefaultStorage(): StorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadPendingCheckpointQueue(
  uid: string,
  storage?: StorageLike | null,
): PendingCheckpointPassPayload[] {
  const store = storage === undefined ? resolveDefaultStorage() : storage;
  if (!store || !uid) return [];
  try {
    const raw = store.getItem(`${QUEUE_STORAGE_PREFIX}${uid}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function savePendingCheckpointQueue(
  uid: string,
  items: PendingCheckpointPassPayload[],
  storage?: StorageLike | null,
): void {
  const store = storage === undefined ? resolveDefaultStorage() : storage;
  if (!store || !uid) return;
  try {
    if (items.length === 0) {
      store.removeItem(`${QUEUE_STORAGE_PREFIX}${uid}`);
    } else {
      store.setItem(`${QUEUE_STORAGE_PREFIX}${uid}`, JSON.stringify(items.slice(-500)));
    }
  } catch {
    // Best-effort offline persistence
  }
}

export function enqueuePendingCheckpointPass(
  uid: string,
  payload: PendingCheckpointPassPayload,
  storage?: StorageLike | null,
): PendingCheckpointPassPayload[] {
  const existing = loadPendingCheckpointQueue(uid, storage);
  const deduped = existing.filter(
    (item) => !(item.raceId === payload.raceId && item.publicationId === payload.publicationId && item.checkpointId === payload.checkpointId),
  );
  const next = [...deduped, payload];
  savePendingCheckpointQueue(uid, next, storage);
  return next;
}

const activeFlushes = new Map<string, Promise<{ synced: number; remaining: number }>>();

export function flushPendingCheckpointQueue(
  uid: string,
  sender: (payload: PendingCheckpointPassPayload) => Promise<unknown>,
  storage?: StorageLike | null,
  onRejected?: (payload: PendingCheckpointPassPayload, error: unknown) => void,
): Promise<{ synced: number; remaining: number }> {
  const running = activeFlushes.get(uid);
  if (running) return running;
  const promise = flushQueueOnce(uid, sender, storage, onRejected).finally(() => { activeFlushes.delete(uid); });
  activeFlushes.set(uid, promise);
  return promise;
}

async function flushQueueOnce(uid: string, sender: (payload: PendingCheckpointPassPayload) => Promise<unknown>, storage?: StorageLike | null, onRejected?: (payload: PendingCheckpointPassPayload, error: unknown) => void): Promise<{ synced: number; remaining: number }> {
  const items = loadPendingCheckpointQueue(uid, storage);
  if (items.length === 0) return { synced: 0, remaining: 0 };
  const processed = new Set<string>();
  let synced = 0;
  for (const item of items.sort((a, b) => Date.parse(a.crossedAt) - Date.parse(b.crossedAt))) {
    try {
      await sender(item);
      processed.add(item.requestId);
      synced += 1;
    } catch (err) {
      const status =
        typeof err === 'object' && err !== null && 'status' in err
          ? Number((err as { status?: unknown }).status)
          : 0;
      // Drop permanently rejected client errors (400/403/404/409); keep network/5xx errors for retry
      if (status >= 400 && status < 500 && status !== 429 && status !== 401 && status !== 408) {
        processed.add(item.requestId);
        onRejected?.(item, err);
        continue;
      }
      break;
    }
  }
  // Read the latest queue again: fixes captured while the upload was pending must survive.
  const remaining = loadPendingCheckpointQueue(uid, storage).filter((item) => !processed.has(item.requestId));
  savePendingCheckpointQueue(uid, remaining, storage);
  return { synced, remaining: remaining.length };
}
