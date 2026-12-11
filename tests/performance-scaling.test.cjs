'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const ROOT = path.resolve(__dirname, '..');

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function extractOnRequestOptionsBlock(source, exportName) {
  const marker = `exports.${exportName} = onRequest(`;
  const idx = source.indexOf(marker);
  assert.notEqual(idx, -1, `Expected ${marker} to exist`);
  const braceStart = source.indexOf('{', idx + marker.length);
  assert.notEqual(braceStart, -1, `Expected options object for ${exportName}`);
  let depth = 0;
  for (let i = braceStart; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(braceStart, i + 1);
      }
    }
  }
  throw new Error(`Unclosed options object for ${exportName}`);
}

test('Cloud Functions v2 endpoints configure 512MiB memory, cpu 1, burst maxInstances, and targeted minInstances', () => {
  const expectedConfigs = [
    { file: 'functions/index.js', exportName: 'paymentsApi', minInstances: 0, minMaxInstances: 40 },
    { file: 'functions/auth-api.js', exportName: 'accountApi', minInstances: 1, minMaxInstances: 40 },
    { file: 'functions/community-api.js', exportName: 'communityApi', minInstances: 1, minMaxInstances: 60 },
    { file: 'functions/access-api.js', exportName: 'accessApi', minInstances: 1, minMaxInstances: 60 },
    { file: 'functions/rbac/access-api.js', exportName: 'accessApi', minInstances: 1, minMaxInstances: 60 },
    { file: 'functions/route-api.js', exportName: 'routeApi', minInstances: 0, minMaxInstances: 40 },
    { file: 'functions/race-bib-claim-api.js', exportName: 'raceBibClaimApi', minInstances: 0, minMaxInstances: 40 },
  ];

  for (const cfg of expectedConfigs) {
    const src = readRepoFile(cfg.file);
    const block = extractOnRequestOptionsBlock(src, cfg.exportName);
    assert.match(block, /region:\s*['"]asia-southeast1['"]/, `${cfg.file}:${cfg.exportName} must stay in asia-southeast1`);
    assert.match(block, /memory:\s*['"]512MiB['"]/, `${cfg.file}:${cfg.exportName} must configure memory: '512MiB'`);
    assert.match(block, /cpu:\s*1\b/, `${cfg.file}:${cfg.exportName} must configure cpu: 1`);
    assert.match(
      block,
      new RegExp(`minInstances:\\s*${cfg.minInstances}\\b`),
      `${cfg.file}:${cfg.exportName} must configure minInstances: ${cfg.minInstances}`,
    );
    const maxMatch = /maxInstances:\s*(\d+)/.exec(block);
    assert.ok(maxMatch, `${cfg.file}:${cfg.exportName} must configure maxInstances`);
    assert.ok(
      Number(maxMatch[1]) >= cfg.minMaxInstances,
      `${cfg.file}:${cfg.exportName} maxInstances (${maxMatch[1]}) must be >= ${cfg.minMaxInstances}`,
    );
  }
});

test('Cloud Functions defer heavy cold-start requires until handler execution', () => {
  const authSrc = readRepoFile('functions/auth-api.js');
  const authTop = authSrc.split('function ')[0];
  assert.equal(
    /require\(['"]nodemailer['"]\)/.test(authTop),
    false,
    'functions/auth-api.js must lazy-load nodemailer instead of requiring it at module top level',
  );

  const storageTelemetrySrc = readRepoFile('functions/storage-telemetry.js');
  const storageTop = storageTelemetrySrc.split('function ')[0];
  assert.equal(
    /require\(['"]\.\/telemetry-service['"]\)/.test(storageTop),
    false,
    'functions/storage-telemetry.js must lazy-load ./telemetry-service inside handleStorageEvent',
  );

  const indexSrc = readRepoFile('functions/index.js');
  const indexTop = indexSrc.split('function ')[0];
  assert.equal(
    /require\(['"]\.\/payments-service['"]\)/.test(indexTop),
    false,
    'functions/index.js must lazy-load ./payments-service inside paymentsApi handler',
  );
});

test('community-api trusts req.rawBody byte length without re-serializing req.body', async () => {
  const { createCommunityApp } = require('../functions/community-api');
  const app = createCommunityApp({
    admin: {
      auth: () => ({
        verifyIdToken: async () => {
          throw new Error('bad token');
        },
      }),
    },
    db: {},
    appCheckMode: 'off',
  });

  let stringifyCalled = false;
  const trappedBody = {
    toJSON() {
      stringifyCalled = true;
      return {};
    },
  };

  let statusCode = 0;
  let jsonPayload = null;
  const req = {
    method: 'POST',
    path: '/social/feed',
    rawBody: Buffer.from('{"mode":"discover"}', 'utf8'),
    body: trappedBody,
    ip: '127.0.0.1',
    is: (type) => type === 'application/json',
    get: () => '',
  };
  const res = {
    set() {
      return res;
    },
    status(code) {
      statusCode = code;
      return res;
    },
    json(payload) {
      jsonPayload = payload;
      return res;
    },
  };

  await app(req, res);
  assert.equal(stringifyCalled, false, 'JSON.stringify(req.body) must not run when req.rawBody is already present');
  assert.equal(statusCode, 401);
  assert.equal(jsonPayload?.error, 'Sign in to continue.');
});

test('social-service /social/feed issues graph and discover post queries concurrently', async () => {
  const { createSocialService } = require('../functions/social-service');
  const queryEvents = [];
  let releaseFriendships;
  const friendshipsGate = new Promise((resolve) => {
    releaseFriendships = resolve;
  });

  const docs = {
    'users/u_viewer': { uid: 'u_viewer', role: 'runner', displayName: 'Viewer' },
    'userAccess/u_viewer': { status: 'active', scope: 'all', permissions: { 'personal.social': true } },
    'socialPosts/p1': {
      postId: 'p1',
      uid: 'u_author',
      authorDisplayName: 'Author',
      visibility: 'public',
      text: 'Morning run',
      mediaType: 'none',
      createdAt: '2026-12-08T01:00:00.000Z',
    },
    'socialKudos/p1_u_viewer': { id: 'p1_u_viewer', postId: 'p1', uid: 'u_viewer', reactionType: 'lakas' },
    'publicProfiles/u_author': { uid: 'u_author', level: 4, rankTitle: 'Pacer' },
  };

  const makeSnap = (docPath, data) => ({
    exists: data !== undefined && data !== null,
    id: docPath.split('/').pop(),
    ref: { path: docPath },
    data: () => (data !== undefined && data !== null ? structuredClone(data) : undefined),
  });

  const db = {
    doc(docPath) {
      return {
        path: docPath,
        async get() {
          return makeSnap(docPath, docs[docPath]);
        },
      };
    },
    async getAll(...refs) {
      return refs.map((ref) => makeSnap(ref.path, docs[ref.path]));
    },
    collection(colPath) {
      const api = {
        where() {
          return api;
        },
        orderBy() {
          return api;
        },
        limit() {
          return api;
        },
        async get() {
          queryEvents.push(colPath);
          if (colPath === 'friendships') {
            await friendshipsGate;
          }
          if (colPath === 'socialPosts') {
            return { docs: [makeSnap('socialPosts/p1', docs['socialPosts/p1'])] };
          }
          return { docs: [] };
        },
      };
      return api;
    },
  };

  const service = createSocialService(db, null, {});
  const feedPromise = service.execute({
    actor: docs['users/u_viewer'],
    actorAccess: { status: 'active', permissions: { 'personal.social': true } },
    actorUid: 'u_viewer',
    path: '/social/feed',
    input: { mode: 'discover', limit: 10 },
    now: '2026-12-08T02:00:00.000Z',
  });

  // Give microtasks a turn to start concurrent queries while friendshipsGate is still pending.
  await new Promise((resolve) => setTimeout(resolve, 15));
  const sawSocialPostsBeforeFriendshipsSettled = queryEvents.includes('socialPosts');
  releaseFriendships();
  const result = await feedPromise;

  assert.equal(
    sawSocialPostsBeforeFriendshipsSettled,
    true,
    'Expected socialPosts query in discover mode to start concurrently with loadSocialGraphForViewer',
  );
  assert.equal(result.posts.length, 1);
  assert.equal(result.posts[0].viewerReaction, 'lakas');
  assert.equal(result.posts[0].authorLevel, 4);
});

test('index.html preconnects hot origins and firebase.json caches static image assets for 7 days', () => {
  const html = readRepoFile('index.html');
  for (const origin of [
    'https://firestore.googleapis.com',
    'https://identitytoolkit.googleapis.com',
    'https://asia-southeast1-racepulseph.cloudfunctions.net',
  ]) {
    assert.ok(
      html.includes(`rel="preconnect" href="${origin}"`),
      `index.html must include preconnect for ${origin}`,
    );
  }

  const fb = JSON.parse(readRepoFile('firebase.json'));
  const imgHeader = (fb.hosting?.headers || []).find((entry) =>
    String(entry.source || '').includes('@(png|webp|jpg|jpeg|svg|ico)'),
  );
  assert.ok(imgHeader, 'Expected static image cache header entry in firebase.json');
  const cc = (imgHeader.headers || []).find((h) => h.key.toLowerCase() === 'cache-control')?.value || '';
  assert.match(cc, /max-age=604800/, `Expected 7-day max-age=604800, got: ${cc}`);
});

test('dist/index.html does not preload lazy heavy chunks and vendor-react excludes react-dom/server', () => {
  const distIndexPath = path.join(ROOT, 'dist', 'index.html');
  assert.ok(fs.existsSync(distIndexPath), 'dist/index.html must exist; run npm run build first');
  const distHtml = fs.readFileSync(distIndexPath, 'utf8');

  for (const forbiddenChunk of [
    'vendor-pdf',
    'vendor-spreadsheet',
    'vendor-zip',
    'vendor-map',
    'vendor-draw',
    'vendor-qr',
    'vendor-canvas',
    'vendor-firebase-storage',
    'vendor-firebase-appcheck',
    'vendor-react-server',
    'motionFeatures',
  ]) {
    assert.equal(
      distHtml.includes(forbiddenChunk),
      false,
      `dist/index.html must not eagerly preload ${forbiddenChunk}`,
    );
  }

  const assetsDir = path.join(ROOT, 'dist', 'assets');
  const reactChunkName = fs.readdirSync(assetsDir).find((name) => /^vendor-react-[^/]+\.js$/.test(name));
  assert.ok(reactChunkName, 'Expected vendor-react chunk in dist/assets');
  const reactChunkPath = path.join(assetsDir, reactChunkName);
  const reactChunkBytes = fs.statSync(reactChunkPath).size;
  assert.ok(
    reactChunkBytes < 260 * 1024,
    `Expected vendor-react chunk to be < 260 KB without react-dom/server, got ${(reactChunkBytes / 1024).toFixed(1)} KB`,
  );
  const reactChunkSource = fs.readFileSync(reactChunkPath, 'utf8');
  assert.equal(
    reactChunkSource.includes('renderToStaticMarkup'),
    false,
    'vendor-react chunk must not bundle react-dom/server',
  );
});

test('social-service /social/feed following mode batches 45 friends into at most 2 chunked Firestore "in" queries', async () => {
  const { createSocialService } = require('../functions/social-service');
  const socialPostQueries = [];

  const friendshipsDocs = Array.from({ length: 45 }, (_, idx) => ({
    id: `u_viewer_friend_${idx}`,
    data: () => ({ fromUid: 'u_viewer', toUid: `friend_${idx}`, members: ['u_viewer', `friend_${idx}`] }),
  }));

  const makeSnap = (docPath, data) => ({
    exists: data !== undefined && data !== null,
    id: docPath.split('/').pop(),
    ref: { path: docPath },
    data: () => (data !== undefined && data !== null ? structuredClone(data) : undefined),
  });

  const db = {
    doc(docPath) {
      return {
        path: docPath,
        async get() {
          return makeSnap(docPath, undefined);
        },
      };
    },
    async getAll(...refs) {
      return refs.map((ref) => makeSnap(ref.path, undefined));
    },
    collection(colPath) {
      const filters = [];
      const api = {
        where(field, op, value) {
          filters.push({ field, op, value });
          return api;
        },
        orderBy() {
          return api;
        },
        limit() {
          return api;
        },
        async get() {
          if (colPath === 'friendships') {
            return { docs: friendshipsDocs };
          }
          if (colPath === 'socialPosts') {
            socialPostQueries.push(filters);
            return { docs: [] };
          }
          return { docs: [] };
        },
      };
      return api;
    },
  };

  const service = createSocialService(db, null, {});
  await service.execute({
    actor: { uid: 'u_viewer', role: 'runner', displayName: 'Viewer' },
    actorAccess: { status: 'active', permissions: { 'personal.social': true } },
    actorUid: 'u_viewer',
    path: '/social/feed',
    input: { mode: 'following', limit: 15 },
    now: '2026-12-08T02:00:00.000Z',
  });

  // 46 target UIDs (viewer + 45 friends) chunked at 30 -> exactly 2 "in" queries (never 46!).
  assert.equal(socialPostQueries.length, 2);
  assert.equal(socialPostQueries[0][0].op, 'in');
  assert.equal(socialPostQueries[0][0].value.length, 30);
  assert.equal(socialPostQueries[1][0].op, 'in');
  assert.equal(socialPostQueries[1][0].value.length, 16);
});

test('social-service /social/feed pushes cursor createdAt to Firestore and signs private media inline', async () => {
  const { createSocialService } = require('../functions/social-service');
  const recordedFilters = [];
  const signedPaths = [];

  const privatePost = {
    postId: 'p_priv_1',
    uid: 'u_friend',
    authorDisplayName: 'Friend Runner',
    visibility: 'friends',
    text: 'Trail session',
    mediaType: 'images',
    mediaItems: [
      {
        storagePath: 'social-media/u_friend/p_priv_1/trail.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 12000,
        url: '',
      },
    ],
    createdAt: '2026-12-07T06:00:00.000Z',
    updatedAt: '2026-12-07T06:00:00.000Z',
  };

  const makeSnap = (docPath, data) => ({
    exists: data !== undefined && data !== null,
    id: docPath.split('/').pop(),
    ref: { path: docPath },
    data: () => (data !== undefined && data !== null ? structuredClone(data) : undefined),
  });

  const db = {
    doc(docPath) {
      return { path: docPath, async get() { return makeSnap(docPath, undefined); } };
    },
    async getAll(...refs) {
      return refs.map((ref) => makeSnap(ref.path, undefined));
    },
    collection(colPath) {
      const filters = [];
      const api = {
        where(field, op, value) {
          filters.push({ field, op, value });
          return api;
        },
        orderBy() { return api; },
        limit() { return api; },
        async get() {
          if (colPath === 'friendships') {
            return {
              docs: [
                makeSnap('friendships/u_viewer_u_friend', {
                  fromUid: 'u_viewer',
                  toUid: 'u_friend',
                  members: ['u_viewer', 'u_friend'],
                }),
              ],
            };
          }
          if (colPath === 'socialPosts') {
            recordedFilters.push(filters);
            return { docs: [makeSnap('socialPosts/p_priv_1', privatePost)] };
          }
          return { docs: [] };
        },
      };
      return api;
    },
  };

  const storage = {
    bucket() {
      return {
        file(storagePath) {
          return {
            async getSignedUrl() {
              signedPaths.push(storagePath);
              return [`https://signed.example/${encodeURIComponent(storagePath)}`];
            },
          };
        },
      };
    },
  };

  const cursor = Buffer.from(
    JSON.stringify({ createdAt: '2026-12-08T01:00:00.000Z', postId: 'p_newer' }),
    'utf8',
  ).toString('base64url');

  const service = createSocialService(db, storage, {});
  const res = await service.execute({
    actor: { uid: 'u_viewer', role: 'runner', displayName: 'Viewer' },
    actorAccess: { status: 'active', permissions: { 'personal.social': true } },
    actorUid: 'u_viewer',
    path: '/social/feed',
    input: { mode: 'following', limit: 10, cursor },
    now: '2026-12-08T02:00:00.000Z',
  });

  assert.ok(
    recordedFilters.some((filters) =>
      filters.some((f) => f.field === 'createdAt' && f.op === '<=' && f.value === '2026-12-08T01:00:00.000Z'),
    ),
    'Expected /social/feed to push cursor.createdAt <= filter to Firestore',
  );
  assert.equal(res.posts.length, 1);
  assert.equal(
    res.signedUrls?.['social-media/u_friend/p_priv_1/trail.jpg'],
    'https://signed.example/social-media%2Fu_friend%2Fp_priv_1%2Ftrail.jpg',
  );
  assert.deepEqual(signedPaths, ['social-media/u_friend/p_priv_1/trail.jpg']);
});

test('vite.config.ts warms critical client modules and pre-bundles core runtime deps without mid-load re-optimization', () => {
  const viteCfg = readRepoFile('vite.config.ts');
  assert.match(viteCfg, /warmup\s*:\s*\{[\s\S]*clientFiles\s*:\s*\[/, 'vite.config.ts must configure server.warmup.clientFiles');
  assert.match(viteCfg, /NON_WEB_WATCH_IGNORE[\s\S]*android[\s\S]*gpx-studio/, 'vite.config.ts must exclude non-web build trees from Chokidar watch');
  for (const dep of ['clsx', 'tailwind-merge', 'class-variance-authority', '@capacitor/core', '@capacitor/app', '@capacitor/geolocation', 'qrcode.react']) {
    assert.ok(
      viteCfg.includes(`'${dep}'`) || viteCfg.includes(`"${dep}"`),
      `vite.config.ts optimizeDeps.include must pre-bundle ${dep}`,
    );
  }
});

test('src/index.css scopes Tailwind v4 source scanning to app directories', () => {
  const indexCss = readRepoFile('src/index.css');
  assert.match(
    indexCss,
    /@import\s+["']tailwindcss["']\s+source\(/,
    'src/index.css must scope Tailwind v4 scanning via source(...) to avoid crawling unrelated repo folders',
  );
});
