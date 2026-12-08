import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildCloudPublication,
  decimateSegmentPoints,
  decodeGeometry,
  encodeGeometry,
  estimateDocBytes,
  hydrateCloudPublication,
} from '../src/lib/routes/publicationCodec.ts';
import type { CanonicalRouteGeometry, PublishedRaceRoute, RouteMarker } from '../src/lib/routes/types.ts';

function loadDensifiedCebuGeometry(): CanonicalRouteGeometry {
  const gpx = readFileSync('public/fixtures/cebu-highlands-21k.gpx', 'utf8');
  const rawPts = [...gpx.matchAll(/lat="([\d.-]+)"\s+lon="([\d.-]+)"[\s\S]*?<ele>([\d.-]+)<\/ele>/g)].map(
    (m) => ({
      lat: Number(m[1]),
      lon: Number(m[2]),
      ele: Number(m[3]),
    }),
  );
  assert.ok(rawPts.length > 50, 'Expected fixture GPX to have > 50 points');

  const points: CanonicalRouteGeometry['segments'][number]['points'] = [];
  for (let i = 0; i < rawPts.length - 1; i += 1) {
    const a = rawPts[i];
    const b = rawPts[i + 1];
    for (let k = 0; k < 55; k += 1) {
      const t = k / 55;
      const idx = points.length;
      points.push({
        lat: a.lat + (b.lat - a.lat) * t,
        lon: a.lon + (b.lon - a.lon) * t,
        ele: a.ele + (b.ele - a.ele) * t,
        surfaceType: idx < 2500 ? 'dirt' : idx < 4500 ? undefined : 'paved',
      });
    }
  }
  const last = rawPts[rawPts.length - 1];
  points.push({ lat: last.lat, lon: last.lon, ele: last.ele, surfaceType: 'paved' });

  return {
    version: 1,
    sourceKind: 'gpx',
    segments: [
      {
        id: 'seg_cebu_dense',
        sourceKind: 'gpx',
        points,
      },
    ],
  };
}

test('encodeGeometry / decodeGeometry round-trips ~8k points under 300 KB preserving absent fields and runs', () => {
  const geometry = loadDensifiedCebuGeometry();
  assert.ok(geometry.segments[0].points.length > 8000);

  const encoded = encodeGeometry(geometry);
  assert.equal(encoded.codec, 'rp-polyline-v1');
  const encodedBytes = estimateDocBytes(encoded);
  assert.ok(encodedBytes < 300_000, `Expected encoded geometry < 300 KB, got ${encodedBytes}`);

  const decoded = decodeGeometry(encoded, { version: 1, sourceKind: 'gpx' });
  const origPts = geometry.segments[0].points;
  const decPts = decoded.segments[0].points;
  assert.equal(decPts.length, origPts.length);

  for (let i = 0; i < origPts.length; i += 1) {
    const o = origPts[i];
    const d = decPts[i];
    assert.ok(Math.abs(d.lat - o.lat) <= 1e-6, `lat mismatch at ${i}`);
    assert.ok(Math.abs(d.lon - o.lon) <= 1e-6, `lon mismatch at ${i}`);
    assert.ok(Math.abs((d.ele ?? 0) - (o.ele ?? 0)) <= 0.051, `ele mismatch at ${i}`);
    assert.equal('rawEle' in d, false, 'Absent optional rawEle key must remain absent');
    assert.equal(d.surfaceType, o.surfaceType, `surfaceType mismatch at ${i}`);
  }
});

