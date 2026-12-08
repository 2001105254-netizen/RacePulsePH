import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeResults } from '../src/lib/timing.ts';
import { groupRankingFolders } from '../src/lib/rankingFolders.ts';
import { isControlCheckpointId } from '../src/lib/splitTimeSwap.ts';
import {
  buildFinisherCertificateViewModel,
  createFinisherCertificate,
  evaluateCertificateEligibility,
} from '../src/lib/finisherCertificate.ts';
import {
  DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES,
  MANDATORY_GEAR_CLEAR_CHECKPOINT_ID,
  MANDATORY_GEAR_PENALTY_LABEL,
  MANDATORY_GEAR_PENALTY_SECONDS,
  buildResultVerificationUrl,
  formatPenaltyBadgeLabel,
  formatPenaltyDuration,
  formatPenaltyNoticeLabel,
  normalizePenaltyMinutes,
  penaltyMinutesToSeconds,
  penaltySecondsToMinutes,
} from '../src/lib/penalties.ts';
import type { AgeCategory, Checkpoint, ChipRead, Race, RunnerProfile } from '../src/types.ts';

const GUN_START = '2026-12-06T00:00:00.000Z';

function isoAtSeconds(offsetSeconds: number): string {
  return new Date(Date.parse(GUN_START) + offsetSeconds * 1000).toISOString();
}

const CHECKPOINTS: Checkpoint[] = [
  { id: 'cp_checkin', label: 'Check-In', type: 'checkin', order: 0 },
  { id: 'cp_start', label: 'Start Arch', type: 'start', order: 1 },
  { id: 'cp_aid', label: 'Ridge Aid', type: 'intermediate', order: 2 },
  { id: 'cp_finish', label: 'Finish Arch', type: 'finish', order: 3 },
];

const AGE_CATEGORIES: AgeCategory[] = [
  { id: 'm30', label: 'Male 30-39', gender: 'male', minAge: 30, maxAge: 39 },
  { id: 'f30', label: 'Female 30-39', gender: 'female', minAge: 30, maxAge: 39 },
];

function makeRace(overrides: Partial<Race> = {}): Race {
  return {
    id: 'race_trail_2026',
    name: 'Bukidnon Ridge 30K Trail Run',
    date: '2026-12-06',
    createdBy: 'org_1',
    createdAt: '2026-11-01T00:00:00.000Z',
    checkpoints: CHECKPOINTS,
    ageCategories: AGE_CATEGORIES,
    distances: [
      { id: 'd_30k', label: '30K', km: 30, price: 2200, cutoffMinutes: 240 },
    ],
    inclusions: [],
    waveStartTimes: { '30K Solo': GUN_START },
    ...overrides,
  };
}

function makeRunner(bibNumber: string, overrides: Partial<RunnerProfile> = {}): RunnerProfile {
  return {
    uid: `uid_${bibNumber}`,
    raceId: 'race_trail_2026',
    fullName: `Runner ${bibNumber}`,
    bibNumber,
    distance: '30K',
    entryCategory: 'solo',
    gender: 'male',
    age: 34,
    createdAt: '2026-11-15T00:00:00.000Z',
    ...overrides,
  };
}

function makeRead(
  bibNumber: string,
  checkpointId: string,
  offsetSeconds: number,
  extra: Partial<ChipRead> = {},
): ChipRead {
  const ts = isoAtSeconds(offsetSeconds);
  return {
    id: `read_${bibNumber}_${checkpointId}_${offsetSeconds}`,
    raceId: 'race_trail_2026',
    bibNumber,
    checkpointId,
    timestamp: ts,
    source: 'manual',
    recordedBy: 'marshal_1',
    createdAt: ts,
    ...extra,
  };
}

test('penalty helper formatting and control checkpoint classification', () => {
  assert.equal(MANDATORY_GEAR_PENALTY_SECONDS, 1800);
  assert.equal(MANDATORY_GEAR_PENALTY_LABEL, 'Without Mandatory Gear');
  assert.equal(formatPenaltyDuration(1800), '+00:30:00');
  assert.equal(formatPenaltyBadgeLabel(1800), '+30m Gear');
  assert.equal(
    formatPenaltyNoticeLabel(1800, MANDATORY_GEAR_PENALTY_LABEL),
    '+30 MIN PENALTY: WITHOUT MANDATORY GEAR',
  );
  assert.equal(isControlCheckpointId('__penalty_gear__'), true);
  assert.equal(isControlCheckpointId(MANDATORY_GEAR_CLEAR_CHECKPOINT_ID), true);
  assert.equal(
    buildResultVerificationUrl('race_trail_2026', '30-001', 'https://racepulseph.web.app'),
    'https://racepulseph.web.app/?race=race_trail_2026&bib=30-001&verify=result',
  );
});

