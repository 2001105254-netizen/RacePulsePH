'use strict';

const crypto = require('crypto');
const {
  deriveRunnerBeaconKey,
  normalizeBibKey,
  validateBeaconShape,
  verifyBeaconSignature,
} = require('./mesh-beacon-crypto');

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_GPS_ACCURACY_M = 65;
// Virtual runners usually stop their GPS a moment after taking the Finish photo.
const VIRTUAL_FINISH_GRACE_MS = 5 * 60 * 1000;
const VALID_UID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const BASE_GEOFENCE_RADIUS_M = 35;
const MAX_GEOFENCE_RADIUS_M = 120;

function resolveBeaconSigningKeyMaterial() {
  const configured = (process.env.RACEPULSE_BEACON_SECRET || process.env.RATE_LIMIT_SALT || '').trim();
  const seed = configured.length >= 16
    ? configured
    : `racepulse-mesh:${process.env.GCLOUD_PROJECT || process.env.FIREBASE_CONFIG || 'local-runtime'}`;
  return crypto.createHash('sha256').update(seed, 'utf8').digest();
}

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

function isValidCoord(lat, lon) {
  return (
    typeof lat === 'number' &&
    typeof lon === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lon) <= 180
  );
}

function raceGunTime(race, registration) {
  const waves = race.waveStartTimes || {};
  if (!Object.keys(waves).length) return Date.parse(race.gunStartTime || '');
  const normalize = (value) => String(value || '').replace(/[^a-z0-9]/gi, '').toUpperCase();
  const division = normalize(`${registration.distance} ${registration.entryCategory || 'solo'}`);
  const distance = normalize(registration.distance);
  const key = Object.keys(waves).find((k) => normalize(k) === division) || Object.keys(waves).find((k) => normalize(k) === distance);
  return Date.parse(waves[key] || '');
}

function mergeTimedTrail(previous, samples) {
  const original = Array.isArray(previous) ? previous : [];
  const legacy = original.filter((point) => !point.fixAt);
  const timed = new Map(original.filter((point) => point.fixAt).map((point) => [Date.parse(point.fixAt), point]));
  for (const sample of samples) timed.set(Date.parse(sample.fixAt), { lat: sample.lat, lon: sample.lon, fixAt: sample.fixAt });
  const merged = [...legacy, ...Array.from(timed.entries()).sort(([a], [b]) => a - b).map(([, point]) => point)];
  if (merged.length <= 500) return merged;
  const older = merged.slice(0, -250);
  return [...Array.from({ length: 250 }, (_, index) => older[Math.floor(index * (older.length - 1) / 249)]), ...merged.slice(-250)];
}

/**
 * Resolves the authenticated runner's official race registration or claimed bib
 * strictly from Firestore (never trusting bibNumber from request body).
 */
async function resolveRunnerRegistration(db, raceId, actorUid) {
  const regSnap = await db
    .collection('runners')
    .where('raceId', '==', raceId)
    .where('uid', '==', actorUid)
    .limit(1)
    .get();
  if (!regSnap.empty) {
    const data = regSnap.docs[0].data();
    return {
      bibNumber: String(data.bibNumber || '').trim(),
      fullName: String(data.fullName || '').trim(),
      distance: String(data.distance || '').trim(),
      entryCategory: data.entryCategory,
    };
  }

  const claimSnap = await db
    .collection('runnerClaims')
    .where('raceId', '==', raceId)
    .where('uid', '==', actorUid)
    .limit(1)
    .get();
  if (!claimSnap.empty) {
    const claim = claimSnap.docs[0].data();
    const data = claim.runner || claim;
    return {
      bibNumber: String(data.bibNumber || '').trim(),
      fullName: String(data.fullName || '').trim(),
      distance: String(data.distance || '').trim(),
      entryCategory: data.entryCategory,
    };
  }

  return null;
}

/**
 * Resolves the published GPX marker linked to `checkpointId` for geofence verification.
 */
