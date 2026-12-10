import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCorralGunStartReads, isRunnerEligibleForCorralGunStart } from '../src/lib/corralGunStart';
import { computeResults } from '../src/lib/timing';
import type { Checkpoint, ChipRead, Race, RunnerProfile } from '../src/types';

const checkpoints: Checkpoint[] = [
  { id: 'cp-checkin', label: 'Check-In', order: 0, type: 'checkin' },
  { id: 'cp-start', label: 'Start', order: 1, type: 'start' },
  { id: 'cp-mid', label: 'Turnaround', order: 2, type: 'intermediate' },
  { id: 'cp-finish', label: 'Finish', order: 3, type: 'finish' },
];

const gun5kIso = '2026-11-29T22:00:00.000Z';
const gun10kIso = '2026-11-29T22:15:00.000Z';

function makeRace(overrides: Partial<Race> = {}): Race {
  return {
    id: 'race-corral-test',
    name: 'Corral Gun Start Test',
    date: '2026-11-30',
    checkpoints,
    ageCategories: [],
    distances: [
      { id: 'd-5k', label: '5K', km: 5, price: 750 },
      { id: 'd-10k', label: '10K', km: 10, price: 950 },
    ],
    entryCategories: ['solo'],
    inclusions: [],
    createdBy: 'op-1',
    createdAt: '2026-11-01T00:00:00.000Z',
    gunStartTime: gun5kIso,
    waveStartTimes: {
      '5K Solo': gun5kIso,
      '10K Solo': gun10kIso,
    },
    ...overrides,
  };
}

function makeRunner(bibNumber: string, distance: string, extra: Partial<RunnerProfile> = {}): RunnerProfile {
  return {
    uid: `uid-${bibNumber}`,
    raceId: 'race-corral-test',
    fullName: `Runner ${bibNumber}`,
    bibNumber,
    distance,
    entryCategory: 'solo',
    gender: 'male',
    age: 28,
    createdAt: '2026-11-10T00:00:00.000Z',
    ...extra,
  };
}

function makeRead(
  id: string,
  bibNumber: string,
  checkpointId: string,
  timestamp: string,
  source: ChipRead['source'] = 'manual',
): ChipRead {
  return {
    id,
    raceId: 'race-corral-test',
    bibNumber,
    checkpointId,
    timestamp,
    source,
    recordedBy: 'op-1',
    createdAt: timestamp,
  };
}

test('single corral runner start emits one manual ChipRead at distance gun time and updates computeResults', () => {
  const race = makeRace();
  const runners = [
    makeRunner('5-101', '5K'),
    makeRunner('5-102', '5K'),
    makeRunner('10-201', '10K'),
  ];
  const initialReads: ChipRead[] = [
    makeRead('ci-5-101', '5-101', 'cp-checkin', '2026-11-29T21:40:00.000Z'),
    makeRead('ci-5-102', '5-102', 'cp-checkin', '2026-11-29T21:41:00.000Z'),
    makeRead('ci-10-201', '10-201', 'cp-checkin', '2026-11-29T21:42:00.000Z'),
  ];
  const preResults = computeResults(checkpoints, initialReads, runners, [], race);
  assert.equal(preResults.find((r) => r.bibNumber === '5-101')?.startStatus, 'corral-fallback');

  const outcome = buildCorralGunStartReads({
    race,
    runners,
    startCheckpointId: 'cp-start',
    startCheckpointIds: ['cp-start'],
    checkInCheckpointId: 'cp-checkin',
    chipReads: initialReads,
    results: preResults,
    recordedBy: 'op-1',
    targetBibs: ['5-101'],
  });

  assert.equal(outcome.records.length, 1);
  const rec = outcome.records[0];
  assert.equal(rec.bibNumber, '5-101');
  assert.equal(rec.checkpointId, 'cp-start');
  assert.equal(rec.timestamp, gun5kIso);
  assert.equal(rec.source, 'manual');

  const finishRead = makeRead('fin-5-101', '5-101', 'cp-finish', '2026-11-29T22:25:00.000Z', 'rfid-bridge');
  const postResults = computeResults(checkpoints, [...initialReads, ...outcome.records, finishRead], runners, [], race);
  const r101 = postResults.find((r) => r.bibNumber === '5-101');
  const r102 = postResults.find((r) => r.bibNumber === '5-102');
  const r201 = postResults.find((r) => r.bibNumber === '10-201');
  assert.equal(r101?.startStatus, 'scanned');
  assert.equal(r101?.missingStartScan, undefined);
  assert.equal(r101?.chipTime, r101?.gunTime);
  assert.equal(r101?.chipTime, '00:25:0000000');
  assert.equal(r102?.startStatus, 'corral-fallback');
  assert.equal(r201?.startStatus, 'corral-fallback');
});

