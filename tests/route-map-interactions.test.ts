import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { processCanonicalGeometry } from '../src/lib/routes/geometry.ts';
import {
  buildRouteMarkersFromGpxWaypoints,
  projectCoordinateToRoute,
  reanchorMarkersForRoute,
} from '../src/lib/routes/anchoring.ts';
import { erasePointsInRadius } from '../src/lib/routes/trailTools.ts';
import { appendCourseLeg, syncCourseEndpoints } from '../src/lib/routes/courseEditing.ts';
import { createEmptyRouteGeometry } from '../src/lib/routes/geometry.ts';
import {
  clampMapPopoverPosition,
  computeMarkerScreenOffset,
  deleteRouteMarker,
  moveRouteMarker,
  relocateEndpointVertex,
  renameRouteMarker,
} from '../src/lib/routes/markerActions.ts';
import {
  applyDarkCartographyRgba,
  buildRasterBasemapStyle,
  defaultBasemapForTheme,
  resolveRasterBasemapTileUrl,
} from '../src/lib/routes/mapProviders.ts';
import type { RouteMarker } from '../src/lib/routes/types.ts';

function buildSampleRoute() {
  const start = { lat: 8.15, lon: 125.13 };
  const mid = { lat: 8.152, lon: 125.132 };
  const end = { lat: 8.155, lon: 125.135 };
  const geom = appendCourseLeg(createEmptyRouteGeometry(), [start, mid, end]);
  const route = processCanonicalGeometry(geom);
  const cp: RouteMarker = {
    id: 'cp_1',
    kind: 'timing',
    name: 'Checkpoint 1',
    description: '',
    latitude: mid.lat,
    longitude: mid.lon,
    chainageM: route.distanceM * 0.4,
    segmentIndex: 0,
    pointIndex: 1,
    passNumber: 1,
    offsetMeters: 0,
    needsReview: false,
    offCourseBlocked: false,
    offCourseConfirmed: false,
    services: [],
    photos: [],
    visibility: 'public',
  };
  const markers = syncCourseEndpoints(geom, [cp]);
  return { geom, route, markers, start, mid, end };
}

test('erasing final stub vertices never throws offsetMeters error and clears endpoint gates cleanly', () => {
  const stub = appendCourseLeg(createEmptyRouteGeometry(), [
    { lat: 8.15, lon: 125.13 },
    { lat: 8.15008, lon: 125.13008 },
  ]);
  const initialMarkers = syncCourseEndpoints(stub, []);
  assert.equal(initialMarkers.length, 2);

  const erased = erasePointsInRadius(stub, 8.15004, 125.13004, 50);
  assert.equal(erased.isCanvasCleared, true);

  const reprocessed = processCanonicalGeometry(erased);
  // Regression: previously projectCoordinateToRoute returned best=undefined on a 1-point cleared anchor
  const projected = projectCoordinateToRoute(reprocessed, 8.15, 125.13);
  assert.ok(projected.best, 'projected.best must always be defined');
  assert.equal(typeof projected.best.offsetMeters, 'number');
  assert.equal(Number.isFinite(projected.best.offsetMeters), true);

  const reanchored = reanchorMarkersForRoute(reprocessed, initialMarkers);
  assert.equal(reanchored.length, 2);
  const synced = syncCourseEndpoints(erased, reanchored);
  assert.equal(synced.length, 0, 'Start and Finish auto gates clear once the route stub is erased');
});

test('renameRouteMarker updates target marker name cleanly and ignores empty names', () => {
  const { markers } = buildSampleRoute();
  const renamed = renameRouteMarker(markers, 'cp_1', '  Water Station Alpha  ');
  assert.equal(renamed.find((m) => m.id === 'cp_1')?.name, 'Water Station Alpha');
  assert.equal(markers.find((m) => m.id === 'cp_1')?.name, 'Checkpoint 1');

  const unchanged = renameRouteMarker(markers, 'cp_1', '   ');
  assert.equal(unchanged.find((m) => m.id === 'cp_1')?.name, 'Checkpoint 1');
});