async function resolveCheckpointMarker(db, raceId, checkpointId, publicationId) {
  if (publicationId && VALID_ID_RE.test(publicationId)) {
    const pubSnap = await db.doc(`publishedRaceRoutes/${publicationId}`).get();
    if (pubSnap.exists) {
      const pub = pubSnap.data();
      if (pub.raceId === raceId && pub.status === 'published' && Array.isArray(pub.markers)) {
        const match = pub.markers.find((m) => m && (m.timingCheckpointId === checkpointId || (['start', 'timing', 'finish'].includes(m.kind) && !m.timingCheckpointId && m.id === checkpointId)));
        if (match && isValidCoord(match.latitude, match.longitude)) {
          return { marker: match, publicationId: pub.id || publicationId, distanceLabel: pub.distanceLabel };
        }
      }
    }
    return null;
  }

  const pubQuery = await db
    .collection('publishedRaceRoutes')
    .where('raceId', '==', raceId)
    .where('status', '==', 'published')
    .limit(20)
    .get();

  for (const docSnap of pubQuery.docs) {
    const pub = docSnap.data();
    if (!Array.isArray(pub.markers)) continue;
    const match = pub.markers.find((m) => m && (m.timingCheckpointId === checkpointId || (['start', 'timing', 'finish'].includes(m.kind) && !m.timingCheckpointId && m.id === checkpointId)));
    if (match && isValidCoord(match.latitude, match.longitude)) {
      return { marker: match, publicationId: pub.id || docSnap.id, distanceLabel: pub.distanceLabel };
    }
  }

  return null;
}

