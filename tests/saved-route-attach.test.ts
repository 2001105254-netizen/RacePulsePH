import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bindAndPublishRaceRouteCommand,
  createPresetDraftCommand,
  createPresetVersionCommand,
  attachSavedStudioRouteToRace,
  type RouteWorkspaceStore,
} from '../src/lib/routes/routeStore';
import {
  collectSavedStudioRoutes,
  formatSavedRouteOptionLabel,
  sortSavedRoutesForDistance,
} from '../src/lib/routes/savedRoutes';
import { createEmptyRouteGeometry } from '../src/lib/routes/geometry';
import type { CanonicalRouteGeometry, RouteMarker } from '../src/lib/routes/types';
import type { Race } from '../src/types';

function makePhSegmentGeometry(lengthDegLat: number): CanonicalRouteGeometry {
  return {
    version: 1,
    sourceKind: 'drawn',
    segments: [
      {
        id: 'seg_1',
        sourceKind: 'drawn',
        surfaceType: 'paved',
        points: [
          { lat: 14.5995, lon: 120.9842, ele: 20, surfaceType: 'paved' },
          { lat: 14.5995 + lengthDegLat / 2, lon: 120.989, ele: 45, surfaceType: 'paved' },
          { lat: 14.5995 + lengthDegLat, lon: 120.994, ele: 30, surfaceType: 'paved' },
        ],
      },
    ],
  };
}

function makeStartFinishMarkers(lengthDegLat: number, extraTimingCheckpointId?: string): RouteMarker[] {
  const now = '2026-12-10T08:00:00.000Z';
  return [
    {
      id: 'm_start',
      kind: 'start',
      name: 'Start Gate',
      description: '',
      latitude: 14.5995,
      longitude: 120.9842,
      chainageM: 0,
      segmentIndex: 0,
      pointIndex: 0,
      passNumber: 1,
      offsetMeters: 0,
      needsReview: false,
      offCourseBlocked: false,
      offCourseConfirmed: false,
      services: [],
      photos: [],
      visibility: 'public',
      reviewedBy: 'u_org',
      reviewedAt: now,
    },
    {
      id: 'm_cp1',
      kind: 'timing',
      name: 'Km Split Station',
      description: '',
      latitude: 14.5995 + lengthDegLat / 2,
      longitude: 120.989,
      chainageM: 0,
      segmentIndex: 0,
      pointIndex: 1,
      passNumber: 1,
      offsetMeters: 0,
      needsReview: false,
      offCourseBlocked: false,
      offCourseConfirmed: false,
      ...(extraTimingCheckpointId ? { timingCheckpointId: extraTimingCheckpointId } : {}),
      services: [],
      photos: [],
      visibility: 'public',
      reviewedBy: 'u_org',
      reviewedAt: now,
    },
    {
      id: 'm_finish',
      kind: 'finish',
      name: 'Finish Arch',
      description: '',
      latitude: 14.5995 + lengthDegLat,
      longitude: 120.994,
      chainageM: 0,
      segmentIndex: 0,
      pointIndex: 2,
      passNumber: 1,
      offsetMeters: 0,
      needsReview: false,
      offCourseBlocked: false,
      offCourseConfirmed: false,
      services: [],
      photos: [],
      visibility: 'public',
      reviewedBy: 'u_org',
      reviewedAt: now,
    },
  ];
}

function makeTestRace(overrides: Partial<Race> = {}): Race {
  return {
    id: 'race_target_1',
    name: 'Bukidnon Trail Classic',
    date: '2026-12-28',
    createdBy: 'u_org',
    createdAt: '2026-12-01T00:00:00.000Z',
    distances: [
      { id: 'dist_5k', km: 5, label: '5K', price: 650 },
      { id: 'dist_21k', km: 21, label: '21K', price: 1450 },
    ],
    checkpoints: [
      { id: 'checkin', label: 'Check-In', order: 0, type: 'checkin' },
      { id: 'start', label: 'Start', order: 1, type: 'start' },
      { id: 'finish', label: 'Finish', order: 2, type: 'finish' },
    ],
    ageCategories: [],
    entryCategories: ['solo'],
    inclusions: [],
    ...overrides,
  };
}

