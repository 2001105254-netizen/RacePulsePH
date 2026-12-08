'use strict';

const crypto = require('node:crypto');
const { computeLevelFromXp, computeRunCompletionXp } = require('./badge-engine');
const { FASTEST_EFFORT_CATEGORIES, computeFastestKmEfforts, round1 } = require('./run-math');

const LEADERBOARD_STATS_VERSION = 3;
const OFFICIAL_RACE_SYNC_TTL_MS = 15 * 60 * 1000;
const OFFICIAL_ATHLETE_UID_PREFIX = 'official_';
const LEADERBOARD_BOARDS = new Set([
  'fastest_km',
  'total_distance',
  'total_elevation',
  'overall_level',
]);
const FASTEST_KM_CATEGORIES = ['1k', '3k', '5k', '10k', '15k', '16k', '21k', '32k', '42k', '50k', '100k'];
const LEADERBOARD_TIMEFRAMES = new Set(['month', 'all_time']);
const LEADERBOARD_SCOPES = new Set([
  'all_ph',
  'Luzon',
  'Visayas',
  'Mindanao',
  'friends',
  'club',
]);
const LEADERBOARD_DIVISIONS = new Set(['all', 'open', 'male', 'female']);
const PROFILE_DIVISIONS = new Set(['open', 'male', 'female']);
const LEADERBOARD_AGE_GROUPS = new Set(['all', 'u18', '18-29', '30-39', '40-49', '50-59', '60-69', '70+']);
const PROFILE_AGE_GROUPS = new Set(['unspecified', 'u18', '18-29', '30-39', '40-49', '50-59', '60-69', '70+']);
const VALID_CLUB_ID_RE = /^[a-z0-9_-]{3,40}$/;
const VALID_REQUEST_ID_RE = /^[a-zA-Z0-9-]{16,64}$/;
const FREE_SLOT_PLACEHOLDER_RE =
  /^(?:FREE\s+(?:(?:SOLO|DUO|TRIO|GROUP)\s+)?SLOTS?(?:\s+[-#]?\s*\S+)?|BIB\s+#?\S+)$/i;

function isUnnamedFreeSlot(runner) {
  if (!runner || runner.isFreeSlot !== true) return false;
  const trimmed = String(runner.fullName || '').trim();
  return !trimmed || FREE_SLOT_PLACEHOLDER_RE.test(trimmed);
}

function isSyntheticRunnerUid(uid) {
  const value = String(uid || '');
  return (
    value.startsWith('import_') ||
    value.startsWith('walkin_') ||
    value.startsWith('slot_') ||
    value.startsWith('free_')
  );
}

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function computeHash(obj) {
  return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

function checkIdempotentReplay(idempSnap, reqDigest) {
  if (!idempSnap || !idempSnap.exists) return null;
  if (idempSnap.data().digest !== reqDigest) {
    fail('Request ID already used for a different operation.', 409);
  }
  return idempSnap.data().response;
}

function getPhtMonthKey(isoString = new Date().toISOString()) {
  const parsedMs = typeof isoString === 'string' ? Date.parse(isoString) : NaN;
  const date = Number.isFinite(parsedMs) ? new Date(parsedMs) : new Date();
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Manila',
      year: 'numeric',
      month: '2-digit',
    }).format(date);
  } catch {
    const shifted = new Date(date.getTime() + 8 * 60 * 60 * 1000);
    const y = shifted.getUTCFullYear();
    const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
    return `${y}-${m}`;
  }
}

function formatPaceDisplay(paceSecPerKm) {
  if (typeof paceSecPerKm !== 'number' || !Number.isFinite(paceSecPerKm) || paceSecPerKm <= 0) {
    return '--:-- /km';
  }
  const rounded = Math.round(paceSecPerKm);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}:${String(secs).padStart(2, '0')} /km`;
}

function formatDistanceDisplay(distanceM) {
  const safe = typeof distanceM === 'number' && Number.isFinite(distanceM) && distanceM > 0 ? distanceM : 0;
  if (safe >= 1000) {
    return `${(safe / 1000).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km`;
  }
  return `${Math.round(safe)} m`;
}

function formatElevationDisplay(gainM) {
  const safe = typeof gainM === 'number' && Number.isFinite(gainM) && gainM > 0 ? Math.round(gainM) : 0;
  return `${safe.toLocaleString('en-US')} m`;
}

function isMissingIndexError(err) {
  const code = err?.code;
  const msg = typeof err?.message === 'string' ? err.message : '';
  return code === 9 || code === 'failed-precondition' || /requires an index/i.test(msg);
}

function sanitizePinnedBadgesList(pinnedBadges) {
  if (!Array.isArray(pinnedBadges)) return [];
  const out = [];
  const seen = new Set();
  for (const item of pinnedBadges) {
    if (!item || typeof item !== 'object' || typeof item.badgeId !== 'string') continue;
    const badgeId = item.badgeId.trim();
    if (!badgeId || seen.has(badgeId)) continue;
    seen.add(badgeId);
    out.push({
      badgeId,
      name: String(item.name || 'Trophy').slice(0, 80),
      tier: typeof item.tier === 'string' ? item.tier : 'common',
      ...(item.emblemId ? { emblemId: String(item.emblemId) } : {}),
      ...(item.artworkUrl ? { artworkUrl: String(item.artworkUrl) } : {}),
      ...(item.primaryColor ? { primaryColor: String(item.primaryColor) } : {}),
      ...(item.secondaryColor ? { secondaryColor: String(item.secondaryColor) } : {}),
      ...(item.borderStyle ? { borderStyle: String(item.borderStyle) } : {}),
    });
    if (out.length >= 3) break;
  }
  return out;
}

function normalizeDivision(value) {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return PROFILE_DIVISIONS.has(raw) ? raw : 'open';
}

function normalizeAgeGroup(value, numericAge) {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (PROFILE_AGE_GROUPS.has(raw)) return raw;
  const age = Number(numericAge);
  if (Number.isFinite(age) && age > 0 && age <= 120) {
    if (age < 18) return 'u18';
    if (age <= 29) return '18-29';
    if (age <= 39) return '30-39';
    if (age <= 49) return '40-49';
    if (age <= 59) return '50-59';
    if (age <= 69) return '60-69';
    return '70+';
  }
  return 'unspecified';
}

function normalizeOptIn(userData, existingDoc) {
  if (typeof userData?.leaderboardOptIn === 'boolean') return userData.leaderboardOptIn;
  if (typeof existingDoc?.leaderboardOptIn === 'boolean') return existingDoc.leaderboardOptIn;
  return true;
}

function minPositivePace(a, b) {
  const hasA = typeof a === 'number' && Number.isFinite(a) && a > 0;
  const hasB = typeof b === 'number' && Number.isFinite(b) && b > 0;
  if (hasA && hasB) return round1(Math.min(a, b));
  if (hasA) return round1(a);
  if (hasB) return round1(b);
  return null;
}

const KM_STAT_FIELDS = FASTEST_KM_CATEGORIES.map((key) => ({
  key,
  allField: `best${key}PaceSec`,
  allRunField: `best${key}RunId`,
  mField: `monthBest${key}PaceSec`,
  mRunField: `monthBest${key}RunId`,
}));

function normalizeAthleteIdentityKey(fullName) {
  return String(fullName || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildOfficialAthleteUid(identityKey) {
  const digest = crypto.createHash('sha256').update(identityKey).digest('hex').slice(0, 12);
  return `${OFFICIAL_ATHLETE_UID_PREFIX}${digest}`;
}

function normalizeOfficialGender(gender) {
  const raw = typeof gender === 'string' ? gender.trim().toLowerCase() : '';
  if (raw === 'male' || raw === 'm' || raw === 'men' || raw === 'man') return 'male';
  if (raw === 'female' || raw === 'f' || raw === 'women' || raw === 'woman') return 'female';
  return 'open';
}

function parseOfficialDistanceKm(distanceLabel, raceDistances = []) {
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

function parseClockDurationSec(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value > 100000 ? value / 1000 : value;
  }
  if (typeof value !== 'string') return 0;
  const trimmed = value.trim();
  if (!trimmed) return 0;
  const parts = trimmed.split(':').map((part) => Number(part.trim()));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
  if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  if (parts.length === 2) {
    return parts[0] * 60 + parts[1];
  }
  return 0;
}

function parseFinishTimeSec(entry) {
  if (!entry || typeof entry !== 'object') return 0;
  if (typeof entry.chipTimeMs === 'number' && Number.isFinite(entry.chipTimeMs) && entry.chipTimeMs > 0) {
    return entry.chipTimeMs / 1000;
  }
  if (typeof entry.finishTimeMs === 'number' && Number.isFinite(entry.finishTimeMs) && entry.finishTimeMs > 0) {
    return entry.finishTimeMs / 1000;
  }
  if (typeof entry.gunTimeMs === 'number' && Number.isFinite(entry.gunTimeMs) && entry.gunTimeMs > 0) {
    return entry.gunTimeMs / 1000;
  }
  const strCandidates = [entry.chipTime, entry.finishTime, entry.gunTime];
  for (const candidate of strCandidates) {
    const secs = parseClockDurationSec(candidate);
    if (secs > 0) return secs;
  }
  return 0;
}

function inferIslandGroupsFromRace(race) {
  const haystack = [
    race?.region,
    race?.islandGroup,
    race?.location,
    race?.city,
    race?.province,
    race?.venue,
    race?.name,
  ]
    .filter((v) => typeof v === 'string' && v.trim())
    .join(' ')
    .toLowerCase();
  if (!haystack) return [];

  const matched = new Set();
  if (
    /\bmindanao\b|bukidnon|sumilao|malaybalay|valencia|cagayan de oro|\bcdo\b|davao|iligan|butuan|surigao|zamboanga|general santos|gensan|koronadal|persevere|cotabato|kidapawan|dipolog|pagadian|tagum|panabo|mati|camiguin/.test(
      haystack,
    )
  ) {
    matched.add('Mindanao');
  }
  if (
    /\bvisayas\b|cebu|mactan|iloilo|bacolod|bohol|tagbilaran|dumaguete|tacloban|ormoc|roxas|kalibo|boracay|aklan|negros|leyte|samar|capiz|antique|guimaras|siquijor/.test(
      haystack,
    )
  ) {
    matched.add('Visayas');
  }
  if (
    /\bluzon\b|manila|makati|\bbgc\b|taguig|quezon|pasig|mandaluyong|paranaque|las pinas|muntinlupa|marikina|pasay|caloocan|clark|pampanga|angeles|subic|zambales|bataan|bulacan|cavite|laguna|batangas|rizal|antipolo|baguio|benguet|cordillera|sagada|tagaytay|naga|legazpi|albay|bicol|ilocos|vigan|laoag|la union|pangasinan|tuguegarao|isabela|nueva ecija|tarlac|palawan|puerto princesa|\bncr\b/.test(
      haystack,
    )
  ) {
    matched.add('Luzon');
  }
  return ['Luzon', 'Visayas', 'Mindanao'].filter((g) => matched.has(g));
}

function computeOfficialRaceStats(finishes, nowIso = new Date().toISOString()) {
  const monthKey = getPhtMonthKey(nowIso);
  const stats = emptyRunStats(monthKey);
  const islands = new Set();
  const highlights = [];
  let verifiedRaceFinishes = 0;
  let officialPodiums = 0;

  for (const finish of Array.isArray(finishes) ? finishes : []) {
    if (!finish || finish.distanceKm <= 0 || finish.finishSec <= 0) continue;
    const distanceM = round1(finish.distanceKm * 1000);
    const finishMonth = getPhtMonthKey(finish.completedAt || finish.raceDate || nowIso);
    verifiedRaceFinishes += 1;
    const numericRank = Number(finish.rank);
    if (Number.isInteger(numericRank) && numericRank >= 1 && numericRank <= 3) {
      officialPodiums += 1;
    }

    stats.totalDistanceM = round1(stats.totalDistanceM + distanceM);
    if (finishMonth === monthKey) {
      stats.monthDistanceM = round1(stats.monthDistanceM + distanceM);
    }

    for (const region of Array.isArray(finish.islandGroups) ? finish.islandGroups : []) {
      if (region === 'Luzon' || region === 'Visayas' || region === 'Mindanao') {
        islands.add(region);
      }
    }

    const paceSecPerKm = round1(finish.finishSec / finish.distanceKm);
    const officialRefId = `official:${finish.raceId}:${finish.bibNumber}`;
    for (const { key, allField, allRunField, mField, mRunField } of KM_STAT_FIELDS) {
      const cat = FASTEST_EFFORT_CATEGORIES[key];
      if (!cat || distanceM < cat.targetM || paceSecPerKm < cat.minPaceSecPerKm) continue;
      if (stats[allField] === null || paceSecPerKm < stats[allField]) {
        stats[allField] = paceSecPerKm;
        stats[allRunField] = officialRefId;
      }
      if (finishMonth === monthKey && (stats[mField] === null || paceSecPerKm < stats[mField])) {
        stats[mField] = paceSecPerKm;
        stats[mRunField] = officialRefId;
      }
    }

    highlights.push({
      raceId: String(finish.raceId || ''),
      raceName: String(finish.raceName || 'Official Race').slice(0, 80),
      raceDate: String(finish.raceDate || '').slice(0, 30),
      distance: String(finish.distanceLabel || `${finish.distanceKm}K`).slice(0, 30),
      rank: Number.isInteger(numericRank) && numericRank > 0 ? numericRank : 0,
      finishTime: String(finish.finishTime || '').slice(0, 30),
      paceSecPerKm,
    });
  }

  highlights.sort((a, b) => String(b.raceDate || '').localeCompare(String(a.raceDate || '')));
  stats.islandGroups = ['Luzon', 'Visayas', 'Mindanao'].filter((g) => islands.has(g));
  stats.verifiedRaceFinishes = verifiedRaceFinishes;
  stats.officialPodiums = officialPodiums;
  stats.officialRaceHighlights = highlights.slice(0, 6);
  return stats;
}

function mergeStatsForLeaderboard(runStats, officialStats, nowIso = new Date().toISOString()) {
  const monthKey = runStats?.monthKey || officialStats?.monthKey || getPhtMonthKey(nowIso);
  const hasGps = Boolean(runStats && ((runStats.totalDistanceM || 0) > 0 || KM_STAT_FIELDS.some((f) => runStats[f.allField] !== null)));
  const hasOfficial = Boolean(officialStats && officialStats.verifiedRaceFinishes > 0);
  if (!runStats && !officialStats) return null;

  const merged = emptyRunStats(monthKey);
  merged.totalDistanceM = round1((runStats?.totalDistanceM || 0) + (officialStats?.totalDistanceM || 0));
  merged.monthDistanceM = round1((runStats?.monthDistanceM || 0) + (officialStats?.monthDistanceM || 0));
  merged.totalElevationGainM = round1(runStats?.totalElevationGainM || 0);
  merged.monthElevationGainM = round1(runStats?.monthElevationGainM || 0);
  merged.monthXp = Math.max(0, Math.floor(Number(runStats?.monthXp || 0) || 0));

  const islands = new Set([
    ...(Array.isArray(runStats?.islandGroups) ? runStats.islandGroups : []),
    ...(Array.isArray(officialStats?.islandGroups) ? officialStats.islandGroups : []),
  ]);
  merged.islandGroups = ['Luzon', 'Visayas', 'Mindanao'].filter((g) => islands.has(g));

  for (const { allField, allRunField, mField, mRunField } of KM_STAT_FIELDS) {
    const gpsAll = typeof runStats?.[allField] === 'number' ? runStats[allField] : null;
    const offAll = typeof officialStats?.[allField] === 'number' ? officialStats[allField] : null;
    if (gpsAll !== null && (offAll === null || gpsAll <= offAll)) {
      merged[allField] = gpsAll;
      merged[allRunField] = runStats[allRunField] || null;
    } else if (offAll !== null) {
      merged[allField] = offAll;
      merged[allRunField] = officialStats[allRunField] || null;
    }

    const gpsMonth = typeof runStats?.[mField] === 'number' ? runStats[mField] : null;
    const offMonth = typeof officialStats?.[mField] === 'number' ? officialStats[mField] : null;
    if (gpsMonth !== null && (offMonth === null || gpsMonth <= offMonth)) {
      merged[mField] = gpsMonth;
      merged[mRunField] = runStats[mRunField] || null;
    } else if (offMonth !== null) {
      merged[mField] = offMonth;
      merged[mRunField] = officialStats[mRunField] || null;
    }
  }

  merged.sourceType = hasGps && hasOfficial ? 'hybrid' : hasOfficial ? 'official_race' : 'gps_run';
  merged.isOfficialAthlete = hasOfficial;
  merged.verifiedRaceFinishes = officialStats?.verifiedRaceFinishes || 0;
  merged.officialPodiums = officialStats?.officialPodiums || 0;
  merged.officialRaceHighlights = Array.isArray(officialStats?.officialRaceHighlights)
    ? officialStats.officialRaceHighlights
    : [];
  return merged;
}

function extractRunEffortsForLeaderboard(run) {
  const empty = Object.fromEntries(KM_STAT_FIELDS.map((item) => [item.allField, null]));
  if (!run || run.verificationStatus !== 'verified' || (Number(run.pointCount) || 0) < 10) {
    return empty;
  }
  const derived = computeFastestKmEfforts({
    trackPoints: [],
    splits: run.splits,
    distanceM: run.distanceM,
    movingTimeMs: run.movingTimeMs,
    avgPaceSecPerKm: run.avgPaceSecPerKm,
    pointCount: run.pointCount,
    verificationStatus: run.verificationStatus,
  });
  if (run.fastestEfforts && typeof run.fastestEfforts === 'object') {
    const src = run.fastestEfforts;
    const out = { ...empty };
    for (const item of KM_STAT_FIELDS) {
      const val = src[item.allField];
      const cat = FASTEST_EFFORT_CATEGORIES[item.key];
      if (typeof val === 'number' && Number.isFinite(val) && val >= cat.minPaceSecPerKm) {
        out[item.allField] = round1(val);
      } else {
        out[item.allField] = derived[item.allField] ?? null;
      }
    }
    return out;
  }
  return derived;
}

function emptyRunStats(monthKey) {
  const stats = {
    monthKey,
    totalDistanceM: 0,
    monthDistanceM: 0,
    totalElevationGainM: 0,
    monthElevationGainM: 0,
    monthXp: 0,
    islandGroups: [],
  };
  for (const item of KM_STAT_FIELDS) {
    stats[item.allField] = null;
    stats[item.allRunField] = null;
    stats[item.mField] = null;
    stats[item.mRunField] = null;
  }
  return stats;
}

function computeLeaderboardRunStats(runs, nowIso = new Date().toISOString()) {
  const monthKey = getPhtMonthKey(nowIso);
  const stats = emptyRunStats(monthKey);
  const islands = new Set();

  for (const run of Array.isArray(runs) ? runs : []) {
    if (!run || run.deletedAt || run.verificationStatus !== 'verified') continue;
    const runMonth = getPhtMonthKey(run.startedAt || run.finishedAt || run.createdAt || nowIso);
    if (runMonth === monthKey) {
      stats.monthXp += computeRunCompletionXp(run);
    }

    if (run.privacy !== 'public') continue;
    const distM =
      typeof run.distanceM === 'number' && Number.isFinite(run.distanceM) && run.distanceM > 0
        ? round1(run.distanceM)
        : 0;
    const elevM =
      typeof run.elevationGainM === 'number' &&
      Number.isFinite(run.elevationGainM) &&
      run.elevationGainM > 0
        ? round1(run.elevationGainM)
        : 0;
    stats.totalDistanceM = round1(stats.totalDistanceM + distM);
    stats.totalElevationGainM = round1(stats.totalElevationGainM + elevM);
    if (runMonth === monthKey) {
      stats.monthDistanceM = round1(stats.monthDistanceM + distM);
      stats.monthElevationGainM = round1(stats.monthElevationGainM + elevM);
    }

    if (Array.isArray(run.islandGroups)) {
      for (const region of run.islandGroups) {
        if (region === 'Luzon' || region === 'Visayas' || region === 'Mindanao') {
          islands.add(region);
        }
      }
    }

    const efforts = extractRunEffortsForLeaderboard(run);
    for (const { allField, allRunField, mField, mRunField } of KM_STAT_FIELDS) {
      const candidate = efforts[allField];
      if (candidate === null) continue;
      if (stats[allField] === null || candidate < stats[allField]) {
        stats[allField] = candidate;
        stats[allRunField] = run.runId || null;
      }
      if (runMonth === monthKey && (stats[mField] === null || candidate < stats[mField])) {
        stats[mField] = candidate;
        stats[mRunField] = run.runId || null;
      }
    }
  }

  stats.islandGroups = ['Luzon', 'Visayas', 'Mindanao'].filter((g) => islands.has(g));
  return stats;
}

function buildLeaderboardProfileDoc({
  uid,
  userData = null,
  publicProfile = null,
  progression = null,
  runStats = null,
  officialStats = null,
  existingDoc = null,
  nowIso = new Date().toISOString(),
}) {
  const monthKey = getPhtMonthKey(nowIso);
  const levelInfo = computeLevelFromXp(progression?.totalXp ?? existingDoc?.totalXp ?? 0);
  const displayName = String(
    publicProfile?.displayName ||
      userData?.displayName ||
      existingDoc?.displayName ||
      'Runner',
  )
    .trim()
    .slice(0, 80) || 'Runner';
  const username = String(
    publicProfile?.username || userData?.username || existingDoc?.username || '',
  )
    .trim()
    .toLowerCase()
    .slice(0, 40);
  const photoURL = String(
    publicProfile?.photoURL || userData?.photoURL || existingDoc?.photoURL || '',
  ).trim();
  const primaryClubId =
    publicProfile?.primaryClubId !== undefined
      ? publicProfile.primaryClubId
      : (userData?.primaryClubId ?? existingDoc?.primaryClubId ?? null);
  const primaryClubName = String(
    publicProfile?.primaryClubName || existingDoc?.primaryClubName || '',
  ).trim();
  const primaryClubVerified = Boolean(
    publicProfile?.primaryClubVerified !== undefined
      ? publicProfile.primaryClubVerified
      : existingDoc?.primaryClubVerified,
  );

  const resolvedDivision = normalizeDivision(
    userData?.division ?? publicProfile?.division ?? existingDoc?.division,
  );
  const resolvedAgeGroup = normalizeAgeGroup(
    userData?.ageGroup ?? publicProfile?.ageGroup ?? existingDoc?.ageGroup,
    userData?.age ?? publicProfile?.age,
  );
  const resolvedOptIn = normalizeOptIn(userData, publicProfile ?? existingDoc);
  const badgesCount = Math.max(
    0,
    Math.floor(Number(progression?.badgesCount ?? existingDoc?.badgesCount ?? 0) || 0),
  );
  const pinnedBadges = sanitizePinnedBadgesList(
    progression?.pinnedBadges ?? publicProfile?.pinnedBadges ?? existingDoc?.pinnedBadges,
  );

  const sameMonthExisting = existingDoc && existingDoc.monthKey === monthKey ? existingDoc : null;
  const activeRunStats =
    runStats || officialStats ? mergeStatsForLeaderboard(runStats, officialStats, nowIso) : null;

  const pickAllField = (field) =>
    activeRunStats ? activeRunStats[field] : (existingDoc?.[field] ?? null);
  const pickMonthField = (field) =>
    activeRunStats ? activeRunStats[field] : (sameMonthExisting?.[field] ?? null);

  const mergedIslands = new Set(
    Array.isArray(activeRunStats?.islandGroups)
      ? activeRunStats.islandGroups
      : Array.isArray(existingDoc?.islandGroups)
        ? existingDoc.islandGroups
        : [],
  );

  const paceFields = {};
  for (const { allField, allRunField, mField, mRunField } of KM_STAT_FIELDS) {
    paceFields[allField] = pickAllField(allField);
    paceFields[allRunField] = pickAllField(allRunField);
    paceFields[mField] = pickMonthField(mField);
    paceFields[mRunField] = pickMonthField(mRunField);
  }

  const verifiedRaceFinishes = activeRunStats
    ? activeRunStats.verifiedRaceFinishes
    : Math.max(0, Math.floor(Number(existingDoc?.verifiedRaceFinishes || 0) || 0));
  const officialPodiums = activeRunStats
    ? activeRunStats.officialPodiums
    : Math.max(0, Math.floor(Number(existingDoc?.officialPodiums || 0) || 0));
  const officialRaceHighlights = activeRunStats
    ? activeRunStats.officialRaceHighlights
    : Array.isArray(existingDoc?.officialRaceHighlights)
      ? existingDoc.officialRaceHighlights.slice(0, 6)
      : [];
  const isOfficialAthlete = activeRunStats
    ? Boolean(activeRunStats.isOfficialAthlete)
    : Boolean(existingDoc?.isOfficialAthlete || verifiedRaceFinishes > 0);
  const sourceType = activeRunStats
    ? activeRunStats.sourceType
    : existingDoc?.sourceType || (isOfficialAthlete ? 'official_race' : 'gps_run');

  return {
    uid,
    statsVersion: LEADERBOARD_STATS_VERSION,
    displayName,
    ...(username ? { username } : {}),
    ...(photoURL ? { photoURL } : {}),
    primaryClubId: primaryClubId || null,
    primaryClubName: primaryClubId ? primaryClubName : '',
    primaryClubVerified: primaryClubId ? primaryClubVerified : false,
    islandGroups: ['Luzon', 'Visayas', 'Mindanao'].filter((g) => mergedIslands.has(g)),
    division: resolvedDivision,
    ageGroup: resolvedAgeGroup,
    leaderboardOptIn: resolvedOptIn,
    sourceType,
    isOfficialAthlete,
    verifiedRaceFinishes,
    officialPodiums,
    officialRaceHighlights,
    level: progression?.level ?? levelInfo.level,
    totalXp: progression?.totalXp ?? levelInfo.totalXp,
    rankTitle: progression?.rankTitle || levelInfo.rankTitle,
    badgesCount,
    pinnedBadges,
    totalDistanceM: activeRunStats
      ? activeRunStats.totalDistanceM
      : round1(Number(existingDoc?.totalDistanceM || 0) || 0),
    monthDistanceM: activeRunStats
      ? activeRunStats.monthDistanceM
      : round1(Number(sameMonthExisting?.monthDistanceM || 0) || 0),
    totalElevationGainM: activeRunStats
      ? activeRunStats.totalElevationGainM
      : round1(Number(existingDoc?.totalElevationGainM || 0) || 0),
    monthElevationGainM: activeRunStats
      ? activeRunStats.monthElevationGainM
      : round1(Number(sameMonthExisting?.monthElevationGainM || 0) || 0),
    ...paceFields,
    monthKey,
    monthXp: activeRunStats
      ? activeRunStats.monthXp
      : Math.max(0, Math.floor(Number(sameMonthExisting?.monthXp || 0) || 0)),
    updatedAt: nowIso,
  };
}

function mergeRunIntoLeaderboardDoc({
  existingDoc,
  uid,
  userData,
  publicProfile,
  progression,
  run,
  runXp = 0,
  nowIso = new Date().toISOString(),
}) {
  const monthKey = getPhtMonthKey(nowIso);
  const base = buildLeaderboardProfileDoc({
    uid,
    userData,
    publicProfile,
    progression,
    existingDoc,
    nowIso,
  });

  if (!run || run.verificationStatus !== 'verified') {
    return base;
  }

  const runMonth = getPhtMonthKey(run.startedAt || run.finishedAt || run.createdAt || nowIso);
  if (runMonth === monthKey && runXp > 0) {
    base.monthXp = Math.max(0, Math.floor(Number(base.monthXp || 0) || 0)) + Math.floor(runXp);
  }

  if (run.privacy !== 'public') {
    return base;
  }

  const islands = new Set(base.islandGroups || []);
  if (Array.isArray(run.islandGroups)) {
    for (const region of run.islandGroups) {
      if (region === 'Luzon' || region === 'Visayas' || region === 'Mindanao') {
        islands.add(region);
      }
    }
  }
  base.islandGroups = ['Luzon', 'Visayas', 'Mindanao'].filter((g) => islands.has(g));

  const distM =
    typeof run.distanceM === 'number' && Number.isFinite(run.distanceM) && run.distanceM > 0
      ? round1(run.distanceM)
      : 0;
  const elevM =
    typeof run.elevationGainM === 'number' &&
    Number.isFinite(run.elevationGainM) &&
    run.elevationGainM > 0
      ? round1(run.elevationGainM)
      : 0;
  base.totalDistanceM = round1(Number(base.totalDistanceM || 0) + distM);
  base.totalElevationGainM = round1(Number(base.totalElevationGainM || 0) + elevM);
  if (runMonth === monthKey) {
    base.monthDistanceM = round1(Number(base.monthDistanceM || 0) + distM);
    base.monthElevationGainM = round1(Number(base.monthElevationGainM || 0) + elevM);
  }

  const efforts = extractRunEffortsForLeaderboard(run);
  for (const { allField, allRunField, mField, mRunField } of KM_STAT_FIELDS) {
    const nextPace = efforts[allField];
    if (nextPace === null) continue;
    const prevAll = base[allField];
    if (prevAll === null || nextPace < prevAll) {
      base[allField] = nextPace;
      base[allRunField] = run.runId || null;
    }
    if (runMonth === monthKey) {
      const prevMonth = base[mField];
      if (prevMonth === null || nextPace < prevMonth) {
        base[mField] = nextPace;
        base[mRunField] = run.runId || null;
      }
    }
  }

  return base;
}

function buildPublicPrestigeFields({ userData, existingPublicData, progression, pinnedBadges }) {
  const levelInfo = computeLevelFromXp(
    progression?.totalXp ?? existingPublicData?.totalXp ?? 0,
  );
  const resolvedBadgesCount = Math.max(
    0,
    Math.floor(
      Number(progression?.badgesCount ?? existingPublicData?.badgesCount ?? 0) || 0,
    ),
  );
  const resolvedPinned = sanitizePinnedBadgesList(
    pinnedBadges ?? progression?.pinnedBadges ?? existingPublicData?.pinnedBadges,
  );
  const division = normalizeDivision(userData?.division ?? existingPublicData?.division);
  const ageGroup = normalizeAgeGroup(
    userData?.ageGroup ?? existingPublicData?.ageGroup,
    userData?.age,
  );
  const leaderboardOptIn = normalizeOptIn(userData, existingPublicData);

  return {
    level: progression?.level ?? levelInfo.level,
    totalXp: progression?.totalXp ?? levelInfo.totalXp,
    rankTitle: progression?.rankTitle || levelInfo.rankTitle,
    badgesCount: resolvedBadgesCount,
    pinnedBadges: resolvedPinned,
    division,
    ageGroup,
    leaderboardOptIn,
  };
}

function syncPrestigeToPublicAndLeaderboardInTx({
  tx,
  db,
  uid,
  userSnap,
  publicProfileSnap,
  leaderboardSnap,
  progression,
  pinnedBadges,
  nowIso,
}) {
  const userData = userSnap?.exists ? userSnap.data() : null;
  if (!userData || userData.accessRemoved === true) return;

  const existingPublic = publicProfileSnap?.exists ? publicProfileSnap.data() : null;
  const existingLeaderboard = leaderboardSnap?.exists ? leaderboardSnap.data() : null;
  const effectivePinned =
    pinnedBadges !== undefined
      ? sanitizePinnedBadgesList(pinnedBadges)
      : sanitizePinnedBadgesList(
          progression?.pinnedBadges ??
            existingLeaderboard?.pinnedBadges ??
            existingPublic?.pinnedBadges,
        );
  const mergedProgression = progression
    ? { ...progression, pinnedBadges: effectivePinned }
    : existingLeaderboard || existingPublic || null;

  const prestigeFields = buildPublicPrestigeFields({
    userData,
    existingPublicData: existingPublic,
    progression: mergedProgression,
    pinnedBadges: effectivePinned,
  });

  if (existingPublic) {
    tx.set(db.doc(`publicProfiles/${uid}`), {
      ...existingPublic,
      ...prestigeFields,
      updatedAt: nowIso,
    });
  } else {
    const rawDisplayName = String(userData.displayName || 'Runner').trim().slice(0, 80) || 'Runner';
    const rawUsername =
      typeof userData.username === 'string' && userData.username.trim()
        ? userData.username.trim().toLowerCase()
        : '';
    const safePhoto =
      typeof userData.photoURL === 'string' && userData.photoURL.trim()
        ? userData.photoURL.trim()
        : '';
    tx.set(db.doc(`publicProfiles/${uid}`), {
      uid,
      displayName: rawDisplayName,
      ...(rawUsername ? { username: rawUsername } : {}),
      ...(safePhoto ? { photoURL: safePhoto } : {}),
      primaryClubId: userData.primaryClubId ?? null,
      primaryClubName: '',
      primaryClubVerified: false,
      ...prestigeFields,
      updatedAt: nowIso,
    });
  }

  const nextLeaderboard = buildLeaderboardProfileDoc({
    uid,
    userData,
    publicProfile: existingPublic
      ? { ...existingPublic, ...prestigeFields }
      : { ...prestigeFields, displayName: userData.displayName },
    progression: mergedProgression,
    existingDoc: existingLeaderboard,
    nowIso,
  });
  tx.set(db.doc(`leaderboardProfiles/${uid}`), nextLeaderboard);
}

async function queryDocs(db, collectionName, buildQuery) {
  if (!db || typeof db.collection !== 'function') return [];
  const col = db.collection(collectionName);
  if (!col) return [];
  const q = typeof buildQuery === 'function' ? buildQuery(col) : col;
  if (!q || typeof q.get !== 'function') return [];
  const snap = await q.get();
  return Array.isArray(snap?.docs) ? snap.docs : [];
}

async function getDocsByRefs(db, refs) {
  if (!Array.isArray(refs) || refs.length === 0) return [];
  if (db && typeof db.getAll === 'function') {
    return db.getAll(...refs);
  }
  return Promise.all(refs.map((ref) => ref.get()));
}

async function countQueryMatches(q) {
  if (q && typeof q.count === 'function') {
    const countSnap = await q.count().get();
    const n = countSnap?.data?.()?.count;
    if (typeof n === 'number' && Number.isFinite(n)) return n;
  }
  const snap = await q.get();
  return Array.isArray(snap?.docs) ? snap.docs.length : 0;
}

async function recomputeUserLeaderboardProfile(db, uid, nowIso = new Date().toISOString()) {
  if (!db || typeof uid !== 'string' || !uid.trim()) return null;
  const cleanUid = uid.trim();
  const [userSnap, publicSnap, progressionSnap, leaderboardSnap, runDocs] = await Promise.all([
    db.doc(`users/${cleanUid}`).get(),
    db.doc(`publicProfiles/${cleanUid}`).get(),
    db.doc(`athleteProgression/${cleanUid}`).get(),
    db.doc(`leaderboardProfiles/${cleanUid}`).get(),
    queryDocs(db, 'recordedRuns', (c) => c.where('uid', '==', cleanUid)),
  ]);

  if (!userSnap.exists || userSnap.data()?.accessRemoved === true) {
    return null;
  }

  const userData = userSnap.data();
  const publicProfile = publicSnap.exists ? publicSnap.data() : null;
  const progression = progressionSnap.exists ? progressionSnap.data() : null;
  const existingDoc = leaderboardSnap.exists ? leaderboardSnap.data() : null;
  const runs = runDocs.map((d) => d.data()).filter(Boolean);
  const runStats = computeLeaderboardRunStats(runs, nowIso);

  const nextLeaderboardDoc = buildLeaderboardProfileDoc({
    uid: cleanUid,
    userData,
    publicProfile,
    progression,
    runStats,
    existingDoc,
    nowIso,
  });

  const leaderboardDocRef = db.doc(`leaderboardProfiles/${cleanUid}`);
  if (typeof db.runTransaction === 'function') {
    await db.runTransaction(async (tx) => {
      tx.set(leaderboardDocRef, nextLeaderboardDoc);
    });
  } else if (typeof leaderboardDocRef.set === 'function') {
    await leaderboardDocRef.set(nextLeaderboardDoc);
  }
  return nextLeaderboardDoc;
}

async function commitWritesInChunks(db, setOps = [], deletePaths = []) {
  const ops = [
    ...setOps.map(({ path, data }) => ({ type: 'set', path, data })),
    ...deletePaths.map((path) => ({ type: 'delete', path })),
  ];
  const CHUNK_SIZE = 200;
  for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
    const chunk = ops.slice(i, i + CHUNK_SIZE);
    if (typeof db.batch === 'function') {
      const batch = db.batch();
      for (const op of chunk) {
        const ref = db.doc(op.path);
        if (op.type === 'set') batch.set(ref, op.data);
        else batch.delete(ref);
      }
      await batch.commit();
    } else if (typeof db.runTransaction === 'function') {
      const pendingDeletes = [];
      await db.runTransaction(async (tx) => {
        for (const op of chunk) {
          const ref = db.doc(op.path);
          if (op.type === 'set') tx.set(ref, op.data);
          else if (typeof tx.delete === 'function') tx.delete(ref);
          else pendingDeletes.push(ref);
        }
      });
      for (const ref of pendingDeletes) {
        if (typeof ref.delete === 'function') await ref.delete();
      }
    } else {
      for (const op of chunk) {
        const ref = db.doc(op.path);
        if (op.type === 'set' && typeof ref.set === 'function') await ref.set(op.data);
        else if (op.type === 'delete' && typeof ref.delete === 'function') await ref.delete();
      }
    }
  }
}

async function syncOfficialRaceLeaderboards(
  db,
  nowIso = new Date().toISOString(),
  { includeAllUsers = false } = {},
) {
  if (!db || typeof db.collection !== 'function') {
    return { syncedProfiles: 0, deletedOfficialProfiles: 0, syncedAt: nowIso };
  }

  const [
    raceDocs,
    liveResultDocs,
    runnerDocs,
    claimDocs,
    userDocs,
    publicDocs,
    progressionDocs,
    runDocs,
    existingLbDocs,
  ] = await Promise.all([
    queryDocs(db, 'races'),
    queryDocs(db, 'liveResults'),
    queryDocs(db, 'runners'),
    queryDocs(db, 'runnerClaims'),
    queryDocs(db, 'users'),
    queryDocs(db, 'publicProfiles'),
    queryDocs(db, 'athleteProgression'),
    queryDocs(db, 'recordedRuns'),
    queryDocs(db, 'leaderboardProfiles'),
  ]);

  const racesById = new Map();
  for (const snap of raceDocs) {
    const data = snap?.data?.();
    if (!data) continue;
    const raceId = String(data.id || snap.id || '').trim();
    if (raceId) racesById.set(raceId, data);
  }

  const usersByUid = new Map();
  for (const snap of userDocs) {
    const data = snap?.data?.();
    if (!data) continue;
    const uid = String(data.uid || snap.id || '').trim();
    if (uid) usersByUid.set(uid, data);
  }

  const publicByUid = new Map();
  for (const snap of publicDocs) {
    const data = snap?.data?.();
    if (!data) continue;
    const uid = String(data.uid || snap.id || '').trim();
    if (uid) publicByUid.set(uid, data);
  }

  const progressionByUid = new Map();
  for (const snap of progressionDocs) {
    const data = snap?.data?.();
    if (!data) continue;
    const uid = String(data.uid || snap.id || '').trim();
    if (uid) progressionByUid.set(uid, data);
  }

  const existingLbByUid = new Map();
  for (const snap of existingLbDocs) {
    const data = snap?.data?.();
    if (!data) continue;
    const uid = String(data.uid || snap.id || '').trim();
    if (uid) existingLbByUid.set(uid, data);
  }

  const claimsByRaceBib = new Map();
  for (const snap of claimDocs) {
    const data = snap?.data?.();
    if (!data) continue;
    const raceId = String(data.raceId || '').trim();
    const bib = String(data.bibNumber || '').trim().toUpperCase();
    const uid = String(data.uid || '').trim();
    if (raceId && bib && uid) claimsByRaceBib.set(`${raceId}__${bib}`, uid);
  }

  const runnersByRaceBib = new Map();
  for (const snap of runnerDocs) {
    const data = snap?.data?.();
    if (!data) continue;
    const raceId = String(data.raceId || '').trim();
    const bib = String(data.bibNumber || '').trim().toUpperCase();
    if (raceId && bib) runnersByRaceBib.set(`${raceId}__${bib}`, data);
  }

  const runsByUid = new Map();
  for (const snap of runDocs) {
    const data = snap?.data?.();
    if (!data || !data.uid) continue;
    const uid = String(data.uid).trim();
    if (!uid) continue;
    const list = runsByUid.get(uid) || [];
    list.push(data);
    runsByUid.set(uid, list);
  }

  const officialFinishesByTarget = new Map();
  const officialMetaByTarget = new Map();

  for (const snap of liveResultDocs) {
    const liveData = snap?.data?.();
    if (!liveData) continue;
    const raceId = String(liveData.raceId || snap.id || '').trim();
    const race = racesById.get(raceId);
    const hasCompletedAt =
      Boolean(race?.completedAt) &&
      (typeof race.completedAt !== 'string' || race.completedAt.trim().length > 0);
    if (!race || !hasCompletedAt) continue;

    const raceIslands = inferIslandGroupsFromRace(race);
    const raceDistances = Array.isArray(race.distances) ? race.distances : [];
    const officialResults = Array.isArray(liveData.officialResults) ? liveData.officialResults : [];
    const seenRaceBib = new Set();

    for (const entry of officialResults) {
      if (!entry || entry.isFreeSlot === true || entry.disqualified === true || entry.finishReviewRequired === true || entry.podiumIneligible === true) {
        continue;
      }
      const bibNumber = String(entry.bibNumber || '').trim().toUpperCase();
      if (!bibNumber || seenRaceBib.has(bibNumber)) continue;
      seenRaceBib.add(bibNumber);

      const runnerDoc = runnersByRaceBib.get(`${raceId}__${bibNumber}`) || null;
      if (isUnnamedFreeSlot(runnerDoc)) continue;

      const distanceLabel = String(entry.distance || runnerDoc?.distance || '').trim();
      const distanceKm = parseOfficialDistanceKm(distanceLabel, raceDistances);
      const finishSec = parseFinishTimeSec(entry);
      if (distanceKm <= 0 || finishSec <= 0) continue;

      const fullName = String(entry.fullName || runnerDoc?.fullName || '').trim();
      const claimUid = claimsByRaceBib.get(`${raceId}__${bibNumber}`) || '';
      const rawRunnerUid = String(runnerDoc?.uid || '').trim();
      const linkedUid =
        claimUid ||
        (rawRunnerUid && !isSyntheticRunnerUid(rawRunnerUid) ? rawRunnerUid : '');

      let targetKey;
      if (linkedUid) {
        const userRecord = usersByUid.get(linkedUid);
        if (userRecord?.accessRemoved === true) continue;
        targetKey = linkedUid;
      } else {
        const identityKey = normalizeAthleteIdentityKey(fullName);
        if (!identityKey) continue;
        targetKey = buildOfficialAthleteUid(identityKey);
      }

      const list = officialFinishesByTarget.get(targetKey) || [];
      list.push({
        raceId,
        raceName: String(race.name || liveData.raceName || 'Official Race').trim(),
        raceDate: String(race.date || String(race.completedAt || '').slice(0, 10)).trim(),
        completedAt: String(race.completedAt || nowIso),
        distanceLabel: distanceLabel || `${distanceKm}K`,
        distanceKm,
        finishSec,
        rank: Number(entry.overallRank || entry.rank || 0),
        bibNumber,
        finishTime: String(entry.chipTime || entry.finishTime || entry.gunTime || '').trim(),
        islandGroups: raceIslands,
      });
      officialFinishesByTarget.set(targetKey, list);

      const prevMeta = officialMetaByTarget.get(targetKey) || {
        displayName: fullName,
        division: 'open',
        ageGroup: 'unspecified',
        primaryClubId: null,
        primaryClubName: '',
        primaryClubVerified: false,
      };
      const candidateDiv = normalizeOfficialGender(entry.gender ?? runnerDoc?.gender);
      const candidateAgeGroup = normalizeAgeGroup(null, entry.age ?? runnerDoc?.age);
      officialMetaByTarget.set(targetKey, {
        displayName: prevMeta.displayName || fullName,
        division: prevMeta.division !== 'open' ? prevMeta.division : candidateDiv,
        ageGroup: prevMeta.ageGroup !== 'unspecified' ? prevMeta.ageGroup : candidateAgeGroup,
        primaryClubId: prevMeta.primaryClubId,
        primaryClubName: prevMeta.primaryClubName,
        primaryClubVerified: prevMeta.primaryClubVerified,
      });
    }
  }

  const targetRealUids = new Set([...runsByUid.keys()]);
  if (includeAllUsers) {
    for (const uid of usersByUid.keys()) {
      targetRealUids.add(uid);
    }
  }
  for (const key of officialFinishesByTarget.keys()) {
    if (!key.startsWith(OFFICIAL_ATHLETE_UID_PREFIX)) {
      targetRealUids.add(key);
    }
  }

  const setOps = [];
  const activeOfficialIds = new Set();

  for (const uid of targetRealUids) {
    const userData = usersByUid.get(uid) || null;
    if (userData?.accessRemoved === true) continue;
    const publicProfile = publicByUid.get(uid) || null;
    const existingDoc = existingLbByUid.get(uid) || null;
    const progression = progressionByUid.get(uid) || null;
    const runs = runsByUid.get(uid) || [];
    const finishes = officialFinishesByTarget.get(uid) || [];
    if (!userData && !publicProfile && !existingDoc && finishes.length === 0) continue;

    const runStats = runs.length > 0 ? computeLeaderboardRunStats(runs, nowIso) : null;
    const officialStats = finishes.length > 0 ? computeOfficialRaceStats(finishes, nowIso) : null;
    const meta = officialMetaByTarget.get(uid) || null;
    const enrichedUser = userData
      ? {
          ...userData,
          division:
            userData.division && userData.division !== 'open'
              ? userData.division
              : (meta?.division || userData.division),
          ageGroup:
            userData.ageGroup && userData.ageGroup !== 'unspecified'
              ? userData.ageGroup
              : (meta?.ageGroup || userData.ageGroup),
        }
      : {
          uid,
          displayName: meta?.displayName || 'Runner',
          division: meta?.division || 'open',
          ageGroup: meta?.ageGroup || 'unspecified',
          leaderboardOptIn: true,
        };

    const nextDoc = buildLeaderboardProfileDoc({
      uid,
      userData: enrichedUser,
      publicProfile,
      progression,
      runStats,
      officialStats,
      existingDoc,
      nowIso,
    });
    setOps.push({ path: `leaderboardProfiles/${uid}`, data: nextDoc });
  }

  for (const [officialUid, finishes] of officialFinishesByTarget.entries()) {
    if (!officialUid.startsWith(OFFICIAL_ATHLETE_UID_PREFIX)) continue;
    activeOfficialIds.add(officialUid);
    const meta = officialMetaByTarget.get(officialUid) || {};
    const existingDoc = existingLbByUid.get(officialUid) || null;
    const officialStats = computeOfficialRaceStats(finishes, nowIso);
    const nextDoc = buildLeaderboardProfileDoc({
      uid: officialUid,
      userData: {
        uid: officialUid,
        displayName: existingDoc?.displayName || meta.displayName || 'Runner',
        division: meta.division || 'open',
        ageGroup: meta.ageGroup || 'unspecified',
        leaderboardOptIn: existingDoc?.leaderboardOptIn ?? true,
      },
      publicProfile: null,
      progression: null,
      runStats: null,
      officialStats,
      existingDoc,
      nowIso,
    });
    setOps.push({ path: `leaderboardProfiles/${officialUid}`, data: nextDoc });
  }

  const deletePaths = [];
  for (const existingUid of existingLbByUid.keys()) {
    if (existingUid.startsWith(OFFICIAL_ATHLETE_UID_PREFIX) && !activeOfficialIds.has(existingUid)) {
      deletePaths.push(`leaderboardProfiles/${existingUid}`);
    }
  }

  const syncedProfiles = setOps.length;
  setOps.push({
    path: 'system/leaderboardSync',
    data: {
      statsVersion: LEADERBOARD_STATS_VERSION,
      syncedAt: nowIso,
      syncedProfiles,
      deletedOfficialProfiles: deletePaths.length,
    },
  });

  await commitWritesInChunks(db, setOps, deletePaths);
  return {
    syncedProfiles,
    deletedOfficialProfiles: deletePaths.length,
    syncedAt: nowIso,
  };
}

function getFastestField(category, timeframe) {
  const prefix = timeframe === 'month' ? 'monthBest' : 'best';
  return `${prefix}${category}PaceSec`;
}

function getFastestRunIdField(category, timeframe) {
  const prefix = timeframe === 'month' ? 'monthBest' : 'best';
  return `${prefix}${category}RunId`;
}

function getDistanceField(timeframe) {
  return timeframe === 'month' ? 'monthDistanceM' : 'totalDistanceM';
}

function getElevationField(timeframe) {
  return timeframe === 'month' ? 'monthElevationGainM' : 'totalElevationGainM';
}

function compareOverallAllTime(a, b) {
  const lvlDiff = (b.level || 1) - (a.level || 1);
  if (lvlDiff !== 0) return lvlDiff;
  const xpDiff = (b.totalXp || 0) - (a.totalXp || 0);
  if (xpDiff !== 0) return xpDiff;
  const badgeDiff = (b.badgesCount || 0) - (a.badgesCount || 0);
  if (badgeDiff !== 0) return badgeDiff;
  return String(a.uid || '').localeCompare(String(b.uid || ''));
}

function compareOverallMonth(a, b) {
  const xpDiff = (b.monthXp || 0) - (a.monthXp || 0);
  if (xpDiff !== 0) return xpDiff;
  return compareOverallAllTime(a, b);
}

function toPublicLeaderboardEntry(doc, rank, board, category, timeframe, monthKey) {
  const isFastest = board === 'fastest_km';
  const isDistance = board === 'total_distance';
  const isElevation = board === 'total_elevation';

  let value;
  let formattedMetric;
  let extraFields;

  if (isFastest) {
    const paceField = getFastestField(category, timeframe);
    const runIdField = getFastestRunIdField(category, timeframe);
    const paceSec = typeof doc[paceField] === 'number' ? round1(doc[paceField]) : null;
    value = paceSec;
    formattedMetric = formatPaceDisplay(paceSec);
    extraFields = { paceSecPerKm: paceSec, runId: doc[runIdField] || null };
  } else if (isDistance) {
    const distField = getDistanceField(timeframe);
    const distM =
      timeframe === 'month' && doc.monthKey !== monthKey
        ? 0
        : round1(Number(doc[distField] || 0) || 0);
    value = distM;
    formattedMetric = formatDistanceDisplay(distM);
    extraFields = { totalDistanceM: distM };
  } else if (isElevation) {
    const elevField = getElevationField(timeframe);
    const elevM =
      timeframe === 'month' && doc.monthKey !== monthKey
        ? 0
        : round1(Number(doc[elevField] || 0) || 0);
    value = elevM;
    formattedMetric = formatElevationDisplay(elevM);
    extraFields = { totalElevationGainM: elevM };
  } else {
    const mXp = doc.monthKey === monthKey ? Math.max(0, Math.floor(Number(doc.monthXp || 0))) : 0;
    const tXp = Math.max(0, Math.floor(Number(doc.totalXp || 0)));
    const lvl = Math.max(1, Math.floor(Number(doc.level || 1)));
    value = timeframe === 'month' ? mXp : tXp;
    formattedMetric =
      timeframe === 'month'
        ? `+${mXp.toLocaleString('en-US')} XP`
        : `Lv ${lvl} · ${tXp.toLocaleString('en-US')} XP`;
    extraFields = { monthXp: mXp };
  }

  return {
    rank,
    uid: doc.uid,
    displayName: doc.displayName || 'Runner',
    ...(doc.username ? { username: doc.username } : {}),
    ...(doc.photoURL ? { photoURL: doc.photoURL } : {}),
    primaryClubId: doc.primaryClubId ?? null,
    primaryClubName: doc.primaryClubName || '',
    primaryClubVerified: Boolean(doc.primaryClubId && doc.primaryClubVerified),
    islandGroups: Array.isArray(doc.islandGroups) ? doc.islandGroups : [],
    division: doc.division || 'open',
    ageGroup: doc.ageGroup || 'unspecified',
    sourceType: doc.sourceType || (doc.isOfficialAthlete ? 'official_race' : 'gps_run'),
    isOfficialAthlete: Boolean(doc.isOfficialAthlete),
    verifiedRaceFinishes: Math.max(0, Math.floor(Number(doc.verifiedRaceFinishes || 0) || 0)),
    officialPodiums: Math.max(0, Math.floor(Number(doc.officialPodiums || 0) || 0)),
    officialRaceHighlights: Array.isArray(doc.officialRaceHighlights)
      ? doc.officialRaceHighlights.slice(0, 6)
      : [],
    level: Math.max(1, Math.floor(Number(doc.level || 1))),
    totalXp: Math.max(0, Math.floor(Number(doc.totalXp || 0))),
    rankTitle: doc.rankTitle || 'Pacer',
    badgesCount: Math.max(0, Math.floor(Number(doc.badgesCount || 0))),
    pinnedBadges: sanitizePinnedBadgesList(doc.pinnedBadges),
    formattedMetric,
    ...extraFields,
    value,
  };
}

function buildGapToNextCopy({ rank, myEntry, aboveEntry, board, timeframe }) {
  if (rank === 1) return 'Leading this board right now';
  if (!myEntry || !aboveEntry) return null;
  if (board === 'fastest_km') {
    const myPace = myEntry.paceSecPerKm;
    const abovePace = aboveEntry.paceSecPerKm;
    if (typeof myPace === 'number' && typeof abovePace === 'number') {
      const diff = Math.max(1, Math.round(myPace - abovePace));
      return `${diff}s/km faster to reach #${rank - 1}`;
    }
    return null;
  }
  if (board === 'total_distance') {
    const diffM = Math.max(100, Math.round((aboveEntry.value || 0) - (myEntry.value || 0)));
    return `${formatDistanceDisplay(diffM)} more to reach #${rank - 1}`;
  }
  if (board === 'total_elevation') {
    const diffGain = Math.max(1, Math.round((aboveEntry.value || 0) - (myEntry.value || 0)));
    return `${formatElevationDisplay(diffGain)} gain to reach #${rank - 1}`;
  }
  if (timeframe === 'month') {
    const gap = Math.max(1, (aboveEntry.value || 0) - (myEntry.value || 0));
    return `${gap.toLocaleString('en-US')} XP this month to reach #${rank - 1}`;
  }
  const gap = Math.max(1, (aboveEntry.totalXp || 0) - (myEntry.totalXp || 0));
  return `${gap.toLocaleString('en-US')} XP to reach #${rank - 1}`;
}

