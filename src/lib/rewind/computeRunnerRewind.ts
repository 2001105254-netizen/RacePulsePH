import { computeRunXpBreakdown } from '../badges/progression';
import type {
  AthleteProgression,
  AthleteRankTitle,
  BadgeDefinition,
  BadgeTier,
  UserBadgeAward,
} from '../badges/types';
import type { RecordedRunSummary } from '../runs/types';

export type RewindTimeframe = 'month' | 'year' | 'all_time';

export type RunningArchetype =
  | 'Dawn Pacer'
  | 'Morning Strider'
  | 'Midday Grinder'
  | 'Sunset Chaser'
  | 'Night Runner';

export interface RewindSlideStat {
  label: string;
  value: string;
}

export interface RewindSlide {
  id: 'volume' | 'speed' | 'archipelago' | 'prestige';
  kicker: string;
  title: string;
  headlineStat: string;
  subtitle: string;
  stats: RewindSlideStat[];
}

export interface RunnerRewindSummary {
  timeframe: RewindTimeframe;
  periodLabel: string;
  totalRuns: number;
  totalDistanceKm: number;
  totalElevationM: number;
  totalMovingMinutes: number;
  estimatedPeriodXp: number;
  level: number;
  totalXp: number;
  rankTitle: AthleteRankTitle;
  badgesEarnedCount: number;
  rarestTier: BadgeTier | null;
  runningArchetype: RunningArchetype;
  fastest1kPaceSec: number | null;
  fastest5kPaceSec: number | null;
  longestRunKm: number;
  highestXpRun: {
    runId: string;
    title: string;
    xp: number;
  } | null;
  islandGroupsExplored: Array<'Luzon' | 'Visayas' | 'Mindanao'>;
  elevationLandmark: {
    name: string;
    elevationM: number;
  } | null;
  slides: RewindSlide[];
}

const PH_PEAKS: readonly { name: string; elevationM: number }[] = [
  { name: 'Mt. Apo', elevationM: 2954 },
  { name: 'Mt. Pulag', elevationM: 2922 },
  { name: 'Mt. Makiling', elevationM: 1090 },
  { name: 'Mt. Pico de Loro', elevationM: 664 },
];

const TIER_ORDER: readonly BadgeTier[] = [
  'common',
  'rare',
  'special',
  'epic',
  'legendary',
  'alamat',
];

function getPhtDateParts(isoString: string): { year: string; month: string; hour: number } | null {
  const ms = Date.parse(isoString);
  if (!Number.isFinite(ms)) return null;
  const shifted = new Date(ms + 8 * 60 * 60 * 1000);
  const year = String(shifted.getUTCFullYear());
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const hour = shifted.getUTCHours();
  return { year, month, hour };
}

function classifyArchetype(runs: readonly RecordedRunSummary[]): RunningArchetype {
  if (runs.length === 0) return 'Dawn Pacer';
  const buckets: Record<RunningArchetype, number> = {
    'Dawn Pacer': 0,
    'Morning Strider': 0,
    'Midday Grinder': 0,
    'Sunset Chaser': 0,
    'Night Runner': 0,
  };
  for (const r of runs) {
    const parts = getPhtDateParts(r.startedAt || r.finishedAt || r.createdAt);
    const hour = parts ? parts.hour : 6;
    if (hour >= 4 && hour < 7) buckets['Dawn Pacer'] += 1;
    else if (hour >= 7 && hour < 11) buckets['Morning Strider'] += 1;
    else if (hour >= 11 && hour < 16) buckets['Midday Grinder'] += 1;
    else if (hour >= 16 && hour < 19) buckets['Sunset Chaser'] += 1;
    else buckets['Night Runner'] += 1;
  }
  let best: RunningArchetype = 'Dawn Pacer';
  let maxCount = -1;
  for (const key of Object.keys(buckets) as RunningArchetype[]) {
    if (buckets[key] > maxCount) {
      maxCount = buckets[key];
      best = key;
    }
  }
  return best;
}

function formatPaceCompact(sec: number | null): string {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec <= 0) return '--:-- /km';
  const rounded = Math.round(sec);
  const mins = Math.floor(rounded / 60);
  const rem = rounded % 60;
  return `${mins}:${String(rem).padStart(2, '0')} /km`;
}

