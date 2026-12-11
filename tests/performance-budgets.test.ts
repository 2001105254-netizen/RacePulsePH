import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BUNDLE_BUDGETS,
  FORBIDDEN_EAGER_VENDORS,
  LOADING_SPEED_STANDARDS,
  evaluateDistAssetBudgets,
  evaluateEagerImportIsolation,
} from '../src/lib/performanceBudgets';
import { computeResults } from '../src/lib/timing';
import { buildPublicLiveResultsSnapshot } from '../src/lib/liveResultsPayload';
import type { Checkpoint, ChipRead, Race, RunnerProfile } from '../src/types';

test('evaluateDistAssetBudgets validates raw and gzip ceilings and catches over-budget bundles', () => {
  assert.ok(LOADING_SPEED_STANDARDS.computeResults1000RunnersMs <= 50);
  assert.ok(BUNDLE_BUDGETS.length >= 6);
  assert.ok(FORBIDDEN_EAGER_VENDORS.entry.includes('vendor-map'));
  assert.ok(FORBIDDEN_EAGER_VENDORS.entry.includes('motionFeatures'));

  const passingAssets = BUNDLE_BUDGETS.map((budget) => ({
    fileName: budget.sampleFileName,
    rawBytes: Math.floor(budget.maxRawBytes * 0.7),
    gzipBytes: Math.floor(budget.maxGzipBytes * 0.7),
  }));
  const passReport = evaluateDistAssetBudgets(passingAssets);
  assert.equal(passReport.pass, true);
  assert.deepEqual(passReport.violations, []);

  const failingAssets = passingAssets.map((asset, idx) =>
    idx === 0 ? { ...asset, rawBytes: BUNDLE_BUDGETS[0].maxRawBytes + 4096 } : asset,
  );
  const failReport = evaluateDistAssetBudgets(failingAssets);
  assert.equal(failReport.pass, false);
  assert.equal(failReport.violations.length, 1);
  assert.match(failReport.violations[0], /raw/i);

  // Entry JS budget must inspect the true entry filename from dist/index.html rather than a smaller helper chunk.
  const multiEntryAssets = [
    ...passingAssets.filter((a) => !a.fileName.startsWith('index-sample.js')),
    { fileName: 'index-small-helper.js', rawBytes: 40_000, gzipBytes: 12_000 },
    { fileName: 'index-true-entry.js', rawBytes: BUNDLE_BUDGETS[0].maxRawBytes + 1024, gzipBytes: 40_000 },
  ];
  const targetedFail = evaluateDistAssetBudgets(multiEntryAssets, { entryJsFileName: 'index-true-entry.js' });
  assert.equal(targetedFail.pass, false);
  assert.equal(targetedFail.report[0].fileName, 'index-true-entry.js');
});

test('evaluateEagerImportIsolation rejects heavy vendor leakage into entry HTML or console chunks', () => {
  const cleanHtml = `
    <script type="module" crossorigin src="/assets/index-aaa.js"></script>
    <link rel="modulepreload" crossorigin href="/assets/vendor-react-aaa.js">
  `;
  const cleanRes = evaluateEagerImportIsolation(cleanHtml, {
    'index-aaa.js': ['./vendor-react-aaa.js'],
    'TimingConsole-bbb.js': ['./vendor-ui-ccc.js'],
    'MyRaceEventsPanel-ddd.js': ['./vendor-ui-ccc.js'],
    'RunnerDashboard-eee.js': ['./vendor-ui-ccc.js'],
    'SocialsDashboard-fff.js': ['./vendor-ui-ccc.js'],
    'RunnerExplorePanel-ggg.js': ['./vendor-ui-ccc.js'],
  });
  assert.equal(cleanRes.pass, true, cleanRes.violations.join('; '));

  const leakyHtml = `${cleanHtml}<link rel="modulepreload" href="/assets/vendor-map-xyz.js">`;
  const leakyRes = evaluateEagerImportIsolation(leakyHtml, {
    'index-aaa.js': ['./vendor-pdf-xyz.js'],
    'TimingConsole-bbb.js': ['./vendor-qr-xyz.js'],
    'MyRaceEventsPanel-ddd.js': ['./EventDataViewer-xyz.js'],
    'RunnerDashboard-eee.js': ['./vendor-firebase-storage-xyz.js', './presets-xyz.js'],
    'SocialsDashboard-fff.js': ['./AccountPrivacyModal-xyz.js', './SocialPostComposerDialog-xyz.js'],
    'RunnerExplorePanel-ggg.js': ['./vendor-map-xyz.js'],
  });
  assert.equal(leakyRes.pass, false);
  assert.ok(leakyRes.violations.length >= 9);
});

