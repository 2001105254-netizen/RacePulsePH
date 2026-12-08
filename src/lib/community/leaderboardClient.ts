import type {
  AthleteProgression,
  AthleteRankTitle,
  PinnedBadgeSnapshot,
} from '../badges/types';
import { createCommunityRequestId, postCommunityApiJson } from '../runs/communityRunsClient';

function readDevSessionJson<T>(key: string): T[] | null {
  if (!import.meta.env.DEV || typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(key);
    if (raw === null) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : null;
  } catch {
    return null;
  }
}

function writeDevSessionJson<T>(key: string, items: T[]): void {
  if (!import.meta.env.DEV || typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(key, JSON.stringify(items));
  } catch {
    // Ignore storage quota errors in dev fixtures.
  }
}

export type LeaderboardBoardMode =
  | 'fastest_km'
  | 'total_distance'
  | 'total_elevation'
  | 'overall_level';
export type FastestKmCategory =
  | '1k'
  | '3k'
  | '5k'
  | '10k'
  | '15k'
  | '16k'
  | '21k'
  | '32k'
  | '42k'
  | '50k'
  | '100k';
export type LeaderboardTimeframe = 'month' | 'all_time';
export type LeaderboardScope =
  | 'all_ph'
  | 'Luzon'
  | 'Visayas'
  | 'Mindanao'
  | 'friends'
  | 'club';
export type LeaderboardDivisionFilter = 'all' | 'open' | 'male' | 'female';
export type LeaderboardProfileDivision = 'open' | 'male' | 'female';
export type LeaderboardAgeGroupFilter =
  | 'all'
  | 'u18'
  | '18-29'
  | '30-39'
  | '40-49'
  | '50-59'
  | '60-69'
  | '70+';
export type LeaderboardProfileAgeGroup =
  | 'unspecified'
  | 'u18'
  | '18-29'
  | '30-39'
  | '40-49'
  | '50-59'
  | '60-69'
  | '70+';

export interface OfficialRaceHighlightSnapshot {
  raceId: string;
  raceName: string;
  raceDate: string;
  distance: string;
  rank: number;
  finishTime: string;
  paceSecPerKm: number;
}

export interface LeaderboardEntry {
  rank: number;
  uid: string;
  displayName: string;
  username?: string;
  photoURL?: string;
  primaryClubId: string | null;
  primaryClubName: string;
  primaryClubVerified?: boolean;
  islandGroups: string[];
  division: LeaderboardProfileDivision;
  ageGroup?: LeaderboardProfileAgeGroup;
  sourceType?: 'gps_run' | 'official_race' | 'hybrid';
  isOfficialAthlete?: boolean;
  verifiedRaceFinishes?: number;
  officialPodiums?: number;
  officialRaceHighlights?: OfficialRaceHighlightSnapshot[];
  level: number;
  totalXp: number;
  rankTitle: AthleteRankTitle;
  badgesCount: number;
  pinnedBadges: PinnedBadgeSnapshot[];
  paceSecPerKm?: number | null;
  totalDistanceM?: number | null;
  totalElevationGainM?: number | null;
  monthXp?: number;
  formattedMetric: string;
  runId?: string | null;
  value: number | null;
}

export interface LeaderboardStanding {
  ranked: boolean;
  rank: number | null;
  value: number | null;
  formattedValue: string;
  optIn: boolean;
  division: LeaderboardProfileDivision;
  ageGroup?: LeaderboardProfileAgeGroup;
  gapToNext: string | null;
  entry: LeaderboardEntry | null;
}

export interface LeaderboardQueryParams {
  board?: LeaderboardBoardMode;
  category?: FastestKmCategory;
  timeframe?: LeaderboardTimeframe;
  scope?: LeaderboardScope;
  clubId?: string;
  division?: LeaderboardDivisionFilter;
  ageGroup?: LeaderboardAgeGroupFilter;
  limit?: number;
}

