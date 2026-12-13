import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildVirtualRaceResults,
  computeVirtualOfficialTime,
  formatVirtualElapsedTime,
  formatVirtualTimestampWatermark,
  isVirtualRace,
  virtualProofDocId,
} from '../src/lib/virtualRace';
import type { Race, RunnerProfile, VirtualProofSubmission } from '../src/types';

test('isVirtualRace distinguishes virtual and onsite races safely', () => {
  assert.equal(isVirtualRace({ raceMode: 'virtual' }), true);
  assert.equal(isVirtualRace({ raceMode: 'onsite' }), false);
  assert.equal(isVirtualRace({}), false);
  assert.equal(isVirtualRace(null), false);
});

test('virtualProofDocId uses uid_raceId format', () => {
  assert.equal(virtualProofDocId('user123', 'race_456'), 'user123_race_456');
});

test('formatVirtualElapsedTime formats HH:MM:SS.cc accurately', () => {
  assert.equal(formatVirtualElapsedTime(0), '00:00:00.00');
  assert.equal(formatVirtualElapsedTime(1845.5), '00:30:45.50');
  assert.equal(formatVirtualElapsedTime(3661.25), '01:01:01.25');
});

test('formatVirtualTimestampWatermark renders PHT timestamp string', () => {
  const stamp = formatVirtualTimestampWatermark('2026-12-11T00:15:42.000Z', 'Asia/Manila');
  assert.equal(stamp, '2026-12-11 08:15:42 PHT');
});

test('computeVirtualOfficialTime computes elapsed time and rejects invalid ranges', () => {
  const valid = computeVirtualOfficialTime(
    '2026-12-11T06:00:00.000+08:00',
    '2026-12-11T06:42:15.500+08:00',
  );
  assert.equal(valid.ok, true);
  assert.equal(valid.officialSeconds, 2535.5);
  assert.equal(valid.officialTime, '00:42:15.50');

  const reversed = computeVirtualOfficialTime(
    '2026-12-11T07:00:00.000+08:00',
    '2026-12-11T06:42:15.000+08:00',
  );
  assert.equal(reversed.ok, false);
  assert.match(reversed.error || '', /later than/i);

  const tooShort = computeVirtualOfficialTime(
    '2026-12-11T06:00:00.000+08:00',
    '2026-12-11T06:00:05.000+08:00',
  );
  assert.equal(tooShort.ok, false);
  assert.match(tooShort.error || '', /too short/i);

  const missing = computeVirtualOfficialTime('2026-12-11T06:00:00.000+08:00', undefined);
  assert.equal(missing.ok, false);
});

