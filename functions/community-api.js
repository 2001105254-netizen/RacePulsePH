'use strict';

const admin = require('firebase-admin');
const { onRequest } = require('firebase-functions/v2/https');
const {
  applyApiSecurityHeaders,
  enforceRateLimit,
  extractClientIp,
  getDefaultAllowedOrigins,
  getLimiterForDb,
  logSecurityEvent,
  resolveRequestId,
  stripPrototypePollution,
  verifyAppCheckRequest,
} = require('./request-guard');

let cachedCreateCommunityService = null;
function getCreateCommunityService() {
  if (!cachedCreateCommunityService) {
    cachedCreateCommunityService = require('./community-service').createCommunityService;
  }
  return cachedCreateCommunityService;
}

const MAX_COMMUNITY_BODY_BYTES = Math.floor(2.5 * 1024 * 1024);

const COMMUNITY_MUTATION_PATHS = new Set([
  '/runs/complete',
  '/runs/update',
  '/runs/delete',
  '/badges/save',
  '/badges/seed-defaults',
  '/badges/archive',
  '/badges/delete',
  '/badges/grant',
  '/badges/evaluate-retroactive',
  '/badges/sync-my',
  '/badges/ack-seen',
  '/clubs/save',
  '/clubs/archive',
  '/clubs/delete',
  '/clubs/request',
  '/clubs/requests/resolve',
  '/social/post/create',
  '/social/post/delete',
  '/social/post/repost',
  '/social/report/create',
  '/moderation/reports/resolve',
  '/inbox/dm/start',
  '/leaderboard/sync-official',
]);

const COMMUNITY_SOCIAL_MUTATION_PATHS = new Set([
  '/runs/checkpoint-pass',
  '/runs/beacon-key',
  '/runs/relay-beacons',
  '/clubs/join',
  '/clubs/leave',
  '/clubs/primary',
  '/clubs/member/manage',
  '/clubs/meetup/save',
  '/clubs/meetup/delete',
  '/clubs/announcement/save',
  '/clubs/spotlight/save',
  '/badges/pin',
  '/badges/claim',
  '/leaderboard/preferences',
  '/social/post/kudos',
  '/social/post/comment',
  '/social/close-friends/toggle',
  '/social/block/toggle',
  '/inbox/request/respond',
  '/inbox/message/send',
  '/inbox/message/moderate',
  '/inbox/read',
  '/inbox/push-token/save',
]);

const COMMUNITY_READ_PATHS = new Set([
  '/badges/eligible',
  '/clubs/leaderboard',
  '/leaderboard/query',
  '/social/feed',
  '/social/post/comments',
  '/social/snaps',
  '/media/sign',
]);

function exceedsMaxJsonBytes(req, maxBytes = MAX_COMMUNITY_BODY_BYTES) {
  if (req.rawBody !== undefined && req.rawBody !== null) {
    if (Buffer.isBuffer(req.rawBody)) {
      return req.rawBody.length > maxBytes;
    }
    if (typeof req.rawBody === 'string') {
      return Buffer.byteLength(req.rawBody, 'utf8') > maxBytes;
    }
  }
  if (req.body && typeof req.body === 'object') {
    try {
      if (Buffer.byteLength(JSON.stringify(req.body), 'utf8') > maxBytes) {
        return true;
      }
    } catch {
      return true;
    }
  }
  return false;
}