test('non-destructive +30:00 mandatory gear penalty keeps raw timestamps intact and recalculates Official Time', () => {
  // Raw elapsed gun time = 04:12:18 (15138s), chip start at +26s -> raw chip time = 04:11:52 (15112s)
  const rawGunSec = 4 * 3600 + 12 * 60 + 18;
  const race = makeRace({
    distances: [{ id: 'd_30k', label: '30K', km: 30, price: 2200 }],
    gearPenalties: {
      '30-001': {
        penaltySeconds: 1800,
        penaltyLabel: 'Without Mandatory Gear',
        missingGearNote: 'Headlamp',
        checkpointId: 'cp_aid',
        flaggedAt: isoAtSeconds(7200),
      },
    },
  });
  const runner = makeRunner('30-001', { fullName: 'Carlo Mendoza' });
  const reads: ChipRead[] = [
    makeRead('30-001', 'cp_start', 26),
    makeRead('30-001', 'cp_aid', 7200),
    makeRead('30-001', 'cp_finish', rawGunSec),
  ];

  const [res] = computeResults(CHECKPOINTS, reads, [runner], AGE_CATEGORIES, race);
  assert.ok(res);
  // Raw measurements remain untouched for auditability
  assert.equal(res.gunTime, '04:12:1800000');
  assert.equal(res.chipTime, '04:11:5200000');
  assert.equal(res.rawFinishTime, '04:12:1800000');
  assert.equal(res.rawFinishSeconds, rawGunSec);
  assert.equal(res.finishReadAt, isoAtSeconds(rawGunSec));
  // Official Time = Raw Elapsed Gun Time + 00:30:00 = 04:42:18
  assert.equal(res.finishTime, '04:42:1800000');
  assert.equal(res.finishSeconds, rawGunSec + 1800);
  assert.equal(res.penaltySeconds, 1800);
  assert.equal(res.penaltyLabel, 'Without Mandatory Gear');
  assert.equal(res.missingGearNote, 'Headlamp');
});

test('offline control read __penalty_gear__ applies penalty and __penalty_gear_clear__ removes it cleanly', () => {
  const race = makeRace({ distances: [{ id: 'd_30k', label: '30K', km: 30, price: 2200 }] });
  const runner = makeRunner('30-002');
  const reads: ChipRead[] = [
    makeRead('30-002', 'cp_checkin', -600),
    makeRead('30-002', '__penalty_gear__', -590, { chipId: 'Whistle' }),
    makeRead('30-002', 'cp_start', 5),
    makeRead('30-002', 'cp_finish', 3600),
  ];

  const [flagged] = computeResults(CHECKPOINTS, reads, [runner], AGE_CATEGORIES, race);
  assert.equal(flagged.rawFinishTime, '01:00:0000000');
  assert.equal(flagged.finishTime, '01:30:0000000');
  assert.equal(flagged.penaltySeconds, 1800);
  assert.equal(flagged.missingGearNote, 'Whistle');

  // Clearing via newer control marker restores raw elapsed time
  const [cleared] = computeResults(
    CHECKPOINTS,
    [...reads, makeRead('30-002', '__penalty_gear_clear__', 3610)],
    [runner],
    AGE_CATEGORIES,
    race,
  );
  assert.equal(cleared.finishTime, '01:00:0000000');
  assert.equal(cleared.penaltySeconds, undefined);
  assert.equal(cleared.missingGearNote, undefined);
});

