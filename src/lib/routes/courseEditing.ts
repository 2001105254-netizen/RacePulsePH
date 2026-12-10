import { geodesicDistanceM, processCanonicalGeometry } from './geometry';
import { projectCoordinateToRoute } from './anchoring';
import { densifyAndElevateDrawnSegments } from './trailTools';
import { decodePolyline } from './publicationCodec';
import type { CanonicalRouteGeometry, RouteMarker } from './types';

export type CourseCoordinate = { lat: number; lon: number };
type Coordinate = CourseCoordinate;
export const distanceBetween = (a: Coordinate, b: Coordinate) => geodesicDistanceM(
  { latitude: a.lat, longitude: a.lon }, { latitude: b.lat, longitude: b.lon },
);

export function syncCourseEndpoints(geometry: CanonicalRouteGeometry, markers: RouteMarker[]): RouteMarker[] {
  const route = processCanonicalGeometry(geometry);
  if (geometry.isCanvasCleared || route.points.length < 2) return markers.filter(m => m.kind !== 'start' && m.kind !== 'finish');
  const endpoints = (['start', 'finish'] as const).map(kind => {
    const finish = kind === 'finish';
    const point = route.points[finish ? route.points.length - 1 : 0];
    const old = markers.find(m => m.kind === kind);
    const passes = projectCoordinateToRoute(route, point.latitude, point.longitude).candidates.length;
    return {
      id: `auto_${kind}`, kind, name: finish ? 'Finish' : 'Start', description: '',
      services: ['Timing mat'], photos: [], visibility: 'public' as const,
      ...old, latitude: point.latitude, longitude: point.longitude,
      chainageM: finish ? route.distanceM : 0, segmentIndex: point.segmentIndex, pointIndex: point.pointIndex,
      passNumber: finish ? Math.max(1, passes) : 1, offsetMeters: 0, needsReview: false,
      offCourseBlocked: false, offCourseConfirmed: false,
    };
  });
  return [endpoints[0], ...markers.filter(m => m.kind !== 'start' && m.kind !== 'finish'), endpoints[1]];
}

export function appendCourseLeg(geometry: CanonicalRouteGeometry, points: Coordinate[]): CanonicalRouteGeometry {
  const segments = structuredClone(geometry.segments);
  const last = segments.at(-1);
  const anchor = last?.points.at(-1);
  const leg = anchor ? [anchor, ...points.filter((p, i) => i !== 0 || distanceBetween(anchor, p) > 0.5)] : points;
  if (leg.length < 2) return { version: 1, sourceKind: 'drawn', isCanvasCleared: true, segments: [{ id: 'drawn_start', sourceKind: 'drawn', points: leg }] };
  if (last?.sourceKind === 'drawn') last.points.push(...leg.slice(1));
  else segments.push({ id: `drawn_${segments.length + 1}`, sourceKind: 'drawn', points: leg });
  return { version: 1, sourceKind: segments.some(s => s.sourceKind !== 'drawn') ? 'mixed' : 'drawn', segments: densifyAndElevateDrawnSegments(segments) };
}

export function repeatFirstCourseLap(geometry: CanonicalRouteGeometry): CanonicalRouteGeometry {
  const points = geometry.segments.flatMap(s => s.points);
  if (points.length < 3 || distanceBetween(points[0], points[points.length - 1]) > 5) return geometry;
  let travelled = 0;
  for (let i = 1; i < points.length; i++) {
    travelled += distanceBetween(points[i - 1], points[i]);
    if (travelled > 20 && distanceBetween(points[0], points[i]) < 1) return appendCourseLeg(geometry, points.slice(0, i + 1));
  }
  return appendCourseLeg(geometry, points);
}

function projectOnRoad(point: Coordinate, line: Coordinate[]) {
  let best: { point: Coordinate; offset: number; index: number; t: number } | undefined;
  const cos = Math.max(0.1, Math.cos(point.lat * Math.PI / 180));
  for (let i = 0; i < line.length - 1; i++) {
    const a = line[i], b = line[i + 1];
    const x = (b.lon - a.lon) * cos, y = b.lat - a.lat;
    const d = x * x + y * y;
    const t = d ? Math.max(0, Math.min(1, ((point.lon - a.lon) * cos * x + (point.lat - a.lat) * y) / d)) : 0;
    const snapped = { lat: a.lat + t * (b.lat - a.lat), lon: a.lon + t * (b.lon - a.lon) };
    const offset = distanceBetween(point, snapped);
    if (!best || offset < best.offset) best = { point: snapped, offset, index: i, t };
  }
  return best;
}

export function nearestMappedRoad(point: Coordinate, lines: Coordinate[][], toleranceM = 25): Coordinate | undefined {
  let nearest: ReturnType<typeof projectOnRoad>;
  for (const line of lines) {
    const candidate = projectOnRoad(point, line);
    if (candidate && (!nearest || candidate.offset < nearest.offset)) nearest = candidate;
  }
  return nearest && nearest.offset <= toleranceM ? nearest.point : undefined;
}