function createLeaderboardService(db, options = {}) {
  const userRef = (uid) => db.doc(`users/${uid}`);
  const publicProfileRef = (uid) => db.doc(`publicProfiles/${uid}`);
  const progressionRef = (uid) => db.doc(`athleteProgression/${uid}`);
  const leaderboardRef = (uid) => db.doc(`leaderboardProfiles/${uid}`);
  const getNowIso = () =>
    typeof options?.now === 'function' ? options.now() : new Date().toISOString();

  async function loadBlockedSet(viewerUid) {
    const [outSnaps, inSnaps] = await Promise.all([
      queryDocs(db, 'userBlocks', (c) => c.where('blockerUid', '==', viewerUid)),
      queryDocs(db, 'userBlocks', (c) => c.where('blockedUid', '==', viewerUid)),
    ]);
    const blocked = new Set();
    for (const s of outSnaps) {
      const target = s.data()?.blockedUid;
      if (typeof target === 'string' && target.trim()) blocked.add(target.trim());
    }
    for (const s of inSnaps) {
      const target = s.data()?.blockerUid;
      if (typeof target === 'string' && target.trim()) blocked.add(target.trim());
    }
    return blocked;
  }

  async function loadFriendSet(viewerUid) {
    const snaps = await queryDocs(db, 'friendships', (c) =>
      c.where('members', 'array-contains', viewerUid),
    );
    const friends = new Set();
    for (const s of snaps) {
      const members = s.data()?.members;
      if (!Array.isArray(members)) continue;
      for (const m of members) {
        if (typeof m === 'string' && m.trim() && m.trim() !== viewerUid) {
          friends.add(m.trim());
        }
      }
    }
    return friends;
  }

  function docMatchesFilter(
    doc,
    { board, category, timeframe, scope, division, ageGroup, monthKey },
  ) {
    if (!doc || typeof doc !== 'object') return false;
    if (doc.leaderboardOptIn === false) return false;
    if (division !== 'all' && (doc.division || 'open') !== division) return false;
    if (ageGroup && ageGroup !== 'all' && (doc.ageGroup || 'unspecified') !== ageGroup) {
      return false;
    }
    if (scope === 'Luzon' || scope === 'Visayas' || scope === 'Mindanao') {
      if (!Array.isArray(doc.islandGroups) || !doc.islandGroups.includes(scope)) {
        return false;
      }
    }
    if (board === 'fastest_km') {
      if (timeframe === 'month' && doc.monthKey !== monthKey) return false;
      const paceField = getFastestField(category, timeframe);
      const pace = doc[paceField];
      return typeof pace === 'number' && Number.isFinite(pace) && pace > 0;
    }
    if (board === 'total_distance') {
      if (timeframe === 'month' && doc.monthKey !== monthKey) return false;
      const dist = Number(doc[getDistanceField(timeframe)] || 0);
      return Number.isFinite(dist) && dist > 0;
    }
    if (board === 'total_elevation') {
      if (timeframe === 'month' && doc.monthKey !== monthKey) return false;
      const elev = Number(doc[getElevationField(timeframe)] || 0);
      return Number.isFinite(elev) && elev > 0;
    }
    if (timeframe === 'month') {
      return doc.monthKey === monthKey && Number(doc.monthXp || 0) > 0;
    }
    return Number(doc.totalXp || 0) >= 0;
  }

  function compareDocsForBoard(a, b, { board, category, timeframe }) {
    if (board === 'fastest_km') {
      const paceField = getFastestField(category, timeframe);
      const diff = (a[paceField] || 99999) - (b[paceField] || 99999);
      if (diff !== 0) return diff;
      return compareOverallAllTime(a, b);
    }
    if (board === 'total_distance') {
      const distField = getDistanceField(timeframe);
      const diff = (b[distField] || 0) - (a[distField] || 0);
      if (diff !== 0) return diff;
      return compareOverallAllTime(a, b);
    }
    if (board === 'total_elevation') {
      const elevField = getElevationField(timeframe);
      const diff = (b[elevField] || 0) - (a[elevField] || 0);
      if (diff !== 0) return diff;
      return compareOverallAllTime(a, b);
    }
    if (timeframe === 'month') {
      return compareOverallMonth(a, b);
    }
    return compareOverallAllTime(a, b);
  }

  async function handleQuery({ actorUid, actor, input, nowIso }) {
    const board = typeof input?.board === 'string' ? input.board.trim() : 'fastest_km';
    if (!LEADERBOARD_BOARDS.has(board)) fail('Invalid leaderboard board.', 400);

    const category = typeof input?.category === 'string' ? input.category.trim().toLowerCase() : '5k';
    if (board === 'fastest_km' && !FASTEST_KM_CATEGORIES.includes(category)) {
      fail('Invalid fastest KM category.', 400);
    }

    const timeframe = typeof input?.timeframe === 'string' ? input.timeframe.trim() : 'all_time';
    if (!LEADERBOARD_TIMEFRAMES.has(timeframe)) fail('Invalid leaderboard timeframe.', 400);

    const scope = typeof input?.scope === 'string' ? input.scope.trim() : 'all_ph';
    if (!LEADERBOARD_SCOPES.has(scope)) fail('Invalid leaderboard scope.', 400);

    const division = typeof input?.division === 'string' ? input.division.trim().toLowerCase() : 'all';
    if (!LEADERBOARD_DIVISIONS.has(division)) fail('Invalid leaderboard division.', 400);

    const ageGroup = typeof input?.ageGroup === 'string' ? input.ageGroup.trim().toLowerCase() : 'all';
    if (!LEADERBOARD_AGE_GROUPS.has(ageGroup)) fail('Invalid leaderboard age group.', 400);

    const rawLimit = input?.limit === undefined || input?.limit === null ? 50 : input.limit;
    if (typeof rawLimit !== 'number' || !Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 50) {
      fail('limit must be an integer between 1 and 50.', 400);
    }
    const limit = rawLimit;
    const monthKey = getPhtMonthKey(nowIso);

    let resolvedClubId = null;
    if (scope === 'club') {
      const candidateClubId =
        typeof input?.clubId === 'string' && input.clubId.trim()
          ? input.clubId.trim().toLowerCase()
          : typeof actor?.primaryClubId === 'string'
            ? actor.primaryClubId.trim().toLowerCase()
            : '';
      if (!candidateClubId) {
        fail('Join a club or choose a clubId to view club rankings.', 400);
      }
      if (!VALID_CLUB_ID_RE.test(candidateClubId)) {
        fail('Invalid clubId.', 400);
      }
      const clubSnap = await db.doc(`clubs/${candidateClubId}`).get();
      if (!clubSnap.exists || clubSnap.data()?.status !== 'active') {
        fail('Selected club was not found.', 404);
      }
      resolvedClubId = candidateClubId;
    }

    const [blockedUidSet, selfLeaderboardSnap, selfProgressionSnap, selfPublicSnap, syncMetaSnap] =
      await Promise.all([
        loadBlockedSet(actorUid),
        leaderboardRef(actorUid).get(),
        progressionRef(actorUid).get(),
        publicProfileRef(actorUid).get(),
        db.doc('system/leaderboardSync').get(),
      ]);

    const syncMeta = syncMetaSnap?.exists ? syncMetaSnap.data() : null;
    const lastSyncedMs = syncMeta?.syncedAt ? Date.parse(syncMeta.syncedAt) : NaN;
    const nowMs = Date.parse(nowIso);
    const syncIsStale =
      !syncMeta ||
      Number(syncMeta.statsVersion || 0) < LEADERBOARD_STATS_VERSION ||
      !Number.isFinite(lastSyncedMs) ||
      (Number.isFinite(nowMs) && nowMs - lastSyncedMs > OFFICIAL_RACE_SYNC_TTL_MS);

    if (syncIsStale) {
      await syncOfficialRaceLeaderboards(db, nowIso);
    }

    const refreshedSelfSnap = syncIsStale ? await leaderboardRef(actorUid).get() : selfLeaderboardSnap;
    let selfDocData = refreshedSelfSnap.exists ? refreshedSelfSnap.data() : null;
    if (!selfDocData || Number(selfDocData.statsVersion || 0) < LEADERBOARD_STATS_VERSION) {
      const actorRuns = await queryDocs(db, 'recordedRuns', (c) => c.where('uid', '==', actorUid));
      if (actorRuns.length > 0 || !selfDocData) {
        const backfilled = await recomputeUserLeaderboardProfile(db, actorUid, nowIso);
        if (backfilled) {
          selfDocData = backfilled;
        }
      }
    }

    const filterOpts = { board, category, timeframe, scope, division, ageGroup, monthKey };
    let sortedDocs = [];

    if (scope === 'friends' || scope === 'club') {
      let targetUids = [];
      if (scope === 'friends') {
        const friendSet = await loadFriendSet(actorUid);
        targetUids = [actorUid, ...Array.from(friendSet)]
          .filter((uid) => !blockedUidSet.has(uid))
          .slice(0, 200);
      } else {
        const memberSnaps = await queryDocs(db, 'clubMembers', (c) =>
          c.where('clubId', '==', resolvedClubId),
        );
        targetUids = memberSnaps
          .map((s) => s.data())
          .filter((m) => m && m.status === 'active' && typeof m.uid === 'string')
          .map((m) => m.uid)
          .filter((uid) => !blockedUidSet.has(uid))
          .slice(0, 200);
      }

      const profSnaps = await getDocsByRefs(
        db,
        targetUids.map((uid) => leaderboardRef(uid)),
      );
      sortedDocs = profSnaps
        .filter((s) => s?.exists)
        .map((s) => s.data())
        .filter((d) => docMatchesFilter(d, filterOpts))
        .sort((a, b) => compareDocsForBoard(a, b, filterOpts));
    } else {
      const fetchCap = Math.min(150, limit * 3);
      let rawDocs;
      try {
        rawDocs = await queryDocs(db, 'leaderboardProfiles', (c) => {
          let q = c.where('leaderboardOptIn', '==', true);
          if (board === 'fastest_km') {
            const paceField = getFastestField(category, timeframe);
            if (timeframe === 'month') q = q.where('monthKey', '==', monthKey);
            return q.where(paceField, '>', 0).orderBy(paceField, 'asc').limit(fetchCap);
          }
          if (board === 'total_distance') {
            const distField = getDistanceField(timeframe);
            if (timeframe === 'month') q = q.where('monthKey', '==', monthKey);
            return q.where(distField, '>', 0).orderBy(distField, 'desc').limit(fetchCap);
          }
          if (board === 'total_elevation') {
            const elevField = getElevationField(timeframe);
            if (timeframe === 'month') q = q.where('monthKey', '==', monthKey);
            return q.where(elevField, '>', 0).orderBy(elevField, 'desc').limit(fetchCap);
          }
          if (timeframe === 'month') {
            return q
              .where('monthKey', '==', monthKey)
              .where('monthXp', '>', 0)
              .orderBy('monthXp', 'desc')
              .limit(fetchCap);
          }
          return q.orderBy('level', 'desc').orderBy('totalXp', 'desc').limit(fetchCap);
        });
      } catch (err) {
        if (!isMissingIndexError(err)) throw err;
        rawDocs = await queryDocs(db, 'leaderboardProfiles', (c) =>
          c.where('leaderboardOptIn', '==', true).limit(500),
        );
      }

      sortedDocs = rawDocs
        .map((s) => s.data())
        .filter((d) => d && !blockedUidSet.has(d.uid) && docMatchesFilter(d, filterOpts))
        .sort((a, b) => compareDocsForBoard(a, b, filterOpts));
    }

    const pageDocs = sortedDocs.slice(0, limit);
    const entries = pageDocs.map((d, idx) =>
      toPublicLeaderboardEntry(d, idx + 1, board, category, timeframe, monthKey),
    );

    const selfDoc =
      selfDocData ||
      buildLeaderboardProfileDoc({
        uid: actorUid,
        userData: actor,
        publicProfile: selfPublicSnap.exists ? selfPublicSnap.data() : null,
        progression: selfProgressionSnap.exists ? selfProgressionSnap.data() : null,
        nowIso,
      });

    let myStanding = {
      ranked: false,
      rank: null,
      value: null,
      formattedValue:
        board === 'fastest_km'
          ? '--:-- /km'
          : board === 'total_distance'
            ? '0 m'
            : board === 'total_elevation'
              ? '0 m'
              : '0 XP',
      optIn: selfDoc.leaderboardOptIn !== false,
      division: selfDoc.division || 'open',
      ageGroup: selfDoc.ageGroup || 'unspecified',
      gapToNext: null,
      entry: null,
    };

    const selfQualifies =
      selfDoc.leaderboardOptIn !== false && docMatchesFilter(selfDoc, filterOpts);
    if (selfQualifies) {
      const foundIdx = sortedDocs.findIndex((d) => d.uid === actorUid);
      let rank = null;
      let aboveEntry = null;

      if (foundIdx >= 0) {
        rank = foundIdx + 1;
        aboveEntry =
          foundIdx > 0
            ? entries[foundIdx - 1] ||
              toPublicLeaderboardEntry(sortedDocs[foundIdx - 1], foundIdx, board, category, timeframe, monthKey)
            : null;
      } else if (scope === 'all_ph' && division === 'all' && ageGroup === 'all') {
        try {
          if (board === 'fastest_km') {
            const paceField = getFastestField(category, timeframe);
            const myPace = selfDoc[paceField];
            let countQ = db
              .collection('leaderboardProfiles')
              .where('leaderboardOptIn', '==', true);
            if (timeframe === 'month') countQ = countQ.where('monthKey', '==', monthKey);
            countQ = countQ.where(paceField, '>', 0).where(paceField, '<', myPace);
            rank = (await countQueryMatches(countQ)) + 1;
          } else if (board === 'total_distance') {
            const distField = getDistanceField(timeframe);
            const myDist = selfDoc[distField] || 0;
            let countQ = db
              .collection('leaderboardProfiles')
              .where('leaderboardOptIn', '==', true);
            if (timeframe === 'month') countQ = countQ.where('monthKey', '==', monthKey);
            countQ = countQ.where(distField, '>', myDist);
            rank = (await countQueryMatches(countQ)) + 1;
          } else if (board === 'total_elevation') {
            const elevField = getElevationField(timeframe);
            const myElev = selfDoc[elevField] || 0;
            let countQ = db
              .collection('leaderboardProfiles')
              .where('leaderboardOptIn', '==', true);
            if (timeframe === 'month') countQ = countQ.where('monthKey', '==', monthKey);
            countQ = countQ.where(elevField, '>', myElev);
            rank = (await countQueryMatches(countQ)) + 1;
          } else if (timeframe === 'month') {
            const countQ = db
              .collection('leaderboardProfiles')
              .where('leaderboardOptIn', '==', true)
              .where('monthKey', '==', monthKey)
              .where('monthXp', '>', selfDoc.monthXp || 0);
            rank = (await countQueryMatches(countQ)) + 1;
          } else {
            const countQ = db
              .collection('leaderboardProfiles')
              .where('leaderboardOptIn', '==', true)
              .where('totalXp', '>', selfDoc.totalXp || 0);
            rank = (await countQueryMatches(countQ)) + 1;
          }
          if (rank === entries.length + 1 && entries.length > 0) {
            aboveEntry = entries[entries.length - 1];
          }
        } catch (err) {
          if (!isMissingIndexError(err)) throw err;
        }
      }

      if (rank !== null) {
        const myEntry = toPublicLeaderboardEntry(selfDoc, rank, board, category, timeframe, monthKey);
        myStanding = {
          ranked: true,
          rank,
          value: myEntry.value,
          formattedValue: myEntry.formattedMetric,
          optIn: true,
          division: selfDoc.division || 'open',
          ageGroup: selfDoc.ageGroup || 'unspecified',
          gapToNext: buildGapToNextCopy({ rank, myEntry, aboveEntry, board, timeframe }),
          entry: myEntry,
        };
      }
    }

    return {
      board,
      ...(board === 'fastest_km' ? { category } : {}),
      timeframe,
      scope,
      ...(resolvedClubId ? { clubId: resolvedClubId } : {}),
      division,
      ageGroup,
      monthKey,
      entries,
      myStanding,
      generatedAt: nowIso,
    };
  }

  async function handleSavePreferences({ actorUid, input, idempRef, reqDigest, nowIso }) {
    if (!idempRef) fail('Valid requestId is required.', 400);
    const hasOptIn = input?.leaderboardOptIn !== undefined;
    const hasDivision = input?.division !== undefined;
    const hasAgeGroup = input?.ageGroup !== undefined;
    if (!hasOptIn && !hasDivision && !hasAgeGroup) {
      fail('Provide leaderboardOptIn, division, or ageGroup to update.', 400);
    }

    let nextOptIn;
    if (hasOptIn) {
      if (typeof input.leaderboardOptIn !== 'boolean') {
        fail('leaderboardOptIn must be a boolean.', 400);
      }
      nextOptIn = input.leaderboardOptIn;
    }

    let nextDivision;
    if (hasDivision) {
      const rawDiv = typeof input.division === 'string' ? input.division.trim().toLowerCase() : '';
      if (!PROFILE_DIVISIONS.has(rawDiv)) {
        fail('division must be open, male, or female.', 400);
      }
      nextDivision = rawDiv;
    }

    let nextAgeGroup;
    if (hasAgeGroup) {
      const rawAgeGroup = typeof input.ageGroup === 'string' ? input.ageGroup.trim().toLowerCase() : '';
      if (!PROFILE_AGE_GROUPS.has(rawAgeGroup)) {
        fail('Invalid ageGroup bracket.', 400);
      }
      nextAgeGroup = rawAgeGroup;
    }

    return db.runTransaction(async (tx) => {
      const [idempSnap, userSnap, publicSnap, progressionSnap, leaderboardSnap] = await Promise.all([
        tx.get(idempRef),
        tx.get(userRef(actorUid)),
        tx.get(publicProfileRef(actorUid)),
        tx.get(progressionRef(actorUid)),
        tx.get(leaderboardRef(actorUid)),
      ]);
      const replayed = checkIdempotentReplay(idempSnap, reqDigest);
      if (replayed) return replayed;
      if (!userSnap.exists || userSnap.data()?.accessRemoved === true) {
        fail('Your app account is unavailable.', 403);
      }

      const userData = userSnap.data();
      const userPatch = {
        ...(hasOptIn ? { leaderboardOptIn: nextOptIn } : {}),
        ...(hasDivision ? { division: nextDivision } : {}),
        ...(hasAgeGroup ? { ageGroup: nextAgeGroup } : {}),
      };
      tx.update(userRef(actorUid), userPatch);

      const mergedUser = { ...userData, ...userPatch };
      syncPrestigeToPublicAndLeaderboardInTx({
        tx,
        db,
        uid: actorUid,
        userSnap: { exists: true, data: () => mergedUser },
        publicProfileSnap: publicSnap,
        leaderboardSnap,
        progression: progressionSnap.exists ? progressionSnap.data() : null,
        nowIso,
      });

      const response = {
        leaderboardOptIn: normalizeOptIn(mergedUser, leaderboardSnap.exists ? leaderboardSnap.data() : null),
        division: normalizeDivision(mergedUser.division),
        ageGroup: normalizeAgeGroup(mergedUser.ageGroup, mergedUser.age),
        updatedAt: nowIso,
      };
      tx.create(idempRef, { digest: reqDigest, response, createdAt: nowIso });
      return response;
    });
  }

  async function handleSyncOfficial({ actor, actorAccess, actorUid, idempRef, reqDigest, nowIso }) {
    const canSync =
      actor.role === 'superadmin' ||
      actor.role === 'admin' ||
      actorAccess?.permissions?.['users.manage'] === true;
    if (!canSync) {
      fail('Admin access is required to sync official race leaderboards.', 403);
    }
    const existingIdemp = await idempRef.get();
    const initialReplay = checkIdempotentReplay(existingIdemp, reqDigest);
    if (initialReplay) return initialReplay;

    const summary = await syncOfficialRaceLeaderboards(db, nowIso);
    return db.runTransaction(async (tx) => {
      const idempSnap = await tx.get(idempRef);
      const replay = checkIdempotentReplay(idempSnap, reqDigest);
      if (replay) return replay;

      const response = { ok: true, ...summary };
      tx.create(idempRef, { digest: reqDigest, response, createdAt: nowIso });
      return response;
    });
  }

  async function execute({ actor, actorAccess, actorUid, path, input, requestId, idempRef, reqDigest, now }) {
    if (!actor || actor.accessRemoved === true) fail('Your app account is unavailable.', 403);
    if (!actorAccess || actorAccess.status !== 'active') fail('Your account access is suspended.', 403);

    const nowIso = now || getNowIso();

    if (path === '/leaderboard/query') {
      return handleQuery({ actorUid, actor, input, nowIso });
    }
    if (path === '/leaderboard/preferences' || path === '/leaderboard/sync-official') {
      const resolvedRequestId = requestId ?? input?.requestId;
      if (typeof resolvedRequestId !== 'string' || !VALID_REQUEST_ID_RE.test(resolvedRequestId)) {
        fail('Valid requestId is required.', 400);
      }
      const resolvedIdempRef = idempRef || db.doc(`communityIdempotency/${actorUid}_${resolvedRequestId}`);
      const resolvedDigest = reqDigest || computeHash({ path, input });
      if (path === '/leaderboard/sync-official') {
        return handleSyncOfficial({
          actor,
          actorAccess,
          actorUid,
          idempRef: resolvedIdempRef,
          reqDigest: resolvedDigest,
          nowIso,
        });
      }
      return handleSavePreferences({
        actorUid,
        input,
        idempRef: resolvedIdempRef,
        reqDigest: resolvedDigest,
        nowIso,
      });
    }

    fail('Unknown leaderboard command.', 404);
  }

  return { execute };
}