test('Overall, Gender, and Age Category rankings strictly re-sort by penalty-adjusted Official Time', () => {
  const race = makeRace({
    distances: [{ id: 'd_30k', label: '30K', km: 30, price: 2200 }],
    gearPenalties: {
      // M1 crossed the line first at 01:00:00, penalized to 01:30:00
      '30-M1': { penaltySeconds: 1800, penaltyLabel: 'Without Mandatory Gear', missingGearNote: 'Hydration' },
      // F1 crossed first female at 01:05:00, penalized to 01:35:00
      '30-F1': { penaltySeconds: 1800, penaltyLabel: 'Without Mandatory Gear', missingGearNote: 'First-Aid Kit' },
    },
  });

  const runners = [
    makeRunner('30-M1', { fullName: 'Penalized Fast Male', gender: 'male', age: 32 }),
    makeRunner('30-M2', { fullName: 'Clean Male 2', gender: 'male', age: 33 }),
    makeRunner('30-M3', { fullName: 'Clean Male 3', gender: 'male', age: 34 }),
    makeRunner('30-M4', { fullName: 'Clean Male 4', gender: 'male', age: 35 }),
    makeRunner('30-F1', { fullName: 'Penalized Fast Female', gender: 'female', age: 31 }),
    makeRunner('30-F2', { fullName: 'Clean Female 2', gender: 'female', age: 32 }),
  ];

  const reads = [
    makeRead('30-M1', 'cp_finish', 3600), // raw 1:00:00 -> official 1:30:00
    makeRead('30-F1', 'cp_finish', 3900), // raw 1:05:00 -> official 1:35:00
    makeRead('30-M2', 'cp_finish', 4200), // 1:10:00
    makeRead('30-M3', 'cp_finish', 4500), // 1:15:00
    makeRead('30-M4', 'cp_finish', 4800), // 1:20:00
    makeRead('30-F2', 'cp_finish', 5100), // 1:25:00
  ];

  const results = computeResults(CHECKPOINTS, reads, runners, AGE_CATEGORIES, race);
  const byBib = (bib: string) => results.find((r) => r.bibNumber === bib)!;

  // Overall order: M2 (1:10), M3 (1:15), M4 (1:20), F2 (1:25), M1 (1:30), F1 (1:35)
  assert.equal(byBib('30-M2').overallRank, 1);
  assert.equal(byBib('30-M3').overallRank, 2);
  assert.equal(byBib('30-M4').overallRank, 3);
  assert.equal(byBib('30-F2').overallRank, 4);
  assert.equal(byBib('30-M1').overallRank, 5);
  assert.equal(byBib('30-F1').overallRank, 6);

  // Gender ranks strictly reflect adjusted Official Time
  assert.equal(byBib('30-M2').genderRank, 1);
  assert.equal(byBib('30-M3').genderRank, 2);
  assert.equal(byBib('30-M4').genderRank, 3);
  assert.equal(byBib('30-M1').genderRank, 4);
  assert.equal(byBib('30-F2').genderRank, 1);
  assert.equal(byBib('30-F1').genderRank, 2);

  // Top-3 overall (M2, M3, M4) excluded from Male 30-39 age award -> M1 gets Male 30-39 #1 after drop
  assert.equal(byBib('30-M1').categoryRank, 1);
  assert.equal(byBib('30-M1').categoryLabel, 'Male 30-39');

  // Ranking folders order matches penalty-adjusted Official Time
  const folders = groupRankingFolders(results, '', race);
  const maleFolder = folders[0].subcategories.find((s) => s.id === 'solo-male-overall')!;
  const femaleFolder = folders[0].subcategories.find((s) => s.id === 'solo-female-overall')!;
  assert.deepEqual(
    maleFolder.results.map((r) => r.bibNumber),
    ['30-M2', '30-M3', '30-M4', '30-M1'],
  );
  assert.deepEqual(
    femaleFolder.results.map((r) => r.bibNumber),
    ['30-F2', '30-F1'],
  );
});