test('collectSavedStudioRoutes discovers valid presets, flags missing gates, excludes archived/empty, and deduplicates catalog entries', () => {
  const readyCreated = createPresetDraftCommand({
    actorUid: 'u_org',
    actorName: 'Organizer',
    title: 'City Loop 5K',
    region: 'Metro Manila',
    activity: 'road',
    geometry: makePhSegmentGeometry(0.045),
    markers: makeStartFinishMarkers(0.045),
  });

  const missingFinishCreated = createPresetDraftCommand({
    actorUid: 'u_org',
    actorName: 'Organizer',
    title: 'Draft Without Finish',
    region: 'Bukidnon',
    activity: 'trail',
    geometry: makePhSegmentGeometry(0.18),
    markers: makeStartFinishMarkers(0.18).filter((m) => m.kind !== 'finish'),
  });

  const emptyCreated = createPresetDraftCommand({
    actorUid: 'u_org',
    actorName: 'Organizer',
    title: 'Blank Canvas Preset',
    region: 'Philippines',
    activity: 'road',
    geometry: createEmptyRouteGeometry(),
    markers: [],
  });

  const archivedCreated = createPresetDraftCommand({
    actorUid: 'u_org',
    actorName: 'Organizer',
    title: 'Old Archived Route',
    region: 'Cebu',
    activity: 'road',
    geometry: makePhSegmentGeometry(0.09),
    markers: makeStartFinishMarkers(0.09),
  });

  const syntheticStore: RouteWorkspaceStore = {
    presets: {
      [readyCreated.preset.id]: readyCreated.preset,
      [missingFinishCreated.preset.id]: missingFinishCreated.preset,
      [emptyCreated.preset.id]: emptyCreated.preset,
      [archivedCreated.preset.id]: { ...archivedCreated.preset, archived: true },
    },
    drafts: {
      [`${readyCreated.preset.id}::${readyCreated.draft.id}`]: readyCreated.draft,
      [`${missingFinishCreated.preset.id}::${missingFinishCreated.draft.id}`]: missingFinishCreated.draft,
      [`${emptyCreated.preset.id}::${emptyCreated.draft.id}`]: emptyCreated.draft,
      [`${archivedCreated.preset.id}::${archivedCreated.draft.id}`]: archivedCreated.draft,
    },
    versions: {},
    bindings: {
      other_race_5k: {
        id: 'other_race_5k',
        raceId: 'other_race',
        distanceId: 'd5',
        distanceLabel: '5K',
        advertisedKm: 5,
        presetId: readyCreated.preset.id,
        versionId: 'v1',
        versionNumber: 1,
        currentPublicationId: 'pub_other_5k_v1',
        bindingRevision: 1,
        checkpointLinks: {},
        updatedAt: '2026-12-10T09:00:00.000Z',
        updatedBy: 'u_org',
      },
    },
    publications: {},
    catalog: {},
    audit: [],
    migratedLegacyKeys: {},
  };

  const options = collectSavedStudioRoutes(syntheticStore, [
    {
      id: 'other_race_5k',
      raceId: 'other_race',
      raceName: 'Duplicate Covered Catalog',
      raceDate: '2026-12-20',
      region: 'Metro Manila',
      distanceId: 'd5',
      distanceLabel: '5K',
      advertisedKm: 5,
      measuredDistanceM: 5100,
      elevationGainM: 25,
      elevationStatus: 'complete',
      landmarkCount: 0,
      checkpointCount: 3,
      currentPublicationId: 'pub_other_5k_v1',
      versionNumber: 1,
      status: 'published',
      publishedAt: '2026-12-10T09:00:00.000Z',
    },
    {
      id: 'remote_race_21k',
      raceId: 'remote_race',
      raceName: 'Pine Ridge 21K',
      raceDate: '2026-12-21',
      region: 'Cordillera · Benguet',
      distanceId: 'd21',
      distanceLabel: '21K',
      advertisedKm: 21,
      measuredDistanceM: 21100,
      elevationGainM: 680,
      elevationStatus: 'complete',
      landmarkCount: 1,
      checkpointCount: 4,
      currentPublicationId: 'pub_remote_21k_v2',
      versionNumber: 2,
      status: 'published',
      publishedAt: '2026-12-11T02:00:00.000Z',
    },
  ]);

  const titles = options.map((o) => o.title);
  assert.equal(titles.includes('City Loop 5K'), true);
  assert.equal(titles.includes('Draft Without Finish'), true);
  assert.equal(titles.includes('Pine Ridge 21K (21K)'), true);
  assert.equal(titles.includes('Blank Canvas Preset'), false);
  assert.equal(titles.includes('Old Archived Route'), false);
  assert.equal(titles.some((t) => t.includes('Duplicate Covered Catalog')), false);

  const readyOpt = options.find((o) => o.presetId === readyCreated.preset.id)!;
  assert.equal(readyOpt.readyToAttach, true);
  assert.equal(readyOpt.hasStartAndFinish, true);

  const incompleteOpt = options.find((o) => o.presetId === missingFinishCreated.preset.id)!;
  assert.equal(incompleteOpt.readyToAttach, false);
  assert.match(incompleteOpt.readinessIssue || '', /Finish/i);
  assert.match(formatSavedRouteOptionLabel(incompleteOpt), /Needs Start\/Finish in Route Studio/);

  const sortedFor21k = sortSavedRoutesForDistance(options, 21, 'remote_race');
  assert.equal(sortedFor21k[0].publicationId, 'pub_remote_21k_v2');
  assert.equal(sortedFor21k[sortedFor21k.length - 1].readyToAttach, false);
});

