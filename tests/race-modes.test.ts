import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Race } from '../src/types';
import { isRaceRegistrationOpen } from '../src/lib/raceRegistration';
import {
  buildSeededTestRunnerProfile,
  canDeleteTestRace,
  canViewTestRace,
  chunkTestRaceDeleteTargets,
  filterPublicRaces,
  filterVisibleRaces,
  formatTestRunnerBib,
  isMysteryRace,
  isTestRace,
  resolveAssignedTestRunnerUid,
  testRaceCounterId,
} from '../src/lib/raceModes';

function makeRace(overrides: Partial<Race> = {}): Race {
  return {
    id: 'race_1',
    name: 'Manila Bay 10K',
    date: '2026-12-20',
    checkpoints: [
      { id: 'start', label: 'Start', order: 0, type: 'start' },
      { id: 'finish', label: 'Finish', order: 1, type: 'finish' },
    ],
    ageCategories: [],
    distances: [{ id: 'd1', km: 10, price: 850, label: '10K' }],
    inclusions: ['Singlet', 'Medal'],
    createdBy: 'org_owner',
    createdAt: '2026-12-01T00:00:00.000Z',
    registrationOpen: true,
    ...overrides,
  };
}

test('isMysteryRace and isTestRace default to false for legacy race docs', () => {
  const legacy = makeRace();
  assert.equal(isMysteryRace(legacy), false);
  assert.equal(isTestRace(legacy), false);
  assert.equal(isMysteryRace(undefined), false);
  assert.equal(isTestRace(null), false);

  assert.equal(isMysteryRace(makeRace({ isMysteryRace: true })), true);
  assert.equal(isTestRace(makeRace({ isTestRace: true })), true);
});

test('canViewTestRace allows everyone for live races and restricts test runs to owner, assigned organizers, admins, superadmins, and assigned testRunnerUid', () => {
  const live = makeRace();
  const testRace = makeRace({
    id: 'race_test',
    isTestRace: true,
    createdBy: 'org_owner',
    organizerIds: ['org_collab'],
    testRunnerUid: 'assigned_runner_1',
  });

  assert.equal(canViewTestRace(live, null), true);
  assert.equal(canViewTestRace(live, { uid: 'runner_1', role: 'runner' }), true);

  assert.equal(canViewTestRace(testRace, null), false);
  assert.equal(canViewTestRace(testRace, { uid: 'runner_1', role: 'runner' }), false);
  assert.equal(canViewTestRace(testRace, { uid: 'other_org', role: 'organizer' }), false);

  assert.equal(canViewTestRace(testRace, { uid: 'other_admin', role: 'admin', isSuperAdmin: false }), true);
  assert.equal(canViewTestRace(testRace, { uid: 'assigned_runner_1', role: 'runner' }), true);
  assert.equal(canViewTestRace(testRace, { uid: 'org_owner', role: 'organizer' }), true);
  assert.equal(canViewTestRace(testRace, { uid: 'org_collab', role: 'organizer' }), true);
  assert.equal(canViewTestRace(testRace, { uid: 'super_1', role: 'superadmin', isSuperAdmin: true }), true);
  assert.equal(canViewTestRace(testRace, { uid: 'super_2', role: 'runner', isSuperAdmin: true }), true);
});

test('resolveAssignedTestRunnerUid returns testRunnerUid, falls back to createdBy for test runs, and returns null for non-test races', () => {
  assert.equal(resolveAssignedTestRunnerUid(makeRace({ isTestRace: false, testRunnerUid: 'runner_1' })), null);
  assert.equal(resolveAssignedTestRunnerUid(makeRace({ isTestRace: true, createdBy: 'org_owner' })), 'org_owner');
  assert.equal(
    resolveAssignedTestRunnerUid(makeRace({ isTestRace: true, createdBy: 'org_owner', testRunnerUid: 'super_1' })),
    'super_1',
  );
  assert.equal(resolveAssignedTestRunnerUid(null), null);
});

test('filterVisibleRaces and filterPublicRaces isolate test races properly', () => {
  const live = makeRace({ id: 'live_1' });
  const mystery = makeRace({ id: 'mystery_1', isMysteryRace: true });
  const testRace = makeRace({ id: 'test_1', isTestRace: true, createdBy: 'org_owner', testRunnerUid: 'runner_assigned' });

  assert.deepEqual(
    filterPublicRaces([live, mystery, testRace]).map((r) => r.id),
    ['live_1', 'mystery_1'],
  );

  assert.deepEqual(
    filterVisibleRaces([live, mystery, testRace], { uid: 'runner_1', role: 'runner' }).map((r) => r.id),
    ['live_1', 'mystery_1'],
  );

  assert.deepEqual(
    filterVisibleRaces([live, mystery, testRace], { uid: 'runner_assigned', role: 'runner' }).map((r) => r.id),
    ['live_1', 'mystery_1', 'test_1'],
  );

  assert.deepEqual(
    filterVisibleRaces([live, mystery, testRace], { uid: 'admin_1', role: 'admin' }).map((r) => r.id),
    ['live_1', 'mystery_1', 'test_1'],
  );

  assert.deepEqual(
    filterVisibleRaces([live, mystery, testRace], { uid: 'org_owner', role: 'organizer' }).map((r) => r.id),
    ['live_1', 'mystery_1', 'test_1'],
  );
});

test('isRaceRegistrationOpen returns false whenever isMysteryRace is true', () => {
  const openNormal = makeRace({ registrationOpen: true, date: '2026-12-20' });
  const openMystery = makeRace({ registrationOpen: true, date: '2026-12-20', isMysteryRace: true });

  assert.equal(isRaceRegistrationOpen(openNormal, '2026-12-08'), true);
  assert.equal(isRaceRegistrationOpen(openMystery, '2026-12-08'), false);
});