test('bulk distance corral start starts only eligible corral-fallback runners in that distance wave', () => {
  const race = makeRace({
    disqualifiedBibs: { '10-206': 'No bib swap' },
  });
  const runners = [
    makeRunner('5-101', '5K'),
    makeRunner('10-201', '10K'), // eligible corral-fallback
    makeRunner('10-202', '10K'), // eligible corral-fallback
    makeRunner('10-203', '10K'), // already scanned at start
    makeRunner('10-204', '10K'), // pending (not checked in)
    makeRunner('10-205', '10K'), // course-fallback (mid split, no start scan)
    makeRunner('10-206', '10K'), // disqualified in corral
    makeRunner('10-207', '10K', { startsAfterBib: '10-201' }), // linked transition runner in corral
  ];
  const initialReads: ChipRead[] = [
    makeRead('ci-5-101', '5-101', 'cp-checkin', '2026-11-29T21:30:00.000Z'),
    makeRead('ci-10-201', '10-201', 'cp-checkin', '2026-11-29T21:40:00.000Z'),
    makeRead('ci-10-202', '10-202', 'cp-checkin', '2026-11-29T21:41:00.000Z'),
    makeRead('ci-10-203', '10-203', 'cp-checkin', '2026-11-29T21:42:00.000Z'),
    makeRead('st-10-203', '10-203', 'cp-start', '2026-11-29T22:15:05.000Z', 'rfid-bridge'),
    makeRead('ci-10-205', '10-205', 'cp-checkin', '2026-11-29T21:43:00.000Z'),
    makeRead('mid-10-205', '10-205', 'cp-mid', '2026-11-29T22:45:00.000Z', 'gps-checkpoint'),
    makeRead('ci-10-206', '10-206', 'cp-checkin', '2026-11-29T21:44:00.000Z'),
    makeRead('ci-10-207', '10-207', 'cp-checkin', '2026-11-29T21:45:00.000Z'),
  ];
  const results = computeResults(checkpoints, initialReads, runners, [], race);

  const outcome = buildCorralGunStartReads({
    race,
    runners,
    startCheckpointId: 'cp-start',
    startCheckpointIds: ['cp-start'],
    checkInCheckpointId: 'cp-checkin',
    chipReads: initialReads,
    results,
    recordedBy: 'op-1',
    distanceWave: '10K Solo',
  });

  assert.deepEqual(
    outcome.records.map((r) => r.bibNumber),
    ['10-201', '10-202'],
  );
  assert.ok(outcome.records.every((r) => r.timestamp === gun10kIso));
  assert.equal(outcome.skippedAlreadyStarted, 1);
  assert.equal(outcome.skippedOnCourse, 1);
  assert.equal(outcome.skippedNotInCorral, 1);
  assert.equal(outcome.skippedLinkedOrDisqualified, 2);
  assert.equal(outcome.skippedNoGunTime, 0);

  assert.equal(isRunnerEligibleForCorralGunStart(runners[1], 'corral-fallback', false), true);
  assert.equal(isRunnerEligibleForCorralGunStart(runners[7], 'corral-fallback', false), false);
  assert.equal(isRunnerEligibleForCorralGunStart(runners[6], 'corral-fallback', true), false);
  assert.equal(isRunnerEligibleForCorralGunStart(runners[4], 'pending', false), false);
});

test('pre-gun staging scan with corral check-in remains corral-fallback and gets valid gun-time Start read', () => {
  const race = makeRace();
  const runners = [makeRunner('5-101', '5K')];
  const initialReads: ChipRead[] = [
    makeRead('ci-5-101', '5-101', 'cp-checkin', '2026-11-29T21:40:00.000Z'),
    makeRead('pre-5-101', '5-101', 'cp-start', '2026-11-29T21:59:30.000Z', 'rfid-bridge'),
  ];
  const preResults = computeResults(checkpoints, initialReads, runners, [], race);
  assert.equal(preResults[0]?.startStatus, 'corral-fallback');

  const outcome = buildCorralGunStartReads({
    race,
    runners,
    startCheckpointId: 'cp-start',
    startCheckpointIds: ['cp-start'],
    checkInCheckpointId: 'cp-checkin',
    chipReads: initialReads,
    results: preResults,
    recordedBy: 'op-1',
    distanceWave: '5K Solo',
  });

  assert.equal(outcome.records.length, 1);
  assert.equal(outcome.records[0].timestamp, gun5kIso);

  const postResults = computeResults(checkpoints, [...initialReads, ...outcome.records], runners, [], race);
  assert.equal(postResults[0]?.startStatus, 'scanned');
});