test('attachSavedStudioRouteToRace auto-versions a draft preset, strips foreign checkpoint links, supersedes prior bindings, and enforces race-day freeze', async () => {
  const created = createPresetDraftCommand({
    actorUid: 'u_org',
    actorName: 'Organizer',
    title: 'Cross-Race Reusable 5K',
    region: 'Bukidnon',
    activity: 'trail',
    raceId: 'legacy_other_race',
    distanceId: 'legacy_5k',
    geometry: makePhSegmentGeometry(0.045),
    markers: makeStartFinishMarkers(0.045, 'foreign_cp_id_from_other_race'),
  });

  const alternateCreated = createPresetDraftCommand({
    actorUid: 'u_org',
    actorName: 'Organizer',
    title: 'Updated Loop 5K',
    region: 'Bukidnon',
    activity: 'trail',
    geometry: makePhSegmentGeometry(0.047),
    markers: makeStartFinishMarkers(0.047),
  });
  const altVer = createPresetVersionCommand({
    actorUid: 'u_org',
    actorName: 'Organizer',
    presetId: alternateCreated.preset.id,
    draftId: alternateCreated.draft.id,
    expectedRevision: alternateCreated.draft.revision,
    reviewNotes: 'Reviewed route v1',
  });

  const targetRace = makeTestRace();
  const initialOptions = collectSavedStudioRoutes(
    {
      presets: {
        [created.preset.id]: created.preset,
        [alternateCreated.preset.id]: {
          ...alternateCreated.preset,
          latestVersionId: altVer.id,
          latestVersionNumber: altVer.versionNumber,
        },
      },
      drafts: {
        [`${created.preset.id}::${created.draft.id}`]: created.draft,
        [`${alternateCreated.preset.id}::${alternateCreated.draft.id}`]: alternateCreated.draft,
      },
      versions: { [altVer.id]: altVer },
      bindings: {},
      publications: {},
      catalog: {},
      audit: [],
      migratedLegacyKeys: {},
    },
    [],
  );

  const firstOption = initialOptions.find((o) => o.presetId === created.preset.id)!;
  const firstAttach = await attachSavedStudioRouteToRace({
    actorUid: 'u_org',
    actorName: 'Organizer',
    race: targetRace,
    distanceId: 'dist_5k',
    option: firstOption,
  });

  assert.equal(firstAttach.publication.status, 'published');
  assert.equal(firstAttach.publication.distanceId, 'dist_5k');
  assert.equal(firstAttach.binding.presetId, created.preset.id);
  assert.equal(firstAttach.cloudSync.state, 'skipped');
  assert.equal(
    firstAttach.publication.markers.some((m) => m.timingCheckpointId === 'foreign_cp_id_from_other_race'),
    false,
  );

  // Re-attach another saved route -> supersedes first publication cleanly
  const secondOption = initialOptions.find((o) => o.presetId === alternateCreated.preset.id)!;
  const secondAttach = await attachSavedStudioRouteToRace({
    actorUid: 'u_org',
    actorName: 'Organizer',
    race: targetRace,
    distanceId: 'dist_5k',
    option: secondOption,
  });
  assert.equal(secondAttach.publication.supersedesPublicationId, firstAttach.publication.id);

  // Race-day freeze enforcement
  const startedRace = makeTestRace({ gunStartTime: '2026-12-28T05:00:00.000Z' });
  await assert.rejects(
    attachSavedStudioRouteToRace({
      actorUid: 'u_org',
      actorName: 'Organizer',
      race: startedRace,
      distanceId: 'dist_21k',
      option: secondOption,
    }),
    /freeze/i,
  );

  const overrideAttach = await attachSavedStudioRouteToRace({
    actorUid: 'u_org',
    actorName: 'Organizer',
    race: startedRace,
    distanceId: 'dist_21k',
    option: secondOption,
    overrideFreeze: true,
    reason: 'Corrected 21K turnaround loop before gun.',
  });
  assert.equal(overrideAttach.publication.overrideReason, 'Corrected 21K turnaround loop before gun.');
  assert.equal(overrideAttach.publication.distanceId, 'dist_21k');
});

