import type { RecordedRunSummary } from '../runs/types';
import type {
  AthleteProgression,
  AthleteRankTitle,
  BadgeCategory,
  BadgeDefinition,
  BadgeRuleConfig,
  BadgeTier,
  LevelProgressSummary,
  RunXpBreakdown,
  RunXpPaceTierLabel,
  UserBadgeAward,
} from './types';

export const BADGE_TIERS: readonly BadgeTier[] = [
  'common',
  'rare',
  'special',
  'epic',
  'legendary',
  'alamat',
] as const;

export const BADGE_CATEGORIES: readonly BadgeCategory[] = [
  'onboarding',
  'distance',
  'elevation',
  'races',
  'exploration',
  'community',
  'streaks',
  'special',
] as const;

export const BADGE_TIER_META: Readonly<
  Record<
    BadgeTier,
    {
      id: BadgeTier;
      label: string;
      rankOrder: number;
      defaultPrimary: string;
      defaultSecondary: string;
    }
  >
> = {
  common: {
    id: 'common',
    label: 'Common',
    rankOrder: 1,
    defaultPrimary: '#64748B',
    defaultSecondary: '#94A3B8',
  },
  rare: {
    id: 'rare',
    label: 'Rare',
    rankOrder: 2,
    defaultPrimary: '#0EA5E9',
    defaultSecondary: '#38BDF8',
  },
  special: {
    id: 'special',
    label: 'Special',
    rankOrder: 3,
    defaultPrimary: '#DC2626',
    defaultSecondary: '#FBBF24',
  },
  epic: {
    id: 'epic',
    label: 'Epic',
    rankOrder: 4,
    defaultPrimary: '#10B981',
    defaultSecondary: '#A3E635',
  },
  legendary: {
    id: 'legendary',
    label: 'Legendary',
    rankOrder: 5,
    defaultPrimary: '#2563EB',
    defaultSecondary: '#22D3EE',
  },
  alamat: {
    id: 'alamat',
    label: 'Alamat',
    rankOrder: 6,
    defaultPrimary: '#F59E0B',
    defaultSecondary: '#EF4444',
  },
};

export const BADGE_CATEGORY_META: Readonly<
  Record<BadgeCategory, { id: BadgeCategory; label: string; description: string }>
> = {
  onboarding: {
    id: 'onboarding',
    label: 'Onboarding',
    description: 'Starter milestones for new Ka-RacePulse athletes.',
  },
  distance: {
    id: 'distance',
    label: 'Distance',
    description: 'Single-run and lifetime kilometer achievements.',
  },
  elevation: {
    id: 'elevation',
    label: 'Elevation',
    description: 'Verified vertical gain and mountain climb totals.',
  },
  races: {
    id: 'races',
    label: 'Official Races',
    description: 'Event registrations and verified finish-mat results.',
  },
  exploration: {
    id: 'exploration',
    label: 'Exploration',
    description: 'Runs logged across Philippine island groups and regions.',
  },
  community: {
    id: 'community',
    label: 'Community',
    description: 'Running clubs, friends, route posts, and kudos.',
  },
  streaks: {
    id: 'streaks',
    label: 'Streaks',
    description: 'Weekly run consistency and daily friend chat streaks.',
  },
  special: {
    id: 'special',
    label: 'Special',
    description: 'Timed windows, seasonal drops, and admin honors.',
  },
};

const RANK_THRESHOLDS: ReadonlyArray<{ minLevel: number; title: AthleteRankTitle }> = [
  { minLevel: 25, title: 'Alamat' },
  { minLevel: 15, title: 'Ultra Strider' },
  { minLevel: 10, title: 'Marathoner' },
  { minLevel: 6, title: 'Trail Blazer' },
  { minLevel: 3, title: 'Road Runner' },
  { minLevel: 1, title: 'Pacer' },
];

export function sanitizeHexColor(input: string | undefined | null, fallback = '#FF3B30'): string {
  const rawFallback = typeof fallback === 'string' ? fallback.trim() : '';
  const safeFallback = /^#[0-9a-fA-F]{6}$/.test(rawFallback)
    ? rawFallback.toUpperCase()
    : '#FF3B30';
  const trimmed = typeof input === 'string' ? input.trim() : '';
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed.split('');
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return safeFallback;
}

export function xpForLevel(level: number): number {
  if (typeof level !== 'number' || !Number.isFinite(level) || level <= 1) return 0;
  const wholeLevel = Math.floor(level);
  return 50 * (wholeLevel - 1) * wholeLevel;
}