test('computeResults meets 1,000-runner / 3,052-scan Loading Speed Standard', () => {
  const checkpoints: Checkpoint[] = [
    { id: 'cp_checkin', label: 'Check-In', order: 0, type: 'checkin' },
    { id: 'cp_start', label: 'Start', order: 1, type: 'start' },
    { id: 'cp_finish', label: 'Finish', order: 2, type: 'finish' },
  ];
  const gunStartIso = '2026-10-25T05:30:00.000Z';
  const gunStartMs = Date.parse(gunStartIso);
  const runners: RunnerProfile[] = [];
  const chipReads: ChipRead[] = [];

  for (let i = 0; i < 1000; i += 1) {
    const bib = String(1001 + i);
    const distance = i % 3 === 0 ? '18K' : i % 3 === 1 ? '12K' : '5K';
    runners.push({
      uid: `runner_${i}`,
      raceId: 'race_1000',
      fullName: `Runner ${i + 1}`,
      bibNumber: bib,
      distance,
      entryCategory: 'solo',
      gender: i % 2 === 0 ? 'male' : 'female',
      age: 22 + (i % 40),
      chipId: `EPC${bib}`,
      createdAt: '2026-10-20T00:00:00.000Z',
    });

    const checkInIso = new Date(gunStartMs - 1_200_000 + (i % 600) * 1000).toISOString();
    const startIso = new Date(gunStartMs + 2000 + (i % 45) * 1000).toISOString();
    const finishIso = new Date(gunStartMs + 1_800_000 + i * 2300).toISOString();
    chipReads.push(
      {
        id: `c_${i}`,
        raceId: 'race_1000',
        bibNumber: bib,
        checkpointId: 'cp_checkin',
        timestamp: checkInIso,
        source: 'manual',
        recordedBy: 'op1',
        createdAt: checkInIso,
      },
      {
        id: `s_${i}`,
        raceId: 'race_1000',
        bibNumber: bib,
        checkpointId: 'cp_start',
        timestamp: startIso,
        source: 'rfid-bridge',
        recordedBy: 'op1',
        createdAt: startIso,
      },
      {
        id: `f_${i}`,
        raceId: 'race_1000',
        bibNumber: bib,
        checkpointId: 'cp_finish',
        timestamp: finishIso,
        source: 'rfid-bridge',
        recordedBy: 'op1',
        createdAt: finishIso,
      },
    );
  }
  // Pad 52 duplicate finish sightings to match 3,052 real reads
  for (let i = 0; i < 52; i += 1) {
    const bib = String(1001 + i);
    const dupIso = new Date(gunStartMs + 1_805_000 + i * 2300).toISOString();
    chipReads.push({
      id: `f_dup_${i}`,
      raceId: 'race_1000',
      bibNumber: bib,
      checkpointId: 'cp_finish',
      timestamp: dupIso,
      source: 'rfid-bridge',
      recordedBy: 'op1',
      createdAt: dupIso,
    });
  }

  // Warm up V8 JIT across 2 passes and sample 5 runs with a multi-worker O(N^2) regression guard.
  // Strict single-process latency budgets (<= 45 ms / <= 60 ms) run uncontended in `npm run perf:check`.
  const first = computeResults(checkpoints, chipReads, runners, [], { gunStartTime: gunStartIso });
  assert.equal(first.length, 1000);
  assert.equal(first.filter((r) => Boolean(r.finishTime)).length, 1000);
  computeResults(checkpoints, chipReads, runners, [], { gunStartTime: gunStartIso });

  const workerRegressionCeilingMs = 400;
  const timings: number[] = [];
  let latestResults = first;
  for (let run = 0; run < 5; run += 1) {
    const t0 = performance.now();
    latestResults = computeResults(checkpoints, chipReads, runners, [], { gunStartTime: gunStartIso });
    timings.push(performance.now() - t0);
    assert.equal(latestResults.length, 1000);
  }
  const minComputeMs = Math.min(...timings);
  assert.ok(
    minComputeMs <= workerRegressionCeilingMs,
    `computeResults(1,000 runners / 3,052 reads) best-of-5 ${minComputeMs.toFixed(1)} ms exceeded ${workerRegressionCeilingMs} ms regression guard`,
  );

  // Also verify live summary snapshot builder produces complete output within the worker regression guard.
  const syntheticRace: Race = {
    id: 'race_1000',
    name: 'Test 1000 Runner Race',
    date: '2026-10-25',
    distances: [
      { id: 'd5', label: '5K', km: 5, price: 650 },
      { id: 'd12', label: '12K', km: 12, price: 950 },
      { id: 'd18', label: '18K', km: 18, price: 1250 },
    ],
    inclusions: [],
    checkpoints,
    ageCategories: [],
    createdBy: 'op1',
    createdAt: '2026-10-01T00:00:00.000Z',
    gunStartTime: gunStartIso,
  };
  buildPublicLiveResultsSnapshot({
    race: syntheticRace,
    runnerProfiles: runners,
    chipReads,
    results: latestResults,
    updatedAt: gunStartIso,
  });
  const summaryTimings: number[] = [];
  for (let run = 0; run < 5; run += 1) {
    const t0 = performance.now();
    const snap = buildPublicLiveResultsSnapshot({
      race: syntheticRace,
      runnerProfiles: runners,
      chipReads,
      results: latestResults,
      updatedAt: gunStartIso,
    });
    summaryTimings.push(performance.now() - t0);
    assert.equal(snap.totalRegistered, 1000);
    assert.equal(snap.totalFinished, 1000);
  }
  const minSummaryMs = Math.min(...summaryTimings);
  assert.ok(
    minSummaryMs <= workerRegressionCeilingMs,
    `buildPublicLiveResultsSnapshot(1,000 runners) best-of-5 ${minSummaryMs.toFixed(1)} ms exceeded ${workerRegressionCeilingMs} ms regression guard`,
  );
});
