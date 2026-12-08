import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createFinisherCertificate,
  evaluateCertificateEligibility,
  hasAnyRaceDayScan,
  type CertificateRunner,
} from '../src/lib/finisherCertificate.ts';
import { buildPublicDnfEntries } from '../src/lib/liveResultsPayload.ts';
import type { Race, RunnerResult } from '../src/types.ts';

function makeRace(overrides: Partial<Race> = {}): Race {
  return {
    id: 'race_cert_test',
    name: 'Cordillera Ridge Endurance Run 2026',
    date: '2026-11-30',
    createdBy: 'org_1',
    createdAt: '2026-10-01T00:00:00.000Z',
    distances: [
      { id: 'd_21k', label: '21K', km: 21, price: 1800 },
      { id: 'd_10k', label: '10K', km: 10, price: 1200 },
    ],
    ageCategories: [],
    inclusions: [],
    checkpoints: [
      { id: 'cp_checkin', label: 'Corral Check-In', type: 'checkin', order: 0 },
      { id: 'cp_start', label: 'Start Arch', type: 'start', order: 1 },
      { id: 'cp_mid', label: 'Km 12 Ridge Aid', type: 'intermediate', order: 2, cutoffMinutes: 110 },
      { id: 'cp_finish', label: 'Burnham Finish', type: 'finish', order: 3 },
    ],
    waveStartTimes: {
      '21K Solo': '2026-11-30T04:00:00+08:00',
      '10K Solo': '2026-11-30T05:00:00+08:00',
    },
    ...overrides,
  };
}

function makeRunner(overrides: Partial<CertificateRunner> = {}): CertificateRunner {
  return {
    fullName: 'Juan Dela Cruz',
    bibNumber: '21-042',
    distance: '21K',
    entryCategory: 'solo',
    ...overrides,
  };
}

function makeResult(overrides: Partial<RunnerResult> = {}): RunnerResult {
  return {
    bibNumber: '21-042',
    splits: [
      { checkpointId: 'cp_checkin', timestamp: '2026-11-30T03:35:00+08:00' },
      { checkpointId: 'cp_start', timestamp: '2026-11-30T04:00:12+08:00' },
      { checkpointId: 'cp_mid', timestamp: '2026-11-30T05:18:00+08:00' },
      { checkpointId: 'cp_finish', timestamp: '2026-11-30T06:14:28.320+08:00' },
    ],
    finishTime: '02:14:28.32000',
    finishSeconds: 8068.32,
    rank: 7,
    overallRank: 7,
    categoryLabel: 'Male 30-39',
    categoryRank: 2,
    timingMethod: 'gun',
    ...overrides,
  };
}

test('evaluateCertificateEligibility classifies official finishers cleanly', () => {
  const race = makeRace();
  const runner = makeRunner();
  const result = makeResult();

  const evalRes = evaluateCertificateEligibility(race, runner, result);
  assert.equal(evalRes.eligible, true);
  assert.equal(evalRes.isDnf, false);
  assert.equal(evalRes.status, 'finisher');
  assert.equal(evalRes.checkpointsCompleted, 4);
  assert.equal(evalRes.totalCheckpoints, 4);
  assert.equal(evalRes.lastCheckpointLabel, 'Burnham Finish');
});

test('evaluateCertificateEligibility marks active pending runner with future cutoff as pending', () => {
  const futureWave = new Date(Date.now() + 2 * 3600_000).toISOString();
  const race = makeRace({
    completedAt: undefined,
    waveStartTimes: { '21K Solo': futureWave },
  });
  const runner = makeRunner();
  const result = makeResult({
    splits: [{ checkpointId: 'cp_checkin', timestamp: new Date().toISOString() }],
    finishTime: undefined,
    finishSeconds: undefined,
    rank: undefined,
    overallRank: undefined,
  });

  const evalRes = evaluateCertificateEligibility(race, runner, result);
  assert.equal(evalRes.eligible, false);
  assert.equal(evalRes.isDnf, false);
  assert.equal(evalRes.status, 'pending');
});