module.exports = {
  FASTEST_KM_CATEGORIES,
  LEADERBOARD_AGE_GROUPS,
  LEADERBOARD_BOARDS,
  LEADERBOARD_DIVISIONS,
  LEADERBOARD_SCOPES,
  LEADERBOARD_STATS_VERSION,
  LEADERBOARD_TIMEFRAMES,
  PROFILE_AGE_GROUPS,
  PROFILE_DIVISIONS,
  buildLeaderboardProfileDoc,
  buildPublicPrestigeFields,
  computeLeaderboardRunStats,
  computeOfficialRaceStats,
  createLeaderboardService,
  extractRunEffortsForLeaderboard,
  formatDistanceDisplay,
  formatElevationDisplay,
  formatPaceDisplay,
  getPhtMonthKey,
  inferIslandGroupsFromRace,
  mergeRunIntoLeaderboardDoc,
  mergeStatsForLeaderboard,
  minPositivePace,
  normalizeAgeGroup,
  normalizeDivision,
  normalizeOfficialGender,
  parseFinishTimeSec,
  parseOfficialDistanceKm,
  recomputeUserLeaderboardProfile,
  sanitizePinnedBadgesList,
  syncOfficialRaceLeaderboards,
  syncPrestigeToPublicAndLeaderboardInTx,
};
