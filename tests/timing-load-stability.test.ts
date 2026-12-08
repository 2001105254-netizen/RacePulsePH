import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as adminNav from '../src/lib/adminNav.ts';
import * as racesStore from '../src/lib/racesStore.ts';
import * as gunStartClock from '../src/lib/gunStartClock.ts';
import { buildPublicLeaders, buildPublicOfficialResults } from '../src/lib/liveResultsPayload.ts';
import type { Checkpoint, RunnerProfile, RunnerResult } from '../src/types.ts';

function createMemoryStorage(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key: string): string | null {
      return store.has(key) ? store.get(key)! : null;
    },
    setItem(key: string, value: string): void {
      store.set(key, String(value));
    },
    removeItem(key: string): void {
      store.delete(key);
    },
  };
}

test('adminNav persists and restores valid AdminTab values with safe fallback', () => {
  const readFn = (adminNav as Record<string, unknown>).readStoredAdminTab as
    | ((storage?: { getItem(key: string): string | null } | null) => string)
    | undefined;
  const writeFn = (adminNav as Record<string, unknown>).writeStoredAdminTab as
    | ((tab: string, storage?: { setItem(key: string, value: string): void } | null) => void)
    | undefined;

  assert.equal(typeof readFn, 'function', 'Expected readStoredAdminTab export in src/lib/adminNav.ts');
  assert.equal(typeof writeFn, 'function', 'Expected writeStoredAdminTab export in src/lib/adminNav.ts');

  const emptyStorage = createMemoryStorage();
  assert.equal(readFn!(null), 'events');
  assert.equal(readFn!(emptyStorage), 'events');

  const key = (adminNav as Record<string, unknown>).ADMIN_ACTIVE_TAB_STORAGE_KEY as string;
  assert.equal(typeof key, 'string');
  assert.ok(key.length > 0);

  writeFn!('timing', emptyStorage);
  assert.equal(readFn!(emptyStorage), 'timing');

  writeFn!('access', emptyStorage);
  assert.equal(readFn!(emptyStorage), 'access');

  const invalidStorage = createMemoryStorage({ [key]: 'nonexistent_tab' });
  assert.equal(readFn!(invalidStorage), 'events');
});

test('racesStore exposes synchronous getSharedRacesSnapshot state', () => {
  const getSnap = (racesStore as Record<string, unknown>).getSharedRacesSnapshot as
    | (() => { races: unknown[]; loaded: boolean; error: string | null })
    | undefined;
  assert.equal(typeof getSnap, 'function', 'Expected getSharedRacesSnapshot export in src/lib/racesStore.ts');
  const snap = getSnap!();
  assert.equal(Array.isArray(snap.races), true);
  assert.equal(typeof snap.loaded, 'boolean');
  assert.ok(snap.error === null || typeof snap.error === 'string');
});

test('viteWatchIgnore matches Windows and POSIX local runtime state files without ignoring source files', async () => {
  const mod = await import('../src/lib/viteWatchIgnore.ts');
  assert.equal(typeof mod.isIgnoredLocalRuntimePath, 'function');
  assert.equal(Array.isArray(mod.LOCAL_RUNTIME_WATCH_IGNORE), true);

  const shouldIgnore = [
    'C:\\Users\\patri\\Desktop\\Holy folder\\RacePulsePH\\RacePulsePH\\bridge_race_binding.json',
    'C:\\Users\\patri\\Desktop\\Holy folder\\RacePulsePH\\RacePulsePH\\bridge_race_binding.json.11464.f9a2.tmp',
    '/workspace/bridge_race_binding.json',
    '/workspace/bridge_race_binding.json.123.tmp',
    'C:\\repo\\local_chip_reads.json',
    '/repo/local_chip_reads.ndjson',
    '/repo/local_rfid_events.json',
    '/repo/local_rfid_events.ndjson',
    '/repo/local_orders.json',
    '/repo/local_wave_starts.json',
    '/repo/local_wave_timing_settings.json',
    '/repo/local_wave_timing_settings.ndjson',
    'C:\\repo\\.lan_lease.key',
    'C:\\repo\\.lan_lease.key.444.tmp',
  ];
  for (const candidate of shouldIgnore) {
    assert.equal(mod.isIgnoredLocalRuntimePath(candidate), true, `Expected ignore match for ${candidate}`);
  }

  const shouldWatch = [
    'C:\\repo\\src\\components\\TimingConsole.tsx',
    '/repo/src/lib/access-presets.json',
    '/repo/package.json',
    '/repo/tsconfig.json',
    '/repo/index.html',
  ];
  for (const candidate of shouldWatch) {
    assert.equal(mod.isIgnoredLocalRuntimePath(candidate), false, `Expected NOT ignored for ${candidate}`);
  }
});

