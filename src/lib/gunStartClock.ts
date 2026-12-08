import { runnerEntryCategory, runnerWaveLabel } from './raceEntry';
import { resolveWaveReadinessPhase, resolveWaveTimingSettings } from './rfidAutoArm';
import { getWaveStartTime } from './timing';
import type { Race, RaceEntryCategory, RunnerProfile, WaveReadinessPhase } from '../types';

export type WaveClockStatus = 'live' | 'scheduled' | 'standby';

export interface WaveClockEntry {
  key: string;
  label: string;
  waveKey: string;
  distance: string;
  entryCategory?: RaceEntryCategory;
  startTime?: string;
  startMs?: number;
  status: WaveClockStatus;
  readinessPhase?: WaveReadinessPhase;
  deltaMs: number;
  displayClock: string;
}

export function formatElapsedHms(totalMs: number): string {
  const safeSec = Math.max(0, Math.floor(totalMs / 1000));
  const hours = Math.floor(safeSec / 3600);
  const minutes = Math.floor((safeSec % 3600) / 60);
  const seconds = safeSec % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function formatCountdownClock(remainingMs: number): string {
  const safeSec = Math.max(0, Math.ceil(remainingMs / 1000));
  const hours = Math.floor(safeSec / 3600);
  const minutes = Math.floor((safeSec % 3600) / 60);
  const seconds = safeSec % 60;
  if (hours > 0) {
    return `T-${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `T-${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function deriveEffectiveGunStartTime(
  waveStartTimes?: Record<string, string>,
  explicitGunStartTime?: string,
): string | undefined {
  let earliestIso: string | undefined;
  let earliestMs = Number.POSITIVE_INFINITY;
  if (waveStartTimes) {
    for (const value of Object.values(waveStartTimes)) {
      if (typeof value !== 'string' || !value.trim()) continue;
      const parsed = Date.parse(value);
      if (Number.isFinite(parsed) && parsed < earliestMs) {
        earliestMs = parsed;
        earliestIso = value;
      }
    }
  }
  if (earliestIso) return earliestIso;
  if (explicitGunStartTime && explicitGunStartTime.trim() && Number.isFinite(Date.parse(explicitGunStartTime))) {
    return explicitGunStartTime;
  }
  return undefined;
}

function parseDistanceKmSort(distance: string, configuredDistances?: Race['distances']): number {
  const clean = distance.trim().toUpperCase();
  const matched = configuredDistances?.find((d) => d.label.trim().toUpperCase() === clean);
  if (matched && Number.isFinite(matched.km)) return matched.km;
  const regex = /(\d+(?:\.\d+)?)\s*(?:k|km)?\b/i.exec(distance.trim());
  return regex ? Number(regex[1]) : Number.POSITIVE_INFINITY;
}

function extractBaseDistance(waveKey: string): string {
  return waveKey.replace(/\s+(Solo|Duo|Trio|Group|Free Slots)$/i, '').trim() || waveKey.trim();
}

function extractEntryCategory(waveKey: string): RaceEntryCategory | undefined {
  if (/\bDuo$/i.test(waveKey)) return 'duo';
  if (/\bTrio$/i.test(waveKey)) return 'trio';
  if (/\bGroup$/i.test(waveKey)) return 'group';
  if (/\bSolo$/i.test(waveKey)) return 'solo';
  return undefined;
}

export function buildWaveClockEntries(params: {
  race: Pick<Race, 'distances' | 'gunStartTime' | 'waveStartTimes' | 'waveTimingSettings'>;
  runners?: Pick<RunnerProfile, 'distance' | 'entryCategory'>[];
  nowMs?: number;
}): WaveClockEntry[] {
  const { race, runners = [], nowMs = Date.now() } = params;
  const entryCatsByDistance = new Map<string, Set<RaceEntryCategory>>();
  for (const runner of runners) {
    const dist = (runner.distance || '').trim();
    if (!dist) continue;
    const cat = runnerEntryCategory(runner);
    const set = entryCatsByDistance.get(dist) ?? new Set<RaceEntryCategory>();
    set.add(cat);
    entryCatsByDistance.set(dist, set);
  }
  for (const key of Object.keys(race.waveStartTimes || {})) {
    const base = extractBaseDistance(key);
    const cat = extractEntryCategory(key) ?? 'solo';
    const set = entryCatsByDistance.get(base) ?? new Set<RaceEntryCategory>();
    set.add(cat);
    entryCatsByDistance.set(base, set);
  }

  interface WaveSeed {
    key: string;
    label: string;
    waveKey: string;
    distance: string;
    entryCategory?: RaceEntryCategory;
  }

  const seeds = new Map<string, WaveSeed>();
  const addSeed = (distance: string, entryCategory?: RaceEntryCategory) => {
    const cleanDist = distance.trim();
    if (!cleanDist) return;
    const cat = entryCategory ?? 'solo';
    const catsForDist = entryCatsByDistance.get(cleanDist);
    const showCategorySuffix = cat !== 'solo' || (catsForDist ? catsForDist.size > 1 : false);
    const waveKey = `${cleanDist} ${cat === 'duo' ? 'Duo' : cat === 'trio' ? 'Trio' : cat === 'group' ? 'Group' : 'Solo'}`;
    const label = showCategorySuffix ? waveKey : cleanDist;
    const normKey = `${cleanDist.toUpperCase()}|${cat}`;
    if (!seeds.has(normKey)) {
      seeds.set(normKey, {
        key: normKey,
        label,
        waveKey,
        distance: cleanDist,
        entryCategory: cat,
      });
    }
  };

  for (const dist of race.distances || []) {
    const clean = dist.label.trim();
    if (!clean) continue;
    const cats = entryCatsByDistance.get(clean);
    if (cats && cats.size > 0) {
      for (const cat of cats) addSeed(clean, cat);
    } else {
      addSeed(clean, 'solo');
    }
  }

  for (const runner of runners) {
    if (!runner.distance?.trim()) continue;
    addSeed(runner.distance.trim(), runnerEntryCategory(runner));
  }

  for (const waveKey of Object.keys(race.waveStartTimes || {})) {
    const base = extractBaseDistance(waveKey);
    const cat = extractEntryCategory(waveKey) ?? 'solo';
    addSeed(base, cat);
  }

  // Fallback for legacy races with no configured distances and no runners yet.
  if (seeds.size === 0 && race.gunStartTime) {
    seeds.set('ALL|solo', {
      key: 'ALL|solo',
      label: 'Race',
      waveKey: 'Race',
      distance: 'Race',
      entryCategory: 'solo',
    });
  }

  return [...seeds.values()]
    .map((seed): WaveClockEntry => {
      const resolvedStart = getWaveStartTime(race, seed.distance, seed.entryCategory);
      const startMs = resolvedStart ? Date.parse(resolvedStart) : Number.NaN;
      const hasValidStart = Number.isFinite(startMs);
      const settings = resolveWaveTimingSettings(race, seed.waveKey);
      const readinessPhase = resolveWaveReadinessPhase(resolvedStart, settings, nowMs);
      if (!hasValidStart) {
        return {
          ...seed,
          status: 'standby',
          readinessPhase,
          deltaMs: 0,
          displayClock: 'Standby',
        };
      }
      if (startMs > nowMs) {
        const remaining = startMs - nowMs;
        return {
          ...seed,
          startTime: resolvedStart,
          startMs,
          status: 'scheduled',
          readinessPhase,
          deltaMs: remaining,
          displayClock: formatCountdownClock(remaining),
        };
      }
      const elapsed = nowMs - startMs;
      return {
        ...seed,
        startTime: resolvedStart,
        startMs,
        status: 'live',
        readinessPhase,
        deltaMs: elapsed,
        displayClock: formatElapsedHms(elapsed),
      };
    })
    .sort((a, b) => {
      const kmA = parseDistanceKmSort(a.distance, race.distances);
      const kmB = parseDistanceKmSort(b.distance, race.distances);
      if (kmA !== kmB) return kmA - kmB;
      return a.label.localeCompare(b.label, undefined, { numeric: true });
    });
}

export function normalizeWaveKeyForRunner(runner: Pick<RunnerProfile, 'distance' | 'entryCategory'>): string {
  return runnerWaveLabel(runner);
}

/** Keeps at most one lightweight stub per unique (distance, entryCategory) wave for 1,000+ runner races. */
export function dedupeWaveClockRunnerStubs(
  runners: readonly Pick<RunnerProfile, 'distance' | 'entryCategory'>[],
): Array<Pick<RunnerProfile, 'distance' | 'entryCategory'>> {
  if (runners.length === 0) return [];
  const seen = new Set<string>();
  const stubs: Array<Pick<RunnerProfile, 'distance' | 'entryCategory'>> = [];
  for (const runner of runners) {
    const dist = (runner.distance || '').trim();
    if (!dist) continue;
    const cat = runnerEntryCategory(runner);
    const key = `${dist}|${cat}`;
    if (seen.has(key)) continue;
    seen.add(key);
    stubs.push({ distance: dist, entryCategory: cat });
  }
  return stubs;
}

const HEADER_CLOCK_PRIORITY: Record<WaveClockStatus, number> = {
  live: 0,
  scheduled: 1,
  standby: 2,
};

export function selectHeaderWaveClocks(
  entries: readonly WaveClockEntry[],
  maxVisible = 2,
): { visible: WaveClockEntry[]; overflowCount: number } {
  if (entries.length === 0) {
    return { visible: [], overflowCount: 0 };
  }
  const safeCap = Math.max(0, Math.floor(maxVisible));
  const sorted = [...entries].sort((a, b) => {
    const rankDiff = HEADER_CLOCK_PRIORITY[a.status] - HEADER_CLOCK_PRIORITY[b.status];
    if (rankDiff !== 0) return rankDiff;
    if (a.status === 'scheduled' && b.status === 'scheduled') {
      return a.deltaMs - b.deltaMs;
    }
    return 0;
  });
  const visible = sorted.slice(0, safeCap);
  return {
    visible,
    overflowCount: Math.max(0, entries.length - visible.length),
  };
}