test('buildCloudPublication compresses oversized photo payloads under 900 KB and hydrateCloudPublication restores/passes legacy', () => {
  const geometry = loadDensifiedCebuGeometry();
  const fakeDataUrl = `data:image/jpeg;base64,${'A'.repeat(300_000)}`;
  const makeMarker = (id: string): RouteMarker => ({
    id,
    kind: 'landmark',
    name: `Landmark ${id}`,
    description: 'Scenic lookout',
    latitude: geometry.segments[0].points[0].lat,
    longitude: geometry.segments[0].points[0].lon,
    chainageM: 0,
    segmentIndex: 0,
    pointIndex: 0,
    passNumber: 1,
    offsetMeters: 0,
    needsReview: false,
    offCourseBlocked: false,
    offCourseConfirmed: false,
    services: [],
    visibility: 'public',
    photos: [1, 2, 3].map((idx) => ({
      id: `${id}_p${idx}`,
      thumbnailUrl: fakeDataUrl,
      detailUrl: fakeDataUrl,
      width: 1280,
      height: 720,
      byteSize: 300_000,
      sha256: 'abc',
      caption: 'Trail',
      altText: 'Trail view',
      credit: 'Organizer',
      rightsConfirmed: true,
      capturedOrReviewedAt: '2026-12-01T00:00:00Z',
    })),
  });

  const pub: PublishedRaceRoute = {
    id: 'pub_test_oversized',
    raceId: 'race_test',
    raceName: 'Test Race',
    raceDate: '2026-12-20',
    distanceId: '21k',
    distanceLabel: '21K',
    advertisedKm: 21,
    measuredDistanceM: 21_100,
    elevationGainM: 820,
    elevationLossM: 810,
    presetId: 'preset_1',
    versionId: 'ver_1',
    versionNumber: 1,
    geometryHash: 'hash_1',
    canonicalGeometry: geometry,
    elevationProvenance: {
      source: 'gpx',
      status: 'complete',
      coverageRatio: 1,
      coveragePct: 100,
      validPoints: geometry.segments[0].points.length,
      totalPoints: geometry.segments[0].points.length,
      missingSpansCount: 0,
      verticalDatum: 'EGM96',
      algorithmVersion: 'rp-elev-v1',
      medianWindowM: 60,
      smoothingWindowM: 40,
      hysteresisThresholdM: 3,
      gradeWindowM: 100,
      calculatedAt: '2026-12-01T00:00:00Z',
    },
    markers: [makeMarker('m1'), makeMarker('m2')],
    chapters: [],
    status: 'published',
    publishedAt: '2026-12-01T00:00:00Z',
    publishedBy: 'admin_1',
    reviewedAt: '2026-12-01T00:00:00Z',
  };

  const { doc, report } = buildCloudPublication(pub);
  assert.ok(report.bytes <= 900_000, `Expected cloud doc <= 900,000 bytes, got ${report.bytes}`);
  assert.ok(report.droppedPhotoDetails > 0 || report.droppedPhotos > 0);
  assert.equal(doc.canonicalGeometry.segments.length, 0);
  assert.equal(doc.encodedGeometry.codec, 'rp-polyline-v1');

  const hydrated = hydrateCloudPublication(doc);
  assert.equal(hydrated.canonicalGeometry.segments.length, 1);
  assert.equal(hydrated.canonicalGeometry.segments[0].points.length, geometry.segments[0].points.length);
  assert.equal('encodedGeometry' in hydrated, false);

  const legacyObj = { ...pub };
  assert.equal(hydrateCloudPublication(legacyObj), legacyObj);
});

test('decimateSegmentPoints preserves first and last points while thinning dense points', () => {
  const pts = [
    { lat: 10.3, lon: 123.9, ele: 100 },
    { lat: 10.300001, lon: 123.900001, ele: 101 }, // ~0.15m apart
    { lat: 10.301, lon: 123.901, ele: 110 }, // ~156m apart
    { lat: 10.301001, lon: 123.901001, ele: 111 }, // ~0.15m from prev, last point
  ];
  const decimated = decimateSegmentPoints(pts, 10);
  assert.equal(decimated.length, 3);
  assert.deepEqual(decimated[0], pts[0]);
  assert.deepEqual(decimated[decimated.length - 1], pts[pts.length - 1]);
});