test('evaluateCertificateEligibility flags DNF on late intermediate checkpoint cutoff split', () => {
  const race = makeRace(); // 21K Solo starts 04:00, cp_mid cutoff is 110m (05:50)
  const runner = makeRunner();
  const result = makeResult({
    splits: [
      { checkpointId: 'cp_start', timestamp: '2026-11-30T04:00:05+08:00' },
      { checkpointId: 'cp_mid', timestamp: '2026-11-30T06:05:00+08:00' }, // 125m > 110m
    ],
    finishTime: undefined,
    finishSeconds: undefined,
    rank: undefined,
    overallRank: undefined,
  });

  const evalRes = evaluateCertificateEligibility(race, runner, result);
  assert.equal(evalRes.eligible, true);
  assert.equal(evalRes.isDnf, true);
  assert.equal(evalRes.status, 'dnf');
  assert.match(evalRes.reason || '', /Km 12 Ridge Aid cutoff \(110m\)/);
  assert.equal(evalRes.lastCheckpointLabel, 'Km 12 Ridge Aid');
});

test('evaluateCertificateEligibility flags DNF on elapsed wave cutoff even when race is still live', () => {
  const pastWave = new Date(Date.now() - 3 * 3600_000).toISOString();
  const race = makeRace({
    completedAt: undefined,
    waveStartTimes: { '21K Solo': pastWave },
  });
  const runner = makeRunner();
  const result = makeResult({
    splits: [{ checkpointId: 'cp_start', timestamp: new Date(Date.now() - 179 * 60_000).toISOString() }],
    finishTime: undefined,
    finishSeconds: undefined,
    rank: undefined,
    overallRank: undefined,
    startStatus: 'scanned',
  });

  const evalRes = evaluateCertificateEligibility(race, runner, result);
  assert.equal(evalRes.eligible, true);
  assert.equal(evalRes.isDnf, true);
  assert.equal(evalRes.status, 'dnf');
  assert.match(evalRes.reason || '', /Km 12 Ridge Aid cutoff \(110m\)/);
});

test('evaluateCertificateEligibility flags non-finishers once race is completed', () => {
  const race = makeRace({ completedAt: '2026-11-30T11:00:00+08:00' });
  const runner = makeRunner();
  const result = makeResult({
    splits: [{ checkpointId: 'cp_checkin', timestamp: '2026-11-30T03:40:00+08:00' }],
    finishTime: undefined,
    finishSeconds: undefined,
    rank: undefined,
    overallRank: undefined,
    corralVerified: true,
    startStatus: 'corral-fallback',
  });

  const evalRes = evaluateCertificateEligibility(race, runner, result);
  assert.equal(evalRes.eligible, true);
  assert.equal(evalRes.isDnf, true);
  assert.equal(evalRes.status, 'dnf');
  assert.equal(evalRes.lastCheckpointLabel, 'Corral Check-In');
});

test('evaluateCertificateEligibility prioritizes disqualified over finishTime', () => {
  const race = makeRace();
  const runner = makeRunner();
  const result = makeResult({
    disqualified: true,
    dqReason: 'Shortcut after turnaround',
  });

  const evalRes = evaluateCertificateEligibility(race, runner, result);
  assert.equal(evalRes.eligible, true);
  assert.equal(evalRes.isDnf, true);
  assert.equal(evalRes.status, 'disqualified');
  assert.equal(evalRes.reason, 'Shortcut after turnaround');
});

test('createFinisherCertificate returns null for pending runner', async () => {
  const futureWave = new Date(Date.now() + 2 * 3600_000).toISOString();
  const race = makeRace({ waveStartTimes: { '21K Solo': futureWave } });
  const pdf = await createFinisherCertificate(
    race,
    makeRunner(),
    makeResult({ splits: [], finishTime: undefined, finishSeconds: undefined, rank: undefined }),
  );
  assert.equal(pdf, null);
});