function createCheckpointPassService(db) {
  /**
   * Resolves the window in which this runner's GPS fixes and checkpoint passes count.
   * On-site races use the official wave gun time. Virtual races have no gun: each
   * runner's clock starts at their own timestamped Start photo and stops shortly after
   * their Finish photo, and fixes outside the organizer's submission window never count.
   */
  async function resolveRunnerTimingWindow(race, registration, raceId, runnerUid) {
    if (race.raceMode !== 'virtual') {
      return { startMs: raceGunTime(race, registration), endMs: Infinity, virtual: false };
    }
    if (!runnerUid || !VALID_UID_RE.test(String(runnerUid))) {
      return { startMs: NaN, endMs: Infinity, virtual: true };
    }
    const proofSnap = await db.doc(`virtualProofs/${runnerUid}_${raceId}`).get();
    const proof = proofSnap.exists ? proofSnap.data() : null;
    const startMs = Date.parse(proof?.startTimestamp || '');
    const finishMs = Date.parse(proof?.finishTimestamp || '');
    // Virtual race is valid only on the single organizer-set race.date (PHT).
    const dayStartStr = typeof race.date === 'string' && race.date ? race.date : race.virtualWindowStart;
    const dayEndStr = typeof race.date === 'string' && race.date ? race.date : race.virtualWindowEnd;
    const windowEndMs = typeof dayEndStr === 'string' && dayEndStr
      ? Date.parse(`${dayEndStr}T23:59:59.999+08:00`)
      : Infinity;
    const windowStartMs = typeof dayStartStr === 'string' && dayStartStr
      ? Date.parse(`${dayStartStr}T00:00:00.000+08:00`)
      : -Infinity;
    const endMs = Math.min(
      Number.isFinite(finishMs) ? finishMs + VIRTUAL_FINISH_GRACE_MS : Infinity,
      Number.isFinite(windowEndMs) ? windowEndMs : Infinity,
    );
    return {
      startMs: Number.isFinite(startMs) && startMs >= windowStartMs ? startMs : NaN,
      endMs,
      virtual: true,
    };
  }
  async function recordGpsCheckpointPass({
    actorUid,
    userData,
    input,
    idempRef,
    reqDigest,
    nowIso,
    checkIdempotentReplay,
  }) {
    const raceId = typeof input?.raceId === 'string' ? input.raceId.trim() : '';
    const checkpointId = typeof input?.checkpointId === 'string' ? input.checkpointId.trim() : '';
    const publicationId =
      typeof input?.publicationId === 'string' && input.publicationId.trim()
        ? input.publicationId.trim()
        : '';

    if (!VALID_ID_RE.test(raceId)) fail('Invalid raceId.', 400);
    if (!VALID_ID_RE.test(checkpointId)) fail('Invalid checkpointId.', 400);

    const lat = Number(input?.lat);
    const lon = Number(input?.lon);
    const rawLat = input?.rawLat !== undefined ? Number(input.rawLat) : lat;
    const rawLon = input?.rawLon !== undefined ? Number(input.rawLon) : lon;
    const accuracyM = Number(input?.accuracyM);

    if (!isValidCoord(lat, lon) || !isValidCoord(rawLat, rawLon)) {
      fail('Valid GPS coordinates are required.', 400);
    }
    if (!Number.isFinite(accuracyM) || accuracyM <= 0 || accuracyM > MAX_GPS_ACCURACY_M) {
      fail(`GPS accuracy must be between 1 m and ${MAX_GPS_ACCURACY_M} m to trigger a checkpoint.`, 400);
    }

    const crossedAtRaw = typeof input?.crossedAt === 'string' ? input.crossedAt.trim() : nowIso;
    const crossedAtMs = Date.parse(crossedAtRaw);
    const nowMs = Date.parse(nowIso);
    if (!Number.isFinite(crossedAtMs)) {
      fail('Invalid crossedAt timestamp.', 400);
    }
    // Reject future timestamps > 2 minutes ahead or stale crossings > 48 hours old.
    if (crossedAtMs > nowMs + 120_000 || crossedAtMs < nowMs - 48 * 60 * 60 * 1000) {
      fail('Checkpoint crossing timestamp is outside the valid race window.', 400);
    }

    const [raceSnap, registration, markerMatch] = await Promise.all([
      db.doc(`races/${raceId}`).get(),
      resolveRunnerRegistration(db, raceId, actorUid),
      resolveCheckpointMarker(db, raceId, checkpointId, publicationId),
    ]);

    if (!raceSnap.exists) fail('Race not found.', 404);
    const race = raceSnap.data();
    if (typeof race.completedAt === 'string' && race.completedAt.trim()) {
      fail('This race has already been completed.', 409);
    }

    if (!registration || !registration.bibNumber) {
      fail('You must be registered with an assigned race bib for this event.', 403);
    }

    const timingWindow = await resolveRunnerTimingWindow(race, registration, raceId, actorUid);
    if (!Number.isFinite(timingWindow.startMs) || crossedAtMs < timingWindow.startMs) {
      fail(timingWindow.virtual
        ? 'Take your Start photo first. GPS checkpoints only count after your virtual start.'
        : 'The runner’s wave has not started.', 409);
    }
    if (crossedAtMs > timingWindow.endMs) {
      fail('This checkpoint pass is after your Finish photo or outside the race window.', 409);
    }

    const checkpoints = Array.isArray(race.checkpoints) ? race.checkpoints : [];
    const markerKind = markerMatch?.marker.kind;
    const ordered = checkpoints.slice().sort((a, b) => a.order - b.order);
    const officialIndex = ordered.findIndex((cp) => cp && cp.id === checkpointId);
    const officialCheckpoint = officialIndex >= 0
      ? ordered[officialIndex]
      : (markerKind === 'start' || markerKind === 'finish' ? ordered.find((cp, index) => (cp.type || (index === 0 ? 'start' : index === ordered.length - 1 ? 'finish' : 'intermediate')) === markerKind) : undefined);
    const resolvedCpIndex = officialCheckpoint ? ordered.findIndex((cp) => cp.id === officialCheckpoint.id) : -1;
    const resolvedCpType = officialCheckpoint
      ? (officialCheckpoint.type || (resolvedCpIndex === 0 ? 'start' : resolvedCpIndex === ordered.length - 1 ? 'finish' : 'intermediate'))
      : markerKind;
    // Start and finish timing are strictly RFID scanner only; GPS/GPX applies to intermediate checkpoints only.
    if (markerKind === 'start' || markerKind === 'finish' || resolvedCpType === 'start' || resolvedCpType === 'finish') {
      fail('Start and finish timing are recorded exclusively by RFID scanners. GPS checkpoints apply to intermediate course checkpoints only.', 400);
    }
    const raceCheckpoint = officialCheckpoint || (markerKind === 'timing' && !markerMatch.marker.timingCheckpointId ? { label: markerMatch.marker.name, mandatory: false } : null);
    if (officialCheckpoint?.routeCheckpoint && officialCheckpoint.routeCheckpoint.distanceLabel !== registration.distance) fail('Wrong race distance checkpoint.', 403);
    if (!raceCheckpoint) {
      fail('Checkpoint is not configured on this race.', 400);
    }

    if (!markerMatch) {
      fail('Checkpoint does not have a published GPS geofence marker on this course.', 400);
    }
    if (markerMatch.distanceLabel && markerMatch.distanceLabel !== registration.distance) fail('Wrong race course.', 403);

    const distanceM = haversineMeters(
      rawLat,
      rawLon,
      markerMatch.marker.latitude,
      markerMatch.marker.longitude,
    );
    const allowedRadiusM = Math.min(
      MAX_GEOFENCE_RADIUS_M,
      Math.max(45, BASE_GEOFENCE_RADIUS_M + accuracyM),
    );
    if (distanceM > allowedRadiusM) {
      fail(
        `GPS fix is ${Math.round(distanceM)} m from checkpoint "${raceCheckpoint.label}" (max ${Math.round(allowedRadiusM)} m).`,
        400,
      );
    }
    if (Number.isFinite(input.chainageM) && Number.isFinite(markerMatch.marker.chainageM) && Math.abs(input.chainageM - markerMatch.marker.chainageM) > 90) {
      fail('GPS fix belongs to a different course segment.', 400);
    }

    const normalizedBib = normalizeBibKey(registration.bibNumber);
    const chipReadId = `gps_${raceId}_${normalizedBib}_${officialCheckpoint?.id || checkpointId}`.slice(0, 128);
    const chipReadRef = db.doc(`${officialCheckpoint ? 'chipReads' : 'routeCheckpointPasses'}/${chipReadId}`);
    const presenceRef = db.doc(`liveRunnerPresence/${raceId}_${normalizedBib}`);
    const snappedChainageM =
      typeof input?.chainageM === 'number' && Number.isFinite(input.chainageM) && input.chainageM >= 0
        ? Number(input.chainageM.toFixed(1))
        : typeof markerMatch.marker.chainageM === 'number'
          ? markerMatch.marker.chainageM
          : undefined;
    const headingDeg =
      typeof input?.headingDeg === 'number' && Number.isFinite(input.headingDeg)
        ? Math.round(((input.headingDeg % 360) + 360) % 360)
        : null;
    const displayName =
      registration.fullName ||
      String(userData?.displayName || 'Runner').trim().slice(0, 80) ||
      'Runner';

    return db.runTransaction(async (tx) => {
      const [idempSnap, existingReadSnap, presenceSnap] = await Promise.all([
        tx.get(idempRef),
        tx.get(chipReadRef),
        tx.get(presenceRef),
      ]);
      const replayed = checkIdempotentReplay(idempSnap, reqDigest);
      if (replayed) {
        return { ...replayed, replayed: true };
      }

      if (existingReadSnap.exists) {
        const existingRead = existingReadSnap.data();
        const response = {
          recorded: true,
          replayed: true,
          checkpointLabel: raceCheckpoint.label,
          mandatory: raceCheckpoint.mandatory !== false,
          ...(officialCheckpoint ? { chipRead: existingRead } : {}),
        };
        tx.create(idempRef, { digest: reqDigest, response, createdAt: nowIso });
        return response;
      }

      const chipRead = {
        id: chipReadId,
        raceId,
        bibNumber: registration.bibNumber,
        checkpointId: officialCheckpoint?.id || checkpointId,
        timestamp: new Date(crossedAtMs).toISOString(),
        source: 'gps-checkpoint',
        recordedBy: actorUid,
        createdAt: nowIso,
        gpsAccuracyM: Math.round(accuracyM),
        gpsDistanceM: Number(distanceM.toFixed(1)),
        ...(snappedChainageM !== undefined ? { snappedChainageM } : {}),
      };

      const previous = presenceSnap.data() || {};
      const previousFixMs = Date.parse(previous.fixAt || previous.updatedAt || '');
      const newerPosition = !Number.isFinite(previousFixMs) || crossedAtMs >= previousFixMs;
      const previousCheckpointMs = Date.parse(previous.lastCheckpointCrossedAt || '');
      const newerCheckpoint = !Number.isFinite(previousCheckpointMs) || crossedAtMs >= previousCheckpointMs;
      const crossingFixAt = new Date(crossedAtMs).toISOString();
      const livePresence = {
        id: `${raceId}_${normalizedBib}`,
        raceId,
        bibNumber: registration.bibNumber,
        displayName,
        distance: registration.distance || '',
        ...(newerPosition ? { lat: Number(rawLat.toFixed(6)), lon: Number(rawLon.toFixed(6)), fixAt: crossingFixAt, headingDeg, onCourse: true, accuracyM, ...(snappedChainageM !== undefined ? { chainageM: snappedChainageM } : {}) } : {}),
        ...(newerCheckpoint ? { lastCheckpointId: checkpointId, lastCheckpointLabel: raceCheckpoint.label, lastCheckpointCrossedAt: crossingFixAt } : {}),
        passedCheckpointIds: [...new Set([...(presenceSnap.data()?.passedCheckpointIds || []), checkpointId])],
        source: 'gps-checkpoint',
        updatedAt: nowIso,
        ...(newerPosition && input.shareLive === false ? { shareLive: false } : {}),
        ...(input.shareLive === true && (newerPosition || previous.shareLive === true) ? { ...(newerPosition ? { shareLive: true, publicationId: markerMatch.publicationId } : {}), trail: mergeTimedTrail(previous.trail, [{ lat: rawLat, lon: rawLon, fixAt: crossingFixAt }]) } : {}),
        ...(markerMatch.marker.kind === 'finish' || raceCheckpoint.type === 'finish' ? { finished: true } : {}),
      };

      tx.create(chipReadRef, chipRead);
      tx.set(presenceRef, livePresence, { merge: true });

      const response = {
        recorded: true,
        replayed: false,
        checkpointLabel: raceCheckpoint.label,
        mandatory: raceCheckpoint.mandatory !== false,
        ...(officialCheckpoint ? { chipRead } : {}),
      };
      tx.create(idempRef, { digest: reqDigest, response, createdAt: nowIso });
      return response;
    });
  }

  async function recordLivePosition({ actorUid, input, nowIso }) {
    const raceId = String(input.raceId || '');
    const publicationId = String(input.publicationId || '');
    if (!VALID_ID_RE.test(raceId) || !VALID_ID_RE.test(publicationId) || input.shareLive !== true) fail('Invalid live tracking request.');
    const { lat, lon, accuracyM } = input;
    const isBackfill = input.backfill === true;
    const fixMs = Date.parse(input.fixAt || nowIso);
    const nowMs = Date.parse(nowIso);
    const maxAgeMs = isBackfill ? 48 * 60 * 60 * 1000 : 30000;
    if (!Number.isFinite(fixMs) || fixMs < nowMs - maxAgeMs || fixMs > nowMs + 5000) fail('Stale GPS fix.');
    if (!isValidCoord(lat, lon) || !Number.isFinite(accuracyM) || accuracyM <= 0 || accuracyM > MAX_GPS_ACCURACY_M) fail('Invalid GPS fix.');
    const [raceSnap, registration, pubSnap] = await Promise.all([db.doc(`races/${raceId}`).get(), resolveRunnerRegistration(db, raceId, actorUid), db.doc(`publishedRaceRoutes/${publicationId}`).get()]);
    if (!raceSnap.exists || !registration?.bibNumber || !pubSnap.exists) fail('Race registration or route unavailable.', 403);
    const race = raceSnap.data();
    const pub = pubSnap.data();
    if (pub.raceId !== raceId || pub.status !== 'published' || pub.distanceLabel !== registration.distance) fail('Wrong race course.', 403);
    const timingWindow = await resolveRunnerTimingWindow(race, registration, raceId, actorUid);
    const gun = timingWindow.startMs;
    if (race.completedAt || !Number.isFinite(gun) || fixMs < gun || fixMs > timingWindow.endMs) fail('Race is not active.', 409);
    if (input.history !== undefined && (!Array.isArray(input.history) || input.history.length > 120)) fail('Invalid live tracking history.');
    const history = (input.history || []).map((sample) => {
      const at = Date.parse(sample?.fixAt || '');
      if (!isValidCoord(sample?.lat, sample?.lon) || !Number.isFinite(sample.accuracyM) || sample.accuracyM <= 0 || sample.accuracyM > MAX_GPS_ACCURACY_M || !Number.isFinite(at) || at < gun || at > fixMs || at < nowMs - 48 * 60 * 60 * 1000) fail('Invalid historical GPS sample.');
      return { lat: sample.lat, lon: sample.lon, fixAt: new Date(at).toISOString() };
    });
    const fixAt = new Date(fixMs).toISOString();
    const onCourse = typeof input.onCourse === 'boolean' ? input.onCourse : null;
    const chainageM = onCourse && Number.isFinite(input.chainageM) && input.chainageM >= 0 && input.chainageM <= (pub.measuredDistanceM || Infinity) ? Math.round(input.chainageM) : null;
    const id = `${raceId}_${normalizeBibKey(registration.bibNumber)}`;
    const ref = db.doc(`liveRunnerPresence/${id}`);
    const transport = isBackfill && fixMs < nowMs - 30000 ? 'dtn-backfill' : 'cloud';
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const old = snap.exists ? snap.data() : {};
      if (old.finished === true) return { recorded: false };
      const oldFixMs = old.fixAt ? Date.parse(old.fixAt) : NaN;
      if (old.lastPositionAt && Date.parse(nowIso) - Date.parse(old.lastPositionAt) < 4000) return { recorded: false };
      if (Number.isFinite(oldFixMs) && fixMs <= oldFixMs) {
        if (!isBackfill) return { recorded: false };
        const mergedTrail = mergeTimedTrail(old.trail, [...history, { lat, lon, fixAt }]);
        if (mergedTrail.length === (Array.isArray(old.trail) ? old.trail.length : 0)) {
          return { recorded: false };
        }
        tx.set(ref, { trail: mergedTrail, updatedAt: nowIso, lastPositionAt: nowIso }, { merge: true });
        return { recorded: true, acceptedFixAt: old.fixAt };
      }
      const trail = mergeTimedTrail(old.trail, [...history, { lat, lon, fixAt }]);
      tx.set(ref, { id, raceId, bibNumber: registration.bibNumber, displayName: registration.fullName, distance: registration.distance, publicationId, lat, lon, accuracyM, onCourse, chainageM, trail, source: 'gps-checkpoint', transport, updatedAt: nowIso, fixAt, lastPositionAt: nowIso, shareLive: true }, { merge: true });
      return { recorded: true, acceptedFixAt: fixAt };
    });
  }
  async function resolveRunnerByBib(raceId, bibNumber) {
    const targetKey = normalizeBibKey(bibNumber);
    if (!targetKey) return null;
    const regSnap = await db
      .collection('runners')
      .where('raceId', '==', raceId)
      .where('bibNumber', '==', bibNumber)
      .limit(1)
      .get();
    if (!regSnap.empty) {
      const data = regSnap.docs[0].data();
      if (data.uid) {
        return {
          uid: String(data.uid),
          bibNumber: String(data.bibNumber || '').trim(),
          fullName: String(data.fullName || '').trim(),
          distance: String(data.distance || '').trim(),
          entryCategory: data.entryCategory,
        };
      }
    }
    const claimSnap = await db
      .collection('runnerClaims')
      .where('raceId', '==', raceId)
      .limit(500)
      .get();
    for (const docSnap of claimSnap.docs) {
      const claim = docSnap.data();
      const data = claim.runner || claim;
      if (claim.uid && normalizeBibKey(data.bibNumber) === targetKey) {
        return {
          uid: String(claim.uid),
          bibNumber: String(data.bibNumber || '').trim(),
          fullName: String(data.fullName || '').trim(),
          distance: String(data.distance || '').trim(),
          entryCategory: data.entryCategory,
        };
      }
    }
    return null;
  }

  async function issueRunnerBeaconKey({ actorUid, input }) {
    const raceId = typeof input?.raceId === 'string' ? input.raceId.trim() : '';
    if (!VALID_ID_RE.test(raceId)) fail('Invalid raceId.', 400);
    const registration = await resolveRunnerRegistration(db, raceId, actorUid);
    if (!registration || !registration.bibNumber) {
      fail('You must be registered with an assigned race bib to obtain a mesh beacon key.', 403);
    }
    const beaconKey = deriveRunnerBeaconKey(
      resolveBeaconSigningKeyMaterial(),
      raceId,
      registration.bibNumber,
      actorUid,
    );
    return {
      raceId,
      bibNumber: registration.bibNumber,
      beaconKey,
    };
  }

  async function ingestRelayedBeacons({ actorUid, input, nowIso }) {
    const beacons = input?.beacons;
    if (!Array.isArray(beacons) || beacons.length === 0 || beacons.length > 100) {
      fail('Expected beacons array with 1 to 100 signed beacons.', 400);
    }
    const nowMs = Date.parse(nowIso);
    const secret = resolveBeaconSigningKeyMaterial();
    let accepted = 0;
    let rejected = 0;

    const raceCache = new Map();
    const pubCache = new Map();

    for (const beacon of beacons) {
      if (!validateBeaconShape(beacon, nowMs)) {
        rejected += 1;
        continue;
      }
      const raceId = beacon.raceId.trim();
      const publicationId = beacon.publicationId.trim();
      const registration = await resolveRunnerByBib(raceId, beacon.bibNumber.trim());
      if (!registration) {
        rejected += 1;
        continue;
      }
      const expectedKey = deriveRunnerBeaconKey(secret, raceId, registration.bibNumber, registration.uid);
      if (!verifyBeaconSignature(beacon, expectedKey)) {
        rejected += 1;
        continue;
      }

      if (!raceCache.has(raceId)) {
        const snap = await db.doc(`races/${raceId}`).get();
        raceCache.set(raceId, snap.exists ? snap.data() : null);
      }
      if (!pubCache.has(publicationId)) {
        const snap = await db.doc(`publishedRaceRoutes/${publicationId}`).get();
        pubCache.set(publicationId, snap.exists ? snap.data() : null);
      }
      const race = raceCache.get(raceId);
      const pub = pubCache.get(publicationId);
      if (!race || !pub || pub.raceId !== raceId || pub.status !== 'published' || pub.distanceLabel !== registration.distance) {
        rejected += 1;
        continue;
      }
      const relayWindow = await resolveRunnerTimingWindow(race, registration, raceId, registration.uid);
      const gun = relayWindow.startMs;
      if (race.completedAt || !Number.isFinite(gun) || beacon.fixAtMs < gun || beacon.fixAtMs > relayWindow.endMs) {
        rejected += 1;
        continue;
      }

      const fixAt = new Date(beacon.fixAtMs).toISOString();
      const onCourse = beacon.onCourse !== false;
      const chainageM =
        onCourse && Number.isFinite(beacon.chainageM) && beacon.chainageM >= 0 && beacon.chainageM <= (pub.measuredDistanceM || Infinity)
          ? Math.round(beacon.chainageM)
          : null;
      const id = `${raceId}_${normalizeBibKey(registration.bibNumber)}`;
      const ref = db.doc(`liveRunnerPresence/${id}`);
      const originSource = beacon.originSource === 'watch-gps' ? 'watch-gps' : 'phone-gps';

      const written = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const old = snap.exists ? snap.data() : {};
        if (old.finished === true) return false;
        const oldFixMs = old.fixAt ? Date.parse(old.fixAt) : NaN;
        const trail = mergeTimedTrail(old.trail, [{ lat: beacon.lat, lon: beacon.lon, fixAt }]);
        if (Number.isFinite(oldFixMs) && beacon.fixAtMs <= oldFixMs) {
          if (trail.length === (Array.isArray(old.trail) ? old.trail.length : 0)) {
            return false;
          }
          tx.set(ref, { trail, updatedAt: nowIso }, { merge: true });
          return true;
        }
        tx.set(ref, {
          id,
          raceId,
          bibNumber: registration.bibNumber,
          displayName: registration.fullName,
          distance: registration.distance,
          publicationId,
          lat: Number(beacon.lat.toFixed(6)),
          lon: Number(beacon.lon.toFixed(6)),
          accuracyM: Math.round(beacon.accuracyM),
          onCourse,
          chainageM,
          trail,
          source: 'gps-checkpoint',
          transport: 'peer-mesh-relay',
          relayHopCount: beacon.hopCount,
          relayedByUid: actorUid,
          originSource,
          updatedAt: nowIso,
          fixAt,
          shareLive: true,
        }, { merge: true });
        return true;
      });
      if (written) accepted += 1;
      else rejected += 1;
    }

    return { accepted, rejected };
  }

  return { recordGpsCheckpointPass, recordLivePosition, issueRunnerBeaconKey, ingestRelayedBeacons };
}

module.exports = { createCheckpointPassService };
