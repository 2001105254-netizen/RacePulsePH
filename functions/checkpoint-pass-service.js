'use strict';

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_GPS_ACCURACY_M = 65;
const BASE_GEOFENCE_RADIUS_M = 35;
const MAX_GEOFENCE_RADIUS_M = 120;

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function normalizeBibKey(bib) {
  return String(bib || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]+/g, '-');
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
    };
  }

  const claimSnap = await db
    .collection('runnerClaims')
    .where('raceId', '==', raceId)
    .where('uid', '==', actorUid)
    .limit(1)
    .get();
  if (!claimSnap.empty) {
    const data = claimSnap.docs[0].data();
    return {
      bibNumber: String(data.bibNumber || '').trim(),
      fullName: String(data.fullName || '').trim(),
      distance: String(data.distance || '').trim(),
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
        const match = pub.markers.find((m) => m && m.timingCheckpointId === checkpointId);
        if (match && isValidCoord(match.latitude, match.longitude)) {
          return { marker: match, publicationId: pub.id || publicationId };
        }
      }
    }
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
    const match = pub.markers.find((m) => m && m.timingCheckpointId === checkpointId);
    if (match && isValidCoord(match.latitude, match.longitude)) {
      return { marker: match, publicationId: pub.id || docSnap.id };
    }
  }

  return null;
}

function createCheckpointPassService(db) {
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

    const checkpoints = Array.isArray(race.checkpoints) ? race.checkpoints : [];
    const raceCheckpoint = checkpoints.find((cp) => cp && cp.id === checkpointId);
    if (!raceCheckpoint) {
      fail('Checkpoint is not configured on this race.', 400);
    }

    if (!markerMatch) {
      fail('Checkpoint does not have a published GPS geofence marker on this course.', 400);
    }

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

    const normalizedBib = normalizeBibKey(registration.bibNumber);
    const chipReadId = `gps_${raceId}_${normalizedBib}_${checkpointId}`.slice(0, 128);
    const chipReadRef = db.doc(`chipReads/${chipReadId}`);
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
      const [idempSnap, existingReadSnap] = await Promise.all([
        tx.get(idempRef),
        tx.get(chipReadRef),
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
          chipRead: existingRead,
        };
        tx.create(idempRef, { digest: reqDigest, response, createdAt: nowIso });
        return response;
      }

      const chipRead = {
        id: chipReadId,
        raceId,
        bibNumber: registration.bibNumber,
        checkpointId,
        timestamp: new Date(crossedAtMs).toISOString(),
        source: 'gps-checkpoint',
        recordedBy: actorUid,
        createdAt: nowIso,
        gpsAccuracyM: Math.round(accuracyM),
        gpsDistanceM: Number(distanceM.toFixed(1)),
        ...(snappedChainageM !== undefined ? { snappedChainageM } : {}),
      };

      const livePresence = {
        id: `${raceId}_${normalizedBib}`,
        raceId,
        bibNumber: registration.bibNumber,
        displayName,
        distance: registration.distance || '',
        lat: Number(lat.toFixed(6)),
        lon: Number(lon.toFixed(6)),
        ...(snappedChainageM !== undefined ? { chainageM: snappedChainageM } : {}),
        headingDeg,
        lastCheckpointId: checkpointId,
        lastCheckpointLabel: raceCheckpoint.label,
        source: 'gps-checkpoint',
        updatedAt: nowIso,
      };

      tx.create(chipReadRef, chipRead);
      tx.set(presenceRef, livePresence);

      const response = {
        recorded: true,
        replayed: false,
        checkpointLabel: raceCheckpoint.label,
        mandatory: raceCheckpoint.mandatory !== false,
        chipRead,
      };
      tx.create(idempRef, { digest: reqDigest, response, createdAt: nowIso });
      return response;
    });
  }

  return { recordGpsCheckpointPass };
}

module.exports = { createCheckpointPassService };
