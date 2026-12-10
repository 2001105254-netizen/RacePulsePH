import { evaluateMarkerOffset, projectCoordinateToRoute } from './anchoring';
import type { ProcessedRoute } from './geometry';
import { estimatePhilippineTopographicElevationM } from './trailTools';
import type { CanonicalRouteGeometry, RouteMarker } from './types';

export function renameRouteMarker(
  markers: RouteMarker[],
  markerId: string,
  rawName: string,
): RouteMarker[] {
  const trimmed = rawName.trim();
  if (!trimmed) return markers;
  return markers.map((marker) =>
    marker.id === markerId ? { ...marker, name: trimmed } : marker,
  );
}

export function deleteRouteMarker(
  markers: RouteMarker[],
  markerId: string,
): { markers: RouteMarker[]; deleted: RouteMarker | null } {
  const target = markers.find((m) => m.id === markerId) || null;
  if (!target || target.kind === 'start' || target.kind === 'finish') {
    return { markers, deleted: null };
  }
  return {
    markers: markers.filter((m) => m.id !== markerId),
    deleted: target,
  };
}

export function moveRouteMarker(
  route: ProcessedRoute,
  markers: RouteMarker[],
  markerId: string,
  lat: number,
  lon: number,
  preferredPass?: number,
): RouteMarker[] {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return markers;
  const projected = projectCoordinateToRoute(route, lat, lon, preferredPass);
  const chosen = projected.best;
  return markers.map((marker) => {
    if (marker.id !== markerId) return marker;
    const snapToCourse = marker.kind === 'timing';
    const nextLat = Number((snapToCourse ? chosen.latitude : lat).toFixed(6));
    const nextLon = Number((snapToCourse ? chosen.longitude : lon).toFixed(6));
    const offsetMeters = snapToCourse ? 0 : chosen.offsetMeters;
    const { needsReview, offCourseBlocked } = evaluateMarkerOffset(
      offsetMeters,
      marker.offCourseConfirmed,
    );
    return {
      ...marker,
      latitude: nextLat,
      longitude: nextLon,
      chainageM: chosen.chainageM,
      segmentIndex: chosen.segmentIndex,
      pointIndex: chosen.pointIndex,
      passNumber: chosen.passNumber,
      offsetMeters,
      needsReview,
      offCourseBlocked,
    };
  });
}

export function relocateEndpointVertex(
  geometry: CanonicalRouteGeometry,
  kind: 'start' | 'finish',
  lat: number,
  lon: number,
): CanonicalRouteGeometry {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || geometry.segments.length === 0) {
    return geometry;
  }
  const fixedLat = Number(lat.toFixed(6));
  const fixedLon = Number(lon.toFixed(6));
  const ele = estimatePhilippineTopographicElevationM(fixedLat, fixedLon);
  const nextSegments = geometry.segments.map((seg) => ({
    ...seg,
    points: seg.points.map((pt) => ({ ...pt })),
  }));
  if (kind === 'start') {
    const firstSeg = nextSegments[0];
    if (firstSeg && firstSeg.points.length > 0) {
      firstSeg.points[0] = {
        ...firstSeg.points[0],
        lat: fixedLat,
        lon: fixedLon,
        ele,
        rawEle: ele,
      };
    }
  } else {
    const lastSeg = nextSegments[nextSegments.length - 1];
    if (lastSeg && lastSeg.points.length > 0) {
      const idx = lastSeg.points.length - 1;
      lastSeg.points[idx] = {
        ...lastSeg.points[idx],
        lat: fixedLat,
        lon: fixedLon,
        ele,
        rawEle: ele,
      };
    }
  }
  return {
    ...geometry,
    isCanvasCleared: false,
    isStartPointRemoved: false,
    segments: nextSegments,
  };
}

export function computeMarkerScreenOffset(
  markers: readonly RouteMarker[],
  marker: RouteMarker,
): [number, number] {
  const colocated = markers.filter(
    (other) =>
      Math.abs(other.latitude - marker.latitude) < 0.00005 &&
      Math.abs(other.longitude - marker.longitude) < 0.00005,
  );
  if (colocated.length <= 1) return [0, 0];

  if (
    colocated.length === 2 &&
    colocated.some((m) => m.kind === 'start') &&
    colocated.some((m) => m.kind === 'finish') &&
    (marker.kind === 'start' || marker.kind === 'finish')
  ) {
    return [marker.kind === 'start' ? -18 : 18, 0];
  }

  const ordered = [...colocated].sort((a, b) => {
    if (a.kind === 'start' && b.kind !== 'start') return -1;
    if (b.kind === 'start' && a.kind !== 'start') return 1;
    if (a.kind === 'finish' && b.kind !== 'finish') return 1;
    if (b.kind === 'finish' && a.kind !== 'finish') return -1;
    if (a.chainageM !== b.chainageM) return a.chainageM - b.chainageM;
    const passDiff = (a.passNumber || 1) - (b.passNumber || 1);
    if (passDiff !== 0) return passDiff;
    return a.id.localeCompare(b.id);
  });

  const idx = ordered.findIndex((m) => m.id === marker.id);
  if (idx < 0) return [0, 0];
  const stepPx = 16;
  const rawX = (idx - (ordered.length - 1) / 2) * stepPx;
  const clampedX = Math.max(-32, Math.min(32, Math.round(rawX)));
  return [clampedX, 0];
}

export function clampMapPopoverPosition(
  point: { x: number; y: number },
  container: { width: number; height: number },
  menu: { width: number; height: number },
): { x: number; y: number } {
  const margin = 12;
  const width = Math.max(menu.width + margin * 2, container.width || 320);
  const height = Math.max(menu.height + margin * 2, container.height || 360);
  const rightReserve = width < 520 ? 12 : 96;
  const maxX = Math.max(margin, width - menu.width - rightReserve);
  const maxY = Math.max(margin, height - menu.height - margin);
  const preferAbove = point.y > menu.height + 20;
  const rawX = point.x - menu.width / 2;
  const rawY = preferAbove ? point.y - menu.height - 16 : point.y + 18;
  return {
    x: Math.round(Math.max(margin, Math.min(maxX, rawX))),
    y: Math.round(Math.max(margin, Math.min(maxY, rawY))),
  };
}