export interface LeaderboardQueryResponse {
  board: LeaderboardBoardMode;
  category?: FastestKmCategory;
  timeframe: LeaderboardTimeframe;
  scope: LeaderboardScope;
  clubId?: string;
  division: LeaderboardDivisionFilter;
  ageGroup?: LeaderboardAgeGroupFilter;
  monthKey: string;
  entries: LeaderboardEntry[];
  myStanding: LeaderboardStanding;
  generatedAt: string;
}

export interface LeaderboardPreferencesResponse {
  leaderboardOptIn: boolean;
  division: LeaderboardProfileDivision;
  ageGroup?: LeaderboardProfileAgeGroup;
  updatedAt: string;
}

export interface PinAthleteBadgesResponse {
  pinnedBadgeIds: string[];
  pinnedBadges: PinnedBadgeSnapshot[];
  progression: AthleteProgression;
}

const E2E_LEADERBOARD_PREF_KEY = 'racepulse_e2e_leaderboard_prefs';
const E2E_PINNED_BADGES_KEY = 'racepulse_e2e_pinned_badges';

function formatDevPace(sec: number): string {
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${mins}:${String(rem).padStart(2, '0')} /km`;
}

function formatDevDistance(distanceM: number): string {
  if (distanceM >= 1000) {
    return `${(distanceM / 1000).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km`;
  }
  return `${Math.round(distanceM)} m`;
}

function formatDevElevation(gainM: number): string {
  return `${Math.round(gainM).toLocaleString('en-US')} m`;
}

const VALID_DEV_AGE_GROUPS: readonly LeaderboardProfileAgeGroup[] = [
  'unspecified',
  'u18',
  '18-29',
  '30-39',
  '40-49',
  '50-59',
  '60-69',
  '70+',
];

export function isDevLeaderboardFixtureUid(uid: string): boolean {
  return Boolean(import.meta.env.DEV && uid.startsWith('e2e-'));
}

export function readDevLeaderboardPreferences(): {
  leaderboardOptIn: boolean;
  division: LeaderboardProfileDivision;
  ageGroup: LeaderboardProfileAgeGroup;
} {
  const raw = readDevSessionJson<{
    leaderboardOptIn?: boolean;
    division?: LeaderboardProfileDivision;
    ageGroup?: LeaderboardProfileAgeGroup;
  }>(E2E_LEADERBOARD_PREF_KEY);
  const first = Array.isArray(raw) ? raw[0] : raw;
  const ageGroup =
    first?.ageGroup && VALID_DEV_AGE_GROUPS.includes(first.ageGroup) ? first.ageGroup : '18-29';
  return {
    leaderboardOptIn: first?.leaderboardOptIn !== false,
    division:
      first?.division === 'male' || first?.division === 'female' ? first.division : 'open',
    ageGroup,
  };
}

export function buildDevLeaderboardQueryFixture(
  uid: string,
  params: LeaderboardQueryParams = {},
  progression?: AthleteProgression,
): LeaderboardQueryResponse {
  const board = params.board ?? 'fastest_km';
  const category = params.category ?? '5k';
  const timeframe = params.timeframe ?? 'all_time';
  const scope = params.scope ?? 'all_ph';
  const division = params.division ?? 'all';
  const ageGroup = params.ageGroup ?? 'all';
  const prefs = readDevLeaderboardPreferences();

  const rawRunners = [
    {
      uid: 'official_marky_llandres',
      displayName: 'MARKY LLANDRES',
      username: undefined,
      primaryClubId: 'loud_clear',
      primaryClubName: 'Loud & Clear',
      primaryClubVerified: true,
      islandGroups: ['Mindanao'],
      division: 'male' as const,
      ageGroup: '18-29' as LeaderboardProfileAgeGroup,
      sourceType: 'official_race' as const,
      isOfficialAthlete: true,
      verifiedRaceFinishes: 2,
      officialPodiums: 2,
      officialRaceHighlights: [
        {
          raceId: 'race_1792419020054',
          raceName: 'DABEST SUMILAO TRAIL RUN 2026',
          raceDate: '2026-10-25',
          distance: '18K Solo',
          rank: 1,
          finishTime: '01:35:32',
          paceSecPerKm: 318.4,
        },
        {
          raceId: 'race_1789483559427',
          raceName: 'PERSEVERE RUN 2026',
          raceDate: '2026-09-19',
          distance: '10K Solo',
          rank: 1,
          finishTime: '00:36:55',
          paceSecPerKm: 221.5,
        },
      ],
      level: 1,
      totalXp: 0,
      rankTitle: 'Pacer' as const,
      badgesCount: 0,
      monthXp: 0,
      totalDistanceM: 28_000,
      monthDistanceM: 28_000,
      totalElevationGainM: 0,
      monthElevationGainM: 0,
      paces: {
        '1k': 221.5,
        '3k': 221.5,
        '5k': 221.5,
        '10k': 221.5,
        '15k': 318.4,
        '16k': 318.4,
        '21k': null,
        '32k': null,
        '42k': null,
        '50k': null,
        '100k': null,
      },
      pinnedBadges: [],
    },
    {
      uid: 'e2e-marky',
      displayName: 'Marky Santos',
      username: 'marky_tempo',
      primaryClubId: 'manila_sunrise_pacers',
      primaryClubName: 'Manila Sunrise Pacers',
      islandGroups: ['Luzon'],
      division: 'male' as const,
      ageGroup: '30-39' as LeaderboardProfileAgeGroup,
      level: 9,
      totalXp: 3980,
      rankTitle: 'Trail Blazer' as const,
      badgesCount: 8,
      monthXp: 540,
      totalDistanceM: 184_000,
      monthDistanceM: 64_500,
      totalElevationGainM: 3420,
      monthElevationGainM: 1210,
      paces: {
        '1k': 235,
        '3k': 255,
        '5k': 270,
        '10k': 286,
        '15k': 294,
        '16k': 297,
        '21k': 302,
        '32k': 312,
        '42k': 320,
        '50k': 338,
        '100k': null,
      },
      pinnedBadges: [
        {
          badgeId: 'ten_k_club',
          name: '10K Club',
          tier: 'special' as const,
          emblemId: 'trophy-crest' as const,
          primaryColor: '#DC2626',
          secondaryColor: '#FBBF24',
          borderStyle: 'ribbon-medal' as const,
        },
      ],
    },
    {
      uid: 'e2e-friend-1',
      displayName: 'Maya Santos',
      username: 'maya_pacers',
      primaryClubId: 'manila_sunrise_pacers',
      primaryClubName: 'Manila Sunrise Pacers',
      islandGroups: ['Luzon', 'Visayas'],
      division: 'female' as const,
      ageGroup: '18-29' as LeaderboardProfileAgeGroup,
      level: 11,
      totalXp: 5120,
      rankTitle: 'Marathoner' as const,
      badgesCount: 12,
      monthXp: 610,
      totalDistanceM: 212_000,
      monthDistanceM: 71_000,
      totalElevationGainM: 4180,
      monthElevationGainM: 1560,
      paces: {
        '1k': 248,
        '3k': 268,
        '5k': 282,
        '10k': 295,
        '15k': 302,
        '16k': 305,
        '21k': 312,
        '32k': 324,
        '42k': 330,
        '50k': null,
        '100k': null,
      },
      pinnedBadges: [
        {
          badgeId: 'manila_half_finisher',
          name: 'Half Marathoner',
          tier: 'epic' as const,
          emblemId: 'laurel-crown' as const,
          primaryColor: '#10B981',
          secondaryColor: '#A3E635',
          borderStyle: 'laurel-wreath' as const,
        },
      ],
    },
    {
      uid: 'e2e-cebu-1',
      displayName: 'Carlo Abella',
      username: 'carlo_cebu',
      primaryClubId: 'cebu_hill_striders',
      primaryClubName: 'Cebu Hill Striders',
      islandGroups: ['Visayas'],
      division: 'male' as const,
      ageGroup: '40-49' as LeaderboardProfileAgeGroup,
      level: 15,
      totalXp: 10850,
      rankTitle: 'Ultra Strider' as const,
      badgesCount: 16,
      monthXp: 780,
      totalDistanceM: 345_000,
      monthDistanceM: 118_000,
      totalElevationGainM: 8920,
      monthElevationGainM: 2950,
      paces: {
        '1k': 228,
        '3k': 246,
        '5k': 262,
        '10k': 279,
        '15k': 287,
        '16k': 289,
        '21k': 294,
        '32k': 304,
        '42k': 310,
        '50k': 326,
        '100k': 378,
      },
      pinnedBadges: [],
    },
    {
      uid: 'e2e-davao-1',
      displayName: 'Trixie Navarro',
      username: 'trixie_trail',
      primaryClubId: 'davao_ridge_club',
      primaryClubName: 'Davao Ridge Club',
      islandGroups: ['Mindanao'],
      division: 'female' as const,
      ageGroup: '50-59' as LeaderboardProfileAgeGroup,
      level: 7,
      totalXp: 2450,
      rankTitle: 'Trail Blazer' as const,
      badgesCount: 6,
      monthXp: 420,
      totalDistanceM: 129_500,
      monthDistanceM: 42_000,
      totalElevationGainM: 5110,
      monthElevationGainM: 1840,
      paces: {
        '1k': 256,
        '3k': 276,
        '5k': 292,
        '10k': 308,
        '15k': 315,
        '16k': 318,
        '21k': 325,
        '32k': 336,
        '42k': 345,
        '50k': 365,
        '100k': null,
      },
      pinnedBadges: [],
    },
    {
      uid: 'e2e-youth-1',
      displayName: 'Liam Villanueva',
      username: 'liam_u18',
      primaryClubId: 'manila_sunrise_pacers',
      primaryClubName: 'Manila Sunrise Pacers',
      islandGroups: ['Luzon'],
      division: 'open' as const,
      ageGroup: 'u18' as LeaderboardProfileAgeGroup,
      level: 5,
      totalXp: 1350,
      rankTitle: 'Road Runner' as const,
      badgesCount: 5,
      monthXp: 340,
      totalDistanceM: 68_000,
      monthDistanceM: 28_000,
      totalElevationGainM: 940,
      monthElevationGainM: 380,
      paces: {
        '1k': 239,
        '3k': 258,
        '5k': 274,
        '10k': 291,
        '15k': null,
        '16k': null,
        '21k': null,
        '32k': null,
        '42k': null,
        '50k': null,
        '100k': null,
      },
      pinnedBadges: [],
    },
    {
      uid: 'e2e-masters-1',
      displayName: 'Lolo Benigno Reyes',
      username: 'benigno_60',
      primaryClubId: 'cebu_hill_striders',
      primaryClubName: 'Cebu Hill Striders',
      islandGroups: ['Visayas'],
      division: 'male' as const,
      ageGroup: '60-69' as LeaderboardProfileAgeGroup,
      level: 10,
      totalXp: 4400,
      rankTitle: 'Marathoner' as const,
      badgesCount: 9,
      monthXp: 490,
      totalDistanceM: 196_000,
      monthDistanceM: 52_000,
      totalElevationGainM: 3650,
      monthElevationGainM: 920,
      paces: {
        '1k': 265,
        '3k': 285,
        '5k': 302,
        '10k': 316,
        '15k': 324,
        '16k': 328,
        '21k': 336,
        '32k': 348,
        '42k': 360,
        '50k': 385,
        '100k': null,
      },
      pinnedBadges: [],
    },
    {
      uid,
      displayName: 'E2E Runner',
      username: 'e2erunner',
      primaryClubId: 'manila_sunrise_pacers',
      primaryClubName: 'Manila Sunrise Pacers',
      islandGroups: ['Luzon'],
      division: prefs.division,
      ageGroup: prefs.ageGroup,
      level: progression?.level ?? 4,
      totalXp: progression?.totalXp ?? 720,
      rankTitle: progression?.rankTitle ?? 'Road Runner',
      badgesCount: progression?.badgesCount ?? 4,
      monthXp: 280,
      totalDistanceM: 54_000,
      monthDistanceM: 21_500,
      totalElevationGainM: 1120,
      monthElevationGainM: 490,
      paces: {
        '1k': 252,
        '3k': 272,
        '5k': 289,
        '10k': 304,
        '15k': 312,
        '16k': 315,
        '21k': 321,
        '32k': null,
        '42k': null,
        '50k': null,
        '100k': null,
      },
      pinnedBadges: progression?.pinnedBadges ?? [],
    },
  ];

  const monthOffset = timeframe === 'month' ? 2 : 0;
  const filtered = rawRunners.filter((r) => {
    if (r.uid === uid && !prefs.leaderboardOptIn) return false;
    if (division !== 'all' && r.division !== division) return false;
    if (ageGroup !== 'all' && r.ageGroup !== ageGroup) return false;
    if (scope === 'friends') return r.uid === uid || r.uid === 'e2e-friend-1';
    if (scope === 'club') return r.primaryClubId === 'manila_sunrise_pacers';
    if (scope === 'Luzon' || scope === 'Visayas' || scope === 'Mindanao') {
      return r.islandGroups.includes(scope);
    }
    return true;
  });

  const sorted = [...filtered]
    .filter((r) => (board === 'fastest_km' ? r.paces[category] !== null : true))
    .sort((a, b) => {
      if (board === 'fastest_km') {
        const av = (a.paces[category] ?? 9999) + monthOffset;
        const bv = (b.paces[category] ?? 9999) + monthOffset;
        return av - bv;
      }
      if (board === 'total_distance') {
        const ad = timeframe === 'month' ? a.monthDistanceM : a.totalDistanceM;
        const bd = timeframe === 'month' ? b.monthDistanceM : b.totalDistanceM;
        return bd - ad;
      }
      if (board === 'total_elevation') {
        const ae = timeframe === 'month' ? a.monthElevationGainM : a.totalElevationGainM;
        const be = timeframe === 'month' ? b.monthElevationGainM : b.totalElevationGainM;
        return be - ae;
      }
      if (timeframe === 'month') return b.monthXp - a.monthXp;
      return b.level - a.level || b.totalXp - a.totalXp;
    });

  const entries: LeaderboardEntry[] = sorted.map((r, i) => {
    const rawPace = r.paces[category];
    const paceSecPerKm = rawPace !== null ? rawPace + monthOffset : null;
    const distVal = timeframe === 'month' ? r.monthDistanceM : r.totalDistanceM;
    const elevVal = timeframe === 'month' ? r.monthElevationGainM : r.totalElevationGainM;
    return {
      rank: i + 1,
      uid: r.uid,
      displayName: r.displayName,
      username: r.username,
      primaryClubId: r.primaryClubId,
      primaryClubName: r.primaryClubName,
      primaryClubVerified:
        Boolean((r as { primaryClubVerified?: boolean }).primaryClubVerified) ||
        r.primaryClubId === 'manila_sunrise_pacers',
      islandGroups: r.islandGroups,
      division: r.division,
      ageGroup: r.ageGroup,
      sourceType: (r as { sourceType?: 'gps_run' | 'official_race' | 'hybrid' }).sourceType ?? 'gps_run',
      isOfficialAthlete: Boolean((r as { isOfficialAthlete?: boolean }).isOfficialAthlete),
      verifiedRaceFinishes: (r as { verifiedRaceFinishes?: number }).verifiedRaceFinishes ?? 0,
      officialPodiums: (r as { officialPodiums?: number }).officialPodiums ?? 0,
      officialRaceHighlights:
        (r as { officialRaceHighlights?: OfficialRaceHighlightSnapshot[] }).officialRaceHighlights ?? [],
      level: r.level,
      totalXp: r.totalXp,
      rankTitle: r.rankTitle,
      badgesCount: r.badgesCount,
      pinnedBadges: r.pinnedBadges,
      ...(board === 'fastest_km'
        ? {
            paceSecPerKm,
            formattedMetric: paceSecPerKm !== null ? formatDevPace(paceSecPerKm) : '--:-- /km',
            runId: `run_${r.uid}_${category}`,
            value: paceSecPerKm,
          }
        : board === 'total_distance'
          ? {
              totalDistanceM: distVal,
              formattedMetric: formatDevDistance(distVal),
              value: distVal,
            }
          : board === 'total_elevation'
            ? {
                totalElevationGainM: elevVal,
                formattedMetric: formatDevElevation(elevVal),
                value: elevVal,
              }
            : {
                monthXp: r.monthXp,
                formattedMetric:
                  timeframe === 'month'
                    ? `+${r.monthXp.toLocaleString('en-US')} XP`
                    : `Lv ${r.level} · ${r.totalXp.toLocaleString('en-US')} XP`,
                value: timeframe === 'month' ? r.monthXp : r.totalXp,
              }),
    };
  });

  const myIdx = entries.findIndex((e) => e.uid === uid);
  const myEntry = myIdx >= 0 ? entries[myIdx] : null;
  const aboveEntry = myIdx > 0 ? entries[myIdx - 1] : null;
  let gapToNext: string | null = null;
  if (myEntry) {
    if (myEntry.rank === 1) {
      gapToNext = 'Leading this board right now';
    } else if (aboveEntry && board === 'fastest_km' && myEntry.paceSecPerKm && aboveEntry.paceSecPerKm) {
      gapToNext = `${Math.max(1, Math.round(myEntry.paceSecPerKm - aboveEntry.paceSecPerKm))}s/km faster to reach #${myEntry.rank - 1}`;
    } else if (aboveEntry && board === 'total_distance') {
      const diffM = Math.max(100, Math.round((aboveEntry.value ?? 0) - (myEntry.value ?? 0)));
      gapToNext = `${formatDevDistance(diffM)} more to reach #${myEntry.rank - 1}`;
    } else if (aboveEntry && board === 'total_elevation') {
      const diffGain = Math.max(1, Math.round((aboveEntry.value ?? 0) - (myEntry.value ?? 0)));
      gapToNext = `${formatDevElevation(diffGain)} gain to reach #${myEntry.rank - 1}`;
    } else if (aboveEntry) {
      const gap = Math.max(1, (aboveEntry.value ?? 0) - (myEntry.value ?? 0));
      gapToNext = `${gap.toLocaleString('en-US')} XP to reach #${myEntry.rank - 1}`;
    }
  }

  return {
    board,
    ...(board === 'fastest_km' ? { category } : {}),
    timeframe,
    scope,
    division,
    ageGroup,
    monthKey: '2026-12',
    entries,
    myStanding: {
      ranked: Boolean(myEntry),
      rank: myEntry ? myEntry.rank : null,
      value: myEntry ? myEntry.value : null,
      formattedValue: myEntry
        ? myEntry.formattedMetric
        : board === 'fastest_km'
          ? '--:-- /km'
          : board === 'total_distance' || board === 'total_elevation'
            ? '0 m'
            : '0 XP',
      optIn: prefs.leaderboardOptIn,
      division: prefs.division,
      ageGroup: prefs.ageGroup,
      gapToNext,
      entry: myEntry,
    },
    generatedAt: new Date().toISOString(),
  };
}