test('Free Slots inherit their matching division wave gun start time', () => {
  const race = makeRace();
  const freeSlotRunner = makeRunner('5-999', '5K', { isFreeSlot: true, fullName: 'Free Slot #5-999' });
  const initialReads: ChipRead[] = [
    makeRead('ci-5-999', '5-999', 'cp-checkin', '2026-11-29T21:45:00.000Z'),
  ];
  const results = computeResults(checkpoints, initialReads, [freeSlotRunner], [], race);

  const outcome = buildCorralGunStartReads({
    race,
    runners: [freeSlotRunner],
    startCheckpointId: 'cp-start',
    startCheckpointIds: ['cp-start'],
    checkInCheckpointId: 'cp-checkin',
    chipReads: initialReads,
    results,
    recordedBy: 'op-1',
    distanceWave: '5K Solo',
  });

  assert.equal(outcome.records.length, 1);
  assert.equal(outcome.records[0].bibNumber, '5-999');
  assert.equal(outcome.records[0].timestamp, gun5kIso);
});

test('fail-closed guards block missing wave gun time, completed race, missing checkpoint, and missing operator uid', () => {
  const runners = [makeRunner('10-201', '10K')];
  const reads: ChipRead[] = [makeRead('ci-10-201', '10-201', 'cp-checkin', '2026-11-29T21:40:00.000Z')];

  const noGunRace = makeRace({
    gunStartTime: undefined,
    waveStartTimes: { '5K Solo': gun5kIso },
  });
  const noGunResults = computeResults(checkpoints, reads, runners, [], noGunRace);
  const noGunOutcome = buildCorralGunStartReads({
    race: noGunRace,
    runners,
    startCheckpointId: 'cp-start',
    startCheckpointIds: ['cp-start'],
    checkInCheckpointId: 'cp-checkin',
    chipReads: reads,
    results: noGunResults,
    recordedBy: 'op-1',
    distanceWave: '10K Solo',
  });
  assert.equal(noGunOutcome.records.length, 0);
  assert.equal(noGunOutcome.skippedNoGunTime, 1);

  const completedRace = makeRace({ completedAt: '2026-11-30T08:00:00.000Z' });
  assert.equal(
    buildCorralGunStartReads({
      race: completedRace,
      runners,
      startCheckpointId: 'cp-start',
      startCheckpointIds: ['cp-start'],
      checkInCheckpointId: 'cp-checkin',
      chipReads: reads,
      results: noGunResults,
      recordedBy: 'op-1',
    }).records.length,
    0,
  );

  assert.equal(
    buildCorralGunStartReads({
      race: makeRace(),
      runners,
      startCheckpointId: '',
      startCheckpointIds: [],
      checkInCheckpointId: 'cp-checkin',
      chipReads: reads,
      results: noGunResults,
      recordedBy: 'op-1',
    }).records.length,
    0,
  );

  assert.equal(
    buildCorralGunStartReads({
      race: makeRace(),
      runners,
      startCheckpointId: 'cp-start',
      startCheckpointIds: ['cp-start'],
      checkInCheckpointId: 'cp-checkin',
      chipReads: reads,
      results: noGunResults,
      recordedBy: '   ',
    }).records.length,
    0,
  );
});

test('deterministic idempotency, gun-time correction separation, operator separation, and Firestore schema keys', () => {
  const race = makeRace();
  const runners = [
    makeRunner('5-101', '5K', { chipId: 'E28011B00001' }),
    makeRunner('5-101', '5K', { uid: 'dup-uid' }),
  ];
  const reads: ChipRead[] = [makeRead('ci-5-101', '5-101', 'cp-checkin', '2026-11-29T21:40:00.000Z')];
  const results = computeResults(checkpoints, reads, runners, [], race);

  const runA = buildCorralGunStartReads({
    race,
    runners,
    startCheckpointId: 'cp-start',
    startCheckpointIds: ['cp-start'],
    checkInCheckpointId: 'cp-checkin',
    chipReads: reads,
    results,
    recordedBy: 'op-1',
    distanceWave: '5K Solo',
  });
  const runB = buildCorralGunStartReads({
    race,
    runners,
    startCheckpointId: 'cp-start',
    startCheckpointIds: ['cp-start'],
    checkInCheckpointId: 'cp-checkin',
    chipReads: reads,
    results,
    recordedBy: 'op-1',
    distanceWave: '5K Solo',
  });

  assert.equal(runA.records.length, 1);
  assert.deepEqual(runA.records[0], runB.records[0]);
  assert.ok(runA.records[0].id.length <= 64);
  assert.equal(runA.records[0].createdAt, runA.records[0].timestamp);
  assert.equal(runA.records[0].clockSource, 'corral-gun-start');
  assert.equal('chipId' in runA.records[0], false);
  assert.deepEqual(
    Object.keys(runA.records[0]).sort(),
    ['bibNumber', 'checkpointId', 'clockSource', 'createdAt', 'id', 'raceId', 'recordedBy', 'source', 'timestamp'],
  );

  // Gun time correction produces a distinct doc ID
  const correctedRace = makeRace({
    waveStartTimes: { '5K Solo': '2026-11-29T22:01:00.000Z', '10K Solo': gun10kIso },
  });
  const runCorrected = buildCorralGunStartReads({
    race: correctedRace,
    runners,
    startCheckpointId: 'cp-start',
    startCheckpointIds: ['cp-start'],
    checkInCheckpointId: 'cp-checkin',
    chipReads: reads,
    results,
    recordedBy: 'op-1',
    distanceWave: '5K Solo',
  });
  assert.notEqual(runCorrected.records[0].id, runA.records[0].id);

  // Different operator produces a distinct doc ID to prevent cross-operator Firestore collisions
  const runOtherOp = buildCorralGunStartReads({
    race,
    runners,
    startCheckpointId: 'cp-start',
    startCheckpointIds: ['cp-start'],
    checkInCheckpointId: 'cp-checkin',
    chipReads: reads,
    results,
    recordedBy: 'op-2',
    distanceWave: '5K Solo',
  });
  assert.notEqual(runOtherOp.records[0].id, runA.records[0].id);
});