/** Follow visible road geometry, joining only shared vertices (never arbitrary straight connections). */
export function followMappedRoad(from: Coordinate, to: Coordinate, lines: Coordinate[][], toleranceM = 25): Coordinate[] | undefined {
  let best: { points: Coordinate[]; score: number } | undefined;
  for (const line of lines) {
    const a = projectOnRoad(from, line), b = projectOnRoad(to, line);
    if (!a || !b || a.offset > toleranceM || b.offset > toleranceM) continue;
    const reverse = a.index + a.t > b.index + b.t;
    const first = reverse ? b : a, last = reverse ? a : b;
    const points = [first.point, ...line.slice(first.index + 1, last.index + 1), last.point];
    if (reverse) points.reverse();
    const score = a.offset + b.offset;
    if (!best || score < best.score) best = { points, score };
  }
  if (best) return best.points;
  const nodes = new Map<string, { point: Coordinate; edges: Map<string, number> }>();
  const key = (p: Coordinate) => `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;
  const add = (p: Coordinate) => {
    const k = key(p);
    if (!nodes.has(k)) nodes.set(k, { point: p, edges: new Map() });
    return k;
  };
  const connect = (a: Coordinate, b: Coordinate) => {
    const x = add(a), y = add(b), length = distanceBetween(a, b);
    nodes.get(x)!.edges.set(y, length);
    nodes.get(y)!.edges.set(x, length);
  };
  let start: ReturnType<typeof projectOnRoad>, finish: ReturnType<typeof projectOnRoad>;
  let startLine = -1, finishLine = -1;
  for (let i = 0; i < lines.length; i++) {
    const a = projectOnRoad(from, lines[i]), b = projectOnRoad(to, lines[i]);
    if (a && (!start || a.offset < start.offset)) { start = a; startLine = i; }
    if (b && (!finish || b.offset < finish.offset)) { finish = b; finishLine = i; }
  }
  if (!start || !finish || start.offset > toleranceM || finish.offset > toleranceM) return undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (let j = 0; j < line.length - 1; j++) {
      const points = [line[j]];
      if (i === startLine && j === start.index) points.push(start.point);
      if (i === finishLine && j === finish.index) points.push(finish.point);
      points.push(line[j + 1]);
      for (let k = 1; k < points.length; k++) connect(points[k - 1], points[k]);
      if (nodes.size > 12000) return undefined;
    }
  }
  const startKey = key(start.point), finishKey = key(finish.point);
  const distances = new Map([[startKey, 0]]), previous = new Map<string, string>();
  const queue: Array<{ key: string; distance: number }> = [{ key: startKey, distance: 0 }];
  while (queue.length) {
    queue.sort((a,b) => b.distance - a.distance);
    const current = queue.pop()!;
    if (current.distance !== distances.get(current.key)) continue;
    if (current.key === finishKey) {
      const path: Coordinate[] = [];
      let cursor: string | undefined = finishKey;
      while (cursor !== undefined) { path.push(nodes.get(cursor)!.point); cursor = previous.get(cursor); }
      return path.reverse();
    }
    for (const [next, weight] of nodes.get(current.key)?.edges || []) {
      const distance = current.distance + weight;
      if (distance >= (distances.get(next) ?? Infinity)) continue;
      distances.set(next, distance); previous.set(next, current.key); queue.push({ key: next, distance });
    }
  }
  return undefined;
}

export async function fetchPedestrianLeg(from: Coordinate, to: Coordinate): Promise<Coordinate[]> {
  const query = new URLSearchParams({ json: JSON.stringify({ locations: [from, to], costing: 'pedestrian', directions_type: 'none', shape_format: 'polyline6' }) });
  const response = await fetch(`https://valhalla1.openstreetmap.de/route?${query}`, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error('Road routing unavailable');
  const data = await response.json();
  const shape = data.trip?.legs?.[0]?.shape;
  const coords = typeof shape === 'string' && shape.length <= 400000 ? decodePolyline(shape).map(([lat, lon]) => [lon, lat]) : Array.isArray(shape) ? shape : shape?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2 || coords.length > 20000 || !coords.every((p: unknown) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90)) throw new Error('Invalid road geometry');
  return coords.map(([lon, lat]: number[]) => ({ lat, lon }));
}

export type RoadLegResult = { kind: 'routed' | 'mapped'; points: Coordinate[] } | { kind: 'divergence' | 'unavailable' };

export async function resolveRoadLeg(from: Coordinate, clicked: Coordinate, lines: Coordinate[][], preserveDestination = false, snapToleranceM = 25): Promise<RoadLegResult> {
  const mapped = nearestMappedRoad(clicked, lines, snapToleranceM);
  const to = preserveDestination ? clicked : mapped || clicked;
  // A connected visible road is usable immediately, including during provider outages.
  const local = mapped && followMappedRoad(from, to, lines, 25);
  if (local && local.length >= 2) return { kind: 'mapped', points: local };
  try {
    const points = await fetchPedestrianLeg(from, to);
    const startOffset = distanceBetween(points[0], from);
    const endOffset = distanceBetween(points[points.length - 1], to);
    if (startOffset <= 40 && endOffset <= 40) return { kind: 'routed', points };
    if (!mapped && endOffset > 40) return { kind: 'divergence' };
  } catch {
    // Provider errors cannot prove that a destination is off-road.
  }
  return { kind: 'unavailable' };
}
