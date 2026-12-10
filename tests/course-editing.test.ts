import test from 'node:test';
import assert from 'node:assert/strict';
import { appendCourseLeg, fetchPedestrianLeg, followMappedRoad, nearestMappedRoad, repeatFirstCourseLap, resolveRoadLeg, syncCourseEndpoints } from '../src/lib/routes/courseEditing';
import { encodePolyline } from '../src/lib/routes/publicationCodec';
import { createEmptyRouteGeometry, processCanonicalGeometry } from '../src/lib/routes/geometry';

test('drawing resumes from the existing endpoint and moves the finish', () => {
  const a = { lat: 8.15, lon: 125.13 };
  const b = { lat: 8.151, lon: 125.131 };
  const c = { lat: 8.152, lon: 125.132 };
  const start = appendCourseLeg(createEmptyRouteGeometry(), [a]);
  assert.equal(start.isCanvasCleared, true);
  const route = appendCourseLeg(start, [a,b]);
  const markers = syncCourseEndpoints(route, []);
  const extended = appendCourseLeg(route, [b,c]);
  const nextMarkers = syncCourseEndpoints(extended, markers);
  assert.equal(nextMarkers[0].latitude, a.lat);
  assert.equal(nextMarkers[1].latitude, c.lat);
  assert.equal(nextMarkers[1].id, markers[1].id);
  assert.equal(nextMarkers[1].chainageM, processCanonicalGeometry(extended).distanceM);
});

test('closed routes have distinct start and finish chainages at the shared coordinate', () => {
  const a = { lat: 8.15, lon: 125.13 };
  const b = { lat: 8.153, lon: 125.133 };
  const loop = appendCourseLeg(createEmptyRouteGeometry(), [a,b,a]);
  const repeated = appendCourseLeg(loop, [a,b,a]);
  const markers = syncCourseEndpoints(repeated, []);
  assert.equal(markers[0].latitude, markers[1].latitude);
  assert.equal(markers[0].chainageM, 0);
  assert.equal(markers[1].chainageM, processCanonicalGeometry(repeated).distanceM);
  assert.ok(markers[1].passNumber > 1);
  const threeLaps = repeatFirstCourseLap(repeated);
  assert.ok(Math.abs(processCanonicalGeometry(threeLaps).distanceM - 3 * processCanonicalGeometry(loop).distanceM) < 1);
});

test('pedestrian road routing returns provider geometry without replacing it with a straight line', async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      const request = JSON.parse(new URL(String(url)).searchParams.get('json')!);
      assert.equal(request.costing, 'pedestrian');
      assert.equal(request.shape_format, 'polyline6');
      return new Response(JSON.stringify({ trip: { legs: [{ shape: { type: 'LineString', coordinates: [[125.13, 8.15], [125.13, 8.151], [125.131, 8.151]] } }] } }));
    };
    const leg = await fetchPedestrianLeg({ lat: 8.15, lon: 125.13 }, { lat: 8.151, lon: 125.131 });
    assert.equal(leg.length, 3);
    assert.deepEqual(leg[1], { lat: 8.151, lon: 125.13 });
  } finally { globalThis.fetch = original; }
});

test('Valhalla default polyline6 road shape is decoded with correct coordinate order', async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({trip:{legs:[{shape:encodePolyline([[8.15,125.13],[8.151,125.13],[8.151,125.131]])}]}}));
    assert.deepEqual(await fetchPedestrianLeg({lat:8.15,lon:125.13},{lat:8.151,lon:125.131}), [{lat:8.15,lon:125.13},{lat:8.151,lon:125.13},{lat:8.151,lon:125.131}]);
  } finally { globalThis.fetch = original; }
});

test('visible road fallback snaps click and preserves road curvature in both directions', () => {
  const a = {lat:8.15, lon:125.13}, b = {lat:8.151, lon:125.13}, c = {lat:8.151, lon:125.131};
  const road = [[a,b,c]];
  assert.deepEqual(nearestMappedRoad({lat:8.1501,lon:125.13003}, road), {lat:8.1501,lon:125.13});
  assert.deepEqual(followMappedRoad(a,c,road), [a,b,c]);
  assert.deepEqual(followMappedRoad(c,a,road), [c,b,a]);
  assert.equal(followMappedRoad(a,{lat:8.158,lon:125.139},road), undefined);
});

test('visible road fallback connects shared road junctions but does not bridge disjoint roads', () => {
  const a = {lat:8.15,lon:125.13}, b = {lat:8.151,lon:125.13}, c = {lat:8.151,lon:125.131};
  assert.deepEqual(followMappedRoad(a,c,[[a,b],[b,c]]), [a,b,c]);
  assert.equal(followMappedRoad(a,c,[[a,b],[{lat:8.152,lon:125.131},c]]), undefined);
});

test('routing outage never reports divergence and a visible connected road works offline', async () => {
  const a = {lat:8.15,lon:125.13}, b = {lat:8.151,lon:125.13}, c = {lat:8.151,lon:125.131};
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => { throw new Error('network outage'); };
    assert.deepEqual(await resolveRoadLeg(a,c,[[a,b],[b,c]]), {kind:'mapped',points:[a,b,c]});
    assert.deepEqual(await resolveRoadLeg(a,c,[]), {kind:'unavailable'});
  } finally { globalThis.fetch = original; }
});

test('divergence requires a successful provider response placing the destination outside the road corridor', async () => {
  const a = {lat:8.15,lon:125.13}, b = {lat:8.151,lon:125.13}, far = {lat:8.153,lon:125.133};
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({trip:{legs:[{shape:encodePolyline([[a.lat,a.lon],[b.lat,b.lon]])}]}}));
    assert.deepEqual(await resolveRoadLeg(a,far,[]), {kind:'divergence'});
    assert.deepEqual(await resolveRoadLeg(a,far,[[far,{lat:8.154,lon:125.133}]]), {kind:'unavailable'});
  } finally { globalThis.fetch = original; }
});
