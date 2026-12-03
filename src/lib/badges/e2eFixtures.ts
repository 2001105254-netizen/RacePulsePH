import { CommunityRunApiError } from '../runs/communityRunsClient';
import {
  type EvaluateRetroactiveResult,
  type GrantBadgeResult,
  type SaveBadgeDefinitionInput,
  buildBadgeAssetStoragePath,
  normalizeAthleteProgression,
  validateBadgeAssetUploadFile,
} from './client';
import { ACHIEVEMENT_PRESET_PACK, computeLevelFromXp } from './presets';
import type { AthleteProgression, BadgeDefinition, BadgeStatus, UserBadgeAward } from './types';

export const E2E_BADGES_KEY = 'racepulse_e2e_badges';
export const E2E_USERS_KEY = 'racepulse_e2e_users';
export const E2E_RACES_KEY = 'racepulse_e2e_races';
export const E2E_GRANTS_KEY = 'racepulse_e2e_badge_grants';
export const E2E_USER_BADGES_KEY = 'racepulse_e2e_user_badges';
export const E2E_PROGRESSION_KEY = 'racepulse_e2e_progression';
export const E2E_ELIGIBLE_BADGE_IDS_KEY = 'racepulse_e2e_eligible_badge_ids';

export interface DevBadgeGrantRecord {
  uid: string;
  badgeId: string;
  xpAwarded?: number;
}

export function readDevSessionJson<T>(key: string): T[] | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(key);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : null;
  } catch {
    return null;
  }
}

export function writeDevSessionJson<T>(key: string, items: readonly T[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(key, JSON.stringify(items));
  } catch {
    // Ignore storage quota errors in ephemeral DEV test runs.
  }
}

