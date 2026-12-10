'use strict';

const crypto = require('node:crypto');
const policy = require('./access-policy');

let cachedRunMath = null;
let cachedBadgeMod = null;
let cachedClubMod = null;
let cachedSocialMod = null;
let cachedInboxMod = null;
let cachedLeaderboardMod = null;
let cachedCheckpointPassMod = null;

function getRunMath() {
  if (!cachedRunMath) cachedRunMath = require('./run-math');
  return cachedRunMath;
}
function getBadgeMod() {
  if (!cachedBadgeMod) cachedBadgeMod = require('./badge-service');
  return cachedBadgeMod;
}
function getClubMod() {
  if (!cachedClubMod) cachedClubMod = require('./club-service');
  return cachedClubMod;
}
function getSocialMod() {
  if (!cachedSocialMod) cachedSocialMod = require('./social-service');
  return cachedSocialMod;
}
function getInboxMod() {
  if (!cachedInboxMod) cachedInboxMod = require('./inbox-service');
  return cachedInboxMod;
}
function getLeaderboardMod() {
  if (!cachedLeaderboardMod) cachedLeaderboardMod = require('./leaderboard-service');
  return cachedLeaderboardMod;
}
function getCheckpointPassMod() {
  if (!cachedCheckpointPassMod) cachedCheckpointPassMod = require('./checkpoint-pass-service');
  return cachedCheckpointPassMod;
}