test('attachSavedStudioRouteToRace can clone and attach a published course from another race catalog entry', async () => {
  const sourceRace = makeTestRace({
    id: 'source_race_99',
    name: 'Source Cebu Race',
    distances: [{ id: 'src_10k', km: 10, label: '10K', price: 850 }],
  });
  const srcCreated = createPresetDraftCommand({
    actorUid: 'u_org',
    actorName: 'Organizer',
    title: 'Cebu Heritage 10K',
    region: 'Visayas',
    activity: 'road',
    raceId: sourceRace.id,
    distanceId: 'src_10k',
    geometry: makePhSegmentGeometry(0.09),
    markers: makeStartFinishMarkers(0.09),
  });
  const srcVer = createPresetVersionCommand({
    actorUid: 'u_org',
    actorName: 'Organizer',
    presetId: srcCreated.preset.id,
    draftId: srcCreated.draft.id,
    expectedRevision: srcCreated.draft.revision,
  });
  const srcPublished = bindAndPublishRaceRouteCommand({
    actorUid: 'u_org',
    actorName: 'Organizer',
    race: sourceRace,
    distanceId: 'src_10k',
    presetId: srcCreated.preset.id,
    versionId: srcVer.id,
  });

  const targetRace = makeTestRace({ id: 'dest_race_100', name: 'New Race Using Cebu Course' });
  const attached = await attachSavedStudioRouteToRace({
    actorUid: 'u_org',
    actorName: 'Organizer',
    race: targetRace,
    distanceId: 'dist_5k',
    option: {
      key: `publication:${srcPublished.publication.id}`,
      source: 'publication',
      publicationId: srcPublished.publication.id,
      title: 'Source Cebu Race (10K)',
      region: 'Visayas',
      distanceM: srcPublished.publication.measuredDistanceM,
      elevationGainM: srcPublished.publication.elevationGainM,
      markerCount: srcPublished.publication.markers.length,
      checkpointCount: srcPublished.publication.markers.length,
      hasStartAndFinish: true,
      readyToAttach: true,
      updatedAt: srcPublished.publication.publishedAt,
      originRaceId: sourceRace.id,
      originRaceName: sourceRace.name,
      originDistanceId: 'src_10k',
      originDistanceLabel: '10K',
      versionNumber: srcPublished.publication.versionNumber,
    },
  });

  assert.equal(attached.publication.raceId, 'dest_race_100');
  assert.equal(attached.publication.distanceId, 'dist_5k');
  assert.equal(attached.publication.status, 'published');
});