export function computeRunnerRewind({
  runs,
  progression,
  awards,
  badges = [],
  timeframe = 'month',
  nowIso = new Date().toISOString(),
}: {
  runs: readonly RecordedRunSummary[];
  progression: AthleteProgression;
  awards: readonly UserBadgeAward[];
  badges?: readonly BadgeDefinition[];
  timeframe?: RewindTimeframe;
  nowIso?: string;
}): RunnerRewindSummary {
  const nowParts = getPhtDateParts(nowIso) ?? { year: '2026', month: '12', hour: 6 };
  const currentMonthKey = `${nowParts.year}-${nowParts.month}`;
  const periodLabel =
    timeframe === 'month'
      ? `Month ${currentMonthKey}`
      : timeframe === 'year'
        ? `Year ${nowParts.year}`
        : 'All-Time Journey';

  const matchesTimeframe = (iso: string): boolean => {
    if (timeframe === 'all_time') return true;
    const parts = getPhtDateParts(iso);
    if (!parts) return false;
    if (timeframe === 'year') return parts.year === nowParts.year;
    return `${parts.year}-${parts.month}` === currentMonthKey;
  };

  const verifiedRuns = runs.filter(
    (r) =>
      r &&
      r.verificationStatus === 'verified' &&
      matchesTimeframe(r.startedAt || r.finishedAt || r.createdAt),
  );
  const filteredAwards = awards.filter((a) => matchesTimeframe(a.earnedAt));

  let totalDistanceM = 0;
  let totalElevationM = 0;
  let totalMovingMs = 0;
  let estimatedPeriodXp = 0;
  let fastest1kPaceSec: number | null = null;
  let fastest5kPaceSec: number | null = null;
  let longestRunKm = 0;
  let highestXpRun: { runId: string; title: string; xp: number } | null = null;
  const islands = new Set<'Luzon' | 'Visayas' | 'Mindanao'>();

  for (const run of verifiedRuns) {
    const distM = Number.isFinite(run.distanceM) && run.distanceM > 0 ? run.distanceM : 0;
    const eleM = Number.isFinite(run.elevationGainM) && run.elevationGainM > 0 ? run.elevationGainM : 0;
    const movMs = Number.isFinite(run.movingTimeMs) && run.movingTimeMs > 0 ? run.movingTimeMs : 0;
    totalDistanceM += distM;
    totalElevationM += eleM;
    totalMovingMs += movMs;

    const km = Number((distM / 1000).toFixed(2));
    if (km > longestRunKm) longestRunKm = km;

    const xpBreakdown = computeRunXpBreakdown(run);
    estimatedPeriodXp += xpBreakdown.totalXp;
    if (!highestXpRun || xpBreakdown.totalXp > highestXpRun.xp) {
      highestXpRun = {
        runId: run.runId,
        title: run.title || 'Verified Run',
        xp: xpBreakdown.totalXp,
      };
    }

    const eff1k = run.fastestEfforts?.best1kPaceSec;
    if (typeof eff1k === 'number' && Number.isFinite(eff1k) && eff1k > 0) {
      if (fastest1kPaceSec === null || eff1k < fastest1kPaceSec) fastest1kPaceSec = eff1k;
    }
    const eff5k = run.fastestEfforts?.best5kPaceSec ?? (distM >= 4999.95 ? run.avgPaceSecPerKm : null);
    if (typeof eff5k === 'number' && Number.isFinite(eff5k) && eff5k > 0) {
      if (fastest5kPaceSec === null || eff5k < fastest5kPaceSec) fastest5kPaceSec = eff5k;
    }

    if (Array.isArray(run.islandGroups)) {
      for (const g of run.islandGroups) {
        if (g === 'Luzon' || g === 'Visayas' || g === 'Mindanao') islands.add(g);
      }
    }
  }

  for (const a of filteredAwards) {
    estimatedPeriodXp += Math.max(0, Math.floor(Number(a.xpAwarded) || 0));
  }

  const badgesById = new Map(badges.map((b) => [b.badgeId, b]));
  let rarestTier: BadgeTier | null = null;
  let rarestRank = -1;
  for (const a of filteredAwards) {
    const tier = a.tier ?? badgesById.get(a.badgeId)?.tier ?? 'common';
    const rank = TIER_ORDER.indexOf(tier);
    if (rank > rarestRank) {
      rarestRank = rank;
      rarestTier = tier;
    }
  }

  const roundedDistKm = Number((totalDistanceM / 1000).toFixed(2));
  const roundedEleM = Math.round(totalElevationM);
  const totalMovingMinutes = Math.round(totalMovingMs / 60_000);
  const runningArchetype = classifyArchetype(verifiedRuns);
  const islandGroupsExplored = (['Luzon', 'Visayas', 'Mindanao'] as const).filter((g) =>
    islands.has(g),
  );
  const elevationLandmark =
    PH_PEAKS.find((p) => roundedEleM >= p.elevationM) ?? null;

  const slides: RewindSlide[] = [];

  if (verifiedRuns.length > 0) {
    slides.push({
      id: 'volume',
      kicker: periodLabel,
      title: `You ran as a ${runningArchetype}`,
      headlineStat: `${roundedDistKm.toFixed(1)} km`,
      subtitle: `${verifiedRuns.length} verified ${verifiedRuns.length === 1 ? 'run' : 'runs'} logged in ${totalMovingMinutes} moving minutes.`,
      stats: [
        { label: 'Verified Runs', value: `${verifiedRuns.length}` },
        { label: 'Longest Run', value: `${longestRunKm.toFixed(2)} km` },
        { label: 'Period XP', value: `+${estimatedPeriodXp.toLocaleString('en-US')} XP` },
      ],
    });
  }

  if (fastest1kPaceSec !== null || fastest5kPaceSec !== null || highestXpRun) {
    slides.push({
      id: 'speed',
      kicker: 'Speed & Effort',
      title: highestXpRun ? `Top Session: ${highestXpRun.title}` : 'Best Verified Pace',
      headlineStat:
        fastest5kPaceSec !== null
          ? formatPaceCompact(fastest5kPaceSec)
          : fastest1kPaceSec !== null
            ? formatPaceCompact(fastest1kPaceSec)
            : `+${highestXpRun?.xp ?? 0} XP`,
      subtitle:
        fastest5kPaceSec !== null
          ? 'Your fastest verified 5K pace effort in this window.'
          : 'Your sharpest verified speed highlight.',
      stats: [
        ...(fastest1kPaceSec !== null
          ? [{ label: 'Fastest 1K Split', value: formatPaceCompact(fastest1kPaceSec) }]
          : []),
        ...(fastest5kPaceSec !== null
          ? [{ label: 'Best 5K Effort', value: formatPaceCompact(fastest5kPaceSec) }]
          : []),
        ...(highestXpRun
          ? [{ label: 'Highest XP Run', value: `+${highestXpRun.xp} XP` }]
          : []),
      ],
    });
  }

  if (roundedEleM > 0 || islandGroupsExplored.length > 0) {
    slides.push({
      id: 'archipelago',
      kicker: 'Archipelago & Climb',
      title: elevationLandmark
        ? `Climbed past ${elevationLandmark.name}`
        : 'Philippine Roads & Trails',
      headlineStat: `+${roundedEleM.toLocaleString('en-US')} m`,
      subtitle: elevationLandmark
        ? `Your verified elevation gain passes ${elevationLandmark.name} (${elevationLandmark.elevationM.toLocaleString('en-US')} m).`
        : 'Every meter climbed builds strength and extra XP.',
      stats: [
        {
          label: 'Islands Explored',
          value: islandGroupsExplored.length > 0 ? islandGroupsExplored.join(', ') : 'Local Loop',
        },
        { label: 'Climb XP', value: `+${Math.floor(totalElevationM / 10)} XP` },
      ],
    });
  }

  slides.push({
    id: 'prestige',
    kicker: 'Prestige & Trophies',
    title: `Level ${progression.level} · ${progression.rankTitle}`,
    headlineStat: `${progression.totalXp.toLocaleString('en-US')} XP`,
    subtitle: `${progression.badgesCount} trophies earned · ${progression.runStreakWeeks}-week PHT streak.`,
    stats: [
      { label: 'Current Rank', value: progression.rankTitle },
      { label: 'New Trophies', value: `${filteredAwards.length}` },
      { label: 'Rarest Tier', value: rarestTier ? rarestTier.toUpperCase() : 'PACER' },
    ],
  });

  return {
    timeframe,
    periodLabel,
    totalRuns: verifiedRuns.length,
    totalDistanceKm: roundedDistKm,
    totalElevationM: roundedEleM,
    totalMovingMinutes,
    estimatedPeriodXp,
    level: progression.level,
    totalXp: progression.totalXp,
    rankTitle: progression.rankTitle,
    badgesEarnedCount: filteredAwards.length,
    rarestTier,
    runningArchetype,
    fastest1kPaceSec,
    fastest5kPaceSec,
    longestRunKm,
    highestXpRun,
    islandGroupsExplored,
    elevationLandmark,
    slides,
  };
}