function createCommunityApp({ admin: adminClient, db, storage = null, appCheckMode } = {}) {
  let cachedService = null;
  let cachedStorageRef = undefined;
  const getServiceInstance = (resolvedStorage) => {
    if (!cachedService || cachedStorageRef !== resolvedStorage) {
      cachedStorageRef = resolvedStorage;
      cachedService = getCreateCommunityService()(db, resolvedStorage);
    }
    return cachedService;
  };

  return async (req, res) => {
    applyApiSecurityHeaders(res);
    const requestId = resolveRequestId(req, res);
    res.set('Access-Control-Expose-Headers', 'Retry-After, X-Request-Id');
    let releaseSlot = null;
    const routePath = (req.path || '/').replace(/\/+$/, '') || '/';
    const clientIp = extractClientIp(req);
    try {
      if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST.' });
      if (!req.is('application/json') || !req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
        return res.status(400).json({ error: 'Invalid request payload.' });
      }
      if (exceedsMaxJsonBytes(req, MAX_COMMUNITY_BODY_BYTES)) {
        return res.status(413).json({ error: 'Request payload exceeds 2.5 MB limit.' });
      }
      const cleanBody = stripPrototypePollution(req.body);

      await enforceRateLimit({
        db,
        namespace: 'community_ip',
        identifier: clientIp,
        limit: 180,
        windowMs: 60 * 1000,
        message: 'Too many community requests from this network. Please wait a moment.',
        memoryOnly: true,
      });
      await verifyAppCheckRequest(req, { admin: adminClient, mode: appCheckMode });

      const bearer = req.get('Authorization')?.match(/^Bearer (.+)$/)?.[1];
      if (!bearer) return res.status(401).json({ error: 'Sign in to continue.' });
      let identity;
      try {
        identity = await adminClient.auth().verifyIdToken(bearer, true);
      } catch {
        logSecurityEvent({ event: 'invalid_id_token', decision: 'deny', route: routePath, requestId, status: 401, code: 'token_rejected', ipBucket: clientIp });
        return res.status(401).json({ error: 'Your session has expired.' });
      }

      if (COMMUNITY_MUTATION_PATHS.has(routePath)) {
        await enforceRateLimit({
          db,
          namespace: 'community_mut_u',
          identifier: identity.uid,
          limit: 30,
          windowMs: 15 * 60 * 1000,
          message: 'Run upload quota reached for now. Wait a few minutes before submitting again.',
        });
      } else if (COMMUNITY_SOCIAL_MUTATION_PATHS.has(routePath)) {
        await enforceRateLimit({
          db,
          namespace: 'community_social_u',
          identifier: identity.uid,
          limit: 120,
          windowMs: 5 * 60 * 1000,
          message: 'Too many community updates right now. Wait a moment before posting again.',
        });
      } else if (COMMUNITY_READ_PATHS.has(routePath)) {
        await enforceRateLimit({
          db,
          namespace: 'community_read_u',
          identifier: identity.uid,
          limit: 120,
          windowMs: 60 * 1000,
          message: 'Feed refresh limit reached briefly. Wait a few seconds and retry.',
          memoryOnly: true,
        });
      }
      releaseSlot = getLimiterForDb(db).acquireConcurrency(
        `community_slot:${identity.uid}`,
        5,
        'Too many concurrent community operations. Wait for the active save to finish.',
      );

      const resolvedStorage =
        storage ?? (typeof adminClient.storage === 'function' ? adminClient.storage() : null);
      return res.json(
        await getServiceInstance(resolvedStorage).execute(identity.uid, routePath, cleanBody),
      );
    } catch (error) {
      const status =
        error && typeof error.status === 'number' && error.status >= 400 && error.status < 600
          ? error.status
          : 500;
      const retryAfter = Number(error?.retryAfter) || 0;
      if (retryAfter > 0) res.set('Retry-After', String(retryAfter));
      if (status === 401 || status === 403 || status === 429) {
        logSecurityEvent({ event: 'community_api_denied', decision: 'deny', route: routePath, requestId, status, code: error?.code || 'denied', ipBucket: clientIp });
      }
      if (status >= 500) {
        console.error('Community API error', {
          route: routePath,
          requestId,
          status,
          code: error?.code || 'internal',
        });
      }
      const safeMessage =
        status < 500 && error?.message ? error.message : 'Community command failed.';
      return res.status(status).json({
        error: safeMessage,
        ...(retryAfter > 0 ? { retryAfter } : {}),
      });
    } finally {
      if (releaseSlot) releaseSlot();
    }
  };
}

let cachedCommunityHandler = null;
function getCommunityHandler() {
  if (!cachedCommunityHandler) {
    cachedCommunityHandler = createCommunityApp({ admin, db: admin.firestore() });
  }
  return cachedCommunityHandler;
}

exports.createCommunityApp = createCommunityApp;
exports.communityApi = onRequest(
  {
    region: 'asia-southeast1',
    memory: '512MiB',
    cpu: 1,
    minInstances: 1,
    maxInstances: 60,
    concurrency: 80,
    timeoutSeconds: 60,
    cors: getDefaultAllowedOrigins(),
  },
  (req, res) => getCommunityHandler()(req, res),
);