test('buildSeededTestRunnerProfile produces valid RunnerProfile with isTestRunner, fallback distance, and zero payment metadata', () => {
  const withDistances = makeRace({
    id: 'race_test_1',
    distances: [
      { id: 'd1', km: 21, price: 1500, label: '21K' },
      { id: 'd2', km: 5, price: 600, label: '5K' },
    ],
    entryCategories: ['duo', 'solo'],
  });
  const counterId = testRaceCounterId(withDistances.id, '5K', 'solo');
  assert.ok(counterId.startsWith('race_test_1_'));
  assert.equal(formatTestRunnerBib(5, 'solo', 1), '5-001');
  assert.equal(formatTestRunnerBib(null, 'duo', 2), 'CUSTOM-D-002');

  const seeded = buildSeededTestRunnerProfile({
    race: withDistances,
    actorUid: 'uid_creator_1',
    actorDisplayName: 'Patrick Organizer',
    bibNumber: '5-001',
    createdAt: '2026-12-08T10:00:00.000Z',
  });

  assert.equal(seeded.uid, 'uid_creator_1');
  assert.equal(seeded.raceId, 'race_test_1');
  assert.equal(seeded.bibNumber, '5-001');
  assert.equal(seeded.distance, '5K');
  assert.equal(seeded.entryCategory, 'solo');
  assert.equal(seeded.isTestRunner, true);
  assert.ok(seeded.fullName.length >= 2 && seeded.fullName.length <= 100);
  assert.equal(seeded.paymentStatus, undefined);
  assert.equal(seeded.paymentMethod, undefined);

  const emptyDistances = makeRace({
    id: 'race_test_empty',
    distances: [],
    entryCategories: [],
  });
  const seededFallback = buildSeededTestRunnerProfile({
    race: emptyDistances,
    actorUid: 'uid_creator_2',
    actorDisplayName: '',
    bibNumber: 'CUSTOM-001',
    createdAt: '2026-12-08T10:00:00.000Z',
  });
  assert.equal(seededFallback.distance, 'Open');
  assert.equal(seededFallback.entryCategory, 'solo');
  assert.ok(seededFallback.fullName.length >= 2);
});

test('canDeleteTestRace allows superadmin, in-scope admin with race.edit, and creator organizer with race.edit only for Test Runs', () => {
  const liveRace = makeRace({ id: 'live_race_1', createdBy: 'org_owner', isTestRace: false });
  const testRace = makeRace({
    id: 'test_race_1',
    createdBy: 'org_owner',
    organizerIds: ['org_collab'],
    isTestRace: true,
    testRunnerUid: 'assigned_runner',
  });

  // Never allows non-test (live) races or null
  assert.equal(canDeleteTestRace(null, { uid: 'super_1', role: 'superadmin', isSuperAdmin: true, canEditRace: true, inScope: true }), false);
  assert.equal(canDeleteTestRace(liveRace, { uid: 'super_1', role: 'superadmin', isSuperAdmin: true, canEditRace: true, inScope: true }), false);
  assert.equal(canDeleteTestRace(liveRace, { uid: 'org_owner', role: 'organizer', canEditRace: true, inScope: true }), false);

  // Super Admin can always delete any Test Run
  assert.equal(canDeleteTestRace(testRace, { uid: 'super_1', role: 'superadmin', isSuperAdmin: true, canEditRace: true, inScope: true }), true);
  assert.equal(canDeleteTestRace(testRace, { uid: 'super_1', isSuperAdmin: true, canEditRace: false, inScope: false }), true);

  // Admin can delete any in-scope Test Run when race.edit is granted
  assert.equal(canDeleteTestRace(testRace, { uid: 'admin_1', role: 'admin', canEditRace: true, inScope: true }), true);
  assert.equal(canDeleteTestRace(testRace, { uid: 'admin_1', role: 'admin', canEditRace: false, inScope: true }), false);
  assert.equal(canDeleteTestRace(testRace, { uid: 'admin_1', role: 'admin', canEditRace: true, inScope: false }), false);

  // Primary organizer creator can delete their own Test Run when race.edit + inScope
  assert.equal(canDeleteTestRace(testRace, { uid: 'org_owner', role: 'organizer', canEditRace: true, inScope: true }), true);
  assert.equal(canDeleteTestRace(testRace, { uid: 'org_owner', role: 'organizer', canEditRace: false, inScope: true }), false);
  assert.equal(canDeleteTestRace(testRace, { uid: 'org_owner', role: 'organizer', canEditRace: true, inScope: false }), false);

  // Collaborator organizer, unrelated organizer, and assigned test runner cannot delete
  assert.equal(canDeleteTestRace(testRace, { uid: 'org_collab', role: 'organizer', canEditRace: true, inScope: true }), false);
  assert.equal(canDeleteTestRace(testRace, { uid: 'other_org', role: 'organizer', canEditRace: true, inScope: false }), false);
  assert.equal(canDeleteTestRace(testRace, { uid: 'assigned_runner', role: 'runner', canEditRace: false, inScope: false }), false);
});

test('chunkTestRaceDeleteTargets splits document batches safely under Firestore writeBatch limits', () => {
  assert.deepEqual(chunkTestRaceDeleteTargets([]), []);
  assert.deepEqual(chunkTestRaceDeleteTargets(['a', 'b', 'c'], 2), [['a', 'b'], ['c']]);
  const many = Array.from({ length: 850 }, (_, idx) => `doc_${idx}`);
  const batches = chunkTestRaceDeleteTargets(many, 400);
  assert.deepEqual(batches.map((b) => b.length), [400, 400, 50]);
});
