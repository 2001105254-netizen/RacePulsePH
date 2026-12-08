import { buildPublicLiveResultsSnapshot } from '../src/lib/liveResultsPayload.ts';
import { computeResults } from '../src/lib/timing.ts';
import type { Checkpoint, ChipRead, Race, RunnerProfile } from '../src/types.ts';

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

const syntheticRace: Race = {
  id: 'race_1000',
  name: 'Benchmark 1000 Runner Race',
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

// Warm up V8 JIT across 2 passes before measuring
let latestResults = computeResults(checkpoints, chipReads, runners, [], { gunStartTime: gunStartIso });
computeResults(checkpoints, chipReads, runners, [], { gunStartTime: gunStartIso });

const computeTimings: number[] = [];
for (let run = 0; run < 5; run += 1) {
  const t0 = performance.now();
  latestResults = computeResults(checkpoints, chipReads, runners, [], { gunStartTime: gunStartIso });
  computeTimings.push(performance.now() - t0);
}
computeTimings.sort((a, b) => a - b);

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
  buildPublicLiveResultsSnapshot({
    race: syntheticRace,
    runnerProfiles: runners,
    chipReads,
    results: latestResults,
    updatedAt: gunStartIso,
  });
  summaryTimings.push(performance.now() - t0);
}
summaryTimings.sort((a, b) => a - b);

console.log(
  JSON.stringify({
    computeMedianMs: Number(computeTimings[2].toFixed(2)),
    summaryMedianMs: Number(summaryTimings[2].toFixed(2)),
    runnerCount: latestResults.length,
    finisherCount: latestResults.filter((r) => Boolean(r.finishTime)).length,
  }),
);
