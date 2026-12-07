import { geodesicDistanceM } from './geometry';
import type {
  CanonicalRouteGeometry,
  CanonicalSegmentInput,
  PublishedRaceRoute,
  RouteSurfaceType,
  TerrainScenarioTag,
} from './types';

export const UNDEFINED_COLUMN_SENTINEL = -2147483;

export interface EncodedSegment {
  id: string;
  name?: string;
  sourceKind: CanonicalSegmentInput['sourceKind'];
  surfaceType?: RouteSurfaceType;
  terrainScenario?: TerrainScenarioTag;
  pointCount: number;
  latLon: string;
  ele?: string;
  rawEle?: string;
  accuracyM?: string;
  timestamp?: string;
  surfaceRuns?: Array<{ i: number; v: string | null }>;
  terrainRuns?: Array<{ i: number; v: string | null }>;
}

export interface EncodedGeometry {
  codec: 'rp-polyline-v1';
  segments: EncodedSegment[];
}

export type CloudPublishedRaceRoute = Omit<PublishedRaceRoute, 'canonicalGeometry'> & {
  canonicalGeometry: CanonicalRouteGeometry;
  encodedGeometry: EncodedGeometry;
  cloudCodecVersion: 1;
};

export interface CloudPublicationReport {
  bytes: number;
  droppedPhotoDetails: number;
  droppedPhotos: number;
  decimatedSpacingM: number | null;
}

function encodeSignedVarint(delta: bigint): string {
  let s = delta < 0n ? ~(delta << 1n) : delta << 1n;
  let out = '';
  while (s >= 0x20n) {
    out += String.fromCharCode(Number((0x20n | (s & 0x1fn)) + 63n));
    s >>= 5n;
  }
  out += String.fromCharCode(Number(s + 63n));
  return out;
}

function decodeSignedVarint(str: string, startIndex: number): { value: bigint; nextIndex: number } {
  let result = 0n;
  let shift = 0n;
  let index = startIndex;
  while (index < str.length) {
    const b = BigInt(str.charCodeAt(index) - 63);
    index += 1;
    result |= (b & 0x1fn) << shift;
    shift += 5n;
    if (b < 0x20n) break;
  }
  const value = (result & 1n) !== 0n ? ~(result >> 1n) : result >> 1n;
  return { value, nextIndex: index };
}

export function encodePolyline(values: Array<[number, number]>, factor = 1e6): string {
  let prevLat = 0n;
  let prevLon = 0n;
  let out = '';
  for (const [lat, lon] of values) {
    const qLat = BigInt(Math.round(lat * factor));
    const qLon = BigInt(Math.round(lon * factor));
    out += encodeSignedVarint(qLat - prevLat);
    out += encodeSignedVarint(qLon - prevLon);
    prevLat = qLat;
    prevLon = qLon;
  }
  return out;
}

export function decodePolyline(str: string, factor = 1e6): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let index = 0;
  let lat = 0n;
  let lon = 0n;
  while (index < str.length) {
    const dLat = decodeSignedVarint(str, index);
    index = dLat.nextIndex;
    if (index >= str.length && dLat.value === 0n && str.length === 0) break;
    const dLon = decodeSignedVarint(str, index);
    index = dLon.nextIndex;
    lat += dLat.value;
    lon += dLon.value;
    out.push([Number(lat) / factor, Number(lon) / factor]);
  }
  return out;
}

export function encodeIntDeltas(ints: number[]): string {
  let prev = 0n;
  let out = '';
  for (const raw of ints) {
    const val = BigInt(Math.trunc(raw));
    out += encodeSignedVarint(val - prev);
    prev = val;
  }
  return out;
}

export function decodeIntDeltas(str: string, count: number): number[] {
  const out: number[] = [];
  let index = 0;
  let prev = 0n;
  while (index < str.length && out.length < count) {
    const decoded = decodeSignedVarint(str, index);
    index = decoded.nextIndex;
    prev += decoded.value;
    out.push(Number(prev));
  }
  return out;
}