test('buildVirtualRaceResults ranks virtual finishers by computed official time', () => {
  const race: Race = {
    id: 'race_virtual_1',
    name: 'Virtual 10K Challenge',
    date: '2026-12-11',
    raceMode: 'virtual',
    checkpoints: [
      { id: 'start', label: 'Start Photo Proof', order: 0, type: 'start' },
      { id: 'finish', label: 'Finish Photo Proof', order: 1, type: 'finish' },
    ],
    ageCategories: [
      { id: 'm18', label: 'Male 18-29', gender: 'male', minAge: 18, maxAge: 29 },
      { id: 'f18', label: 'Female 18-29', gender: 'female', minAge: 18, maxAge: 29 },
    ],
    distances: [{ id: 'd10', km: 10, label: '10K', price: 500 }],
    entryCategories: ['solo'],
    inclusions: ['Finisher Medal', 'Digital Race Bib'],
    createdBy: 'org_1',
    createdAt: '2026-12-01T00:00:00.000Z',
  };

  const runners: RunnerProfile[] = [
    {
      uid: 'u1',
      raceId: race.id,
      fullName: 'Juan Dela Cruz',
      bibNumber: '10-001',
      distance: '10K',
      entryCategory: 'solo',
      gender: 'male',
      age: 24,
      createdAt: '2026-12-02T00:00:00.000Z',
    },
    {
      uid: 'u2',
      raceId: race.id,
      fullName: 'Maria Santos',
      bibNumber: '10-002',
      distance: '10K',
      entryCategory: 'solo',
      gender: 'female',
      age: 25,
      createdAt: '2026-12-02T00:00:00.000Z',
    },
    {
      uid: 'u3',
      raceId: race.id,
      fullName: 'Pedro Reyes',
      bibNumber: '10-003',
      distance: '10K',
      entryCategory: 'solo',
      gender: 'male',
      age: 26,
      createdAt: '2026-12-02T00:00:00.000Z',
    },
  ];

  const proofs: VirtualProofSubmission[] = [
    {
      id: 'u1_race_virtual_1',
      raceId: race.id,
      uid: 'u1',
      bibNumber: '10-001',
      runnerName: 'Juan Dela Cruz',
      distance: '10K',
      startTimestamp: '2026-12-11T06:00:00.000+08:00',
      finishTimestamp: '2026-12-11T06:55:00.000+08:00',
      officialSeconds: 3300,
      officialTime: '00:55:00.00',
      status: 'verified',
      createdAt: '2026-12-11T06:00:00.000+08:00',
      updatedAt: '2026-12-11T06:55:00.000+08:00',
    },
    {
      id: 'u2_race_virtual_1',
      raceId: race.id,
      uid: 'u2',
      bibNumber: '10-002',
      runnerName: 'Maria Santos',
      distance: '10K',
      startTimestamp: '2026-12-11T06:10:00.000+08:00',
      finishTimestamp: '2026-12-11T06:58:00.000+08:00',
      officialSeconds: 2880,
      officialTime: '00:48:00.00',
      status: 'submitted',
      createdAt: '2026-12-11T06:10:00.000+08:00',
      updatedAt: '2026-12-11T06:58:00.000+08:00',
    },
  ];

  const results = buildVirtualRaceResults(race, runners, proofs);
  const maria = results.find((r) => r.bibNumber === '10-002');
  const juan = results.find((r) => r.bibNumber === '10-001');
  const pedro = results.find((r) => r.bibNumber === '10-003');

  assert.equal(maria?.rank, 1);
  assert.equal(maria?.finishTime, '00:48:00.00');
  assert.equal(maria?.timingMethod, 'virtual');
  assert.equal(maria?.finishReviewRequired, true);

  assert.equal(juan?.rank, 2);
  assert.equal(juan?.finishTime, '00:55:00.00');
  assert.equal(juan?.finishReviewRequired, false);

  assert.equal(pedro?.courseStatus, 'pending');
  assert.equal(pedro?.rank, undefined);
});

test('applyVirtualRunnerClock makes the runner\'s Start photo their gun time', async () => {
  const { applyVirtualRunnerClock } = await import('../src/lib/virtualRace');
  const onsite = { raceMode: 'onsite' as const, gunStartTime: '2026-12-11T06:00:00.000Z' };
  assert.equal(applyVirtualRunnerClock(onsite, { startTimestamp: '2026-12-11T07:00:00.000Z' }), onsite);

  const virtual: { raceMode: 'virtual'; gunStartTime?: string; waveStartTimes?: Record<string, string> } = {
    raceMode: 'virtual',
    waveStartTimes: { '10K': '2026-12-11T05:00:00.000Z' },
  };
  const waiting = applyVirtualRunnerClock(virtual, null);
  assert.equal(waiting.gunStartTime, undefined);
  assert.equal(waiting.waveStartTimes, undefined);

  const started = applyVirtualRunnerClock(virtual, { startTimestamp: '2026-12-11T07:00:00.000Z' });
  assert.equal(started.gunStartTime, '2026-12-11T07:00:00.000Z');
});