export function computeLevelFromXp(totalXp: number): LevelProgressSummary {
  const safeXp =
    typeof totalXp === 'number' && Number.isFinite(totalXp) && totalXp > 0
      ? Math.floor(totalXp)
      : 0;

  let low = 1;
  let high = 1;
  while (xpForLevel(high) <= safeXp) {
    low = high;
    high *= 2;
  }
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    if (xpForLevel(mid) <= safeXp) low = mid;
    else high = mid;
  }

  let rankTitle: AthleteRankTitle = 'Pacer';
  for (const tier of RANK_THRESHOLDS) {
    if (low >= tier.minLevel) {
      rankTitle = tier.title;
      break;
    }
  }

  return {
    totalXp: safeXp,
    level: low,
    currentLevelXp: xpForLevel(low),
    nextLevelXp: xpForLevel(low + 1),
    rankTitle,
  };
}

export const SPEED_XP_BASELINE_PACE_SEC = 420;
export const SPEED_XP_CAP_PACE_SEC = 210;
export const SPEED_XP_MIN_FLOOR_PACE_SEC = 150;
export const SPEED_XP_MIN_DISTANCE_M = 1000;
export const MIN_RUN_COMPLETION_XP = 15;
export const MAX_RUN_COMPLETION_XP = 2000;

export type RunXpSummaryInput = Pick<
  RecordedRunSummary,
  'distanceM' | 'elevationGainM' | 'verificationStatus'
> & {
  avgPaceSecPerKm?: number | null;
  movingTimeMs?: number | null;
};

export function computeRunXpBreakdown(
  runSummary: RunXpSummaryInput | null | undefined,
): RunXpBreakdown {
  if (!runSummary || runSummary.verificationStatus !== 'verified') {
    return {
      totalXp: 0,
      baseDistanceXp: 0,
      speedBonusXp: 0,
      speedBonusPct: 0,
      elevationXp: 0,
      paceSecPerKm: null,
      paceTierLabel: 'Unverified',
    };
  }
  const distanceM =
    typeof runSummary.distanceM === 'number' &&
    Number.isFinite(runSummary.distanceM) &&
    runSummary.distanceM > 0
      ? runSummary.distanceM
      : 0;
  const elevationGainM =
    typeof runSummary.elevationGainM === 'number' &&
    Number.isFinite(runSummary.elevationGainM) &&
    runSummary.elevationGainM > 0
      ? runSummary.elevationGainM
      : 0;

  let paceSecPerKm: number | null = null;
  if (
    typeof runSummary.avgPaceSecPerKm === 'number' &&
    Number.isFinite(runSummary.avgPaceSecPerKm) &&
    runSummary.avgPaceSecPerKm > 0
  ) {
    paceSecPerKm = Math.round(runSummary.avgPaceSecPerKm * 10) / 10;
  } else if (
    distanceM > 0 &&
    typeof runSummary.movingTimeMs === 'number' &&
    Number.isFinite(runSummary.movingTimeMs) &&
    runSummary.movingTimeMs > 0
  ) {
    paceSecPerKm = Math.round(((runSummary.movingTimeMs / 1000 / distanceM) * 1000) * 10) / 10;
  }

  const baseDistanceXp = Math.round((distanceM / 1000) * 10);
  const elevationXp = Math.floor(elevationGainM / 10);

  let speedBonusPct = 0;
  if (
    distanceM >= SPEED_XP_MIN_DISTANCE_M &&
    paceSecPerKm !== null &&
    paceSecPerKm >= SPEED_XP_MIN_FLOOR_PACE_SEC
  ) {
    const clampedPace = Math.max(
      SPEED_XP_CAP_PACE_SEC,
      Math.min(SPEED_XP_BASELINE_PACE_SEC, Math.round(paceSecPerKm)),
    );
    speedBonusPct = Math.round(
      ((SPEED_XP_BASELINE_PACE_SEC - clampedPace) * 100) /
        (SPEED_XP_BASELINE_PACE_SEC - SPEED_XP_CAP_PACE_SEC),
    );
  }

  const speedBonusXp = Math.round((baseDistanceXp * speedBonusPct) / 100);
  const totalXp = Math.min(
    MAX_RUN_COMPLETION_XP,
    Math.max(MIN_RUN_COMPLETION_XP, baseDistanceXp + speedBonusXp + elevationXp),
  );

  let paceTierLabel: RunXpPaceTierLabel = 'Base Effort';
  if (speedBonusPct >= 95) paceTierLabel = 'Elite Pace';
  else if (speedBonusPct >= 65) paceTierLabel = 'Tempo Pace';
  else if (speedBonusPct >= 30) paceTierLabel = 'Strong Pace';
  else if (speedBonusPct > 0) paceTierLabel = 'Steady Pace';

  return {
    totalXp,
    baseDistanceXp,
    speedBonusXp,
    speedBonusPct,
    elevationXp,
    paceSecPerKm,
    paceTierLabel,
  };
}