function encodeStringRuns(values: Array<string | undefined>): Array<{ i: number; v: string | null }> | undefined {
  let hasAny = false;
  for (const v of values) {
    if (v !== undefined) {
      hasAny = true;
      break;
    }
  }
  if (!hasAny) return undefined;

  const runs: Array<{ i: number; v: string | null }> = [];
  let prev: string | null | undefined = undefined;
  for (let i = 0; i < values.length; i += 1) {
    const cur = values[i] ?? null;
    if (i === 0 || cur !== prev) {
      runs.push({ i, v: cur });
      prev = cur;
    }
  }
  return runs;
}

function expandStringRuns<T extends string>(
  runs: Array<{ i: number; v: string | null }> | undefined,
  count: number,
): Array<T | undefined> {
  const out: Array<T | undefined> = new Array(count).fill(undefined);
  if (!runs || runs.length === 0) return out;
  for (let r = 0; r < runs.length; r += 1) {
    const start = Math.max(0, runs[r].i);
    const end = r + 1 < runs.length ? Math.min(count, runs[r + 1].i) : count;
    const val = runs[r].v === null ? undefined : (runs[r].v as T);
    for (let i = start; i < end; i += 1) {
      out[i] = val;
    }
  }
  return out;
}

function encodeOptionalScaledColumn(
  points: CanonicalSegmentInput['points'],
  getter: (pt: CanonicalSegmentInput['points'][number]) => number | undefined,
  scale: number,
): string | undefined {
  let hasAny = false;
  const ints = points.map((pt) => {
    const val = getter(pt);
    if (typeof val === 'number' && Number.isFinite(val)) {
      hasAny = true;
      return Math.round(val * scale);
    }
    return UNDEFINED_COLUMN_SENTINEL;
  });
  return hasAny ? encodeIntDeltas(ints) : undefined;
}

export function encodeGeometry(geometry: CanonicalRouteGeometry): EncodedGeometry {
  const segments: EncodedSegment[] = geometry.segments.map((seg) => {
    const latLonPairs: Array<[number, number]> = seg.points.map((pt) => [pt.lat, pt.lon]);
    const encodedSeg: EncodedSegment = {
      id: seg.id,
      sourceKind: seg.sourceKind,
      pointCount: seg.points.length,
      latLon: encodePolyline(latLonPairs, 1e6),
    };
    if (seg.name !== undefined) encodedSeg.name = seg.name;
    if (seg.surfaceType !== undefined) encodedSeg.surfaceType = seg.surfaceType;
    if (seg.terrainScenario !== undefined) encodedSeg.terrainScenario = seg.terrainScenario;

    const ele = encodeOptionalScaledColumn(seg.points, (p) => p.ele, 10);
    if (ele !== undefined) encodedSeg.ele = ele;

    const rawEle = encodeOptionalScaledColumn(seg.points, (p) => p.rawEle, 10);
    if (rawEle !== undefined) encodedSeg.rawEle = rawEle;

    const accuracyM = encodeOptionalScaledColumn(seg.points, (p) => p.accuracyM, 10);
    if (accuracyM !== undefined) encodedSeg.accuracyM = accuracyM;

    const timestamp = encodeOptionalScaledColumn(seg.points, (p) => p.timestamp, 1);
    if (timestamp !== undefined) encodedSeg.timestamp = timestamp;

    const surfaceRuns = encodeStringRuns(seg.points.map((p) => p.surfaceType));
    if (surfaceRuns !== undefined) encodedSeg.surfaceRuns = surfaceRuns;

    const terrainRuns = encodeStringRuns(seg.points.map((p) => p.terrainScenario));
    if (terrainRuns !== undefined) encodedSeg.terrainRuns = terrainRuns;

    return encodedSeg;
  });

  return {
    codec: 'rp-polyline-v1',
    segments,
  };
}