test('virtual review flags check photo location and missed mandatory GPS checkpoints', async () => {
  const { buildVirtualReviewFlags, resolveVirtualRouteEnds, buildVirtualRaceResults } = await import('../src/lib/virtualRace');
  const route = {
    markers: [],
    canonicalGeometry: {
      segments: [{ points: [{ lat: 14.55, lon: 121.05 }, { lat: 14.56, lon: 121.06 }, { lat: 14.57, lon: 121.07 }] }],
    },
  };
  const ends = resolveVirtualRouteEnds(route);
  assert.deepEqual(ends.start, { lat: 14.55, lon: 121.05 });
  assert.deepEqual(ends.finish, { lat: 14.57, lon: 121.07 });

  const race = {
    checkpoints: [
      { id: 'start', label: 'Start', order: 0, type: 'start' as const },
      { id: 'cp1', label: 'Bridge', order: 1, type: 'intermediate' as const, mandatory: true },
      { id: 'cp2', label: 'Water Stop', order: 2, type: 'intermediate' as const, mandatory: false },
      { id: 'finish', label: 'Finish', order: 3, type: 'finish' as const },
    ],
  };
  const proof = {
    startTimestamp: '2026-12-11T06:00:00.000Z',
    finishTimestamp: '2026-12-11T07:00:00.000Z',
    startPhoto: { url: 'https://x/s.jpg', capturedAt: '2026-12-11T06:00:00.000Z', captureSource: 'camera' as const, stampedText: 's', latitude: 14.5502, longitude: 121.0501 },
    finishPhoto: { url: 'https://x/f.jpg', capturedAt: '2026-12-11T07:00:00.000Z', captureSource: 'camera' as const, stampedText: 'f', latitude: 14.60, longitude: 121.10 },
  };

  // Bridge pass before the Start photo does not count, so it is missed.
  const early = buildVirtualReviewFlags(race, '10K', proof, [{ checkpointId: 'cp1', timestamp: '2026-12-11T05:50:00.000Z' }], ends);
  assert.equal(early.startLocation.status, 'near');
  assert.equal(early.finishLocation.status, 'far');
  assert.deepEqual(early.missedMandatory.map((cp) => cp.label), ['Bridge']);
  assert.equal(early.needsAttention, true);

  const ok = buildVirtualReviewFlags(race, '10K', proof, [{ checkpointId: 'cp1', timestamp: '2026-12-11T06:20:00.000Z' }], ends);
  assert.equal(ok.missedMandatory.length, 0);
  assert.equal(ok.checkpoints.find((cp) => cp.checkpointId === 'cp1')?.passedAt, '2026-12-11T06:20:00.000Z');

  // A missed mandatory checkpoint still records the time, flagged for review.
  const fullRace = { ...race, id: 'r1', name: 'V', date: '2026-12-11', raceMode: 'virtual' as const, ageCategories: [], distances: [], inclusions: [], createdBy: 'o', createdAt: 'x' };
  const runner = { uid: 'u1', raceId: 'r1', fullName: 'Juan', bibNumber: '10-001', distance: '10K', gender: 'male' as const, age: 30, createdAt: 'x' };
  const [res] = buildVirtualRaceResults(fullRace, [runner], [{
    ...proof, id: 'u1_r1', raceId: 'r1', uid: 'u1', bibNumber: '10-001', runnerName: 'Juan', distance: '10K',
    status: 'submitted', createdAt: 'x', updatedAt: 'x',
  }], { chipReads: [] });
  assert.equal(res.finishTime, '01:00:00.00');
  assert.equal(res.finishReviewRequired, true);
  assert.deepEqual(res.missingIntermediateLabels, ['Bridge']);
});

test('virtual race is valid only on the single organizer-set raceDate (PHT)', async () => {
  const { getVirtualRaceDayState } = await import('../src/lib/virtualRace');
  const sameDay = computeVirtualOfficialTime(
    '2026-12-13T05:30:00.000+08:00',
    '2026-12-13T07:00:00.000+08:00',
    '2026-12-13',
  );
  assert.equal(sameDay.ok, true);
  assert.equal(sameDay.officialTime, '01:30:00.00');

  const wrongDay = computeVirtualOfficialTime(
    '2026-12-13T23:00:00.000+08:00',
    '2026-12-14T00:30:00.000+08:00',
    '2026-12-13',
  );
  assert.equal(wrongDay.ok, false);
  assert.match(wrongDay.error || '', /race date/i);

  assert.equal(getVirtualRaceDayState('2026-12-13', new Date('2026-12-12T23:59:00+08:00')), 'before');
  assert.equal(getVirtualRaceDayState('2026-12-13', new Date('2026-12-13T12:00:00+08:00')), 'active');
  assert.equal(getVirtualRaceDayState('2026-12-13', new Date('2026-12-14T00:01:00+08:00')), 'ended');
});