export function computeRunCompletionXp(
  runSummary: RunXpSummaryInput | null | undefined,
): number {
  return computeRunXpBreakdown(runSummary).totalXp;
}

function pad2(num: number): string {
  const safe = typeof num === 'number' && Number.isFinite(num) ? Math.floor(num) : 0;
  return String(Math.max(0, Math.min(23, safe))).padStart(2, '0');
}

export function formatBadgeRuleSummary(rule: BadgeRuleConfig): string {
  const t = typeof rule.threshold === 'number' && Number.isFinite(rule.threshold) ? rule.threshold : 1;
  switch (rule.type) {
    case 'welcome':
      return 'Join RacePulsePH as an active runner';
    case 'profile_complete':
      return 'Complete your athlete profile and handle';
    case 'race_joined':
      return rule.raceId
        ? `Register for event ${rule.raceId}`
        : `Join ${t} official ${t === 1 ? 'race' : 'races'}`;
    case 'race_finished':
      return rule.raceId
        ? `Finish official event ${rule.raceId}`
        : `Finish ${t} finalized ${t === 1 ? 'race' : 'races'}`;
    case 'race_podium':
      return rule.raceId
        ? `Reach Top 3 podium in ${rule.raceId}`
        : `Reach Top 3 podium in ${t} ${t === 1 ? 'race' : 'races'}`;
    case 'race_champion':
      return rule.raceId
        ? `Win 1st Overall in ${rule.raceId}`
        : `Win 1st Overall in ${t} ${t === 1 ? 'race' : 'races'}`;
    case 'run_count':
      return `Complete ${t} verified ${t === 1 ? 'run' : 'runs'}`;
    case 'run_single_distance_km':
      return `Run ${t} km in a single verified session`;
    case 'run_total_distance_km':
      return `Log ${t.toLocaleString('en-US')} km total verified distance`;
    case 'run_total_elevation_m':
      return `Climb ${t.toLocaleString('en-US')} m total verified elevation`;
    case 'run_time_window': {
      const start = pad2(rule.startHourPht ?? 0);
      const end = pad2(rule.endHourPht ?? 23);
      return `Start ${t} verified ${t === 1 ? 'run' : 'runs'} between ${start}:00 and ${end}:59 PHT`;
    }
    case 'regions_explored':
      if (Array.isArray(rule.targetRegions) && rule.targetRegions.length > 0) {
        return `Explore ${t} of ${rule.targetRegions.join(', ')}`;
      }
      return `Explore ${t} Philippine ${t === 1 ? 'region' : 'regions'}`;
    case 'club_joined':
      return `Join ${t} running ${t === 1 ? 'club' : 'clubs'}`;
    case 'friends_count':
      return `Connect with ${t} running ${t === 1 ? 'friend' : 'friends'}`;
    case 'social_posts_count':
      return `Share ${t} community ${t === 1 ? 'post' : 'posts'}`;
    case 'kudos_received':
      return `Receive ${t.toLocaleString('en-US')} community kudos`;
    case 'run_streak_weeks':
      return `Hold a ${t}-week PHT run streak`;
    case 'inbox_streak_days':
      return `Hold a ${t}-day friend chat streak`;
    case 'manual_grant':
      return 'Awarded manually by RacePulsePH stewards';
  }
}

function lookupBadge(
  badgesById: ReadonlyMap<string, BadgeDefinition> | Readonly<Record<string, BadgeDefinition>>,
  badgeId: string,
): BadgeDefinition | undefined {
  if (badgesById instanceof Map) return badgesById.get(badgeId);
  const record = badgesById as Readonly<Record<string, BadgeDefinition>>;
  return Object.hasOwn(record, badgeId) ? record[badgeId] : undefined;
}

