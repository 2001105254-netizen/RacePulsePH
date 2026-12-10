import test from 'node:test';
import assert from 'node:assert/strict';
import { computeResults } from '../src/lib/timing';
import { getRunnerCourseStatus, computeRemainingRunnersByCategory } from '../src/lib/courseTracking';
import { buildBroadcastCourseFeed } from '../src/lib/liveRankings';
import { buildCorralGunStartReads } from '../src/lib/corralGunStart';
import type { Checkpoint, ChipRead, Race, RunnerProfile } from '../src/types';

const CHECKPOINTS: Checkpoint[] = [
  { id: 'checkin', label: 'Check-In', order: 0, type: 'checkin' },
  { id: 'start', label: 'Start', order: 1, type: 'start' },
  { id: 'cp1', label: 'Summit CP', order: 2, type: 'intermediate' },
  { id: 'finish', label: 'Finish', order: 3, type: 'finish' },
];

const GUN_10K = '2026-12-06T06:00:00.000Z';
const GUN_21K = '2026-12-06T05:30:00.000Z';

function makeRunner(bibNumber: string, distance: string, overrides: Partial<RunnerProfile> = {}): RunnerProfile {
  return {
    uid: `u_${bibNumber}`,
    raceId: 'race_asturias',
    fullName: `Runner ${bibNumber}`,
    bibNumber,
    distance,
    entryCategory: 'solo',
    gender: 'male',
    age: 30,
    createdAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeRead(
  id: string,
  bibNumber: string,
  checkpointId: string,
  timestamp: string,
  source: ChipRead['source'] = checkpointId === 'cp1' ? 'gps-checkpoint' : 'rfid-bridge',
): ChipRead {
  return {
    id,
    raceId: 'race_asturias',
    bibNumber,
    checkpointId,
    timestamp,
    source,
    recordedBy: 'op1',
    createdAt: timestamp,
  };
}

test('Flagged (No Start Scan) runner with Finish Time transitions to finished instead of staying On Course', () => {
  const runners = [
    makeRunner('10-001', '10K'), // scanned start + finish -> finished (clean)
    makeRunner('10-002', '10K'), // missed start mat, crossed finish -> Flagged (No Start Scan), MUST be finished!
    makeRunner('10-003', '10K'), // missed start mat, hit summit CP only -> still on-course
    makeRunner('10-004', '10K'), // scanned start only -> on-course
    makeRunner('10-005', '10K'), // checked in only -> in-corral (wave live -> active on course)
    makeRunner('10-006', '10K'), // no scans at all -> pending (DNS)
    makeRunner('10-007', '10K'), // finished then disqualified -> disqualified
  ];

  const reads = [
    makeRead('r1', '10-001', 'start', '2026-12-06T06:00:04.000Z'),
    makeRead('r2', '10-001', 'finish', '2026-12-06T06:48:00.000Z'),
    // 10-002 missed start mat completely, crossed summit CP and finish line
    makeRead('r3', '10-002', 'cp1', '2026-12-06T06:25:00.000Z'),
    makeRead('r4', '10-002', 'finish', '2026-12-06T06:52:00.000Z'),
    // 10-003 missed start mat, currently at summit CP (no finish yet)
    makeRead('r5', '10-003', 'cp1', '2026-12-06T06:28:00.000Z'),
    // 10-004 scanned start only
    makeRead('r6', '10-004', 'start', '2026-12-06T06:00:06.000Z'),
    // 10-005 checked in at corral only
    makeRead('r7', '10-005', 'checkin', '2026-12-06T05:45:00.000Z'),
    // 10-007 scanned start + finish, then DQ
    makeRead('r8', '10-007', 'start', '2026-12-06T06:00:02.000Z'),
    makeRead('r9', '10-007', 'finish', '2026-12-06T06:40:00.000Z'),
  ];

  const race: Pick<Race, 'id' | 'checkpoints' | 'distances' | 'waveStartTimes' | 'disqualifiedBibs'> = {
    id: 'race_asturias',
    checkpoints: CHECKPOINTS,
    distances: [
      { id: 'd10', km: 10, label: '10K', price: 1000 },
      { id: 'd21', km: 21, label: '21K', price: 1500 },
    ],
    waveStartTimes: { '10K Solo': GUN_10K },
    disqualifiedBibs: { '10-007': 'Course cut' },
  };

  const results = computeResults(CHECKPOINTS, reads, runners, [], race);
  const byBib = new Map(results.map((r) => [r.bibNumber, r]));

  const r001 = byBib.get('10-001')!;
  const r002 = byBib.get('10-002')!;
  const r003 = byBib.get('10-003')!;
  const r004 = byBib.get('10-004')!;
  const r005 = byBib.get('10-005')!;
  const r006 = byBib.get('10-006')!;
  const r007 = byBib.get('10-007')!;

  // Backwards compatibility: startStatus stays 'course-fallback' for r002, while courseStatus transitions to 'finished'
  assert.equal(r002.missingStartScan, true);
  assert.ok(r002.finishTime);
  assert.equal(r002.startStatus, 'course-fallback');
  assert.equal(r002.courseStatus, 'finished');
  assert.equal(getRunnerCourseStatus(r002, 'finish'), 'finished');

  assert.equal(r001.courseStatus, 'finished');
  assert.equal(r003.courseStatus, 'on-course');
  assert.equal(r004.courseStatus, 'on-course');
  assert.equal(r005.courseStatus, 'in-corral');
  assert.equal(r006.courseStatus, 'pending');
  assert.equal(r007.courseStatus, 'disqualified');

  // Remaining runners per category counts ONLY non-finished, non-DQ active runners (10-003, 10-004, 10-005)
  const summary = computeRemainingRunnersByCategory({
    results,
    race,
    nowMs: Date.parse('2026-12-06T07:00:00.000Z'),
  });
  assert.equal(summary.categories.length, 2);
  const cat10 = summary.categories[0];
  assert.equal(cat10.label, '10K');
  assert.equal(cat10.registered, 7);
  assert.equal(cat10.finished, 2); // 10-001 and flagged 10-002
  assert.equal(cat10.flaggedFinished, 1); // 10-002
  assert.equal(cat10.disqualified, 1); // 10-007
  assert.equal(cat10.remainingOnCourse, 3); // 10-003, 10-004, 10-005 (in corral while wave live)
  assert.equal(cat10.pending, 1); // 10-006

  // 21K has 0 runners yet but stays visible in category order
  const cat21 = summary.categories[1];
  assert.equal(cat21.label, '21K');
  assert.equal(cat21.registered, 0);
  assert.equal(cat21.remainingOnCourse, 0);
});

test('Runner who crosses Finish without Start Scan before wave gun is recorded still leaves On Course and is flagged', () => {
  const runners = [makeRunner('21-001', '21K')];
  const reads = [makeRead('f1', '21-001', 'finish', '2026-12-06T08:15:00.000Z')];
  const race: Pick<Race, 'id' | 'checkpoints' | 'distances' | 'waveStartTimes'> = {
    id: 'race_asturias',
    checkpoints: CHECKPOINTS,
    distances: [{ id: 'd21', km: 21, label: '21K', price: 1500 }],
    waveStartTimes: {},
  };

  const results = computeResults(CHECKPOINTS, reads, runners, [], race);
  const r = results[0];
  assert.equal(r.missingStartScan, true);
  assert.equal(r.courseStatus, 'finished');
  assert.equal(getRunnerCourseStatus(r, 'finish'), 'finished');

  // Broadcast course feed MUST NOT treat a runner with a finish split as still On Course
  const feed = buildBroadcastCourseFeed(results, race, 'all', Date.parse('2026-12-06T08:20:00.000Z'));
  assert.equal(feed.telemetry.onCourse, 0);
  assert.equal(feed.activeOnCourse.length, 0);
  assert.equal(feed.telemetry.finished, 1);

  // Corral gun start helper must not misclassify finished runners into skippedOnCourse
  const corral = buildCorralGunStartReads({
    race: { ...race, waveStartTimes: { '21K Solo': GUN_21K } },
    runners,
    startCheckpointId: 'start',
    chipReads: reads,
    results,
    recordedBy: 'op1',
  });
  assert.equal(corral.records.length, 0);
  assert.equal(corral.skippedOnCourse, 0);
});

test('Gun-only wave without Check-In or Start scans counts all unfinished registered runners as remaining on course', () => {
  const runners = [
    makeRunner('21-101', '21K'),
    makeRunner('21-102', '21K'),
    makeRunner('21-103', '21K'),
  ];
  const reads = [
    makeRead('rf1', '21-101', 'finish', '2026-12-06T07:30:00.000Z'),
  ];
  const race: Pick<Race, 'id' | 'checkpoints' | 'distances' | 'waveStartTimes'> = {
    id: 'race_asturias',
    checkpoints: CHECKPOINTS,
    distances: [{ id: 'd21', km: 21, label: '21K', price: 1500 }],
    waveStartTimes: { '21K Solo': GUN_21K },
  };
  const results = computeResults(CHECKPOINTS, reads, runners, [], race);
  const summary = computeRemainingRunnersByCategory({
    results,
    race,
    nowMs: Date.parse('2026-12-06T07:45:00.000Z'),
  });
  assert.equal(summary.totalRemainingOnCourse, 2);
  assert.equal(summary.categories[0].finished, 1);
  assert.equal(summary.categories[0].remainingOnCourse, 2);
});