test('later RFID start crossing upgrades corral-gun-start record to real chip time in computeResults', () => {
  const race = makeRace();
  const runners = [makeRunner('5-101', '5K')];
  const checkIn = makeRead('ci-5-101', '5-101', 'cp-checkin', '2026-11-29T21:40:00.000Z');
  const preResults = computeResults(checkpoints, [checkIn], runners, [], race);

  const outcome = buildCorralGunStartReads({
    race,
    runners,
    startCheckpointId: 'cp-start',
    startCheckpointIds: ['cp-start'],
    checkInCheckpointId: 'cp-checkin',
    chipReads: [checkIn],
    results: preResults,
    recordedBy: 'op-1',
    targetBibs: ['5-101'],
  });
  assert.equal(outcome.records.length, 1);

  const lateRfidStart = makeRead('rfid-start-5-101', '5-101', 'cp-start', '2026-11-29T22:00:08.000Z', 'rfid-bridge');
  const finish = makeRead('rfid-fin-5-101', '5-101', 'cp-finish', '2026-11-29T22:25:08.000Z', 'rfid-bridge');
  const upgraded = computeResults(checkpoints, [checkIn, ...outcome.records, lateRfidStart, finish], runners, [], race);

  assert.equal(upgraded[0]?.startStatus, 'scanned');
  assert.equal(upgraded[0]?.chipTime, '00:25:0000000');
  assert.equal(upgraded[0]?.gunTime, '00:25:0800000');
});

test('allowPending starts pending runners when explicitly enabled while skipping them by default', () => {
  const race = makeRace();
  const runners = [
    makeRunner('5-101', '5K'),
    makeRunner('5-102', '5K', { startsAfterBib: '5-101' }),
  ];
  const preResults = computeResults(checkpoints, [], runners, [], race);
  assert.equal(preResults[0]?.startStatus, 'pending');

  const defaultOutcome = buildCorralGunStartReads({
    race,
    runners,
    startCheckpointId: 'cp-start',
    startCheckpointIds: ['cp-start'],
    checkInCheckpointId: 'cp-checkin',
    chipReads: [],
    results: preResults,
    recordedBy: 'op-1',
    distanceWave: '5K Solo',
  });
  assert.equal(defaultOutcome.records.length, 0);
  assert.equal(defaultOutcome.skippedNotInCorral, 2);

  const pendingOutcome = buildCorralGunStartReads({
    race,
    runners,
    startCheckpointId: 'cp-start',
    startCheckpointIds: ['cp-start'],
    checkInCheckpointId: 'cp-checkin',
    chipReads: [],
    results: preResults,
    recordedBy: 'op-1',
    distanceWave: '5K Solo',
    targetBibs: ['5-101', '5-102'],
    allowPending: true,
  });
  assert.deepEqual(pendingOutcome.records.map((r) => r.bibNumber), ['5-101']);
  assert.equal(pendingOutcome.skippedLinkedOrDisqualified, 1);
  assert.equal(isRunnerEligibleForCorralGunStart(runners[0], 'pending', false, false), false);
  assert.equal(isRunnerEligibleForCorralGunStart(runners[0], 'pending', false, true), true);
  assert.equal(isRunnerEligibleForCorralGunStart(runners[1], 'pending', false, true), false);
});