export function selectNextToastBadge(
  awards: readonly UserBadgeAward[],
  badgesById: ReadonlyMap<string, BadgeDefinition> | Readonly<Record<string, BadgeDefinition>>,
): { award: UserBadgeAward; badge: BadgeDefinition } | null {
  const candidates: Array<{
    award: UserBadgeAward;
    badge: BadgeDefinition;
    tierOrder: number;
    xp: number;
    awardedMs: number;
  }> = [];

  for (const award of awards) {
    if (!award || award.seenByUser) continue;
    const badge = lookupBadge(badgesById, award.badgeId);
    if (!badge || badge.status === 'archived') continue;
    const tierOrder = BADGE_TIER_META[badge.tier]?.rankOrder ?? 0;
    const xp = Number.isFinite(badge.xpReward) ? badge.xpReward : award.xpAwarded;
    const parsedMs = Date.parse(award.earnedAt);
    candidates.push({
      award,
      badge,
      tierOrder,
      xp,
      awardedMs: Number.isFinite(parsedMs) ? parsedMs : 0,
    });
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    if (b.tierOrder !== a.tierOrder) return b.tierOrder - a.tierOrder;
    if (b.xp !== a.xp) return b.xp - a.xp;
    if (b.awardedMs !== a.awardedMs) return b.awardedMs - a.awardedMs;
    if (a.badge.sortOrder !== b.badge.sortOrder) return a.badge.sortOrder - b.badge.sortOrder;
    return a.badge.badgeId.localeCompare(b.badge.badgeId);
  });

  return { award: candidates[0].award, badge: candidates[0].badge };
}

export interface LevelXpWindow {
  xpIntoLevel: number;
  xpForNextLevel: number;
  percent: number;
}

export function computeLevelXpWindow(
  progression: Pick<AthleteProgression, 'totalXp' | 'currentLevelXp' | 'nextLevelXp'>,
): LevelXpWindow {
  const floor =
    typeof progression.currentLevelXp === 'number' &&
    Number.isFinite(progression.currentLevelXp) &&
    progression.currentLevelXp > 0
      ? Math.floor(progression.currentLevelXp)
      : 0;
  const ceil =
    typeof progression.nextLevelXp === 'number' && Number.isFinite(progression.nextLevelXp)
      ? Math.floor(progression.nextLevelXp)
      : 0;
  if (ceil <= floor) {
    return { xpIntoLevel: 0, xpForNextLevel: 0, percent: 0 };
  }
  const span = ceil - floor;
  const total =
    typeof progression.totalXp === 'number' && Number.isFinite(progression.totalXp)
      ? Math.floor(progression.totalXp)
      : 0;
  const intoLevel = Math.max(0, total - floor);
  const percent = Math.max(0, Math.min(100, Math.floor((intoLevel * 100) / span)));
  return {
    xpIntoLevel: intoLevel,
    xpForNextLevel: span,
    percent,
  };
}

export function computeXpProgressPercent(
  progression: Pick<AthleteProgression, 'totalXp' | 'currentLevelXp' | 'nextLevelXp'>,
): number {
  return computeLevelXpWindow(progression).percent;
}

export function formatAchievementToastAnnouncement(
  badgeName: string,
  xpAwarded: number,
  hasAction: boolean,
): string {
  const name = (badgeName || 'Achievement').trim() || 'Achievement';
  const safeXp = Number.isFinite(xpAwarded) && xpAwarded > 0 ? Math.floor(xpAwarded) : 0;
  return `${name} unlocked. +${safeXp} XP.${hasAction ? ' Actions available.' : ''}`;
}

export function buildAwardFallbackBadge(award: UserBadgeAward): BadgeDefinition {
  const safeTier: BadgeTier =
    award.tier && BADGE_TIER_META[award.tier] ? award.tier : 'common';
  const safeCategory: BadgeCategory =
    award.category && BADGE_CATEGORY_META[award.category] ? award.category : 'special';
  const tierDefaults = BADGE_TIER_META[safeTier];
  return {
    badgeId: award.badgeId,
    name: award.badgeName?.trim() || award.badgeId,
    description: 'Earned milestone preserved on your RacePulsePH athlete record.',
    tier: safeTier,
    category: safeCategory,
    artworkType: 'emblem',
    emblemId: 'trophy-crest',
    artworkUrl: '',
    borderStyle: 'solid-ring',
    primaryColor: tierDefaults.defaultPrimary,
    secondaryColor: tierDefaults.defaultSecondary,
    animationEffect: 'none',
    xpReward: award.xpAwarded,
    rule: { type: 'manual_grant' },
    hiddenUntilEarned: false,
    status: 'archived',
    sortOrder: 9999,
    createdAt: award.earnedAt,
    createdBy: award.grantedBy || 'system',
    updatedAt: award.earnedAt,
    updatedBy: award.grantedBy || 'system',
  };
}
