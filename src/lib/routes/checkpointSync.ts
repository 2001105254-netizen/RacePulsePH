import type { Checkpoint, Race } from '../../types';
import type { RouteMarker } from './types';
import { checkpointType, getCheckpointByType } from '../timing';

export function sameCheckpointConfiguration(a: Checkpoint[], b: Checkpoint[]): boolean {
  const normalize = (rows: Checkpoint[]) => [...rows].sort((x, y) => x.order - y.order).map((cp, index) => [cp.id, cp.label, cp.order, checkpointType(cp, index, rows.length), cp.mandatory !== false, cp.cutoffMinutes ?? null, cp.routeCheckpoint ? [cp.routeCheckpoint.distanceId, cp.routeCheckpoint.distanceLabel, cp.routeCheckpoint.markerId, cp.routeCheckpoint.chainageM] : null]);
  return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
}

export function routeCheckpointId(distanceId: string, markerId: string): string {
  const key = `${distanceId}:${markerId}`;
  let hash = 2166136261;
  for (const char of key) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return `route_${(hash >>> 0).toString(36)}_${markerId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32)}`;
}

/** Reconcile only the selected distance. Manual stations and other routes survive. */
export function reconcileRouteCheckpoints(race: Pick<Race, 'checkpoints' | 'distances'>, distanceId: string, markers: readonly RouteMarker[]) {
  const distance = race.distances.find((item) => item.id === distanceId);
  if (!distance) throw new Error('Race distance no longer exists.');
  const old = [...race.checkpoints].sort((a, b) => a.order - b.order);
  const typed = old.map((cp, index) => ({ ...cp, type: checkpointType(cp, index, old.length) }));
  const byId = new Map(typed.map((cp) => [cp.id, cp]));
  const retained = typed.filter((cp) => cp.routeCheckpoint?.distanceId !== distanceId);
  const owned: Checkpoint[] = [];
  const links: Record<string, string> = {};
  const linked = new Set<string>();
  const routeOrder = new Map<string, number>();
  const sortedMarkers = [...markers].sort((a, b) => a.chainageM - b.chainageM || a.passNumber - b.passNumber);
  const resolved = new Map<string, RouteMarker>();
  for (const marker of sortedMarkers) {
    let id = marker.timingCheckpointId;
    if (marker.kind === 'start' || marker.kind === 'finish') {
      id = getCheckpointByType(typed, marker.kind)?.id;
    } else if (marker.kind === 'timing') {
      const prior = id ? byId.get(id) : undefined;
      if (prior && !prior.routeCheckpoint && prior.type === 'intermediate') {
        // An explicit link to a manually configured timing station stays shared.
        id = prior.id;
      } else {
        id = routeCheckpointId(distanceId, marker.id);
        const existing = byId.get(id);
        if (existing && (!existing.routeCheckpoint || existing.routeCheckpoint.distanceId !== distanceId || existing.routeCheckpoint.markerId !== marker.id)) throw new Error('Checkpoint ID collision.');
        const cutoff = existing ? existing.cutoffMinutes : marker.cutoffMinutes;
        owned.push({ id, label: marker.name.trim() || 'Checkpoint', order: 0, type: 'intermediate', mandatory: existing?.mandatory ?? true,
          ...(cutoff !== undefined && Number.isFinite(cutoff) && cutoff > 0 ? { cutoffMinutes: cutoff } : {}),
          routeCheckpoint: { distanceId, distanceLabel: distance.label, markerId: marker.id, chainageM: marker.chainageM } });
      }
    } else if (id && (byId.get(id)?.routeCheckpoint || id === routeCheckpointId(distanceId, marker.id))) {
      id = undefined;
    }
    if (id) {
      if (linked.has(id)) throw new Error('A timing checkpoint cannot be linked to multiple markers on the same route.');
      linked.add(id);
      links[marker.id] = id;
      routeOrder.set(id, marker.chainageM);
    }
    const official = id ? owned.find((cp) => cp.id === id) || byId.get(id) : undefined;
    resolved.set(marker.id, { ...marker, timingCheckpointId: id, ...(official ? { cutoffMinutes: official.cutoffMinutes } : {}) });
  }
  const all = [...retained, ...owned];
  const rank = (cp: Checkpoint) => cp.type === 'checkin' ? 0 : cp.type === 'start' ? 1 : cp.type === 'finish' ? 3 : 2;
  all.sort((a, b) => rank(a) - rank(b) || (rank(a) === 2 ?
    (a.routeCheckpoint?.distanceId || (routeOrder.has(a.id) ? distanceId : '')).localeCompare(b.routeCheckpoint?.distanceId || (routeOrder.has(b.id) ? distanceId : '')) ||
    (routeOrder.get(a.id) ?? a.routeCheckpoint?.chainageM ?? a.order) - (routeOrder.get(b.id) ?? b.routeCheckpoint?.chainageM ?? b.order) : a.order - b.order));
  return { checkpoints: all.map((cp, order) => ({ ...cp, order })), markers: markers.map((marker) => resolved.get(marker.id)!), checkpointLinks: links };
}