function sortBadgesForCatalog(items: readonly BadgeDefinition[]): BadgeDefinition[] {
  return [...items].sort((a, b) => {
    const orderDiff = (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
    if (orderDiff !== 0) return orderDiff;
    return a.badgeId.localeCompare(b.badgeId);
  });
}

export function buildDevStarterPack(
  actorUid = 'e2e-admin',
  nowIso = new Date().toISOString(),
): BadgeDefinition[] {
  const actor = actorUid.trim() || 'e2e-admin';
  const commonMeta = {
    customTierLabel: '',
    artworkUrl: '',
    artworkStoragePath: '',
    activeFrom: null,
    activeUntil: null,
    createdAt: nowIso,
    createdBy: actor,
    updatedAt: nowIso,
    updatedBy: actor,
  };

  return ACHIEVEMENT_PRESET_PACK.map((preset) => ({
    ...commonMeta,
    ...preset,
    rule: {
      ...preset.rule,
      ...(preset.rule.targetRegions ? { targetRegions: [...preset.rule.targetRegions] } : {}),
    },
  }));
}

export function seedDevBadgesFixture(
  existingBadges: readonly BadgeDefinition[],
  actorUid: string,
): { seededCount: number; badges: BadgeDefinition[]; catalog: BadgeDefinition[] } {
  const existingIds = new Set(existingBadges.map((item) => item.badgeId));
  const defaults = buildDevStarterPack(actorUid);
  const added = defaults.filter((item) => !existingIds.has(item.badgeId));
  const catalog = sortBadgesForCatalog([...existingBadges, ...added]);
  return {
    seededCount: added.length,
    badges: added,
    catalog,
  };
}

export function uploadDevBadgeArtworkFixture(
  uid: string,
  badgeId: string,
  file: File,
): { artworkUrl: string; artworkStoragePath: string } {
  const validation = validateBadgeAssetUploadFile(file);
  if (!validation.ok) {
    throw new CommunityRunApiError(validation.error, 400);
  }
  const stampedName = `${Date.now().toString(36)}_${validation.safeFilename}`;
  const artworkStoragePath = buildBadgeAssetStoragePath(uid, badgeId, stampedName);
  const encodedPath = artworkStoragePath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('%2F');
  const artworkUrl = `https://firebasestorage.googleapis.com/v0/b/racepulseph.firebasestorage.app/o/${encodedPath}?alt=media`;
  return { artworkUrl, artworkStoragePath };
}

export function saveDevBadgeFixture(
  existingBadges: readonly BadgeDefinition[],
  input: SaveBadgeDefinitionInput,
  actorUid: string,
): { saved: BadgeDefinition; catalog: BadgeDefinition[] } {
  const nowIso = new Date().toISOString();
  const actor = actorUid.trim() || 'e2e-admin';
  const existing = existingBadges.find((item) => item.badgeId === input.badgeId);
  const saved: BadgeDefinition = {
    badgeId: input.badgeId,
    name: input.name,
    description: input.description,
    tier: input.tier,
    customTierLabel: input.customTierLabel ?? '',
    category: input.category,
    artworkType: input.artworkType,
    emblemId: input.emblemId,
    artworkUrl: input.artworkUrl ?? '',
    artworkStoragePath: input.artworkStoragePath ?? '',
    borderStyle: input.borderStyle,
    primaryColor: input.primaryColor,
    secondaryColor: input.secondaryColor,
    animationEffect: input.animationEffect,
    xpReward: input.xpReward,
    rule: input.rule,
    activeFrom: input.activeFrom ?? null,
    activeUntil: input.activeUntil ?? null,
    hiddenUntilEarned: input.hiddenUntilEarned,
    status: input.status,
    sortOrder: input.sortOrder,
    createdAt: existing?.createdAt || nowIso,
    createdBy: existing?.createdBy || actor,
    updatedAt: nowIso,
    updatedBy: actor,
  };
  const nextList = existing
    ? existingBadges.map((item) => (item.badgeId === saved.badgeId ? saved : item))
    : [...existingBadges, saved];
  return { saved, catalog: sortBadgesForCatalog(nextList) };
}

export function archiveDevBadgeFixture(
  existingBadges: readonly BadgeDefinition[],
  badgeId: string,
  status: BadgeStatus,
  actorUid: string,
): { updated: BadgeDefinition; catalog: BadgeDefinition[] } {
  const existing = existingBadges.find((item) => item.badgeId === badgeId);
  if (!existing) {
    throw new CommunityRunApiError('Badge definition not found.', 404);
  }
  const updated: BadgeDefinition = {
    ...existing,
    status,
    updatedAt: new Date().toISOString(),
    updatedBy: actorUid.trim() || 'e2e-admin',
  };
  const catalog = existingBadges.map((item) =>
    item.badgeId === badgeId ? updated : item,
  );
  return { updated, catalog };
}

export function deleteDevBadgeFixture(
  existingBadges: readonly BadgeDefinition[],
  badgeId: string,
): BadgeDefinition[] {
  return existingBadges.filter((item) => item.badgeId !== badgeId);
}

export function grantDevBadgeFixture(
  badge: BadgeDefinition,
  targetUid: string,
  existingGrants: readonly DevBadgeGrantRecord[],
  note?: string,
  actorUid = 'e2e-admin',
): GrantBadgeResult & { grants: DevBadgeGrantRecord[] } {
  if (badge.status === 'archived') {
    throw new CommunityRunApiError('Cannot manually grant an archived badge.', 400);
  }
  const duplicate = existingGrants.some(
    (entry) => entry.uid === targetUid && entry.badgeId === badge.badgeId,
  );
  if (duplicate) {
    throw new CommunityRunApiError('Runner already holds this badge.', 409);
  }

  const nowIso = new Date().toISOString();
  const nextGrants: DevBadgeGrantRecord[] = [
    ...existingGrants,
    { uid: targetUid, badgeId: badge.badgeId, xpAwarded: badge.xpReward },
  ];
  const uidGrants = nextGrants.filter((entry) => entry.uid === targetUid);
  const totalXp = uidGrants.reduce((sum, entry) => sum + (entry.xpAwarded ?? 0), 0);
  const level = computeLevelFromXp(totalXp);

  const userBadge: UserBadgeAward = {
    id: `${targetUid}_${badge.badgeId}`,
    uid: targetUid,
    badgeId: badge.badgeId,
    earnedAt: nowIso,
    seenByUser: false,
    source: 'manual',
    xpAwarded: badge.xpReward,
    grantedBy: actorUid,
    note: note?.trim() || '',
    badgeName: badge.name,
    tier: badge.tier,
    category: badge.category,
  };

  return {
    userBadge,
    xpAwarded: badge.xpReward,
    progression: {
      uid: targetUid,
      ...level,
      badgesCount: uidGrants.length,
      runStreakWeeks: 0,
      runStreakGraceRemaining: 0,
      updatedAt: nowIso,
    },
    grants: nextGrants,
  };
}

export function evaluateDevRetroactiveFixture(
  badges: readonly BadgeDefinition[],
  users: ReadonlyArray<{ uid: string; accessRemoved?: boolean }>,
): EvaluateRetroactiveResult {
  const activeUsers = users.filter((u) => !u.accessRemoved);
  const autoBadges = badges.filter(
    (b) => b.status === 'active' && b.rule.type !== 'manual_grant',
  );
  const processedUsers = activeUsers.length;
  const newlyAwardedCount = processedUsers > 0 && autoBadges.length > 0 ? Math.min(processedUsers, autoBadges.length) : 0;
  return {
    processedUsers,
    newlyAwardedCount,
    hasMore: false,
    nextAfterUid: null,
  };
}

export function readDevUserBadgesFixture(): UserBadgeAward[] {
  return readDevSessionJson<UserBadgeAward>(E2E_USER_BADGES_KEY) ?? [];
}

export function writeDevUserBadgesFixture(items: readonly UserBadgeAward[]): void {
  writeDevSessionJson(E2E_USER_BADGES_KEY, items);
}

export function acknowledgeDevSeenBadgesFixture(badgeIds: readonly string[]): UserBadgeAward[] {
  const idSet = new Set(badgeIds.map((id) => id.trim()).filter(Boolean));
  const current = readDevUserBadgesFixture();
  if (idSet.size === 0) return current;
  const updated = current.map((award) =>
    idSet.has(award.badgeId) && !award.seenByUser ? { ...award, seenByUser: true } : award,
  );
  writeDevUserBadgesFixture(updated);
  return updated;
}

export function readDevEligibleBadgeIdsFixture(): string[] {
  const stored = readDevSessionJson<string>(E2E_ELIGIBLE_BADGE_IDS_KEY);
  if (stored !== null) return stored;
  return ['club_member_first', 'race_finisher_1', 'race_finisher_2', 'race_podium_first'];
}

export function writeDevEligibleBadgeIdsFixture(ids: readonly string[]): void {
  writeDevSessionJson(E2E_ELIGIBLE_BADGE_IDS_KEY, ids);
}

export function claimDevBadgesFixture(
  badges: readonly BadgeDefinition[],
  targetBadgeIds: readonly string[],
  uid: string,
  existingAwards: readonly UserBadgeAward[],
): {
  claimedBadges: UserBadgeAward[];
  nextAwards: UserBadgeAward[];
  remainingEligibleIds: string[];
  progression: AthleteProgression;
} {
  const nowIso = new Date().toISOString();
  const earnedIds = new Set(existingAwards.map((a) => a.badgeId));
  const targetSet = new Set(targetBadgeIds);
  const claimedBadges: UserBadgeAward[] = [];

  for (const badge of badges) {
    if (!targetSet.has(badge.badgeId) || earnedIds.has(badge.badgeId)) continue;
    earnedIds.add(badge.badgeId);
    claimedBadges.push({
      id: `${uid}_${badge.badgeId}`,
      uid,
      badgeId: badge.badgeId,
      earnedAt: nowIso,
      seenByUser: true,
      source: 'claim',
      xpAwarded: badge.xpReward,
      badgeName: badge.name,
      tier: badge.tier,
      category: badge.category,
    });
  }

  const nextAwards = [...existingAwards, ...claimedBadges];
  writeDevUserBadgesFixture(nextAwards);

  const eligibleBefore = readDevEligibleBadgeIdsFixture();
  const remainingEligibleIds = eligibleBefore.filter((id) => !earnedIds.has(id));
  writeDevEligibleBadgeIdsFixture(remainingEligibleIds);

  const prevProg = readDevProgressionFixture(uid);
  const addedXp = claimedBadges.reduce((sum, item) => sum + (item.xpAwarded || 0), 0);
  const totalXp = Math.max(0, prevProg.totalXp + addedXp);
  const levelInfo = computeLevelFromXp(totalXp);
  const progression: AthleteProgression = {
    uid,
    ...levelInfo,
    badgesCount: nextAwards.length,
    runStreakWeeks: prevProg.runStreakWeeks,
    runStreakGraceRemaining: prevProg.runStreakGraceRemaining,
    inboxStreakDays: prevProg.inboxStreakDays,
    pinnedBadgeIds: prevProg.pinnedBadgeIds,
    pinnedBadges: prevProg.pinnedBadges,
    updatedAt: nowIso,
  };
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.setItem(E2E_PROGRESSION_KEY, JSON.stringify(progression));
    } catch {
      // Ignore storage quota errors in ephemeral DEV test runs.
    }
  }

  return { claimedBadges, nextAwards, remainingEligibleIds, progression };
}

export function readDevProgressionFixture(uid: string): AthleteProgression {
  if (typeof window === 'undefined') {
    return normalizeAthleteProgression(uid, null);
  }
  try {
    const raw = window.sessionStorage.getItem(E2E_PROGRESSION_KEY);
    if (!raw) return normalizeAthleteProgression(uid, null);
    const parsed = JSON.parse(raw) as Partial<AthleteProgression> | null;
    return normalizeAthleteProgression(uid, parsed);
  } catch {
    return normalizeAthleteProgression(uid, null);
  }
}
