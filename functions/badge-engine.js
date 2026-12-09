'use strict';

const BADGE_TIERS = ['common', 'rare', 'special', 'epic', 'legendary', 'alamat'];

const BADGE_CATEGORIES = [
  'onboarding',
  'distance',
  'elevation',
  'races',
  'exploration',
  'community',
  'streaks',
  'special',
];

const BADGE_BORDER_STYLES = [
  'solid-ring',
  'double-crest',
  'laurel-wreath',
  'hex-tactical',
  'sunburst-ph',
  'ribbon-medal',
  'diamond-cut',
  'cyber-bezel',
  'alamat-gold',
];

const BADGE_ANIMATION_EFFECTS = [
  'none',
  'shimmer-sweep',
  'gentle-float',
  'pulse-glow',
  'prism-tilt',
  'sparkle-orbit',
  'flame-aura',
];

const BADGE_EMBLEM_IDS = [
  'sunrise-burst',
  'mountain-peak',
  'lightning-bolt',
  'trophy-crest',
  'laurel-crown',
  'compass-rose',
  'flame-spirit',
  'shoe-wings',
  'stopwatch-gold',
  'island-archipelago',
  'jeepney-star',
  'volcano-summit',
  'wave-runner',
  'heart-pulse',
  'shield-vanguard',
  'flag-finish',
  'moon-night',
  'diamond-alamat',
];

const BADGE_RULE_TYPES = [
  'welcome',
  'profile_complete',
  'race_joined',
  'race_finished',
  'race_podium',
  'race_champion',
  'run_count',
  'run_single_distance_km',
  'run_total_distance_km',
  'run_total_elevation_m',
  'run_time_window',
  'regions_explored',
  'club_joined',
  'friends_count',
  'social_posts_count',
  'kudos_received',
  'run_streak_weeks',
  'inbox_streak_days',
  'manual_grant',
];

const ALLOWED_BADGE_ASSET_PATH_RE =
  /^badge-assets\/[a-zA-Z0-9_-]{1,128}\/[a-zA-Z0-9_-]{1,64}\/[a-zA-Z0-9._-]{1,128}\.(png|jpg|jpeg|webp|avif|PNG|JPG|JPEG|WEBP|AVIF)$/;

const BADGE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const FORBIDDEN_IDS = new Set(['__proto__', 'constructor', 'prototype']);
const HEX_6_RE = /^#[0-9a-fA-F]{6}$/;
const HEX_3_RE = /^#[0-9a-fA-F]{3}$/;
const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
const ALLOWED_UPLOAD_HOSTS = new Set([
  'firebasestorage.googleapis.com',
  'storage.googleapis.com',
]);
const ALLOWED_FIREBASESTORAGE_APP_RE =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.firebasestorage\.app$/;
const RASTER_URL_EXT_RE = /\.(png|jpg|jpeg|webp|avif)$/i;

const TIER_SET = new Set(BADGE_TIERS);
const CATEGORY_SET = new Set(BADGE_CATEGORIES);
const BORDER_SET = new Set(BADGE_BORDER_STYLES);
const ANIMATION_SET = new Set(BADGE_ANIMATION_EFFECTS);
const EMBLEM_SET = new Set(BADGE_EMBLEM_IDS);
const RULE_TYPE_SET = new Set(BADGE_RULE_TYPES);
const VALID_STATUSES = new Set(['active', 'archived']);
const VALID_ARTWORK_TYPES = new Set(['emblem', 'upload']);

const PHT_OFFSET_MS = 8 * 3600 * 1000;
const MS_PER_DAY = 86_400_000;

const RANK_THRESHOLDS = [
  { minLevel: 25, title: 'Alamat' },
  { minLevel: 15, title: 'Ultra Strider' },
  { minLevel: 10, title: 'Marathoner' },
  { minLevel: 6, title: 'Trail Blazer' },
  { minLevel: 3, title: 'Road Runner' },
  { minLevel: 1, title: 'Pacer' },
];

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function assertValidBadgeId(rawId, label = 'badgeId') {
  const id = typeof rawId === 'string' ? rawId.trim() : '';
  if (!BADGE_ID_RE.test(id) || FORBIDDEN_IDS.has(id)) {
    fail(`Invalid ${label}.`);
  }
  return id;
}

function assertTextRange(value, minLen, maxLen, label) {
  if (typeof value !== 'string') fail(`${label} must be a string.`);
  const trimmed = value.trim();
  if (trimmed.length < minLen || trimmed.length > maxLen) {
    fail(`${label} must be between ${minLen} and ${maxLen} characters.`);
  }
  return trimmed;
}