test('.gitignore ignores bridge binding and wave timing runtime files', () => {
  const gitignorePath = path.resolve(process.cwd(), '.gitignore');
  const raw = fs.readFileSync(gitignorePath, 'utf8');
  for (const expected of [
    'bridge_race_binding.json',
    'local_wave_timing_settings.json',
    'local_wave_timing_settings.ndjson',
  ]) {
    assert.ok(raw.includes(expected), `Expected .gitignore to contain ${expected}`);
  }
});

test('dedupeWaveClockRunnerStubs produces identical buildWaveClockEntries output for 1,000 runners', () => {
  const dedupeFn = (gunStartClock as Record<string, unknown>).dedupeWaveClockRunnerStubs as
    | ((runners: Array<Pick<RunnerProfile, 'distance' | 'entryCategory'>>) => Array<Pick<RunnerProfile, 'distance' | 'entryCategory'>>)
    | undefined;
  assert.equal(typeof dedupeFn, 'function', 'Expected dedupeWaveClockRunnerStubs export in src/lib/gunStartClock.ts');

  const runners: Array<Pick<RunnerProfile, 'distance' | 'entryCategory'>> = [];
  for (let i = 0; i < 1000; i += 1) {
    runners.push({
      distance: i % 3 === 0 ? '18K' : i % 3 === 1 ? '12K' : '5K',
      entryCategory: i % 10 === 0 ? 'duo' : 'solo',
    });
  }
  const stubs = dedupeFn!(runners);
  assert.ok(stubs.length <= 6, `Expected <= 6 deduped wave stubs, got ${stubs.length}`);

  const race = {
    distances: [
      { id: 'd1', label: '5K', km: 5, price: 1000 },
      { id: 'd2', label: '12K', km: 12, price: 2000 },
      { id: 'd3', label: '18K', km: 18, price: 3000 },
    ],
    waveStartTimes: {
      '18K Solo': '2026-10-25T05:00:00.000Z',
      '12K Solo': '2026-10-25T05:15:00.000Z',
    },
  };
  const nowMs = Date.parse('2026-10-25T05:30:00.000Z');
  const fullEntries = gunStartClock.buildWaveClockEntries({ race, runners, nowMs });
  const dedupedEntries = gunStartClock.buildWaveClockEntries({ race, runners: stubs, nowMs });
  assert.deepEqual(dedupedEntries, fullEntries);
});

test('buildPublicLeaders and buildPublicOfficialResults map checkpoint labels accurately across 1,000 runners', () => {
  const checkpoints: Checkpoint[] = [
    { id: 'cp-ci', label: 'Check-In', order: 0, type: 'checkin' },
    { id: 'cp-st', label: 'Start Arch', order: 1, type: 'start' },
    { id: 'cp-fn', label: 'Finish Chute', order: 2, type: 'finish' },
  ];
  const results: RunnerResult[] = Array.from({ length: 1000 }, (_, i) => {
    const bib = String(1001 + i);
    const runnerProfile = {
      uid: `u_${i}`,
      raceId: 'r1',
      fullName: `Runner ${i}`,
      bibNumber: bib,
      distance: i % 2 === 0 ? '12K' : '5K',
      entryCategory: 'solo' as const,
      gender: (i % 2 === 0 ? 'male' : 'female') as 'male' | 'female',
      age: 28,
      createdAt: '2026-10-01T00:00:00.000Z',
    };
    return {
      bibNumber: bib,
      runnerProfile,
      rank: Math.floor(i / 2) + 1,
      overallRank: Math.floor(i / 2) + 1,
      finishTime: '01:00:0000000',
      finishSeconds: 3600 + i,
      startStatus: 'scanned',
      courseStatus: 'finished',
      splits: [
        { checkpointId: 'cp-st', timestamp: '2026-10-25T05:00:05.000Z' },
        { checkpointId: 'cp-fn', timestamp: '2026-10-25T06:00:05.000Z' },
      ],
    };
  });

  const leaders = buildPublicLeaders(results, checkpoints);
  assert.equal(leaders.length, 10);
  assert.deepEqual(
    leaders[0].splits?.map((s) => s.label),
    ['Start Arch', 'Finish Chute'],
  );

  const official = buildPublicOfficialResults(results, checkpoints);
  assert.equal(official.length, 1000);
  assert.equal(official[999].splits?.[1].label, 'Finish Chute');
});