test('moveRouteMarker snaps timing checkpoints onto route and computes offset for off-course aid stations', () => {
  const { route, markers, end } = buildSampleRoute();
  const movedTiming = moveRouteMarker(route, markers, 'cp_1', end.lat - 0.0005, end.lon - 0.0005);
  const cp = movedTiming.find((m) => m.id === 'cp_1')!;
  assert.equal(cp.offsetMeters, 0);
  assert.ok(cp.chainageM > route.distanceM * 0.6);

  const aidMarker: RouteMarker = {
    ...cp,
    id: 'aid_1',
    kind: 'aid',
    name: 'Aid 1',
  };
  const movedAid = moveRouteMarker(route, [...markers, aidMarker], 'aid_1', 8.152, 125.134);
  const aid = movedAid.find((m) => m.id === 'aid_1')!;
  assert.ok(aid.offsetMeters > 30);
  assert.equal(aid.needsReview, true);
});

test('deleteRouteMarker deletes non-endpoint markers cleanly without mutating source array', () => {
  const { markers } = buildSampleRoute();
  const res = deleteRouteMarker(markers, 'cp_1');
  assert.equal(res.deleted?.id, 'cp_1');
  assert.equal(res.markers.some((m) => m.id === 'cp_1'), false);
  assert.equal(markers.some((m) => m.id === 'cp_1'), true);
});

test('relocateEndpointVertex moves start or finish endpoint cleanly', () => {
  const { geom } = buildSampleRoute();
  const movedFinish = relocateEndpointVertex(geom, 'finish', 8.158, 125.138);
  const lastPt = movedFinish.segments.at(-1)!.points.at(-1)!;
  assert.equal(lastPt.lat, 8.158);
  assert.equal(lastPt.lon, 125.138);

  const movedStart = relocateEndpointVertex(geom, 'start', 8.148, 125.128);
  const firstPt = movedStart.segments[0].points[0];
  assert.equal(firstPt.lat, 8.148);
  assert.equal(firstPt.lon, 125.128);
});

test('clampMapPopoverPosition keeps menus within map bounds and clears top-right map controls', () => {
  const nearRightEdge = clampMapPopoverPosition(
    { x: 980, y: 20 },
    { width: 1000, height: 600 },
    { width: 248, height: 220 },
  );
  assert.ok(nearRightEdge.x <= 1000 - 248 - 12);
  assert.ok(nearRightEdge.y >= 12);
  assert.ok(nearRightEdge.y <= 600 - 220 - 12);

  const nearBottomLeft = clampMapPopoverPosition(
    { x: 4, y: 590 },
    { width: 380, height: 600 },
    { width: 248, height: 220 },
  );
  assert.ok(nearBottomLeft.x >= 12);
  assert.ok(nearBottomLeft.y >= 12);
  assert.ok(nearBottomLeft.y <= 600 - 220 - 12);
});

test('dark-OSM basemap pipeline converts bright land pixels to dark slate and keeps PH world mask', () => {
  assert.equal(defaultBasemapForTheme('dark'), 'dark-osm');
  assert.equal(defaultBasemapForTheme('light'), 'osm');

  // Bright light-map land pixel (#f2efe9) becomes dark obsidian slate (< 45 luminance)
  const rgba = new Uint8ClampedArray([242, 239, 233, 255]);
  applyDarkCartographyRgba(rgba);
  assert.ok(rgba[0] < 45 && rgba[1] < 45 && rgba[2] < 55);
  assert.equal(rgba[3], 255);

  const style = buildRasterBasemapStyle('dark-osm', 'dark');
  assert.ok(style.sources['rp-basemap-raster']);
  assert.ok(style.sources['rp-ph-world-mask']);
  assert.ok(style.layers.some((l) => l.id === 'rp-basemap-raster-layer'));
  assert.ok(style.layers.some((l) => l.id === 'rp-ph-world-mask-layer'));

  assert.equal(
    resolveRasterBasemapTileUrl('dark-osm', 14, 13677, 7445),
    'https://tile.openstreetmap.org/14/13677/7445.png',
  );
  assert.match(
    resolveRasterBasemapTileUrl('esri-streets', 14, 13677, 7445),
    /World_Street_Map\/MapServer\/tile\/14\/7445\/13677$/,
  );
  assert.match(
    resolveRasterBasemapTileUrl('topo', 14, 13677, 7445),
    /tile\.opentopomap\.org\/14\/13677\/7445\.png$/,
  );
});