export async function queryLeaderboard(
  params: LeaderboardQueryParams,
  uid?: string,
  progression?: AthleteProgression,
): Promise<LeaderboardQueryResponse> {
  if (uid && isDevLeaderboardFixtureUid(uid)) {
    return buildDevLeaderboardQueryFixture(uid, params, progression);
  }
  try {
    const res = await postCommunityApiJson(
      '/leaderboard/query',
      {
        ...(params.board ? { board: params.board } : {}),
        ...(params.category ? { category: params.category } : {}),
        ...(params.timeframe ? { timeframe: params.timeframe } : {}),
        ...(params.scope ? { scope: params.scope } : {}),
        ...(params.clubId ? { clubId: params.clubId } : {}),
        ...(params.division ? { division: params.division } : {}),
        ...(params.ageGroup ? { ageGroup: params.ageGroup } : {}),
        ...(params.limit !== undefined ? { limit: params.limit } : {}),
      },
      'Load rankings',
    );
    return res as unknown as LeaderboardQueryResponse;
  } catch (err) {
    if (err instanceof Error && /Valid requestId is required/i.test(err.message)) {
      throw new Error('Rankings backend is updating. Please tap Try Again in a moment.');
    }
    throw err;
  }
}

export async function saveLeaderboardPreferences(
  input: {
    leaderboardOptIn?: boolean;
    division?: LeaderboardProfileDivision;
    ageGroup?: LeaderboardProfileAgeGroup;
    requestId?: string;
  },
  uid?: string,
): Promise<LeaderboardPreferencesResponse> {
  if (uid && isDevLeaderboardFixtureUid(uid)) {
    const prev = readDevLeaderboardPreferences();
    const next = {
      leaderboardOptIn: input.leaderboardOptIn ?? prev.leaderboardOptIn,
      division: input.division ?? prev.division,
      ageGroup: input.ageGroup ?? prev.ageGroup,
    };
    writeDevSessionJson(E2E_LEADERBOARD_PREF_KEY, [next]);
    return { ...next, updatedAt: new Date().toISOString() };
  }
  const res = await postCommunityApiJson(
    '/leaderboard/preferences',
    {
      requestId: input.requestId || createCommunityRequestId(),
      ...(input.leaderboardOptIn !== undefined ? { leaderboardOptIn: input.leaderboardOptIn } : {}),
      ...(input.division !== undefined ? { division: input.division } : {}),
      ...(input.ageGroup !== undefined ? { ageGroup: input.ageGroup } : {}),
    },
    'Save ranking preferences',
  );
  return res as unknown as LeaderboardPreferencesResponse;
}