test('penaltyAffectsCutoff toggle controls whether +30:00 pushes a borderline finisher past category cut-off', () => {
  // 30K cut-off is 240 mins (04:00:00). Borderline runner finishes raw at 03:45:00 (225 mins).
  // With +30m penalty, Official Time = 04:15:00 (255 mins > 240 mins).
  const runnerA = makeRunner('30-BORDER');
  const runnerB = makeRunner('30-CLEAN');
  const reads = [
    makeRead('30-BORDER', 'cp_start', 10),
    makeRead('30-BORDER', 'cp_finish', 225 * 60),
    makeRead('30-CLEAN', 'cp_start', 10),
    makeRead('30-CLEAN', 'cp_finish', 230 * 60),
  ];
  const gearPenalties = {
    '30-BORDER': { penaltySeconds: 1800, penaltyLabel: 'Without Mandatory Gear', missingGearNote: 'Headlamp' },
  };

  // Toggle OFF: penalty only adjusts ranking order; runner stays ranked behind 30-CLEAN
  const raceRankOnly = makeRace({ gearPenalties, penaltyAffectsCutoff: false });
  const rankOnlyResults = computeResults(CHECKPOINTS, reads, [runnerA, runnerB], AGE_CATEGORIES, raceRankOnly);
  const borderRankOnly = rankOnlyResults.find((r) => r.bibNumber === '30-BORDER')!;
  const cleanRankOnly = rankOnlyResults.find((r) => r.bibNumber === '30-CLEAN')!;
  assert.equal(borderRankOnly.cutoffExceeded, undefined);
  assert.equal(cleanRankOnly.overallRank, 1);
  assert.equal(borderRankOnly.overallRank, 2);
  assert.equal(borderRankOnly.finishTime, '04:15:0000000');

  // Toggle ON: +30:00 pushes borderline runner past 240m cut-off -> excluded from official ranks & DNF cert
  const raceAffectsCutoff = makeRace({ gearPenalties, penaltyAffectsCutoff: true });
  const cutoffResults = computeResults(CHECKPOINTS, reads, [runnerA, runnerB], AGE_CATEGORIES, raceAffectsCutoff);
  const borderCutoff = cutoffResults.find((r) => r.bibNumber === '30-BORDER')!;
  const cleanCutoff = cutoffResults.find((r) => r.bibNumber === '30-CLEAN')!;
  assert.equal(borderCutoff.cutoffExceeded, true);
  assert.equal(borderCutoff.cutoffExceededByPenalty, true);
  assert.equal(borderCutoff.overallRank, undefined);
  assert.equal(borderCutoff.rank, undefined);
  assert.equal(borderCutoff.genderRank, undefined);
  assert.equal(cleanCutoff.overallRank, 1);

  const certEval = evaluateCertificateEligibility(raceAffectsCutoff, runnerA, borderCutoff);
  assert.equal(certEval.isDnf, true);
  assert.equal(certEval.status, 'dnf');
  assert.match(certEval.reason || '', /cut-off|cutoff/i);
});

test('Finisher Certificate Zone 3 conditionally renders clean vs penalized breakdown, pace, ranks, and QR verification link', async () => {
  const rawGunSec = 4 * 3600 + 12 * 60 + 18; // 04:12:18
  const race = makeRace({
    distances: [{ id: 'd_30k', label: '30K', km: 30, price: 2200 }],
    gearPenalties: {
      '30-PEN': {
        penaltySeconds: 1800,
        penaltyLabel: 'Without Mandatory Gear',
        missingGearNote: 'Headlamp',
      },
    },
  });
  const stdRunner = makeRunner('30-STD', { fullName: 'Ana Santos', gender: 'female', age: 33 });
  const penRunner = makeRunner('30-PEN', { fullName: 'Marco Reyes', gender: 'male', age: 35 });

  const reads = [
    makeRead('30-STD', 'cp_start', 26),
    makeRead('30-STD', 'cp_finish', rawGunSec), // 04:12:18 gun, 04:11:52 chip
    makeRead('30-PEN', 'cp_start', 26),
    makeRead('30-PEN', 'cp_finish', rawGunSec), // raw 04:12:18 -> official 04:42:18
  ];

  const results = computeResults(CHECKPOINTS, reads, [stdRunner, penRunner], AGE_CATEGORIES, race);
  const stdResult = results.find((r) => r.bibNumber === '30-STD')!;
  const penResult = results.find((r) => r.bibNumber === '30-PEN')!;

  const stdVm = buildFinisherCertificateViewModel(race, stdRunner, stdResult, {
    verificationOrigin: 'https://racepulseph.web.app',
  });
  assert.equal(stdVm.hasPenalty, false);
  assert.equal(stdVm.primaryStatLabel, 'OFFICIAL TIME');
  assert.equal(stdVm.primaryStatValue, '04:12:18');
  assert.equal(stdVm.timeBreakdownSubLine, 'Chip Time: 04:11:52');
  assert.equal(stdVm.penaltyNoticeBadge, null);
  assert.equal(stdVm.averagePace, '8:25/km');
  assert.equal(stdVm.overallRankLabel, '#1');
  assert.equal(stdVm.genderRankLabel, 'F #1');
  assert.equal(
    stdVm.verificationUrl,
    'https://racepulseph.web.app/?race=race_trail_2026&bib=30-STD&verify=result',
  );

  const penVm = buildFinisherCertificateViewModel(race, penRunner, penResult, {
    verificationOrigin: 'https://racepulseph.web.app',
  });
  assert.equal(penVm.hasPenalty, true);
  assert.equal(penVm.primaryStatLabel, 'OFFICIAL TIME');
  assert.equal(penVm.primaryStatValue, '04:42:18');
  assert.equal(penVm.timeBreakdownSubLine, 'Raw Time: 04:12:18  \u2022  Penalty: +00:30:00');
  assert.equal(penVm.penaltyNoticeBadge, '+30 MIN PENALTY: WITHOUT MANDATORY GEAR');
  assert.equal(penVm.averagePace, '9:25/km');
  assert.equal(penVm.overallRankLabel, '#2');
  assert.equal(penVm.genderRankLabel, 'M #1');
  assert.equal(penVm.missingGearNote, 'Headlamp');
  assert.equal(
    penVm.verificationUrl,
    'https://racepulseph.web.app/?race=race_trail_2026&bib=30-PEN&verify=result',
  );

  // Verify actual generated PDFs
  const stdPdf = await createFinisherCertificate(race, stdRunner, stdResult, {
    verificationOrigin: 'https://racepulseph.web.app',
  });
  assert.ok(stdPdf);
  const stdPdfText = Buffer.from(stdPdf.output('arraybuffer')).toString('latin1');
  assert.match(stdPdfText, /04:12:18/);
  assert.match(stdPdfText, /Chip Time: 04:11:52/);
  assert.doesNotMatch(stdPdfText, /WITHOUT MANDATORY GEAR/);
  assert.doesNotMatch(stdPdfText, /30 MIN PENALTY/);
  assert.match(stdPdfText, /bib=30-STD&verify=result/);
  assert.ok(!stdPdfText.includes('\u2014'));

  const penPdf = await createFinisherCertificate(race, penRunner, penResult, {
    verificationOrigin: 'https://racepulseph.web.app',
  });
  assert.ok(penPdf);
  const penPdfText = Buffer.from(penPdf.output('arraybuffer')).toString('latin1');
  assert.match(penPdfText, /04:42:18/);
  assert.match(penPdfText, /Raw Time: 04:12:18/);
  assert.match(penPdfText, /Penalty: \+00:30:00/);
  assert.match(penPdfText, /\+30 MIN PENALTY: WITHOUT MANDATORY GEAR/);
  assert.match(penPdfText, /bib=30-PEN&verify=result/);
  assert.ok(!penPdfText.includes('\u2014'));
});