function normalizeHexColor(value, label) {
  if (typeof value !== 'string') fail(`${label} must be a hex color string.`);
  const trimmed = value.trim();
  if (HEX_6_RE.test(trimmed)) return trimmed.toUpperCase();
  if (HEX_3_RE.test(trimmed)) {
    const [, r, g, b] = trimmed.split('');
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  fail(`${label} must be a valid hex color.`);
}

function assertBoundedInteger(value, min, max, label) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    fail(`${label} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

function assertBoundedNumber(value, min, max, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    fail(`${label} must be a number between ${min} and ${max}.`);
  }
  return value;
}

function isValidCalendarYmd(year, month, day) {
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

function parseOptionalIsoDate(value, label, isUpperBound = false) {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  if (typeof value !== 'string') {
    fail(`${label} must be an ISO timestamp string.`);
  }
  const trimmed = value.trim();
  if (!trimmed) return null;

  const dateOnly = ISO_DATE_ONLY_RE.exec(trimmed);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (!isValidCalendarYmd(year, month, day)) {
      fail(`${label} is not a valid calendar date.`);
    }
    const suffix = isUpperBound ? 'T23:59:59.999Z' : 'T00:00:00.000Z';
    return { iso: trimmed, ms: Date.parse(`${trimmed}${suffix}`) };
  }

  const dtMatch = ISO_DATETIME_RE.exec(trimmed);
  if (!dtMatch) {
    fail(`${label} must be a valid ISO-8601 date or timestamp.`);
  }
  const year = Number(dtMatch[1]);
  const month = Number(dtMatch[2]);
  const day = Number(dtMatch[3]);
  const ms = Date.parse(trimmed);
  if (!isValidCalendarYmd(year, month, day) || !Number.isFinite(ms)) {
    fail(`${label} is not a valid ISO timestamp.`);
  }
  return { iso: trimmed, ms };
}

function isAllowedUploadHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  if (ALLOWED_UPLOAD_HOSTS.has(host)) return true;
  return ALLOWED_FIREBASESTORAGE_APP_RE.test(host);
}

function validateUploadArtwork(badgeId, rawUrl, rawPath) {
  const storagePath = typeof rawPath === 'string' ? rawPath.trim() : '';
  if (!ALLOWED_BADGE_ASSET_PATH_RE.test(storagePath) || storagePath.includes('..')) {
    fail('artworkStoragePath must match badge-assets/{uid}/{badgeId}/{rasterFile}.');
  }
  const segments = storagePath.split('/');
  if (segments.length !== 4 || segments[2] !== badgeId || segments[3].startsWith('.')) {
    fail('artworkStoragePath must match the target badgeId path segment.');
  }

  const urlText = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!urlText || urlText.length > 2048 || /[\u0000-\u001f\u007f]/.test(urlText)) {
    fail('artworkUrl is required for uploaded badge artwork.');
  }
  let parsed;
  try {
    parsed = new URL(urlText);
  } catch {
    fail('artworkUrl must be a valid HTTPS Firebase Storage URL.');
  }
  if (parsed.protocol !== 'https:' || parsed.port !== '' || parsed.username || parsed.password) {
    fail('artworkUrl must use HTTPS on default port without embedded credentials.');
  }
  const host = String(parsed.hostname || '').toLowerCase();
  if (!isAllowedUploadHost(host)) {
    fail('artworkUrl must point to an approved Firebase or Cloud Storage host.');
  }
  let decodedPath = parsed.pathname;
  try {
    decodedPath = decodeURIComponent(parsed.pathname);
  } catch {
    fail('artworkUrl contains malformed path encoding.');
  }
  if (
    decodedPath.includes('..') ||
    decodedPath.includes('//') ||
    !RASTER_URL_EXT_RE.test(decodedPath)
  ) {
    fail('artworkUrl must reference an approved raster image (.png, .jpg, .jpeg, .webp, .avif).');
  }
  const markerIdx = decodedPath.indexOf('/badge-assets/');
  if (markerIdx === -1 || decodedPath.slice(markerIdx + 1) !== storagePath) {
    fail('artworkUrl must match artworkStoragePath.');
  }
  const bucketPattern = /^[a-z0-9._-]{3,63}$/;
  const isValidBucket = (bucket) =>
    bucketPattern.test(bucket) &&
    !bucket.includes('..') &&
    !bucket.startsWith('.') &&
    !bucket.endsWith('.');
  if (host === 'storage.googleapis.com') {
    const gcsMatch = /^\/([^/]+)\/(badge-assets\/.+)$/.exec(decodedPath);
    if (!gcsMatch || !isValidBucket(gcsMatch[1]) || gcsMatch[2] !== storagePath) {
      fail('artworkUrl GCS bucket path must match artworkStoragePath.');
    }
  } else {
    const fbMatch = /^\/v0\/b\/([^/]+)\/o\/(badge-assets\/.+)$/.exec(decodedPath);
    if (!fbMatch || !isValidBucket(fbMatch[1]) || fbMatch[2] !== storagePath) {
      fail('artworkUrl Firebase Storage path must match artworkStoragePath.');
    }
  }

  return { artworkUrl: urlText, artworkStoragePath: storagePath };
}

function validateBadgeRule(rawRule) {
  if (!rawRule || typeof rawRule !== 'object' || Array.isArray(rawRule)) {
    fail('Badge rule must be an object.');
  }
  const type = typeof rawRule.type === 'string' ? rawRule.type.trim() : '';
  if (!RULE_TYPE_SET.has(type)) {
    fail('Unsupported badge rule type.');
  }

  if (type === 'welcome' || type === 'profile_complete' || type === 'manual_grant') {
    if (rawRule.threshold !== undefined && rawRule.threshold !== null) {
      assertBoundedInteger(rawRule.threshold, 1, 1, `${type} threshold`);
    }
    return { type };
  }

  if (
    type === 'race_joined' ||
    type === 'race_finished' ||
    type === 'race_podium' ||
    type === 'race_champion'
  ) {
    const threshold =
      rawRule.threshold === undefined || rawRule.threshold === null
        ? 1
        : assertBoundedInteger(rawRule.threshold, 1, 1000, `${type} threshold`);
    const out = { type, threshold };
    if (rawRule.raceId !== undefined && rawRule.raceId !== null && rawRule.raceId !== '') {
      out.raceId = assertValidBadgeId(rawRule.raceId, 'rule.raceId');
    }
    return out;
  }

  if (type === 'run_count') {
    return {
      type,
      threshold: assertBoundedInteger(rawRule.threshold, 1, 10000, 'run_count threshold'),
    };
  }

  if (type === 'run_single_distance_km') {
    return {
      type,
      threshold: assertBoundedNumber(
        rawRule.threshold,
        0.1,
        500,
        'run_single_distance_km threshold',
      ),
    };
  }

  if (type === 'run_total_distance_km') {
    return {
      type,
      threshold: assertBoundedNumber(
        rawRule.threshold,
        0.1,
        100000,
        'run_total_distance_km threshold',
      ),
    };
  }

  if (type === 'run_total_elevation_m') {
    return {
      type,
      threshold: assertBoundedInteger(
        rawRule.threshold,
        1,
        1000000,
        'run_total_elevation_m threshold',
      ),
    };
  }

  if (type === 'run_time_window') {
    const startHourPht = assertBoundedInteger(rawRule.startHourPht, 0, 23, 'startHourPht');
    const endHourPht = assertBoundedInteger(rawRule.endHourPht, 0, 23, 'endHourPht');
    const threshold =
      rawRule.threshold === undefined || rawRule.threshold === null
        ? 1
        : assertBoundedInteger(rawRule.threshold, 1, 1000, 'run_time_window threshold');
    return { type, threshold, startHourPht, endHourPht };
  }

  if (type === 'regions_explored') {
    let targetRegions;
    if (rawRule.targetRegions !== undefined && rawRule.targetRegions !== null) {
      if (!Array.isArray(rawRule.targetRegions) || rawRule.targetRegions.length === 0 || rawRule.targetRegions.length > 20) {
        fail('targetRegions must contain between 1 and 20 region labels.');
      }
      const normalized = [];
      const seen = new Set();
      for (const item of rawRule.targetRegions) {
        const label = assertTextRange(item, 1, 64, 'targetRegions entry');
        const key = label.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          normalized.push(label);
        }
      }
      targetRegions = normalized;
    }
    const maxThreshold = targetRegions ? targetRegions.length : 100;
    const defaultThreshold = targetRegions ? targetRegions.length : 1;
    const threshold =
      rawRule.threshold === undefined || rawRule.threshold === null
        ? defaultThreshold
        : assertBoundedInteger(rawRule.threshold, 1, maxThreshold, 'regions_explored threshold');
    return targetRegions ? { type, threshold, targetRegions } : { type, threshold };
  }

  const countBounds = {
    club_joined: [1, 100],
    friends_count: [1, 5000],
    social_posts_count: [1, 10000],
    kudos_received: [1, 1000000],
    run_streak_weeks: [1, 520],
    inbox_streak_days: [1, 3650],
  };
  const [min, max] = countBounds[type];
  return {
    type,
    threshold: assertBoundedInteger(rawRule.threshold, min, max, `${type} threshold`),
  };
}

function validateBadgeDefinitionInput(input, actorUid = 'system', nowIso = new Date().toISOString(), existingDoc = null) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('Badge definition payload must be an object.');
  }
  const actor = typeof actorUid === 'string' ? actorUid.trim() : '';
  if (!actor || actor.length > 128 || FORBIDDEN_IDS.has(actor)) {
    fail('Valid actorUid is required.');
  }
  const nowParsed = parseOptionalIsoDate(nowIso, 'nowIso');
  if (!nowParsed) {
    fail('Valid nowIso timestamp is required.');
  }

  const badgeId = assertValidBadgeId(input.badgeId, 'badgeId');
  const name = assertTextRange(input.name, 1, 80, 'Badge name');
  const description = assertTextRange(input.description, 1, 240, 'Badge description');

  const tier = typeof input.tier === 'string' ? input.tier.trim() : '';
  if (!TIER_SET.has(tier)) fail('Invalid badge tier.');

  let customTierLabel = '';
  if (input.customTierLabel !== undefined && input.customTierLabel !== null) {
    if (typeof input.customTierLabel !== 'string') {
      fail('customTierLabel must be a string.');
    }
    customTierLabel = input.customTierLabel.trim();
    if (customTierLabel.length > 24) {
      fail('customTierLabel must be 24 characters or fewer.');
    }
  }

  const category = typeof input.category === 'string' ? input.category.trim() : '';
  if (!CATEGORY_SET.has(category)) fail('Invalid badge category.');

  const artworkType = typeof input.artworkType === 'string' ? input.artworkType.trim() : '';
  if (!VALID_ARTWORK_TYPES.has(artworkType)) fail('Invalid artworkType.');

  let emblemId = '';
  let artworkUrl = '';
  let artworkStoragePath = '';
  if (artworkType === 'emblem') {
    emblemId = typeof input.emblemId === 'string' ? input.emblemId.trim() : '';
    if (!EMBLEM_SET.has(emblemId)) fail('Invalid emblemId.');
  } else {
    if (input.emblemId !== undefined && input.emblemId !== null && input.emblemId !== '') {
      const candidateEmblem = typeof input.emblemId === 'string' ? input.emblemId.trim() : '';
      if (!EMBLEM_SET.has(candidateEmblem)) fail('Invalid emblemId.');
      emblemId = candidateEmblem;
    }
    const validatedUpload = validateUploadArtwork(badgeId, input.artworkUrl, input.artworkStoragePath);
    artworkUrl = validatedUpload.artworkUrl;
    artworkStoragePath = validatedUpload.artworkStoragePath;
  }

  const borderStyle = typeof input.borderStyle === 'string' ? input.borderStyle.trim() : '';
  if (!BORDER_SET.has(borderStyle)) fail('Invalid borderStyle.');

  const primaryColor = normalizeHexColor(input.primaryColor, 'primaryColor');
  const secondaryColor = normalizeHexColor(input.secondaryColor, 'secondaryColor');

  const animationEffect =
    typeof input.animationEffect === 'string' ? input.animationEffect.trim() : '';
  if (!ANIMATION_SET.has(animationEffect)) fail('Invalid animationEffect.');

  const xpReward = assertBoundedInteger(input.xpReward, 0, 50000, 'xpReward');
  const rule = validateBadgeRule(input.rule);

  const activeFrom = parseOptionalIsoDate(input.activeFrom, 'activeFrom', false);
  const activeUntil = parseOptionalIsoDate(input.activeUntil, 'activeUntil', true);
  if (activeFrom && activeUntil && activeFrom.ms > activeUntil.ms) {
    fail('activeFrom must be earlier than or equal to activeUntil.');
  }

  if (typeof input.hiddenUntilEarned !== 'boolean') {
    fail('hiddenUntilEarned must be a boolean.');
  }

  const status = typeof input.status === 'string' ? input.status.trim() : '';
  if (!VALID_STATUSES.has(status)) fail('Invalid badge status.');

  const sortOrder = assertBoundedInteger(input.sortOrder, 0, 10000, 'sortOrder');

  const existingCreatedAt =
    existingDoc && typeof existingDoc.createdAt === 'string' && existingDoc.createdAt.trim()
      ? existingDoc.createdAt.trim()
      : nowParsed.iso;
  const existingCreatedBy =
    existingDoc && typeof existingDoc.createdBy === 'string' && existingDoc.createdBy.trim()
      ? existingDoc.createdBy.trim()
      : actor;

  return {
    badgeId,
    name,
    description,
    tier,
    customTierLabel,
    category,
    artworkType,
    emblemId,
    artworkUrl,
    artworkStoragePath,
    borderStyle,
    primaryColor,
    secondaryColor,
    animationEffect,
    xpReward,
    rule,
    activeFrom: activeFrom ? activeFrom.iso : null,
    activeUntil: activeUntil ? activeUntil.iso : null,
    hiddenUntilEarned: input.hiddenUntilEarned,
    status,
    sortOrder,
    createdAt: existingCreatedAt,
    createdBy: existingCreatedBy,
    updatedAt: nowParsed.iso,
    updatedBy: actor,
  };
}

function buildStarterBadgePack(actorUid = 'system', nowIso = new Date().toISOString()) {
  const definitions = [
    {
      badgeId: 'welcome_ka_racepulse',
      name: 'Welcome, Ka-RacePulse',
      description: 'Joined the RacePulsePH running community and started your Starter Trail.',
      tier: 'common',
      category: 'onboarding',
      artworkType: 'emblem',
      emblemId: 'shield-vanguard',
      borderStyle: 'solid-ring',
      primaryColor: '#DC2626',
      secondaryColor: '#F59E0B',
      animationEffect: 'shimmer-sweep',
      xpReward: 50,
      rule: { type: 'welcome' },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 10,
    },
    {
      badgeId: 'profile_runner_ready',
      name: 'Profile Ready',
      description: 'Completed your public runner profile details, handle, and emergency info.',
      tier: 'common',
      category: 'onboarding',
      artworkType: 'emblem',
      emblemId: 'heart-pulse',
      borderStyle: 'solid-ring',
      primaryColor: '#0EA5E9',
      secondaryColor: '#38BDF8',
      animationEffect: 'gentle-float',
      xpReward: 75,
      rule: { type: 'profile_complete' },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 15,
    },
    {
      badgeId: 'first_gps_stride',
      name: 'First GPS Stride',
      description: 'Completed your first server-verified GPS run in the Record tracker.',
      tier: 'common',
      category: 'onboarding',
      artworkType: 'emblem',
      emblemId: 'shoe-wings',
      borderStyle: 'double-crest',
      primaryColor: '#10B981',
      secondaryColor: '#34D399',
      animationEffect: 'gentle-float',
      xpReward: 100,
      rule: { type: 'run_count', threshold: 1 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 20,
    },
    {
      badgeId: 'ten_gps_runs',
      name: 'Consistent Ten',
      description: 'Logged 10 server-verified GPS runs in the Record tracker.',
      tier: 'rare',
      category: 'streaks',
      artworkType: 'emblem',
      emblemId: 'stopwatch-gold',
      borderStyle: 'double-crest',
      primaryColor: '#2563EB',
      secondaryColor: '#60A5FA',
      animationEffect: 'shimmer-sweep',
      xpReward: 250,
      rule: { type: 'run_count', threshold: 10 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 25,
    },
    {
      badgeId: 'club_member_first',
      name: 'Club Crew Member',
      description: 'Joined an active Philippine running club community on RacePulsePH.',
      tier: 'common',
      category: 'community',
      artworkType: 'emblem',
      emblemId: 'shield-vanguard',
      borderStyle: 'ribbon-medal',
      primaryColor: '#DC2626',
      secondaryColor: '#FB923C',
      animationEffect: 'gentle-float',
      xpReward: 100,
      rule: { type: 'club_joined', threshold: 1 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 30,
    },
    {
      badgeId: 'club_double_crew',
      name: 'Multi-Club Connector',
      description: 'Became an active member of 2 running club crews.',
      tier: 'rare',
      category: 'community',
      artworkType: 'emblem',
      emblemId: 'jeepney-star',
      borderStyle: 'sunburst-ph',
      primaryColor: '#EA580C',
      secondaryColor: '#FACC15',
      animationEffect: 'shimmer-sweep',
      xpReward: 220,
      rule: { type: 'club_joined', threshold: 2 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 35,
    },
    {
      badgeId: 'first_running_friend',
      name: 'Pacer Buddy',
      description: 'Connected with your first running friend on RacePulsePH.',
      tier: 'common',
      category: 'community',
      artworkType: 'emblem',
      emblemId: 'heart-pulse',
      borderStyle: 'solid-ring',
      primaryColor: '#EC4899',
      secondaryColor: '#F472B6',
      animationEffect: 'gentle-float',
      xpReward: 80,
      rule: { type: 'friends_count', threshold: 1 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 40,
    },
    {
      badgeId: 'barkada_pack_five',
      name: 'Barkada Run Pack',
      description: 'Built a running barkada of 5 friends on RacePulsePH.',
      tier: 'rare',
      category: 'community',
      artworkType: 'emblem',
      emblemId: 'jeepney-star',
      borderStyle: 'double-crest',
      primaryColor: '#8B5CF6',
      secondaryColor: '#C084FC',
      animationEffect: 'pulse-glow',
      xpReward: 200,
      rule: { type: 'friends_count', threshold: 5 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 45,
    },
    {
      badgeId: 'story_sharer_3',
      name: 'Track Storyteller',
      description: 'Shared 3 public run stories or route snaps with the community feed.',
      tier: 'common',
      category: 'community',
      artworkType: 'emblem',
      emblemId: 'compass-rose',
      borderStyle: 'solid-ring',
      primaryColor: '#14B8A6',
      secondaryColor: '#5EEAD4',
      animationEffect: 'gentle-float',
      xpReward: 150,
      rule: { type: 'social_posts_count', threshold: 3 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 50,
    },
    {
      badgeId: 'kudos_magnet_25',
      name: 'Community Kudos Star',
      description: 'Earned 25 kudos reactions from fellow athletes across your posts.',
      tier: 'special',
      category: 'community',
      artworkType: 'emblem',
      emblemId: 'flame-spirit',
      borderStyle: 'sunburst-ph',
      primaryColor: '#F43F5E',
      secondaryColor: '#FB923C',
      animationEffect: 'pulse-glow',
      xpReward: 300,
      rule: { type: 'kudos_received', threshold: 25 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 55,
    },
    {
      badgeId: 'first_race_registered',
      name: 'Starting Corral',
      description: 'Confirmed registration or claimed an official bib for your first event.',
      tier: 'common',
      category: 'races',
      artworkType: 'emblem',
      emblemId: 'flag-finish',
      borderStyle: 'solid-ring',
      primaryColor: '#DC2626',
      secondaryColor: '#FCA5A5',
      animationEffect: 'gentle-float',
      xpReward: 100,
      rule: { type: 'race_joined', threshold: 1 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 60,
    },
    {
      badgeId: 'race_finisher_1',
      name: '1st Official Finish',
      description: 'Completed 1 finalized RacePulsePH event with a clean official timing record.',
      tier: 'common',
      category: 'races',
      artworkType: 'emblem',
      emblemId: 'flag-finish',
      borderStyle: 'ribbon-medal',
      primaryColor: '#B91C1C',
      secondaryColor: '#F59E0B',
      animationEffect: 'shimmer-sweep',
      xpReward: 150,
      rule: { type: 'race_finished', threshold: 1 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 65,
    },
    {
      badgeId: 'race_finisher_2',
      name: '2 Races Finished',
      description: 'Crossed the official finish mat across 2 finalized RacePulsePH events.',
      tier: 'rare',
      category: 'races',
      artworkType: 'emblem',
      emblemId: 'trophy-crest',
      borderStyle: 'double-crest',
      primaryColor: '#DC2626',
      secondaryColor: '#FBBF24',
      animationEffect: 'shimmer-sweep',
      xpReward: 250,
      rule: { type: 'race_finished', threshold: 2 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 70,
    },
    {
      badgeId: 'race_finisher_3',
      name: '3 Races Finished',
      description: 'Earned 3 clean official finishes across finalized RacePulsePH events.',
      tier: 'rare',
      category: 'races',
      artworkType: 'emblem',
      emblemId: 'trophy-crest',
      borderStyle: 'ribbon-medal',
      primaryColor: '#EA580C',
      secondaryColor: '#FDE047',
      animationEffect: 'pulse-glow',
      xpReward: 350,
      rule: { type: 'race_finished', threshold: 3 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 75,
    },
    {
      badgeId: 'race_finisher_4',
      name: '4 Races Finished',
      description: 'Completed 4 finalized RacePulsePH events with verified official timing.',
      tier: 'special',
      category: 'races',
      artworkType: 'emblem',
      emblemId: 'laurel-crown',
      borderStyle: 'laurel-wreath',
      primaryColor: '#0D9488',
      secondaryColor: '#FBBF24',
      animationEffect: 'pulse-glow',
      xpReward: 450,
      rule: { type: 'race_finished', threshold: 4 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 80,
    },
    {
      badgeId: 'race_finisher_5',
      name: '5 Races Finisher Club',
      description: 'Completed 5 finalized RacePulsePH events on official timing sheets.',
      tier: 'epic',
      category: 'races',
      artworkType: 'emblem',
      emblemId: 'laurel-crown',
      borderStyle: 'sunburst-ph',
      primaryColor: '#7C3AED',
      secondaryColor: '#F59E0B',
      animationEffect: 'prism-tilt',
      xpReward: 600,
      rule: { type: 'race_finished', threshold: 5 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 85,
    },
    {
      badgeId: 'race_finisher_10',
      name: '10 Races Legend',
      description: 'Logged 10 clean official finishes across finalized RacePulsePH events.',
      tier: 'legendary',
      category: 'races',
      artworkType: 'emblem',
      emblemId: 'diamond-alamat',
      borderStyle: 'diamond-cut',
      primaryColor: '#B91C1C',
      secondaryColor: '#FDE047',
      animationEffect: 'sparkle-orbit',
      xpReward: 1200,
      rule: { type: 'race_finished', threshold: 10 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 90,
    },
    {
      badgeId: 'official_finisher',
      name: 'Official Finisher',
      description: 'Crossed the finish mat in a finalized RacePulsePH event with a clean timing record.',
      tier: 'special',
      category: 'races',
      artworkType: 'emblem',
      emblemId: 'trophy-crest',
      borderStyle: 'ribbon-medal',
      primaryColor: '#B91C1C',
      secondaryColor: '#FBBF24',
      animationEffect: 'pulse-glow',
      xpReward: 400,
      rule: { type: 'race_finished', threshold: 1 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 95,
    },
    {
      badgeId: 'race_podium_first',
      name: 'Podium Breaker',
      description: 'Finished inside the overall Top 3 podium in an official finalized race.',
      tier: 'special',
      category: 'races',
      artworkType: 'emblem',
      emblemId: 'trophy-crest',
      borderStyle: 'sunburst-ph',
      primaryColor: '#D97706',
      secondaryColor: '#FEF08A',
      animationEffect: 'pulse-glow',
      xpReward: 400,
      rule: { type: 'race_podium', threshold: 1 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 105,
    },
    {
      badgeId: 'race_podium_three',
      name: 'Three-Time Podiumist',
      description: 'Earned 3 Top 3 podium finishes in official finalized RacePulsePH events.',
      tier: 'epic',
      category: 'races',
      artworkType: 'emblem',
      emblemId: 'laurel-crown',
      borderStyle: 'diamond-cut',
      primaryColor: '#EA580C',
      secondaryColor: '#FDE047',
      animationEffect: 'sparkle-orbit',
      xpReward: 850,
      rule: { type: 'race_podium', threshold: 3 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 110,
    },
    {
      badgeId: 'race_champion_first',
      name: 'Overall Race Champion',
      description: 'Captured 1st Overall victory in a finalized RacePulsePH event.',
      tier: 'epic',
      category: 'races',
      artworkType: 'emblem',
      emblemId: 'laurel-crown',
      borderStyle: 'alamat-gold',
      primaryColor: '#F59E0B',
      secondaryColor: '#DC2626',
      animationEffect: 'flame-aura',
      xpReward: 500,
      rule: { type: 'race_champion', threshold: 1 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 115,
    },
    {
      badgeId: 'race_champion_multi',
      name: '2x Race Champion',
      description: 'Claimed 1st Overall victory in 2 finalized RacePulsePH races.',
      tier: 'legendary',
      category: 'races',
      artworkType: 'emblem',
      emblemId: 'diamond-alamat',
      borderStyle: 'alamat-gold',
      primaryColor: '#DC2626',
      secondaryColor: '#FACC15',
      animationEffect: 'flame-aura',
      xpReward: 1200,
      rule: { type: 'race_champion', threshold: 2 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 120,
    },
    {
      badgeId: 'three_k_spark',
      name: '3K Spark',
      description: 'Completed a verified 3 km run or official 3K race distance.',
      tier: 'common',
      category: 'distance',
      artworkType: 'emblem',
      emblemId: 'lightning-bolt',
      borderStyle: 'solid-ring',
      primaryColor: '#0EA5E9',
      secondaryColor: '#7DD3FC',
      animationEffect: 'gentle-float',
      xpReward: 80,
      rule: { type: 'run_single_distance_km', threshold: 3 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 125,
    },
    {
      badgeId: 'five_k_finisher',
      name: '5K Strider',
      description: 'Completed a verified 5 km run or official 5K race distance.',
      tier: 'common',
      category: 'distance',
      artworkType: 'emblem',
      emblemId: 'shoe-wings',
      borderStyle: 'double-crest',
      primaryColor: '#10B981',
      secondaryColor: '#6EE7B7',
      animationEffect: 'shimmer-sweep',
      xpReward: 120,
      rule: { type: 'run_single_distance_km', threshold: 5 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 130,
    },
    {
      badgeId: 'ten_k_club',
      name: '10K Club',
      description: 'Logged a verified single run or official finish of at least 10 km.',
      tier: 'rare',
      category: 'distance',
      artworkType: 'emblem',
      emblemId: 'lightning-bolt',
      borderStyle: 'hex-tactical',
      primaryColor: '#0EA5E9',
      secondaryColor: '#38BDF8',
      animationEffect: 'shimmer-sweep',
      xpReward: 250,
      rule: { type: 'run_single_distance_km', threshold: 10 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 135,
    },
    {
      badgeId: 'fifteen_k_endurance',
      name: '15K Trail Blazer',
      description: 'Conquered a verified 15 km long run or official trail race.',
      tier: 'special',
      category: 'distance',
      artworkType: 'emblem',
      emblemId: 'mountain-peak',
      borderStyle: 'hex-tactical',
      primaryColor: '#0D9488',
      secondaryColor: '#2DD4BF',
      animationEffect: 'prism-tilt',
      xpReward: 350,
      rule: { type: 'run_single_distance_km', threshold: 15 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 140,
    },
    {
      badgeId: 'half_marathon_21k',
      name: 'Half Marathoner 21K',
      description: 'Completed a verified 21 km run or official Half Marathon race finish.',
      tier: 'epic',
      category: 'distance',
      artworkType: 'emblem',
      emblemId: 'stopwatch-gold',
      borderStyle: 'laurel-wreath',
      primaryColor: '#2563EB',
      secondaryColor: '#F59E0B',
      animationEffect: 'sparkle-orbit',
      xpReward: 550,
      rule: { type: 'run_single_distance_km', threshold: 21 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 145,
    },
    {
      badgeId: 'marathon_legend_42k',
      name: 'Full Marathon 42K',
      description: 'Conquered the full 42 km marathon distance on GPS or official race sheet.',
      tier: 'legendary',
      category: 'distance',
      artworkType: 'emblem',
      emblemId: 'diamond-alamat',
      borderStyle: 'diamond-cut',
      primaryColor: '#7C3AED',
      secondaryColor: '#FDE047',
      animationEffect: 'flame-aura',
      xpReward: 1100,
      rule: { type: 'run_single_distance_km', threshold: 42 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 150,
    },
    {
      badgeId: 'cumulative_50km',
      name: '50K Road Apprentice',
      description: 'Accumulated 50 km of verified GPS runs and official race finishes.',
      tier: 'rare',
      category: 'distance',
      artworkType: 'emblem',
      emblemId: 'wave-runner',
      borderStyle: 'double-crest',
      primaryColor: '#0284C7',
      secondaryColor: '#38BDF8',
      animationEffect: 'shimmer-sweep',
      xpReward: 200,
      rule: { type: 'run_total_distance_km', threshold: 50 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 155,
    },
    {
      badgeId: 'cumulative_100km',
      name: 'Century Runner 100K',
      description: 'Accumulated 100 km across verified runs and official race finishes.',
      tier: 'special',
      category: 'distance',
      artworkType: 'emblem',
      emblemId: 'flame-spirit',
      borderStyle: 'sunburst-ph',
      primaryColor: '#EA580C',
      secondaryColor: '#FACC15',
      animationEffect: 'pulse-glow',
      xpReward: 400,
      rule: { type: 'run_total_distance_km', threshold: 100 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 160,
    },
    {
      badgeId: 'cumulative_250km',
      name: 'Quarter-Millennium 250K',
      description: 'Logged 250 km across verified GPS runs and official race finishes.',
      tier: 'epic',
      category: 'distance',
      artworkType: 'emblem',
      emblemId: 'volcano-summit',
      borderStyle: 'cyber-bezel',
      primaryColor: '#4F46E5',
      secondaryColor: '#22D3EE',
      animationEffect: 'sparkle-orbit',
      xpReward: 800,
      rule: { type: 'run_total_distance_km', threshold: 250 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 165,
    },
    {
      badgeId: 'cordillera_climber',
      name: 'Cordillera Climber',
      description: 'Accumulated 1,000 m of verified elevation gain across your recorded climbs.',
      tier: 'epic',
      category: 'elevation',
      artworkType: 'emblem',
      emblemId: 'mountain-peak',
      borderStyle: 'laurel-wreath',
      primaryColor: '#059669',
      secondaryColor: '#A3E635',
      animationEffect: 'prism-tilt',
      xpReward: 500,
      rule: { type: 'run_total_elevation_m', threshold: 1000 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 170,
    },
    {
      badgeId: 'dawn_patrol_ph',
      name: 'Dawn Patrol PH',
      description: 'Started a verified run between 4:00 AM and 6:59 AM PHT before the morning heat.',
      tier: 'rare',
      category: 'special',
      artworkType: 'emblem',
      emblemId: 'sunrise-burst',
      borderStyle: 'sunburst-ph',
      primaryColor: '#F59E0B',
      secondaryColor: '#EA580C',
      animationEffect: 'pulse-glow',
      xpReward: 150,
      rule: { type: 'run_time_window', threshold: 1, startHourPht: 4, endHourPht: 6 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 175,
    },
    {
      badgeId: 'night_owl_strider',
      name: 'BGC Night Strider',
      description: 'Started a verified evening run between 7:00 PM and 11:59 PM PHT.',
      tier: 'rare',
      category: 'special',
      artworkType: 'emblem',
      emblemId: 'moon-night',
      borderStyle: 'cyber-bezel',
      primaryColor: '#312E81',
      secondaryColor: '#38BDF8',
      animationEffect: 'gentle-float',
      xpReward: 150,
      rule: { type: 'run_time_window', threshold: 1, startHourPht: 19, endHourPht: 23 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 180,
    },
    {
      badgeId: 'weekly_streak_4',
      name: 'Four-Week Fire',
      description: 'Maintained at least one verified GPS run every week for 4 consecutive PHT weeks.',
      tier: 'special',
      category: 'streaks',
      artworkType: 'emblem',
      emblemId: 'flame-spirit',
      borderStyle: 'ribbon-medal',
      primaryColor: '#E11D48',
      secondaryColor: '#FBBF24',
      animationEffect: 'pulse-glow',
      xpReward: 400,
      rule: { type: 'run_streak_weeks', threshold: 4 },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 185,
    },
    {
      badgeId: 'archipelago_explorer',
      name: 'Archipelago Explorer',
      description: 'Completed verified runs across Luzon, Visayas, and Mindanao.',
      tier: 'legendary',
      category: 'exploration',
      artworkType: 'emblem',
      emblemId: 'island-archipelago',
      borderStyle: 'diamond-cut',
      primaryColor: '#2563EB',
      secondaryColor: '#22D3EE',
      animationEffect: 'sparkle-orbit',
      xpReward: 1000,
      rule: {
        type: 'regions_explored',
        threshold: 3,
        targetRegions: ['Luzon', 'Visayas', 'Mindanao'],
      },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 190,
    },
    {
      badgeId: 'alamat_founder',
      name: 'Alamat Founder',
      description: 'Awarded by RacePulsePH stewards to founding athletes and community builders.',
      tier: 'alamat',
      category: 'special',
      artworkType: 'emblem',
      emblemId: 'diamond-alamat',
      borderStyle: 'alamat-gold',
      primaryColor: '#F59E0B',
      secondaryColor: '#EF4444',
      animationEffect: 'flame-aura',
      xpReward: 1500,
      rule: { type: 'manual_grant' },
      hiddenUntilEarned: true,
      status: 'active',
      sortOrder: 200,
    },
  ];

  return definitions.map((entry) => validateBadgeDefinitionInput(entry, actorUid, nowIso));
}

function xpForLevel(level) {
  if (typeof level !== 'number' || !Number.isFinite(level) || level <= 1) return 0;
  const wholeLevel = Math.floor(level);
  // (wholeLevel - 1) * wholeLevel is always even, so multiplying by 50 stays exact integer.
  return 50 * (wholeLevel - 1) * wholeLevel;
}

function getRankTitleForLevel(level) {
  for (const tier of RANK_THRESHOLDS) {
    if (level >= tier.minLevel) return tier.title;
  }
  return 'Pacer';
}

function computeLevelFromXp(totalXp) {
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

  return {
    totalXp: safeXp,
    level: low,
    currentLevelXp: xpForLevel(low),
    nextLevelXp: xpForLevel(low + 1),
    rankTitle: getRankTitleForLevel(low),
  };
}

const SPEED_XP_BASELINE_PACE_SEC = 420;
const SPEED_XP_CAP_PACE_SEC = 210;
const SPEED_XP_MIN_FLOOR_PACE_SEC = 150;
const SPEED_XP_MIN_DISTANCE_M = 1000;
const MIN_RUN_COMPLETION_XP = 15;
const MAX_RUN_COMPLETION_XP = 2000;

function computeRunXpBreakdown(runSummary) {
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

  let paceSecPerKm = null;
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

  let paceTierLabel = 'Base Effort';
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

function computeRunCompletionXp(runSummary) {
  return computeRunXpBreakdown(runSummary).totalXp;
}

function parseTimestampMs(isoString) {
  if (typeof isoString !== 'string') return null;
  const trimmed = isoString.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
}

function getPhtHour(isoString) {
  const ms = parseTimestampMs(isoString);
  if (ms === null) return null;
  return new Date(ms + PHT_OFFSET_MS).getUTCHours();
}

function getPhtWeekIndex(isoString) {
  const ms = parseTimestampMs(isoString);
  if (ms === null) return null;
  // Unix epoch (1970-01-01) was Thursday; shifting by +3 days aligns Monday to multiples of 7.
  const phtDay = Math.floor((ms + PHT_OFFSET_MS) / MS_PER_DAY);
  return Math.floor((phtDay + 3) / 7);
}

function getVerifiedRuns(factsOrRuns) {
  const list = Array.isArray(factsOrRuns)
    ? factsOrRuns
    : Array.isArray(factsOrRuns?.verifiedRuns)
      ? factsOrRuns.verifiedRuns
      : Array.isArray(factsOrRuns?.runs)
        ? factsOrRuns.runs
        : [];
  return list.filter((run) => run && run.verificationStatus === 'verified');
}

function computeRunStreakWeeksPht(verifiedRuns, nowIso = new Date().toISOString()) {
  const nowWeek = getPhtWeekIndex(nowIso) ?? getPhtWeekIndex(new Date().toISOString());
  const runs = getVerifiedRuns(verifiedRuns);
  if (runs.length === 0 || nowWeek === null) {
    return { runStreakWeeks: 0, runStreakGraceRemaining: 0 };
  }

  const weekSet = new Set();
  for (const run of runs) {
    const ts = run.startedAt || run.finishedAt || run.createdAt;
    const wk = getPhtWeekIndex(ts);
    if (wk !== null && wk <= nowWeek) {
      weekSet.add(wk);
    }
  }
  if (weekSet.size === 0) {
    return { runStreakWeeks: 0, runStreakGraceRemaining: 0 };
  }

  const sortedWeeks = Array.from(weekSet).sort((a, b) => a - b);
  let streak = 1;
  let uninterrupted = 1;
  let grace = 0;

  for (let i = 1; i < sortedWeeks.length; i += 1) {
    const missed = sortedWeeks[i] - sortedWeeks[i - 1] - 1;
    if (missed === 0) {
      streak += 1;
      uninterrupted += 1;
      if (uninterrupted % 4 === 0) {
        grace += 1;
      }
    } else if (missed <= grace) {
      grace -= missed;
      streak += 1;
      uninterrupted = 1;
    } else {
      streak = 1;
      uninterrupted = 1;
      grace = 0;
    }
  }

  const lastActiveWeek = sortedWeeks[sortedWeeks.length - 1];
  const completedMissedAfterLast = Math.max(0, nowWeek - 1 - lastActiveWeek);
  if (completedMissedAfterLast > grace) {
    return { runStreakWeeks: 0, runStreakGraceRemaining: 0 };
  }

  return {
    runStreakWeeks: streak,
    runStreakGraceRemaining: grace - completedMissedAfterLast,
  };
}

function parseWindowBoundMs(raw, isUpperBound) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') return Number.NaN;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (ISO_DATE_ONLY_RE.test(trimmed)) {
    return Date.parse(`${trimmed}${isUpperBound ? 'T23:59:59.999Z' : 'T00:00:00.000Z'}`);
  }
  return Date.parse(trimmed);
}

function isBadgeWithinActiveWindow(badge, nowIso = new Date().toISOString()) {
  if (!badge || typeof badge !== 'object') return false;
  const nowMs = parseTimestampMs(nowIso);
  if (nowMs === null) return false;

  const fromMs = parseWindowBoundMs(badge.activeFrom, false);
  if (fromMs !== null) {
    if (!Number.isFinite(fromMs) || nowMs < fromMs) return false;
  }

  const untilMs = parseWindowBoundMs(badge.activeUntil, true);
  if (untilMs !== null) {
    if (!Number.isFinite(untilMs) || nowMs > untilMs) return false;
  }

  return true;
}

function lookupMapOrObject(container, key) {
  if (!container) return undefined;
  if (typeof container.get === 'function') return container.get(key);
  return Object.prototype.hasOwnProperty.call(container, key) ? container[key] : undefined;
}

function buildRaceLookup(races) {
  const byId = new Map();
  if (!races) return byId;
  if (typeof races.forEach === 'function' && !Array.isArray(races)) {
    races.forEach((race, key) => {
      if (race && typeof race === 'object') {
        const id = String(race.id || race.raceId || key || '').trim();
        if (id) byId.set(id, race);
      }
    });
    return byId;
  }
  if (Array.isArray(races)) {
    for (const race of races) {
      if (!race || typeof race !== 'object') continue;
      const id = String(race.id || race.raceId || '').trim();
      if (id) byId.set(id, race);
    }
    return byId;
  }
  for (const [key, race] of Object.entries(races)) {
    if (race && typeof race === 'object') {
      const id = String(race.id || race.raceId || key || '').trim();
      if (id) byId.set(id, race);
    }
  }
  return byId;
}

function parseOfficialFinishDistanceKm(distanceLabel, raceDistances = []) {
  const rawLabel = String(distanceLabel || '').trim();
  const normalizedLabel = rawLabel.toLowerCase();
  if (Array.isArray(raceDistances)) {
    const matched = raceDistances.find((item) => {
      if (!item || typeof item !== 'object') return false;
      const itemLabel = String(item.label || item.name || item.id || '').trim().toLowerCase();
      return Boolean(itemLabel) && itemLabel === normalizedLabel;
    });
    if (matched && typeof matched.km === 'number' && Number.isFinite(matched.km) && matched.km > 0) {
      return matched.km;
    }
  }
  const kmMatch = /(\d+(?:\.\d+)?)\s*k(?:m)?\b/i.exec(rawLabel);
  if (kmMatch) {
    const parsed = Number(kmMatch[1]);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  if (/half\s*marathon/i.test(rawLabel)) return 21.1;
  if (/\bmarathon\b/i.test(rawLabel)) return 42.2;
  return 0;
}

function collectVerifiedOfficialFinishes(races, liveResultsByRaceId, userRegistrations) {
  const raceIds = new Set();
  const finishes = [];
  const raceById = buildRaceLookup(races);
  const regsByRaceBib = new Map();

  for (const reg of userRegistrations || []) {
    if (!reg || typeof reg !== 'object') continue;
    if (reg.isFreeSlot === true || reg.runner?.isFreeSlot === true) continue;
    const raceId = String(reg.raceId || reg.runner?.raceId || '').trim();
    const bibNumber = String(reg.bibNumber || reg.runner?.bibNumber || '')
      .trim()
      .toUpperCase();
    if (!raceId || !bibNumber) continue;
    let raceRegs = regsByRaceBib.get(raceId);
    if (!raceRegs) {
      raceRegs = new Map();
      regsByRaceBib.set(raceId, raceRegs);
    }
    if (!raceRegs.has(bibNumber)) {
      raceRegs.set(bibNumber, reg);
    }
  }

  for (const [raceId, userBibMap] of regsByRaceBib.entries()) {
    const race = raceById.get(raceId);
    if (race?.isTestRace === true) continue;
    const hasCompletedAt =
      Boolean(race?.completedAt) &&
      (typeof race.completedAt !== 'string' || race.completedAt.trim().length > 0);
    if (!hasCompletedAt) continue;

    const liveResults = lookupMapOrObject(liveResultsByRaceId, raceId);
    const officialResults = Array.isArray(liveResults?.officialResults)
      ? liveResults.officialResults
      : [];

    let cleanMatch = null;
    for (const entry of officialResults) {
      if (!entry || entry.isFreeSlot === true || entry.disqualified || entry.finishReviewRequired) {
        continue;
      }
      const bib = String(entry.bibNumber || '').trim().toUpperCase();
      if (!bib || !userBibMap.has(bib)) continue;
      cleanMatch = { entry, reg: userBibMap.get(bib) };
      break;
    }

    if (cleanMatch) {
      raceIds.add(raceId);
      const { entry, reg } = cleanMatch;
      const distanceLabel = entry.distance || reg.distance || reg.runner?.distance || '';
      const distanceKm = parseOfficialFinishDistanceKm(distanceLabel, race?.distances);
      const rawRank = entry.podiumIneligible ? 0 : Number(entry.overallRank ?? entry.rank ?? 0);
      const rank = Number.isInteger(rawRank) && rawRank > 0 ? rawRank : 0;
      finishes.push({ raceId, distanceKm, rank });
    }
  }

  return { raceIds, finishes };
}

function collectVerifiedFinishedRaceIds(races, liveResultsByRaceId, userRegistrations) {
  return collectVerifiedOfficialFinishes(races, liveResultsByRaceId, userRegistrations).raceIds;
}

function isUserProfileComplete(facts) {
  if (facts?.profileComplete === true) return true;
  const user = facts?.user || facts?.profile;
  if (!user || typeof user !== 'object') return false;
  const hasText = (val) => typeof val === 'string' && val.trim().length > 0;
  if (!hasText(user.displayName) || !hasText(user.username)) return false;

  let enrichmentSignals = 0;
  if (hasText(user.bio)) enrichmentSignals += 1;
  if (hasText(user.location)) enrichmentSignals += 1;
  if (hasText(user.favoriteDistance)) enrichmentSignals += 1;
  if (typeof user.weightKg === 'number' && Number.isFinite(user.weightKg) && user.weightKg >= 25) {
    enrichmentSignals += 1;
  }
  if (hasText(user.emergencyContactName) && hasText(user.emergencyContactPhone)) {
    enrichmentSignals += 1;
  }
  return enrichmentSignals >= 2;
}

function collectJoinedRaceIds(facts) {
  const joined = new Set();
  for (const id of facts?.joinedRaceIds || []) {
    if (typeof id === 'string' && id.trim()) joined.add(id.trim());
  }
  const regs = [
    ...(facts?.userRegistrations || []),
    ...(facts?.runners || []),
    ...(facts?.runnerClaims || []),
  ];
  for (const reg of regs) {
    if (!reg || reg.isFreeSlot === true || reg.runner?.isFreeSlot === true) continue;
    if (reg.paymentStatus === 'pending' || reg.runner?.paymentStatus === 'pending') continue;
    const raceId = String(reg.raceId || reg.runner?.raceId || '').trim();
    if (raceId) joined.add(raceId);
  }
  return joined;
}

function collectOfficialFinishes(facts) {
  if (Array.isArray(facts?.officialFinishes)) {
    return facts.officialFinishes.filter((item) => item && typeof item === 'object');
  }
  const regs = [
    ...(facts?.userRegistrations || []),
    ...(facts?.runners || []),
    ...(facts?.runnerClaims || []),
  ];
  if (!facts?.races || !facts?.liveResultsByRaceId || regs.length === 0) {
    return [];
  }
  return collectVerifiedOfficialFinishes(facts.races, facts.liveResultsByRaceId, regs).finishes;
}

function collectFinishedRaceIds(facts) {
  if (facts?.verifiedFinishedRaceIds) {
    const out = new Set();
    for (const id of facts.verifiedFinishedRaceIds) {
      if (typeof id === 'string') {
        const trimmed = id.trim();
        if (trimmed) out.add(trimmed);
      }
    }
    return out;
  }
  const regs = [
    ...(facts?.userRegistrations || []),
    ...(facts?.runners || []),
    ...(facts?.runnerClaims || []),
  ];
  if (!facts?.races || !facts?.liveResultsByRaceId || regs.length === 0) {
    return new Set();
  }
  return collectVerifiedFinishedRaceIds(facts.races, facts.liveResultsByRaceId, regs);
}

function collectExploredRegions(facts, verifiedRuns) {
  const regions = new Set();
  for (const run of verifiedRuns) {
    for (const group of run.islandGroups || []) {
      if (typeof group === 'string' && group.trim()) {
        regions.add(group.trim().toLowerCase());
      }
    }
    const courseRegion = run.courseRef?.region;
    if (typeof courseRegion === 'string' && courseRegion.trim()) {
      regions.add(courseRegion.trim().toLowerCase());
    }
  }
  for (const r of facts?.exploredRegions || []) {
    if (typeof r === 'string' && r.trim()) {
      regions.add(r.trim().toLowerCase());
    }
  }
  return regions;
}

function collectJoinedClubsCount(facts) {
  const clubIds = new Set();
  for (const id of facts?.joinedClubIds || []) {
    if (typeof id === 'string' && id.trim()) clubIds.add(id.trim());
  }
  for (const membership of facts?.clubMemberships || []) {
    if (!membership || typeof membership !== 'object') continue;
    if (
      membership.status !== undefined &&
      membership.status !== null &&
      membership.status !== 'active'
    ) {
      continue;
    }
    const id = typeof membership.clubId === 'string' ? membership.clubId.trim() : '';
    if (id) clubIds.add(id);
  }
  if (Array.isArray(facts?.joinedClubIds) || Array.isArray(facts?.clubMemberships)) {
    return clubIds.size;
  }
  return typeof facts?.clubsCount === 'number' && Number.isFinite(facts.clubsCount)
    ? Math.max(0, Math.floor(facts.clubsCount))
    : 0;
}

function isHourInPhtWindow(hour, startHour, endHour) {
  if (hour === null) return false;
  if (startHour <= endHour) {
    return hour >= startHour && hour <= endHour;
  }
  return hour >= startHour || hour <= endHour;
}

function evaluateBadgeRule(badge, facts = {}, nowIso = new Date().toISOString()) {
  if (!badge || typeof badge !== 'object') return false;
  if (badge.status && badge.status !== 'active') return false;
  if (!isBadgeWithinActiveWindow(badge, nowIso)) return false;

  const rule = badge.rule;
  if (!rule || typeof rule !== 'object' || typeof rule.type !== 'string') return false;
  if (rule.type === 'manual_grant') return false;

  const verifiedRuns = getVerifiedRuns(facts);

  switch (rule.type) {
    case 'welcome':
      return facts?.accountActive !== false;

    case 'profile_complete':
      return isUserProfileComplete(facts);

    case 'race_joined': {
      const joined = collectJoinedRaceIds(facts);
      if (rule.raceId) return joined.has(rule.raceId);
      return joined.size >= (rule.threshold || 1);
    }

    case 'race_finished': {
      const finished = collectFinishedRaceIds(facts);
      if (rule.raceId) return finished.has(rule.raceId);
      return finished.size >= (rule.threshold || 1);
    }

    case 'race_podium': {
      const finishes = collectOfficialFinishes(facts).filter(
        (f) => f.rank >= 1 && f.rank <= 3 && (!rule.raceId || f.raceId === rule.raceId),
      );
      if (rule.raceId) return finishes.length > 0;
      return finishes.length >= (rule.threshold || 1);
    }

    case 'race_champion': {
      const wins = collectOfficialFinishes(facts).filter(
        (f) => f.rank === 1 && (!rule.raceId || f.raceId === rule.raceId),
      );
      if (rule.raceId) return wins.length > 0;
      return wins.length >= (rule.threshold || 1);
    }

    case 'run_count':
      return verifiedRuns.length >= rule.threshold;

    case 'run_single_distance_km': {
      const minDistanceM = Math.round(rule.threshold * 1000);
      if (
        verifiedRuns.some(
          (run) =>
            typeof run.distanceM === 'number' &&
            Number.isFinite(run.distanceM) &&
            run.distanceM >= minDistanceM,
        )
      ) {
        return true;
      }
      return collectOfficialFinishes(facts).some(
        (f) => typeof f.distanceKm === 'number' && Math.round(f.distanceKm * 1000) >= minDistanceM,
      );
    }

    case 'run_total_distance_km': {
      const requiredM = Math.round(rule.threshold * 1000);
      let totalM = 0;
      for (const run of verifiedRuns) {
        if (typeof run.distanceM === 'number' && Number.isFinite(run.distanceM) && run.distanceM > 0) {
          totalM += run.distanceM;
        }
      }
      for (const finish of collectOfficialFinishes(facts)) {
        if (typeof finish.distanceKm === 'number' && Number.isFinite(finish.distanceKm) && finish.distanceKm > 0) {
          totalM += Math.round(finish.distanceKm * 1000);
        }
      }
      return totalM >= requiredM;
    }

    case 'run_total_elevation_m': {
      let totalElevationM = 0;
      for (const run of verifiedRuns) {
        if (
          typeof run.elevationGainM === 'number' &&
          Number.isFinite(run.elevationGainM) &&
          run.elevationGainM > 0
        ) {
          totalElevationM += run.elevationGainM;
        }
      }
      return totalElevationM >= rule.threshold;
    }

    case 'run_time_window': {
      let matchingCount = 0;
      for (const run of verifiedRuns) {
        const ts = run.startedAt || run.finishedAt || run.createdAt;
        const hour = getPhtHour(ts);
        if (isHourInPhtWindow(hour, rule.startHourPht, rule.endHourPht)) {
          matchingCount += 1;
        }
      }
      return matchingCount >= (rule.threshold || 1);
    }

    case 'regions_explored': {
      const explored = collectExploredRegions(facts, verifiedRuns);
      if (Array.isArray(rule.targetRegions) && rule.targetRegions.length > 0) {
        let matched = 0;
        for (const target of rule.targetRegions) {
          if (explored.has(String(target).trim().toLowerCase())) {
            matched += 1;
          }
        }
        return matched >= (rule.threshold || rule.targetRegions.length);
      }
      return explored.size >= (rule.threshold || 1);
    }

    case 'club_joined':
      return collectJoinedClubsCount(facts) >= (rule.threshold || 1);

    case 'friends_count': {
      let count = 0;
      if (Array.isArray(facts?.friendIds)) {
        const uniqueFriends = new Set();
        for (const id of facts.friendIds) {
          if (typeof id === 'string') {
            const trimmed = id.trim();
            if (trimmed) uniqueFriends.add(trimmed);
          }
        }
        count = uniqueFriends.size;
      } else if (typeof facts?.friendsCount === 'number' && Number.isFinite(facts.friendsCount)) {
        count = Math.max(0, Math.floor(facts.friendsCount));
      }
      return count >= rule.threshold;
    }

    case 'social_posts_count': {
      const count = Array.isArray(facts?.socialPosts)
        ? facts.socialPosts.filter((p) => p && !p.deletedAt).length
        : typeof facts?.socialPostsCount === 'number' && Number.isFinite(facts.socialPostsCount)
          ? Math.max(0, Math.floor(facts.socialPostsCount))
          : 0;
      return count >= rule.threshold;
    }

    case 'kudos_received': {
      let count = 0;
      if (typeof facts?.kudosReceived === 'number' && Number.isFinite(facts.kudosReceived)) {
        count = Math.max(0, Math.floor(facts.kudosReceived));
      } else if (typeof facts?.kudosCount === 'number' && Number.isFinite(facts.kudosCount)) {
        count = Math.max(0, Math.floor(facts.kudosCount));
      } else if (Array.isArray(facts?.socialPosts)) {
        for (const post of facts.socialPosts) {
          if (post && !post.deletedAt && typeof post.kudosCount === 'number' && Number.isFinite(post.kudosCount)) {
            count += Math.max(0, Math.floor(post.kudosCount));
          }
        }
      }
      return count >= rule.threshold;
    }

    case 'run_streak_weeks': {
      const hasRunArray = Array.isArray(facts?.verifiedRuns) || Array.isArray(facts?.runs);
      const streak = hasRunArray
        ? computeRunStreakWeeksPht(verifiedRuns, nowIso).runStreakWeeks
        : typeof facts?.runStreakWeeks === 'number' && Number.isFinite(facts.runStreakWeeks)
          ? Math.max(0, Math.floor(facts.runStreakWeeks))
          : 0;
      return streak >= rule.threshold;
    }

    case 'inbox_streak_days': {
      const days =
        typeof facts?.inboxStreakDays === 'number' && Number.isFinite(facts.inboxStreakDays)
          ? Math.max(0, Math.floor(facts.inboxStreakDays))
          : typeof facts?.maxInboxStreakDays === 'number' && Number.isFinite(facts.maxInboxStreakDays)
            ? Math.max(0, Math.floor(facts.maxInboxStreakDays))
            : 0;
      return days >= rule.threshold;
    }

    default:
      return false;
  }
}

module.exports = {
  ALLOWED_BADGE_ASSET_PATH_RE,
  BADGE_ANIMATION_EFFECTS,
  BADGE_BORDER_STYLES,
  BADGE_CATEGORIES,
  BADGE_EMBLEM_IDS,
  BADGE_RULE_TYPES,
  BADGE_TIERS,
  buildStarterBadgePack,
  collectVerifiedFinishedRaceIds,
  collectVerifiedOfficialFinishes,
  computeLevelFromXp,
  computeRunCompletionXp,
  computeRunXpBreakdown,
  computeRunStreakWeeksPht,
  SPEED_XP_BASELINE_PACE_SEC,
  SPEED_XP_CAP_PACE_SEC,
  SPEED_XP_MIN_FLOOR_PACE_SEC,
  SPEED_XP_MIN_DISTANCE_M,
  MIN_RUN_COMPLETION_XP,
  MAX_RUN_COMPLETION_XP,
  evaluateBadgeRule,
  getPhtHour,
  getPhtWeekIndex,
  isBadgeWithinActiveWindow,
  validateBadgeDefinitionInput,
  xpForLevel,
};
