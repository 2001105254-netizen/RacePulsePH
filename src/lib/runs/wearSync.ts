import { WebPlugin, registerPlugin, type Plugin, type PluginListenerHandle } from '@capacitor/core';

export interface WearConnectedStatus {
  connected: boolean;
  nodeCount: number;
  watchNames: string[];
}

export interface WearCheckpointSyncItem {
  id: string;
  label: string;
  lat: number;
  lon: number;
  chainageM: number;
  mandatory: boolean;
  kind?: 'checkpoint';
}

export interface WearCourseSyncPayload {
  raceId: string;
  raceName: string;
  distanceId: string;
  distanceLabel: string;
  publicationId?: string;
  totalDistanceM: number;
  routeSnapEnabled: boolean;
  polyline: Array<[number, number]>; // [lat, lon] decimated <= 300 pts for DataItem budget
  checkpoints: WearCheckpointSyncItem[];
}

export interface WearLiveStatePayload {
  status: 'setup' | 'recording' | 'paused' | 'summary';
  elapsedMs: number;
  distanceM: number;
  paceSecPerKm: number | null;
  headingDeg: number | null;
  onCourse: boolean;
  offRouteMeters: number | null;
  calibrated: boolean;
  nextCheckpointLabel?: string | null;
  nextCheckpointDistM?: number | null;
  passedCheckpointIds: string[];
}

export interface WatchCommandEvent {
  command: 'start' | 'pause' | 'resume' | 'finish' | 'recalibrate';
  timestamp: number;
}

export interface WatchCheckpointPassEvent {
  raceId: string;
  publicationId?: string;
  checkpointId: string;
  markerName?: string;
  lat: number;
  lon: number;
  rawLat: number;
  rawLon: number;
  accuracyM: number;
  chainageM?: number;
  headingDeg?: number | null;
  crossedAt: string;
}

export interface WatchBeaconEvent {
  lat: number;
  lon: number;
  accuracyM: number;
  fixAtMs: number;
  batteryPct?: number;
  onCourse?: boolean;
  chainageM?: number;
}

export interface WearSyncPluginInterface extends Plugin {
  getConnectedWatches(): Promise<WearConnectedStatus>;
  syncCourseContext(payload: WearCourseSyncPayload): Promise<{ synced: boolean }>;
  syncLiveState(payload: WearLiveStatePayload): Promise<{ synced: boolean }>;
  addListener(
    eventName: 'watchConnectionChanged',
    listenerFunc: (status: WearConnectedStatus) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'watchCommand',
    listenerFunc: (event: WatchCommandEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'watchCheckpointPass',
    listenerFunc: (event: WatchCheckpointPassEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'watchBeaconReceived',
    listenerFunc: (event: WatchBeaconEvent) => void,
  ): Promise<PluginListenerHandle>;
  removeAllListeners(): Promise<void>;
}

export class WearSyncWeb extends WebPlugin implements WearSyncPluginInterface {
  async getConnectedWatches(): Promise<WearConnectedStatus> {
    return { connected: false, nodeCount: 0, watchNames: [] };
  }

  async syncCourseContext(_payload: WearCourseSyncPayload): Promise<{ synced: boolean }> {
    return { synced: false };
  }

  async syncLiveState(_payload: WearLiveStatePayload): Promise<{ synced: boolean }> {
    return { synced: false };
  }
}

export const WearSync = registerPlugin<WearSyncPluginInterface>('WearSync', {
  web: () => Promise.resolve(new WearSyncWeb()),
});

/** Decimates a route polyline into <= maxPoints [lat, lon] pairs suitable for Wear Data Layer (<= 100 KB limit). */
export function decimateCourseForWear(
  points: ReadonlyArray<{ latitude: number; longitude: number }>,
  maxPoints = 240,
): Array<[number, number]> {
  if (!points || points.length === 0) return [];
  if (points.length <= maxPoints) {
    return points.map((p) => [Number(p.latitude.toFixed(5)), Number(p.longitude.toFixed(5))]);
  }
  const out: Array<[number, number]> = [];
  const lastIdx = points.length - 1;
  for (let i = 0; i < maxPoints; i += 1) {
    const idx = i === maxPoints - 1 ? lastIdx : Math.round((i / (maxPoints - 1)) * lastIdx);
    const p = points[idx];
    out.push([Number(p.latitude.toFixed(5)), Number(p.longitude.toFixed(5))]);
  }
  return out;
}