test('configurable mandatory gear penalty duration defaults to 30 mins and supports custom minutes', () => {
  assert.equal(DEFAULT_MANDATORY_GEAR_PENALTY_MINUTES, 30);
  assert.equal(normalizePenaltyMinutes(undefined), 30);
  assert.equal(normalizePenaltyMinutes(0), 30);
  assert.equal(normalizePenaltyMinutes(-15), 30);
  assert.equal(normalizePenaltyMinutes(45), 45);
  assert.equal(normalizePenaltyMinutes(2000), 1440);
  assert.equal(penaltyMinutesToSeconds(45), 2700);
  assert.equal(penaltySecondsToMinutes(2700), 45);
  assert.equal(formatPenaltyDuration(2700), '+00:45:00');
  assert.equal(formatPenaltyBadgeLabel(2700), '+45m Gear');
  assert.equal(formatPenaltyNoticeLabel(2700), '+45 MIN PENALTY: WITHOUT MANDATORY GEAR');

  const race = makeRace({ distances: [{ id: 'd_30k', label: '30K', km: 30, price: 2200 }] });
  const runnerA = makeRunner('30-CUSTOM', { fullName: 'Custom Penalty Runner' });
  const runnerB = makeRunner('30-CLEAN', { fullName: 'Clean Runner' });
  const reads: ChipRead[] = [
    makeRead('30-CUSTOM', 'cp_checkin', -600),
    makeRead('30-CUSTOM', '__penalty_gear__', -590, { chipId: 'Rain Jacket', clockSource: 'gear-penalty:2700' }),
    makeRead('30-CUSTOM', 'cp_start', 0),
    makeRead('30-CUSTOM', 'cp_finish', 3600), // raw 1:00:00 -> +45m = 1:45:00
    makeRead('30-CLEAN', 'cp_start', 0),
    makeRead('30-CLEAN', 'cp_finish', 4200), // 1:10:00
  ];

  const results = computeResults(CHECKPOINTS, reads, [runnerA, runnerB], AGE_CATEGORIES, race);
  const custom = results.find((r) => r.bibNumber === '30-CUSTOM')!;
  const clean = results.find((r) => r.bibNumber === '30-CLEAN')!;
  assert.equal(custom.rawFinishTime, '01:00:0000000');
  assert.equal(custom.finishTime, '01:45:0000000');
  assert.equal(custom.penaltySeconds, 2700);
  assert.equal(custom.missingGearNote, 'Rain Jacket');
  assert.equal(clean.overallRank, 1);
  assert.equal(custom.overallRank, 2);
});