test('createFinisherCertificate renders finisher and DNF stamp PDFs without em dashes', async () => {
  const race = makeRace({ completedAt: '2026-11-30T11:00:00+08:00' });

  const finisherPdf = await createFinisherCertificate(race, makeRunner(), makeResult());
  assert.ok(finisherPdf);
  const finisherBytes = Buffer.from(finisherPdf.output('arraybuffer'));
  const finisherText = finisherBytes.toString('latin1');
  assert.ok(finisherText.startsWith('%PDF-'));
  assert.match(finisherText, /CERTIFICATE OF COMPLETION/);
  assert.match(finisherText, /OFFICIAL FINISHER/);
  assert.doesNotMatch(finisherText, /DID NOT FINISH/);
  assert.ok(!finisherText.includes('\u2014'));

  const dnfPdf = await createFinisherCertificate(
    race,
    makeRunner({ distance: '10K Solo', bibNumber: '10-108', fullName: 'Elena Magtanggol' }),
    makeResult({
      bibNumber: '10-108',
      splits: [{ checkpointId: 'cp_start', timestamp: '2026-11-30T05:00:10+08:00' }],
      finishTime: undefined,
      finishSeconds: undefined,
      rank: undefined,
      overallRank: undefined,
    }),
  );
  assert.ok(dnfPdf);
  const dnfText = Buffer.from(dnfPdf.output('arraybuffer')).toString('latin1');
  assert.ok(dnfText.startsWith('%PDF-'));
  assert.match(dnfText, /DID NOT FINISH/);
  assert.match(dnfText, /10K SOLO/);
  assert.doesNotMatch(dnfText, /10K SOLO SOLO/);
  assert.ok(!dnfText.includes('\u2014'));

  const freeSlotDnfPdf = await createFinisherCertificate(
    race,
    makeRunner({
      bibNumber: '21-099',
      fullName: 'Free Slot 21-099',
      isFreeSlot: true,
    }),
    null,
    { forceDnf: true, dnfReason: 'Did not reach finish' },
  );
  assert.ok(freeSlotDnfPdf);
  const freeSlotText = Buffer.from(freeSlotDnfPdf.output('arraybuffer')).toString('latin1');
  assert.match(freeSlotText, /BIB #21-099 PARTICIPANT/);
  assert.doesNotMatch(freeSlotText, /BIB #21-099 FINISHER/);
  assert.ok(!freeSlotText.includes('\u2014'));

  const longNameDnfPdf = await createFinisherCertificate(
    race,
    makeRunner({
      fullName: 'MARIA ALEXANDRA CONCEPCION-DELOS REYES SANTILLAN DE GUZMAN',
      bibNumber: '21-777',
    }),
    makeResult({
      disqualified: true,
      dqReason: 'Missed checkpoint verification',
    }),
  );
  assert.ok(longNameDnfPdf);
  const longText = Buffer.from(longNameDnfPdf.output('arraybuffer')).toString('latin1');
  assert.match(longText, /DISQUALIFIED - DNF/);
  assert.ok(!longText.includes('\u2014'));

  // Edited Free Slot with real runner name prints that name and regular division, not Bib placeholder.
  const namedFreeSlotPdf = await createFinisherCertificate(
    race,
    makeRunner({
      bibNumber: '15-155',
      fullName: 'JUNE L. BASTIDA',
      distance: '15K Solo',
      isFreeSlot: true,
    }),
    makeResult({
      bibNumber: '15-155',
      overallRank: 2,
      rank: 2,
      finishTime: '01:12:00',
    }),
  );
  assert.ok(namedFreeSlotPdf);
  const namedFreeSlotText = Buffer.from(namedFreeSlotPdf.output('arraybuffer')).toString('latin1');
  assert.match(namedFreeSlotText, /JUNE L\. BASTIDA/);
  assert.doesNotMatch(namedFreeSlotText, /BIB #15-155 FINISHER/);
  assert.doesNotMatch(namedFreeSlotText, /Free Slot Entry/i);

  // Published unnamed Free Slot entry ("Bib 15-156", isFreeSlot: true) still renders as Bib Finisher.
  const publishedUnnamedFreeSlotPdf = await createFinisherCertificate(
    race,
    makeRunner({
      bibNumber: '15-156',
      fullName: 'Bib 15-156',
      distance: '15K Solo',
      isFreeSlot: true,
    }),
    makeResult({
      bibNumber: '15-156',
      overallRank: 3,
      rank: 3,
      finishTime: '01:14:00',
    }),
  );
  assert.ok(publishedUnnamedFreeSlotPdf);
  const publishedUnnamedText = Buffer.from(publishedUnnamedFreeSlotPdf.output('arraybuffer')).toString('latin1');
  assert.match(publishedUnnamedText, /BIB #15-156 FINISHER/);
  assert.match(publishedUnnamedText, /Free Slot Entry/);
});

test('evaluateCertificateEligibility classifies zero-scan runners as DNS when race is completed', async () => {
  const race = makeRace({ completedAt: '2026-11-30T11:00:00+08:00' });
  const runner = makeRunner({ bibNumber: '21-404', fullName: 'No Show Runner' });
  const result = makeResult({
    bibNumber: '21-404',
    splits: [],
    finishTime: undefined,
    finishSeconds: undefined,
    rank: undefined,
    overallRank: undefined,
    corralVerified: undefined,
    startStatus: 'pending',
  });

  assert.equal(hasAnyRaceDayScan(race, result), false);

  const evalRes = evaluateCertificateEligibility(race, runner, result);
  assert.equal(evalRes.eligible, false);
  assert.equal(evalRes.isDnf, false);
  assert.equal(evalRes.isDns, true);
  assert.equal(evalRes.status, 'dns');
  assert.equal(evalRes.reason, 'No race-day scan recorded');

  const pdf = await createFinisherCertificate(race, runner, result);
  assert.equal(pdf, null);
});

test('buildPublicDnfEntries separates DNS zero-scan runners from DNF started runners', () => {
  const race = makeRace({ completedAt: '2026-11-30T11:00:00+08:00' });
  const dnsResult: RunnerResult = makeResult({
    bibNumber: '21-404',
    runnerProfile: {
      uid: 'u_dns',
      raceId: race.id,
      fullName: 'No Show Runner',
      age: 30,
      gender: 'male',
      distance: '21K',
      entryCategory: 'solo',
      bibNumber: '21-404',
      createdAt: '2026-10-05T00:00:00.000Z',
    },
    splits: [],
    finishTime: undefined,
    finishSeconds: undefined,
    rank: undefined,
    overallRank: undefined,
    corralVerified: undefined,
    startStatus: 'pending',
  });
  const dnfResult: RunnerResult = makeResult({
    bibNumber: '21-405',
    runnerProfile: {
      uid: 'u_dnf',
      raceId: race.id,
      fullName: 'Started Runner',
      age: 29,
      gender: 'female',
      distance: '21K',
      entryCategory: 'solo',
      bibNumber: '21-405',
      createdAt: '2026-10-05T00:00:00.000Z',
    },
    splits: [{ checkpointId: 'cp_start', timestamp: '2026-11-30T04:00:10+08:00' }],
    finishTime: undefined,
    finishSeconds: undefined,
    rank: undefined,
    overallRank: undefined,
    startStatus: 'scanned',
  });

  const entries = buildPublicDnfEntries(race, [dnsResult, dnfResult]);
  assert.equal(entries.length, 2);
  const dnsEntry = entries.find((entry) => entry.bibNumber === '21-404');
  const dnfEntry = entries.find((entry) => entry.bibNumber === '21-405');
  assert.ok(dnsEntry);
  assert.equal(dnsEntry.status, 'dns');
  assert.equal(dnsEntry.reason, 'No race-day scan recorded');
  assert.ok(dnfEntry);
  assert.equal(dnfEntry.status, 'dnf');
});