export function decodeGeometry(
  encoded: EncodedGeometry,
  base: Omit<CanonicalRouteGeometry, 'segments'>,
): CanonicalRouteGeometry {
  const segments: CanonicalSegmentInput[] = encoded.segments.map((seg) => {
    const pairs = decodePolyline(seg.latLon, 1e6);
    const count = seg.pointCount ?? pairs.length;
    const eles = seg.ele ? decodeIntDeltas(seg.ele, count) : null;
    const rawEles = seg.rawEle ? decodeIntDeltas(seg.rawEle, count) : null;
    const accs = seg.accuracyM ? decodeIntDeltas(seg.accuracyM, count) : null;
    const timestamps = seg.timestamp ? decodeIntDeltas(seg.timestamp, count) : null;
    const surfaces = seg.surfaceRuns ? expandStringRuns<RouteSurfaceType>(seg.surfaceRuns, count) : null;
    const terrains = seg.terrainRuns ? expandStringRuns<TerrainScenarioTag>(seg.terrainRuns, count) : null;

    const points: CanonicalSegmentInput['points'] = pairs.map(([lat, lon], idx) => {
      const pt: CanonicalSegmentInput['points'][number] = { lat, lon };
      if (eles && idx < eles.length && eles[idx] !== UNDEFINED_COLUMN_SENTINEL) {
        pt.ele = eles[idx] / 10;
      }
      if (rawEles && idx < rawEles.length && rawEles[idx] !== UNDEFINED_COLUMN_SENTINEL) {
        pt.rawEle = rawEles[idx] / 10;
      }
      if (accs && idx < accs.length && accs[idx] !== UNDEFINED_COLUMN_SENTINEL) {
        pt.accuracyM = accs[idx] / 10;
      }
      if (timestamps && idx < timestamps.length && timestamps[idx] !== UNDEFINED_COLUMN_SENTINEL) {
        pt.timestamp = timestamps[idx];
      }
      if (surfaces && surfaces[idx] !== undefined) {
        pt.surfaceType = surfaces[idx];
      }
      if (terrains && terrains[idx] !== undefined) {
        pt.terrainScenario = terrains[idx];
      }
      return pt;
    });

    const decodedSeg: CanonicalSegmentInput = {
      id: seg.id,
      sourceKind: seg.sourceKind,
      points,
    };
    if (seg.name !== undefined) decodedSeg.name = seg.name;
    if (seg.surfaceType !== undefined) decodedSeg.surfaceType = seg.surfaceType;
    if (seg.terrainScenario !== undefined) decodedSeg.terrainScenario = seg.terrainScenario;
    return decodedSeg;
  });

  const result: CanonicalRouteGeometry = {
    version: base.version,
    sourceKind: base.sourceKind,
    segments,
  };
  if (base.isCanvasCleared !== undefined) result.isCanvasCleared = base.isCanvasCleared;
  if (base.isStartPointRemoved !== undefined) result.isStartPointRemoved = base.isStartPointRemoved;
  return result;
}

export function estimateDocBytes(obj: unknown): number {
  return new TextEncoder().encode(JSON.stringify(obj)).length;
}

export function decimateSegmentPoints(
  points: CanonicalSegmentInput['points'],
  minSpacingM: number,
): CanonicalSegmentInput['points'] {
  if (points.length <= 2 || minSpacingM <= 0) return points.slice();
  const kept: CanonicalSegmentInput['points'] = [points[0]];
  let lastKept = points[0];
  for (let i = 1; i < points.length - 1; i += 1) {
    const candidate = points[i];
    const dist = geodesicDistanceM(
      { latitude: lastKept.lat, longitude: lastKept.lon },
      { latitude: candidate.lat, longitude: candidate.lon },
    );
    if (dist >= minSpacingM) {
      kept.push(candidate);
      lastKept = candidate;
    }
  }
  kept.push(points[points.length - 1]);
  return kept;
}

function makeCloudDoc(
  pub: PublishedRaceRoute,
  geometryToEncode: CanonicalRouteGeometry,
  markers: PublishedRaceRoute['markers'],
): CloudPublishedRaceRoute {
  const { canonicalGeometry, ...rest } = pub;
  const stubBase: CanonicalRouteGeometry = {
    version: canonicalGeometry.version,
    sourceKind: canonicalGeometry.sourceKind,
    segments: [],
  };
  if (canonicalGeometry.isCanvasCleared !== undefined) {
    stubBase.isCanvasCleared = canonicalGeometry.isCanvasCleared;
  }
  if (canonicalGeometry.isStartPointRemoved !== undefined) {
    stubBase.isStartPointRemoved = canonicalGeometry.isStartPointRemoved;
  }
  return {
    ...rest,
    markers,
    canonicalGeometry: stubBase,
    encodedGeometry: encodeGeometry(geometryToEncode),
    cloudCodecVersion: 1,
  };
}