const COMMUNITY_READ_ONLY_PATHS = new Set([
  '/badges/eligible',
  '/clubs/leaderboard',
  '/leaderboard/query',
  '/social/feed',
  '/social/post/comments',
  '/social/snaps',
  '/media/sign',
]);

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const VALID_REQUEST_ID_RE = /^[a-zA-Z0-9-]{16,64}$/;
const VALID_PRIVACY = new Set(['private', 'friends', 'public']);

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function computeHash(obj) {
  return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

function checkIdempotentReplay(idempSnap, reqDigest) {
  if (!idempSnap.exists) return null;
  if (idempSnap.data().digest !== reqDigest) {
    fail('Request ID already used for a different operation.', 409);
  }
  return idempSnap.data().response;
}

function hasSameRunContent(existing, candidate) {
  return (
    existing.uid === candidate.uid &&
    existing.mode === candidate.mode &&
    existing.privacy === candidate.privacy &&
    existing.title === candidate.title &&
    existing.startedAt === candidate.startedAt &&
    existing.finishedAt === candidate.finishedAt &&
    existing.movingTimeMs === candidate.movingTimeMs &&
    existing.distanceM === candidate.distanceM &&
    existing.trimmedHeadM === candidate.trimmedHeadM &&
    existing.trimmedTailM === candidate.trimmedTailM &&
    existing.pointCount === candidate.pointCount &&
    (existing.courseRef?.raceId || '') === (candidate.courseRef?.raceId || '') &&
    (existing.courseRef?.distanceId || '') === (candidate.courseRef?.distanceId || '')
  );
}

function buildUpdatedOnboardingSteps(userData) {
  const existing = Array.isArray(userData?.onboardingSteps)
    ? Array.from(
        new Set(
          userData.onboardingSteps.filter(
            (step) =>
              typeof step === 'string' &&
              step.length > 0 &&
              step.length <= 40 &&
              /^[a-zA-Z0-9_:-]+$/.test(step),
          ),
        ),
      ).slice(0, 10)
    : [];
  if (existing.includes('first_run') || existing.length >= 10) {
    return null;
  }
  return [...existing, 'first_run'];
}

function createCommunityService(db, storage = null, options = {}) {
  const userRef = (uid) => db.doc(`users/${uid}`);
  const accessRef = (uid) => db.doc(`userAccess/${uid}`);
  let badgeService = null;
  let clubService = null;
  let socialService = null;
  let inboxService = null;
  let leaderboardService = null;
  let checkpointPassService = null;

  const getBadgeService = () => (badgeService ||= getBadgeMod().createBadgeService(db, storage, options));
  const getClubService = () => (clubService ||= getClubMod().createClubService(db, storage, options));
  const getSocialService = () => (socialService ||= getSocialMod().createSocialService(db, storage, options));
  const getInboxService = () => (inboxService ||= getInboxMod().createInboxService(db));
  const getLeaderboardService = () =>
    (leaderboardService ||= getLeaderboardMod().createLeaderboardService(db, options));
  const getCheckpointPassService = () =>
    (checkpointPassService ||= getCheckpointPassMod().createCheckpointPassService(db));
  const getNowIso = () =>
    typeof options?.now === 'function' ? options.now() : new Date().toISOString();

  async function deleteStorageTrackBestEffort(actorUid, trackStoragePath) {
    if (!trackStoragePath || !storage || typeof storage.bucket !== 'function') return;
    const ownerTrackRe = new RegExp(
      `^run-tracks/${escapeRegExp(actorUid)}/[a-zA-Z0-9_-]{1,64}\\.json$`,
    );
    if (!ownerTrackRe.test(trackStoragePath)) return;
    try {
      await storage.bucket().file(trackStoragePath).delete();
    } catch (error) {
      console.warn('Best-effort run track delete skipped', {
        code: error?.code || 'storage_delete_failed',
      });
    }
  }

  async function execute(actorUid, path, input) {
    const [actorDoc, actorState] = await Promise.all([
      userRef(actorUid).get(),
      accessRef(actorUid).get(),
    ]);
    const actor = actorDoc.exists ? { ...actorDoc.data(), uid: actorUid } : null;
    if (!actor || actor.accessRemoved === true) fail('Your app account is unavailable.', 403);
    const actorAccess = policy.accessFor(actor, actorState.data());
    if (actorAccess.status !== 'active') fail('Your account access is suspended.', 403);

    const requestId = input?.requestId;
    const now = getNowIso();
    const isReadOnlyPath = COMMUNITY_READ_ONLY_PATHS.has(path);
    const hasValidRequestId =
      !isReadOnlyPath && typeof requestId === 'string' && VALID_REQUEST_ID_RE.test(requestId);
    const sharedArgs = {
      db,
      storage,
      actor,
      actorAccess,
      actorUid,
      path,
      input,
      idempRef: hasValidRequestId
        ? db.doc(`communityIdempotency/${actorUid}_${requestId}`)
        : null,
      reqDigest: isReadOnlyPath ? null : computeHash({ path, input }),
      now,
    };

    if (typeof path === 'string' && path.startsWith('/badges/')) {
      return getBadgeService().execute(sharedArgs);
    }
    if (typeof path === 'string' && path.startsWith('/clubs/')) {
      return getClubService().execute(sharedArgs);
    }
    if (
      typeof path === 'string' &&
      (path.startsWith('/social/') ||
        path.startsWith('/moderation/') ||
        path === '/media/sign')
    ) {
      return getSocialService().execute(sharedArgs);
    }
    if (typeof path === 'string' && path.startsWith('/inbox/')) {
      return getInboxService().execute(sharedArgs);
    }
    if (typeof path === 'string' && path.startsWith('/leaderboard/')) {
      return getLeaderboardService().execute(sharedArgs);
    }

    if (!policy.can(actor, actorAccess, 'personal.record')) {
      fail('Run recording is not enabled for this account.', 403);
    }

    if (typeof requestId !== 'string' || !VALID_REQUEST_ID_RE.test(requestId)) {
      fail('Valid requestId is required.', 400);
    }

    const reqDigest = computeHash({ path, input });
    const idempRef = db.doc(`communityIdempotency/${actorUid}_${requestId}`);

    if (path === '/runs/complete') {
      const { validateAndVerifyRecordedRun } = getRunMath();
      const {
        applyRunProgressionInTx,
        getRunProgressionRefs,
        prepareRunProgressionContext,
      } = getBadgeMod();
      const { buildPublicPrestigeFields, mergeRunIntoLeaderboardDoc } = getLeaderboardMod();
      const summary = validateAndVerifyRecordedRun({
        input,
        actorUid,
        profileWeightKg: actor.weightKg,
        nowIso: now,
      });
      const runRef = db.doc(`recordedRuns/${summary.runId}`);
      const progContext = await prepareRunProgressionContext({
        db,
        actor,
        actorUid,
        summary,
        nowIso: now,
      });
      const progRefs = getRunProgressionRefs(db, actorUid, summary, progContext);

      const publicProfileRef = db.doc(`publicProfiles/${actorUid}`);
      const leaderboardProfileRef = db.doc(`leaderboardProfiles/${actorUid}`);

      return db.runTransaction(async (tx) => {
        const readRefs = [
          idempRef,
          userRef(actorUid),
          runRef,
          progRefs.progressionRef,
          publicProfileRef,
          leaderboardProfileRef,
          ...(progRefs.runXpRef ? [progRefs.runXpRef] : []),
          ...progRefs.candidateRefs.flatMap((c) => [c.userBadgeRef, c.badgeXpRef]),
        ];
        const snaps = await Promise.all(readRefs.map((ref) => tx.get(ref)));
        let idx = 0;
        const idempSnap = snaps[idx++];
        const userSnap = snaps[idx++];
        const runSnap = snaps[idx++];
        const progressionSnap = snaps[idx++];
        const publicProfileSnap = snaps[idx++];
        const leaderboardSnap = snaps[idx++];
        const runXpSnap = progRefs.runXpRef ? snaps[idx++] : null;
        const candidateSnaps = progRefs.candidateRefs.map((c) => ({
          ...c,
          userBadgeSnap: snaps[idx++],
          badgeXpSnap: snaps[idx++],
        }));

        const replayed = checkIdempotentReplay(idempSnap, reqDigest);
        if (replayed) return replayed;
        if (!userSnap.exists || userSnap.data()?.accessRemoved === true) {
          fail('Your app account is unavailable.', 403);
        }

        let storedRun = summary;
        const isNewlyCreatedRun = !runSnap.exists;
        if (runSnap.exists) {
          const existing = runSnap.data();
          if (existing.uid !== actorUid || !hasSameRunContent(existing, summary)) {
            fail('Recorded run already exists with different ownership or content.', 409);
          }
          storedRun = existing;
        } else {
          tx.create(runRef, summary);
        }

        const progressionOutcome = applyRunProgressionInTx({
          tx,
          actorUid,
          storedRun,
          isNewlyCreatedRun,
          nowIso: now,
          context: progContext,
          refs: progRefs,
          progressionSnap,
          runXpSnap,
          candidateSnaps,
        });

        const nextOnboarding = buildUpdatedOnboardingSteps(userSnap.data());
        if (nextOnboarding) {
          tx.update(userRef(actorUid), { onboardingSteps: nextOnboarding });
        }

        if (isNewlyCreatedRun) {
          const existingPublic = publicProfileSnap.exists ? publicProfileSnap.data() : null;
          const existingLeaderboard = leaderboardSnap.exists ? leaderboardSnap.data() : null;
          const userData = userSnap.data();
          const prestigeFields = buildPublicPrestigeFields({
            userData,
            existingPublicData: existingPublic,
            progression: progressionOutcome.progression,
          });
          if (existingPublic) {
            tx.set(publicProfileRef, {
              ...existingPublic,
              ...prestigeFields,
              updatedAt: now,
            });
          } else {
            tx.set(publicProfileRef, {
              uid: actorUid,
              displayName: String(userData?.displayName || 'Runner').trim().slice(0, 80) || 'Runner',
              ...(typeof userData?.username === 'string' && userData.username.trim()
                ? { username: userData.username.trim().toLowerCase() }
                : {}),
              ...(typeof userData?.photoURL === 'string' && userData.photoURL.trim()
                ? { photoURL: userData.photoURL.trim() }
                : {}),
              primaryClubId: userData?.primaryClubId ?? null,
              primaryClubName: '',
              ...prestigeFields,
              updatedAt: now,
            });
          }

          const nextLeaderboardDoc = mergeRunIntoLeaderboardDoc({
            existingDoc: existingLeaderboard,
            uid: actorUid,
            userData,
            publicProfile: existingPublic
              ? { ...existingPublic, ...prestigeFields }
              : { ...prestigeFields, displayName: userData?.displayName },
            progression: progressionOutcome.progression,
            run: storedRun,
            runXp: progContext.runXp || 0,
            nowIso: now,
          });
          tx.set(leaderboardProfileRef, nextLeaderboardDoc);
        }

        const response = {
          run: storedRun,
          xpEarned: progressionOutcome.xpEarned,
          xpBreakdown: progressionOutcome.xpBreakdown,
          newlyAwardedBadges: progressionOutcome.newlyAwardedBadges,
          progression: progressionOutcome.progression,
        };
        tx.create(idempRef, { digest: reqDigest, response, createdAt: now });
        return response;
      });
    }

    if (path === '/runs/update') {
      const runId = typeof input?.runId === 'string' ? input.runId.trim() : '';
      if (!VALID_ID_RE.test(runId)) fail('Invalid runId.', 400);

      const patch = {};
      if (input.title !== undefined) {
        const title = typeof input.title === 'string' ? input.title.trim() : '';
        if (!title || title.length > 120) {
          fail('Run title must be between 1 and 120 characters.', 400);
        }
        patch.title = title;
      }
      if (input.privacy !== undefined) {
        if (!VALID_PRIVACY.has(input.privacy)) {
          fail('Invalid run privacy.', 400);
        }
        patch.privacy = input.privacy;
      }
      if (Object.keys(patch).length === 0) {
        fail('Provide title or privacy to update.', 400);
      }

      const runRef = db.doc(`recordedRuns/${runId}`);
      const outcome = await db.runTransaction(async (tx) => {
        const [idempSnap, runSnap] = await Promise.all([tx.get(idempRef), tx.get(runRef)]);
        const replayed = checkIdempotentReplay(idempSnap, reqDigest);
        if (replayed) return { replayed: true, response: replayed, privacyChanged: false };
        if (!runSnap.exists) fail('Recorded run not found.', 404);
        const existing = runSnap.data();
        if (existing.uid !== actorUid) fail('You do not own this recorded run.', 403);

        tx.update(runRef, patch);
        const response = { run: { ...existing, ...patch } };
        tx.create(idempRef, { digest: reqDigest, response, createdAt: now });
        return {
          replayed: false,
          response,
          privacyChanged: patch.privacy !== undefined && patch.privacy !== existing.privacy,
        };
      });
      if (!outcome.replayed && outcome.privacyChanged) {
        await getLeaderboardMod().recomputeUserLeaderboardProfile(db, actorUid, now);
      }
      return outcome.response;
    }

    if (path === '/runs/delete') {
      const runId = typeof input?.runId === 'string' ? input.runId.trim() : '';
      if (!VALID_ID_RE.test(runId)) fail('Invalid runId.', 400);

      const runRef = db.doc(`recordedRuns/${runId}`);
      const outcome = await db.runTransaction(async (tx) => {
        const [idempSnap, runSnap] = await Promise.all([tx.get(idempRef), tx.get(runRef)]);
        const replayed = checkIdempotentReplay(idempSnap, reqDigest);
        if (replayed) {
          return { replayed: true, response: replayed, trackStoragePath: null };
        }
        if (!runSnap.exists) fail('Recorded run not found.', 404);
        const existing = runSnap.data();
        if (existing.uid !== actorUid) fail('You do not own this recorded run.', 403);

        tx.delete(runRef);
        const response = { deleted: true, runId };
        tx.create(idempRef, { digest: reqDigest, response, createdAt: now });
        return {
          replayed: false,
          response,
          trackStoragePath: existing.trackStoragePath || null,
        };
      });

      if (!outcome.replayed) {
        await getLeaderboardMod().recomputeUserLeaderboardProfile(db, actorUid, now);
        if (outcome.trackStoragePath) {
          await deleteStorageTrackBestEffort(actorUid, outcome.trackStoragePath);
        }
      }
      return outcome.response;
    }

    if (path === '/runs/checkpoint-pass') {
      if (input.positionOnly === true) {
        return getCheckpointPassService().recordLivePosition({ actorUid, input, nowIso: now });
      }
      return getCheckpointPassService().recordGpsCheckpointPass({
        actorUid,
        userData: actor,
        input,
        idempRef,
        reqDigest,
        nowIso: now,
        checkIdempotentReplay,
      });
    }

    if (path === '/runs/beacon-key') {
      return getCheckpointPassService().issueRunnerBeaconKey({ actorUid, input });
    }

    if (path === '/runs/relay-beacons') {
      return getCheckpointPassService().ingestRelayedBeacons({ actorUid, input, nowIso: now });
    }

    fail('Unknown community command.', 404);
  }

  return { execute };
}

module.exports = { createCommunityService };