export async function pinAthleteBadges(
  badgeIds: string[],
  uid?: string,
  currentProgression?: AthleteProgression,
): Promise<PinAthleteBadgesResponse> {
  if (uid && isDevLeaderboardFixtureUid(uid)) {
    const clean = Array.from(new Set(badgeIds)).slice(0, 3);
    writeDevSessionJson(E2E_PINNED_BADGES_KEY, clean);
    const pinnedBadges: PinnedBadgeSnapshot[] = clean.map((badgeId) => ({
      badgeId,
      name: badgeId,
      tier: 'special',
    }));
    const nextProg: AthleteProgression = {
      ...(currentProgression || {
        uid,
        totalXp: 0,
        level: 1,
        currentLevelXp: 0,
        nextLevelXp: 100,
        rankTitle: 'Pacer',
        badgesCount: 0,
        runStreakWeeks: 0,
        runStreakGraceRemaining: 0,
        updatedAt: new Date().toISOString(),
      }),
      pinnedBadgeIds: clean,
      pinnedBadges,
    };
    return { pinnedBadgeIds: clean, pinnedBadges, progression: nextProg };
  }
  const res = await postCommunityApiJson(
    '/badges/pin',
    {
      requestId: createCommunityRequestId(),
      badgeIds,
    },
    'Pin trophies',
  );
  return res as unknown as PinAthleteBadgesResponse;
}