test('MapLibre marker host elements never override .maplibregl-marker position:absolute with position:relative', () => {
  const source = fs.readFileSync('src/components/routes/RouteMapCanvas.tsx', 'utf8');
  const markerHostStart = source.indexOf("const markerHost = document.createElement('div');");
  const markerCreateIdx = source.indexOf('new maplibregl.Marker', markerHostStart);
  assert.ok(
    markerHostStart !== -1 && markerCreateIdx > markerHostStart,
    'RouteMapCanvas must construct markerHost before creating MapLibre Marker',
  );
  const markerHostBlock = source.slice(markerHostStart, markerCreateIdx);
  assert.equal(
    /markerHost\.style\.(?:cssText\s*=\s*[\s\S]*?position:\s*relative|position\s*=\s*['"]relative['"])/.test(
      markerHostBlock,
    ),
    false,
    'markerHost must not set position: relative because it overrides .maplibregl-marker position: absolute and scatters checkpoints vertically',
  );

  const gpsNodeMatch = source.match(/const gpsNode = document\.createElement\('div'\);[\s\S]{0,360}gpsNode\.style\.cssText\s*=\s*\[[\s\S]*?\];/);
  assert.ok(gpsNodeMatch, 'RouteMapCanvas must construct gpsNode');
  assert.equal(
    /position:\s*relative/.test(gpsNodeMatch[0]),
    false,
    'gpsNode passed to maplibregl.Marker must not override position: absolute with position: relative',
  );
});

test('computeMarkerScreenOffset keeps isolated checkpoints centered and nudges only co-located duplicates', () => {
  const { markers, mid } = buildSampleRoute();
  const cp1 = markers.find((m) => m.id === 'cp_1')!;
  assert.deepEqual(computeMarkerScreenOffset(markers, cp1), [0, 0]);

  const cp2Return: RouteMarker = {
    ...cp1,
    id: 'cp_2_return',
    name: 'Checkpoint 2 (Return)',
    latitude: mid.lat,
    longitude: mid.lon,
    chainageM: cp1.chainageM + 900,
    passNumber: 2,
  };
  const stacked = [...markers, cp2Return];
  const off1 = computeMarkerScreenOffset(stacked, cp1);
  const off2 = computeMarkerScreenOffset(stacked, cp2Return);
  assert.ok(off1[0] < 0 && off2[0] > 0, 'Co-located outbound/return checkpoints separate slightly side-by-side');
  assert.equal(off1[1], 0);
  assert.equal(off2[1], 0);
});

test('colliding out-and-back and multi-lap routes expose selectable outbound/return and lap pass candidates', () => {
  // Out-and-back corridor: 0 -> 700 m north, then straight back 700 m south along the exact same road
  const outbound = [
    { lat: 8.1500, lon: 125.1250 },
    { lat: 8.1520, lon: 125.1250 },
    { lat: 8.1540, lon: 125.1250 },
    { lat: 8.1563, lon: 125.1250 },
  ];
  const full = [...outbound, ...outbound.slice(0, -1).reverse()];
  const geom = appendCourseLeg(createEmptyRouteGeometry(), full);
  const route = processCanonicalGeometry(geom);

  // Mid-corridor overlap (papunta vs pabalik)
  const midHit = projectCoordinateToRoute(route, 8.1520, 125.1250);
  assert.equal(midHit.hasAmbiguousPasses, true);
  assert.equal(midHit.candidates.length, 2);
  assert.equal(midHit.candidates[0].passNumber, 1);
  assert.equal(midHit.candidates[1].passNumber, 2);
  assert.ok(midHit.candidates[0].chainageM < 300);
  assert.ok(midHit.candidates[1].chainageM > 1100);
  assert.match(midHit.candidates[0].passLabel || '', /outbound/i);
  assert.match(midHit.candidates[1].passLabel || '', /return/i);

  // Near start/finish overlap (0.00 km vs ~1.40 km)
  const startOverlap = projectCoordinateToRoute(route, 8.1500, 125.1250);
  assert.equal(startOverlap.hasAmbiguousPasses, true);
  assert.equal(startOverlap.candidates.length, 2);
  assert.ok(startOverlap.candidates[0].chainageM < 20);
  assert.ok(startOverlap.candidates[1].chainageM > 1350);

  // Near turnaround (~60 m before U-turn -> passes are ~120 m apart, under old 200 m cutoff)
  const nearTurn = projectCoordinateToRoute(route, 8.15575, 125.1250);
  assert.equal(nearTurn.hasAmbiguousPasses, true);
  assert.equal(nearTurn.candidates.length, 2);
  assert.ok(nearTurn.candidates[1].chainageM - nearTurn.candidates[0].chainageM > 80);

  // Selecting Pass 2 anchors checkpoint to return leg and survives reanchor
  const returnProj = projectCoordinateToRoute(route, 8.1520, 125.1250, 2);
  assert.equal(returnProj.best.passNumber, 2);
  assert.ok(returnProj.best.chainageM > 1100);

  const returnMarker: RouteMarker = {
    id: 'cp_return',
    kind: 'timing',
    name: 'Return CP',
    description: '',
    latitude: returnProj.best.latitude,
    longitude: returnProj.best.longitude,
    chainageM: returnProj.best.chainageM,
    segmentIndex: returnProj.best.segmentIndex,
    pointIndex: returnProj.best.pointIndex,
    passNumber: 2,
    offsetMeters: 0,
    needsReview: false,
    offCourseBlocked: false,
    offCourseConfirmed: false,
    services: [],
    photos: [],
    visibility: 'public',
  };
  const reanchored = reanchorMarkersForRoute(route, [returnMarker]);
  assert.equal(reanchored[0].passNumber, 2);
  assert.ok(reanchored[0].chainageM > 1100);

  // Importing a GPX waypoint tagged with Pass 2 (as exported by GPX Studio) keeps it on Pass 2
  const routeWithWpt = {
    ...route,
    waypoints: [
      {
        id: 'wpt_ret',
        name: 'Return Checkpoint',
        latitude: 8.1520,
        longitude: 125.1250,
        comment: 'KM 1.18 | Pass 2',
        type: 'checkpoint',
        confirmed: false as const,
      },
    ],
  };
  const imported = buildRouteMarkersFromGpxWaypoints(routeWithWpt);
  const importedCp = imported.find((m) => m.name === 'Return Checkpoint');
  assert.ok(importedCp);
  assert.equal(importedCp.passNumber, 2);
  assert.ok(importedCp.chainageM > 1100);

  // 2-lap loop in the same direction labels Lap 1 and Lap 2
  const loopLap = [
    { lat: 8.1500, lon: 125.1250 },
    { lat: 8.1530, lon: 125.1250 },
    { lat: 8.1530, lon: 125.1280 },
    { lat: 8.1500, lon: 125.1280 },
  ];
  const twoLaps = [...loopLap, ...loopLap, loopLap[0]];
  const lapRoute = processCanonicalGeometry(appendCourseLeg(createEmptyRouteGeometry(), twoLaps));
  const lapHit = projectCoordinateToRoute(lapRoute, 8.1515, 125.1250);
  assert.equal(lapHit.hasAmbiguousPasses, true);
  assert.equal(lapHit.candidates.length, 2);
  assert.match(lapHit.candidates[0].passLabel || '', /lap 1/i);
  assert.match(lapHit.candidates[1].passLabel || '', /lap 2/i);

  // Non-overlapping single curved path stays unambiguous (1 candidate)
  const singleCurve = processCanonicalGeometry(
    appendCourseLeg(createEmptyRouteGeometry(), [
      { lat: 8.1500, lon: 125.1250 },
      { lat: 8.1515, lon: 125.1255 },
      { lat: 8.1530, lon: 125.1270 },
      { lat: 8.1545, lon: 125.1290 },
    ]),
  );
  const singleHit = projectCoordinateToRoute(singleCurve, 8.1516, 125.1256);
  assert.equal(singleHit.hasAmbiguousPasses, false);
  assert.equal(singleHit.candidates.length, 1);
});