export function buildCloudPublication(
  pub: PublishedRaceRoute,
  maxBytes = 900_000,
): { doc: CloudPublishedRaceRoute; report: CloudPublicationReport } {
  let markers = structuredClone(pub.markers);
  let droppedPhotoDetails = 0;
  let droppedPhotos = 0;
  let decimatedSpacingM: number | null = null;

  // Step 1: encode directly
  let doc = makeCloudDoc(pub, pub.canonicalGeometry, markers);
  let bytes = estimateDocBytes(doc);
  if (bytes <= maxBytes) {
    return {
      doc,
      report: { bytes, droppedPhotoDetails, droppedPhotos, decimatedSpacingM },
    };
  }

  // Step 2: replace data: detailUrl with thumbnailUrl
  markers = markers.map((marker) => ({
    ...marker,
    photos: (marker.photos || []).map((photo) => {
      if (photo.detailUrl.startsWith('data:')) {
        droppedPhotoDetails += 1;
        return { ...photo, detailUrl: photo.thumbnailUrl };
      }
      return photo;
    }),
  }));
  if (droppedPhotoDetails > 0) {
    doc = makeCloudDoc(pub, pub.canonicalGeometry, markers);
    bytes = estimateDocBytes(doc);
    if (bytes <= maxBytes) {
      return {
        doc,
        report: { bytes, droppedPhotoDetails, droppedPhotos, decimatedSpacingM },
      };
    }
  }

  // Step 3: remove photos whose thumbnailUrl still starts with data:
  markers = markers.map((marker) => {
    const remaining = (marker.photos || []).filter((photo) => {
      if (photo.thumbnailUrl.startsWith('data:')) {
        droppedPhotos += 1;
        return false;
      }
      return true;
    });
    return { ...marker, photos: remaining };
  });
  if (droppedPhotos > 0) {
    doc = makeCloudDoc(pub, pub.canonicalGeometry, markers);
    bytes = estimateDocBytes(doc);
    if (bytes <= maxBytes) {
      return {
        doc,
        report: { bytes, droppedPhotoDetails, droppedPhotos, decimatedSpacingM },
      };
    }
  }

  // Step 4: decimate geometry at 2, 5, 10, 20 m
  for (const spacing of [2, 5, 10, 20]) {
    decimatedSpacingM = spacing;
    const decimatedGeometry: CanonicalRouteGeometry = {
      ...pub.canonicalGeometry,
      segments: pub.canonicalGeometry.segments.map((seg) => ({
        ...seg,
        points: decimateSegmentPoints(seg.points, spacing),
      })),
    };
    doc = makeCloudDoc(pub, decimatedGeometry, markers);
    bytes = estimateDocBytes(doc);
    if (bytes <= maxBytes) {
      return {
        doc,
        report: { bytes, droppedPhotoDetails, droppedPhotos, decimatedSpacingM },
      };
    }
  }

  throw new Error('Course is too large to publish to the cloud even after compression.');
}

export function hydrateCloudPublication(raw: unknown): PublishedRaceRoute {
  if (!raw || typeof raw !== 'object') return raw as PublishedRaceRoute;
  const record = raw as Record<string, unknown>;
  const encoded = record.encodedGeometry as EncodedGeometry | undefined;
  if (encoded && encoded.codec === 'rp-polyline-v1' && Array.isArray(encoded.segments)) {
    const baseGeom = (record.canonicalGeometry as CanonicalRouteGeometry | undefined) || {
      version: 1,
      sourceKind: 'gpx',
      segments: [],
    };
    const decoded = decodeGeometry(encoded, {
      version: baseGeom.version ?? 1,
      sourceKind: baseGeom.sourceKind ?? 'gpx',
      ...(baseGeom.isCanvasCleared !== undefined ? { isCanvasCleared: baseGeom.isCanvasCleared } : {}),
      ...(baseGeom.isStartPointRemoved !== undefined ? { isStartPointRemoved: baseGeom.isStartPointRemoved } : {}),
    });
    const clone = { ...record };
    delete clone.encodedGeometry;
    delete clone.cloudCodecVersion;
    clone.canonicalGeometry = decoded;
    return clone as unknown as PublishedRaceRoute;
  }
  return raw as PublishedRaceRoute;
}
