const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createAccountSecurity } = require('../functions/account-security');
const { accountEmail, accountMessage, LOGO_URL } = require('../functions/account-email');

function fixture() {
  const documents = new Map();
  const deliveries = [];
  const users = new Map([['runner-1', { uid: 'runner-1', email: 'juan@example.com', displayName: 'Juan Dela Cruz', emailVerified: false }]]);
  const revoked = [];
  let clock = Date.parse('2026-10-26T00:00:00Z');
  let failMail = false;
  let queue = Promise.resolve();
  const db = {
    doc: (key) => ({ key }),
    runTransaction(callback) {
      const execute = async () => {
        const writes = [];
        const result = await callback({
          get: async (ref) => ({ exists: documents.has(ref.key), data: () => documents.has(ref.key) ? structuredClone(documents.get(ref.key)) : undefined }),
          set: (ref, data) => writes.push(() => documents.set(ref.key, structuredClone(data))),
          update: (ref, data) => writes.push(() => documents.set(ref.key, { ...documents.get(ref.key), ...structuredClone(data) })),
        });
        writes.forEach((write) => write());
        return result;
      };
      const result = queue.then(execute);
      queue = result.catch(() => {});
      return result;
    },
  };
  const auth = {
    getUser: async (uid) => ({ ...users.get(uid) }),
    getUserByEmail: async (email) => {
      const user = [...users.values()].find((entry) => entry.email === email);
      if (!user) throw Object.assign(new Error('Unknown user'), { code: 'auth/user-not-found' });
      return { ...user };
    },
    updateUser: async (uid, data) => users.set(uid, { ...users.get(uid), ...data }),
    revokeRefreshTokens: async (uid) => revoked.push(uid),
  };
  const service = createAccountSecurity({
    db, auth, secret: 'test-only-secret-that-is-not-a-production-credential', now: () => clock,
    sendCode: async (delivery) => { if (failMail) throw new Error('SMTP diagnostics should never escape'); deliveries.push(delivery); },
  });
  const request = (purpose = 'verify', extra = {}) => service.requestCode({ purpose, uid: purpose === 'verify' ? 'runner-1' : undefined, email: 'juan@example.com', ip: 'test-ip', ...extra });
  const confirm = (delivery, purpose = 'verify', extra = {}) => service.checkCode({ purpose, uid: purpose === 'verify' ? 'runner-1' : undefined, email: 'juan@example.com', ip: 'test-ip', challengeId: delivery.challengeId, code: deliveries.at(-1)?.code, ...extra });
  return { service, request, confirm, documents, deliveries, users, revoked, advance: (ms) => { clock += ms; }, failMail: () => { failMail = true; } };
}

test('verification marks only the authenticated account verified and consumes the code', async () => {
  const f = fixture();
  const delivery = await f.request('verify', { email: 'attacker@example.com' });
  assert.equal(f.deliveries[0].email, 'juan@example.com');
  assert.match(f.deliveries[0].code, /^\d{6}$/);
  assert.equal(f.users.get('runner-1').emailVerified, false);
  assert.deepEqual(await f.confirm(delivery), { verified: true });
  assert.equal(f.users.get('runner-1').emailVerified, true);
  await assert.rejects(f.confirm(delivery), /expired|limit/);
});

test('codes are hashed and never stored as plaintext', async () => {
  const f = fixture();
  await f.request();
  const challenge = [...f.documents.entries()].find(([key]) => key.startsWith('accountChallenges/'))[1];
  assert.equal(challenge.code, undefined);
  assert.match(challenge.codeHash, /^[a-f0-9]{64}$/);
  assert.notEqual(challenge.codeHash, f.deliveries[0].code);
});

test('wrong codes exhaust five attempts, including a later correct submission', async () => {
  const f = fixture(); const delivery = await f.request();
  const wrongCode = f.deliveries[0].code === '123456' ? '654321' : '123456';
  for (let i = 0; i < 5; i++) await assert.rejects(f.confirm(delivery, 'verify', { code: wrongCode }), /incorrect/);
  await assert.rejects(f.confirm(delivery), /limit/);
  assert.equal(f.users.get('runner-1').emailVerified, false);
});

test('codes expire after ten minutes', async () => {
  const f = fixture(); const delivery = await f.request();
  f.advance(600000);
  await assert.rejects(f.confirm(delivery), /expired/);
});

test('resends enforce cooldown and invalidate the previous code', async () => {
  const f = fixture(); const first = await f.request(); const oldCode = f.deliveries[0].code;
  await assert.rejects(f.request(), (error) => error.status === 429 && error.retryAfter === 60);
  f.advance(60000); const second = await f.request();
  assert.notEqual(first.challengeId, second.challengeId);
  await assert.rejects(f.confirm(first, 'verify', { code: oldCode }), /incorrect/);
  assert.deepEqual(await f.confirm(second), { verified: true });
});

test('a maximum of five codes can be sent per address per hour', async () => {
  const f = fixture();
  for (let i = 0; i < 5; i++) { await f.request(); f.advance(60000); }
  await assert.rejects(f.request(), (error) => error.status === 429);
  f.advance(3600000);
  await f.request();
});

test('reset requests conceal whether an account exists', async () => {
  const real = fixture(); const unknown = fixture();
  const first = await real.request('reset');
  const second = await unknown.request('reset', { email: 'unknown@example.com' });
  assert.deepEqual(Object.keys(first), Object.keys(second));
  assert.equal(first.expiresIn, second.expiresIn);
  assert.equal(unknown.deliveries.length, 0);
  await assert.rejects(unknown.confirm(second, 'reset', { email: 'unknown@example.com', code: '123456' }));
});

test('reset grants are single-use and revoke existing sessions', async () => {
  const f = fixture(); const delivery = await f.request('reset');
  const result = await f.confirm(delivery, 'reset');
  assert.match(result.resetToken, /^[a-f0-9]{64}$/);
  assert.equal(f.users.get('runner-1').password, undefined);
  await f.service.resetPassword({ resetToken: result.resetToken, password: 'a-new-password', ip: 'test-ip' });
  assert.equal(f.users.get('runner-1').password, 'a-new-password');
  assert.deepEqual(f.revoked, ['runner-1']);
  await assert.rejects(f.service.resetPassword({ resetToken: result.resetToken, password: 'another-password', ip: 'test-ip' }), /expired/);
});

test('reset grants expire and weak passwords do not consume valid grants', async () => {
  const f = fixture(); const delivery = await f.request('reset'); const { resetToken } = await f.confirm(delivery, 'reset');
  await assert.rejects(f.service.resetPassword({ resetToken, password: '1234567', ip: 'test-ip' }), /8 and 128/);
  f.advance(600000);
  await assert.rejects(f.service.resetPassword({ resetToken, password: 'long-enough', ip: 'test-ip' }), /expired/);
});

test('a code cannot be exchanged for another purpose', async () => {
  const f = fixture(); const delivery = await f.request('verify');
  await assert.rejects(f.confirm(delivery, 'reset'));
});

test('concurrent code confirmations issue only one reset grant', async () => {
  const f = fixture(); const delivery = await f.request('reset');
  const results = await Promise.allSettled([f.confirm(delivery, 'reset'), f.confirm(delivery, 'reset')]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal([...f.documents.keys()].filter((key) => key.startsWith('accountResetGrants/')).length, 1);
});

test('disabled or changed accounts cannot use a reset grant', async () => {
  for (const changes of [{ disabled: true }, { email: 'changed@example.com' }]) {
    const f = fixture(); const delivery = await f.request('reset'); const { resetToken } = await f.confirm(delivery, 'reset');
    f.users.set('runner-1', { ...f.users.get('runner-1'), ...changes });
    await assert.rejects(f.service.resetPassword({ resetToken, password: 'new-password', ip: 'test-ip' }), /no longer available/);
    assert.equal(f.users.get('runner-1').password, undefined);
  }
});

test('SMTP failures expose a safe error and invalidate the undelivered code', async () => {
  const f = fixture(); f.failMail();
  await assert.rejects(f.request(), (error) => error.status === 503 && !error.message.includes('diagnostics'));
  const challenge = [...f.documents.entries()].find(([key]) => key.startsWith('accountChallenges/'))[1];
  assert.equal(challenge.used, true);
});

test('IP rate limiting also covers malformed confirmation requests', async () => {
  const f = fixture();
  for (let i = 0; i < 60; i++) await assert.rejects(f.confirm({ challengeId: '' }, 'reset', { code: '' }), (error) => error.status === 400);
  await assert.rejects(f.confirm({ challengeId: '' }, 'reset', { code: '' }), (error) => error.status === 429);
});

test('both email templates include brand, personalized greeting, big code and safe escaping', () => {
  const signup = accountEmail({ purpose: 'verify', name: 'Juan Dela Cruz', code: '123456' });
  assert.match(signup.text, /Welcome to Race Pulse, Juan!/);
  assert.match(signup.text, /Happy running ka Racepulse!/);
  assert.match(signup.html, /font-size:40px/);
  assert.ok(signup.html.includes(LOGO_URL));
  assert.match(signup.html, /width="64" height="64"/);
  assert.match(signup.html, /RacePulse<span[^>]*>PH<\/span>/);
  assert.match(signup.html, /123456/);
  const reset = accountEmail({ purpose: 'reset', name: '<script>alert(1)</script>', code: '654321' });
  assert.match(reset.text, /reset your RacePulse password/);
  assert.ok(!reset.html.includes('<script>'));
});

test('transactional messages align sender, envelope and reply address without CID attachments', () => {
  const message = accountMessage({ email: 'runner@example.com', purpose: 'verify', name: 'Juan', code: '123456' });
  assert.equal(message.from.address, 'events@racepulseph.com');
  assert.equal(message.envelope.from, message.from.address);
  assert.equal(message.replyTo.address, message.from.address);
  assert.equal(message.headers['Auto-Submitted'], 'auto-generated');
  assert.equal(message.attachments, undefined);
  assert.ok(!message.html.includes('cid:'));
  assert.equal(message.disableFileAccess, true);
});


test('GET /unsubscribe returns 405 without mutating state, while POST /unsubscribe updates preferences', async () => {
  const { createAccountApp, createUnsubscribeToken } = require('../functions/auth-api');
  const docs = new Map([
    ['users/u1', { uid: 'u1', email: 'runner@example.com', marketingOptIn: true }],
  ]);
  const makeSnap = (key) => ({
    exists: docs.has(key),
    id: key.split('/').pop(),
    ref: { path: key },
    data: () => (docs.has(key) ? structuredClone(docs.get(key)) : undefined),
  });
  const db = {
    doc: (key) => ({
      path: key,
      get: async () => makeSnap(key),
      set: async (data, opts) => docs.set(key, opts?.merge && docs.has(key) ? { ...docs.get(key), ...structuredClone(data) } : structuredClone(data)),
    }),
    collection: (name) => ({
      where: (field, op, val) => ({
        limit: () => ({
          get: async () => {
            const matched = [...docs.entries()]
              .filter(([k, v]) => k.startsWith(`${name}/`) && op === '==' && v[field] === val)
              .map(([k]) => makeSnap(k));
            return { empty: matched.length === 0, forEach: (fn) => matched.forEach(fn), docs: matched };
          },
        }),
      }),
    }),
    batch: () => {
      const ops = [];
      return {
        update: (ref, patch) => ops.push(() => docs.set(ref.path, { ...docs.get(ref.path), ...structuredClone(patch) })),
        commit: async () => ops.forEach((o) => o()),
      };
    },
    runTransaction: async (cb) => {
      const ops = [];
      const res = await cb({
        get: async (ref) => makeSnap(ref.path),
        set: (ref, data) => ops.push(() => docs.set(ref.path, structuredClone(data))),
      });
      ops.forEach((o) => o());
      return res;
    },
  };
  const secret = 'test-only-secret-that-is-not-a-production-credential';
  const app = createAccountApp({
    admin: { auth: () => ({}) },
    db,
    getCodeSecret: () => secret,
    getSmtpPassword: () => 'unused',
    appCheckMode: 'off',
    turnstileMode: 'off',
  });

  const makeRes = () => {
    const headers = {};
    let statusCode = 200;
    let body;
    return {
      headers,
      get statusCode() { return statusCode; },
      get body() { return body; },
      set(k, v) { headers[k.toLowerCase()] = v; },
      status(c) { statusCode = c; return this; },
      json(v) { body = v; return this; },
      send(v) { body = v; return this; },
    };
  };

  const token = createUnsubscribeToken(secret, 'runner@example.com');
  const getRes = makeRes();
  await app({
    method: 'GET',
    path: '/unsubscribe',
    query: { token },
    ip: '203.0.113.9',
    get: () => undefined,
    is: () => false,
  }, getRes);
  assert.equal(getRes.statusCode, 405);
  assert.equal(getRes.headers.allow, 'POST');
  assert.equal(docs.get('users/u1').marketingOptIn, true);

  const postRes = makeRes();
  const bodyObj = { token, marketingOptIn: false };
  await app({
    method: 'POST',
    path: '/unsubscribe',
    body: bodyObj,
    rawBody: Buffer.from(JSON.stringify(bodyObj), 'utf8'),
    ip: '203.0.113.9',
    get: (h) => (h.toLowerCase() === 'content-type' ? 'application/json' : undefined),
    is: (t) => t === 'application/json',
  }, postRes);
  assert.equal(postRes.statusCode, 200);
  assert.equal(docs.get('users/u1').marketingOptIn, false);
});

test('POST /auth/resolve-username resolves email cleanly and rejects malformed handles', async () => {
  const { createAccountApp } = require('../functions/auth-api');
  const docs = new Map([
    ['usernameIndex/juan.run', { username: 'juan.run', uid: 'u1', email: 'juan@example.com' }],
  ]);
  const makeSnap = (key) => ({
    exists: docs.has(key),
    data: () => (docs.has(key) ? structuredClone(docs.get(key)) : undefined),
  });
  const db = {
    doc: (key) => ({ path: key, get: async () => makeSnap(key) }),
    runTransaction: async (cb) => {
      const ops = [];
      const res = await cb({
        get: async (ref) => makeSnap(ref.path),
        set: (ref, data) => ops.push(() => docs.set(ref.path, structuredClone(data))),
      });
      ops.forEach((o) => o());
      return res;
    },
  };
  const app = createAccountApp({
    admin: { auth: () => ({}) },
    db,
    getCodeSecret: () => 'test-only-secret-that-is-not-a-production-credential',
    getSmtpPassword: () => 'unused',
    appCheckMode: 'off',
    turnstileMode: 'off',
  });
  const makeRes = () => {
    const headers = {};
    let statusCode = 200;
    let body;
    return {
      headers,
      get statusCode() { return statusCode; },
      get body() { return body; },
      set(k, v) { headers[k.toLowerCase()] = v; },
      status(c) { statusCode = c; return this; },
      json(v) { body = v; return this; },
    };
  };

  const okRes = makeRes();
  const okBody = { username: 'Juan.Run' };
  await app({
    method: 'POST',
    path: '/auth/resolve-username',
    body: okBody,
    rawBody: Buffer.from(JSON.stringify(okBody), 'utf8'),
    ip: '203.0.113.10',
    get: (h) => (h.toLowerCase() === 'content-type' ? 'application/json' : undefined),
    is: (t) => t === 'application/json',
  }, okRes);
  assert.equal(okRes.statusCode, 200);
  assert.equal(okRes.body.email, 'juan@example.com');

  const badRes = makeRes();
  const badBody = { username: 'x' };
  await app({
    method: 'POST',
    path: '/auth/resolve-username',
    body: badBody,
    rawBody: Buffer.from(JSON.stringify(badBody), 'utf8'),
    ip: '203.0.113.10',
    get: (h) => (h.toLowerCase() === 'content-type' ? 'application/json' : undefined),
    is: (t) => t === 'application/json',
  }, badRes);
  assert.equal(badRes.statusCode, 400);
});

test('purgeAndAnonymizeUserAccount deletes usernameIndex, friendDirectory, and bibClaimLocks by uid even if users doc is already gone', async () => {
  const { purgeAndAnonymizeUserAccount } = require('../functions/auth-api');
  const docs = new Map([
    ['usernameIndex/orphan.user', { uid: 'u-orphan', username: 'orphan.user', email: 'orphan@example.com' }],
    ['friendDirectory/orphan.user', { uid: 'u-orphan', username: 'orphan.user', displayName: 'Orphan' }],
    ['bibClaimLocks/race1_5-001', { uid: 'u-orphan', raceId: 'race1', bibNumber: '5-001' }],
  ]);
  const makeSnap = (key) => ({
    exists: docs.has(key),
    id: key.split('/').pop(),
    ref: { path: key },
    data: () => (docs.has(key) ? structuredClone(docs.get(key)) : undefined),
  });
  const db = {
    doc: (key) => ({ path: key, get: async () => makeSnap(key) }),
    collection: (name) => ({
      where: (field, op, val) => ({
        get: async () => {
          const matched = [...docs.entries()]
            .filter(([k, v]) => {
              if (!k.startsWith(`${name}/`)) return false;
              if (op === '==') return v[field] === val;
              if (op === 'array-contains') return Array.isArray(v[field]) && v[field].includes(val);
              return false;
            })
            .map(([k]) => makeSnap(k));
          return { docs: matched, empty: matched.length === 0, forEach: (fn) => matched.forEach(fn) };
        },
      }),
    }),
    batch: () => {
      const ops = [];
      return {
        delete: (ref) => ops.push(() => docs.delete(ref.path)),
        update: (ref, patch) => ops.push(() => docs.set(ref.path, { ...docs.get(ref.path), ...structuredClone(patch) })),
        commit: async () => ops.forEach((o) => o()),
      };
    },
  };
  let deletedAuthUid = null;
  const auth = {
    deleteUser: async (uid) => { deletedAuthUid = uid; },
  };
  await purgeAndAnonymizeUserAccount({ db, auth, uid: 'u-orphan' });
  assert.equal(docs.has('usernameIndex/orphan.user'), false);
  assert.equal(docs.has('friendDirectory/orphan.user'), false);
  assert.equal(docs.has('bibClaimLocks/race1_5-001'), false);
  assert.equal(deletedAuthUid, 'u-orphan');
});

test('purgeAndAnonymizeUserAccount deletes recordedRuns and triggers run-tracks storage prefix cleanup', async () => {
  const { purgeAndAnonymizeUserAccount } = require('../functions/auth-api');
  const docs = new Map([
    ['users/u-runs', { uid: 'u-runs', username: 'runner_runs', role: 'runner' }],
    ['recordedRuns/run_1', { runId: 'run_1', uid: 'u-runs', title: 'Run 1' }],
    ['recordedRuns/run_2', { runId: 'run_2', uid: 'u-runs', title: 'Run 2' }],
    ['recordedRuns/run_other', { runId: 'run_other', uid: 'u-someone-else', title: 'Other Run' }],
  ]);
  const makeSnap = (key) => ({
    exists: docs.has(key),
    id: key.split('/').pop(),
    ref: { path: key },
    data: () => (docs.has(key) ? structuredClone(docs.get(key)) : undefined),
  });
  const db = {
    doc: (key) => ({ path: key, get: async () => makeSnap(key) }),
    collection: (name) => ({
      where: (field, op, val) => ({
        get: async () => {
          const matched = [...docs.entries()]
            .filter(([k, v]) => k.startsWith(`${name}/`) && op === '==' && v[field] === val)
            .map(([k]) => makeSnap(k));
          return { docs: matched, empty: matched.length === 0, forEach: (fn) => matched.forEach(fn) };
        },
      }),
    }),
    batch: () => {
      const ops = [];
      return {
        delete: (ref) => ops.push(() => docs.delete(ref.path)),
        update: (ref, patch) => ops.push(() => docs.set(ref.path, { ...docs.get(ref.path), ...structuredClone(patch) })),
        commit: async () => ops.forEach((o) => o()),
      };
    },
  };
  const deletedPrefixes = [];
  const storage = {
    bucket: () => ({
      deleteFiles: async ({ prefix }) => {
        deletedPrefixes.push(prefix);
      },
    }),
  };
  const auth = {
    deleteUser: async () => {},
  };
  await purgeAndAnonymizeUserAccount({ db, auth, storage, uid: 'u-runs' });
  assert.equal(docs.has('recordedRuns/run_1'), false);
  assert.equal(docs.has('recordedRuns/run_2'), false);
  assert.equal(docs.has('recordedRuns/run_other'), true);
  assert.ok(deletedPrefixes.includes('run-tracks/u-runs/'));
});

test('purgeAndAnonymizeUserAccount deletes userBadges, xpEvents, and athleteProgression for target uid only', async () => {
  const { purgeAndAnonymizeUserAccount } = require('../functions/auth-api');
  const docs = new Map([
    ['users/u-badges', { uid: 'u-badges', username: 'runner_badges', role: 'runner' }],
    ['userBadges/u-badges_welcome_ka_racepulse', { id: 'u-badges_welcome_ka_racepulse', uid: 'u-badges', badgeId: 'welcome_ka_racepulse' }],
    ['userBadges/u-other_welcome_ka_racepulse', { id: 'u-other_welcome_ka_racepulse', uid: 'u-other', badgeId: 'welcome_ka_racepulse' }],
    ['xpEvents/run_u-badges_run_1', { id: 'run_u-badges_run_1', uid: 'u-badges', xp: 50 }],
    ['xpEvents/badge_u-badges_welcome_ka_racepulse', { id: 'badge_u-badges_welcome_ka_racepulse', uid: 'u-badges', xp: 50 }],
    ['xpEvents/run_u-other_run_2', { id: 'run_u-other_run_2', uid: 'u-other', xp: 75 }],
    ['athleteProgression/u-badges', { uid: 'u-badges', totalXp: 100, level: 2 }],
    ['athleteProgression/u-other', { uid: 'u-other', totalXp: 75, level: 1 }],
  ]);
  const makeSnap = (key) => ({
    exists: docs.has(key),
    id: key.split('/').pop(),
    ref: { path: key },
    data: () => (docs.has(key) ? structuredClone(docs.get(key)) : undefined),
  });
  const db = {
    doc: (key) => ({ path: key, get: async () => makeSnap(key) }),
    collection: (name) => ({
      where: (field, op, val) => ({
        get: async () => {
          const matched = [...docs.entries()]
            .filter(([k, v]) => k.startsWith(`${name}/`) && op === '==' && v[field] === val)
            .map(([k]) => makeSnap(k));
          return { docs: matched, empty: matched.length === 0, forEach: (fn) => matched.forEach(fn) };
        },
      }),
    }),
    batch: () => {
      const ops = [];
      return {
        delete: (ref) => ops.push(() => docs.delete(ref.path)),
        update: (ref, patch) => ops.push(() => docs.set(ref.path, { ...docs.get(ref.path), ...structuredClone(patch) })),
        commit: async () => ops.forEach((o) => o()),
      };
    },
  };
  const auth = {
    deleteUser: async () => {},
  };
  await purgeAndAnonymizeUserAccount({ db, auth, uid: 'u-badges' });
  assert.equal(docs.has('userBadges/u-badges_welcome_ka_racepulse'), false);
  assert.equal(docs.has('xpEvents/run_u-badges_run_1'), false);
  assert.equal(docs.has('xpEvents/badge_u-badges_welcome_ka_racepulse'), false);
  assert.equal(docs.has('athleteProgression/u-badges'), false);
  assert.equal(docs.has('userBadges/u-other_welcome_ka_racepulse'), true);
  assert.equal(docs.has('xpEvents/run_u-other_run_2'), true);
  assert.equal(docs.has('athleteProgression/u-other'), true);
});

test('purgeAndAnonymizeUserAccount deletes M4 clubs/social/inbox docs and triggers social-media and chat-media cleanup', async () => {
  const { purgeAndAnonymizeUserAccount } = require('../functions/auth-api');
  const docs = new Map([
    ['users/u-m4', { uid: 'u-m4', username: 'runner_m4', role: 'runner' }],
    ['publicProfiles/u-m4', { uid: 'u-m4', displayName: 'M4 Runner' }],
    ['leaderboardProfiles/u-m4', { uid: 'u-m4', displayName: 'M4 Runner', level: 2 }],
    ['publicProfiles/u-other', { uid: 'u-other', displayName: 'Other Runner' }],
    ['clubMembers/manila_u-m4', { id: 'manila_u-m4', clubId: 'manila', uid: 'u-m4', status: 'active' }],
    ['clubMembers/manila_u-other', { id: 'manila_u-other', clubId: 'manila', uid: 'u-other', status: 'active' }],
    ['clubRequests/cr_1', { requestId: 'cr_1', requesterUid: 'u-m4', status: 'pending' }],
    ['socialPosts/post_1', { postId: 'post_1', uid: 'u-m4', text: 'hi' }],
    ['socialPosts/post_other', { postId: 'post_other', uid: 'u-other', text: 'keep' }],
    ['socialComments/cmt_1', { commentId: 'cmt_1', postId: 'post_other', uid: 'u-m4', text: 'yo' }],
    ['socialKudos/post_other_u-m4', { id: 'post_other_u-m4', postId: 'post_other', uid: 'u-m4', recipientUid: 'u-other' }],
    ['routeSnaps/post_1', { snapId: 'post_1', postId: 'post_1', uid: 'u-m4' }],
    ['closeFriendEdges/u-m4_u-other', { id: 'u-m4_u-other', ownerUid: 'u-m4', targetUid: 'u-other' }],
    ['closeFriendEdges/u-other_u-m4', { id: 'u-other_u-m4', ownerUid: 'u-other', targetUid: 'u-m4' }],
    ['userBlocks/u-m4_u-third', { id: 'u-m4_u-third', blockerUid: 'u-m4', blockedUid: 'u-third' }],
    ['userBlocks/u-third_u-m4', { id: 'u-third_u-m4', blockerUid: 'u-third', blockedUid: 'u-m4' }],
    ['contentReports/rep_1', { reportId: 'rep_1', reporterUid: 'u-m4', status: 'open' }],
    ['friendStreaks/dm_u-m4_u-other', { id: 'dm_u-m4_u-other', members: ['u-m4', 'u-other'], streakDays: 5 }],
    ['activityNotifications/noti_1', { id: 'noti_1', uid: 'u-m4', kind: 'kudos', read: false }],
    ['userPushTokens/u-m4_tok1', { id: 'u-m4_tok1', uid: 'u-m4', platform: 'android' }],
    ['conversations/dm_u-m4_u-other', { conversationId: 'dm_u-m4_u-other', type: 'dm', members: ['u-m4', 'u-other'], status: 'active' }],
  ]);
  const makeSnap = (key) => ({
    exists: docs.has(key),
    id: key.split('/').pop(),
    ref: { path: key },
    data: () => (docs.has(key) ? structuredClone(docs.get(key)) : undefined),
  });
  const db = {
    doc: (key) => ({ path: key, get: async () => makeSnap(key) }),
    collection: (name) => ({
      where: (field, op, val) => ({
        get: async () => {
          const matched = [...docs.entries()]
            .filter(([k, v]) => {
              if (!k.startsWith(`${name}/`)) return false;
              if (op === '==') return v[field] === val;
              if (op === 'array-contains') return Array.isArray(v[field]) && v[field].includes(val);
              return false;
            })
            .map(([k]) => makeSnap(k));
          return { docs: matched, empty: matched.length === 0, forEach: (fn) => matched.forEach(fn) };
        },
      }),
    }),
    batch: () => {
      const ops = [];
      return {
        delete: (ref) => ops.push(() => docs.delete(ref.path)),
        update: (ref, patch) => ops.push(() => docs.set(ref.path, { ...docs.get(ref.path), ...structuredClone(patch) })),
        commit: async () => ops.forEach((o) => o()),
      };
    },
  };
  const deletedPrefixes = [];
  const storage = {
    bucket: () => ({
      deleteFiles: async ({ prefix }) => {
        deletedPrefixes.push(prefix);
      },
    }),
  };
  const auth = { deleteUser: async () => {} };
  await purgeAndAnonymizeUserAccount({ db, auth, storage, uid: 'u-m4' });
  for (const gone of [
    'publicProfiles/u-m4',
    'leaderboardProfiles/u-m4',
    'clubMembers/manila_u-m4',
    'clubRequests/cr_1',
    'socialPosts/post_1',
    'socialComments/cmt_1',
    'socialKudos/post_other_u-m4',
    'routeSnaps/post_1',
    'closeFriendEdges/u-m4_u-other',
    'closeFriendEdges/u-other_u-m4',
    'userBlocks/u-m4_u-third',
    'userBlocks/u-third_u-m4',
    'contentReports/rep_1',
    'friendStreaks/dm_u-m4_u-other',
    'activityNotifications/noti_1',
    'userPushTokens/u-m4_tok1',
  ]) {
    assert.equal(docs.has(gone), false, `${gone} should be deleted`);
  }
  assert.equal(docs.has('publicProfiles/u-other'), true);
  assert.equal(docs.has('clubMembers/manila_u-other'), true);
  assert.equal(docs.has('socialPosts/post_other'), true);
  assert.equal(docs.has('conversations/dm_u-m4_u-other'), true);
  assert.ok(deletedPrefixes.includes('social-media/u-m4/'));
  assert.ok(deletedPrefixes.includes('chat-media/dm_u-m4_u-other/u-m4/'));
});

test('POST /account/delete requires recent auth_time and rejects disallowed CORS origins with 403', async () => {
  const { createAccountApp } = require('../functions/auth-api');
  const nowSec = Math.floor(Date.now() / 1000);
  const docs = new Map([
    ['users/u-del', { uid: 'u-del', username: 'runner_del', role: 'runner' }],
  ]);
  const makeSnap = (key) => ({
    exists: docs.has(key),
    id: key.split('/').pop(),
    ref: { path: key },
    data: () => (docs.has(key) ? structuredClone(docs.get(key)) : undefined),
  });
  const db = {
    doc: (key) => ({ path: key, get: async () => makeSnap(key) }),
    collection: (name) => ({
      where: (field, op, val) => ({
        get: async () => {
          const matched = [...docs.entries()]
            .filter(([k, v]) => k.startsWith(`${name}/`) && op === '==' && v[field] === val)
            .map(([k]) => makeSnap(k));
          return { docs: matched, empty: matched.length === 0, forEach: (fn) => matched.forEach(fn) };
        },
      }),
    }),
    batch: () => {
      const ops = [];
      return {
        delete: (ref) => ops.push(() => docs.delete(ref.path)),
        update: (ref, patch) => ops.push(() => docs.set(ref.path, { ...docs.get(ref.path), ...structuredClone(patch) })),
        commit: async () => ops.forEach((o) => o()),
      };
    },
    runTransaction: async (cb) => {
      const ops = [];
      const res = await cb({
        get: async (ref) => makeSnap(ref.path),
        set: (ref, data) => ops.push(() => docs.set(ref.path, structuredClone(data))),
      });
      ops.forEach((o) => o());
      return res;
    },
  };
  let deletedUid = null;
  const auth = {
    verifyIdToken: async (token, checkRevoked) => {
      assert.equal(checkRevoked, true);
      if (token === 'stale-tok') return { uid: 'u-del', auth_time: nowSec - 1200 };
      if (token === 'fresh-tok') return { uid: 'u-del', auth_time: nowSec - 30 };
      throw new Error('bad');
    },
    deleteUser: async (uid) => { deletedUid = uid; },
  };
  const app = createAccountApp({
    admin: { auth: () => auth },
    db,
    auth,
    getCodeSecret: () => 'test-only-secret-that-is-not-a-production-credential',
    getSmtpPassword: () => 'unused',
    appCheckMode: 'off',
    turnstileMode: 'off',
  });
  const makeRes = () => {
    const headers = {};
    let statusCode = 200;
    let body;
    return {
      headers,
      get statusCode() { return statusCode; },
      get body() { return body; },
      set(k, v) { headers[k.toLowerCase()] = v; },
      status(c) { statusCode = c; return this; },
      json(v) { body = v; return this; },
      send(v) { body = v; return this; },
    };
  };

  // Disallowed origin on OPTIONS and POST returns 403.
  const evilOpt = makeRes();
  await app({
    method: 'OPTIONS',
    path: '/auth/resolve-username',
    ip: '203.0.113.11',
    get: (h) => (h.toLowerCase() === 'origin' ? 'https://evil.example' : undefined),
    is: () => false,
  }, evilOpt);
  assert.equal(evilOpt.statusCode, 403);

  const evilPost = makeRes();
  await app({
    method: 'POST',
    path: '/auth/resolve-username',
    body: { username: 'runner_del' },
    rawBody: Buffer.from('{"username":"runner_del"}', 'utf8'),
    ip: '203.0.113.11',
    get: (h) => (h.toLowerCase() === 'origin' ? 'https://evil.example' : h.toLowerCase() === 'content-type' ? 'application/json' : undefined),
    is: (t) => t === 'application/json',
  }, evilPost);
  assert.equal(evilPost.statusCode, 403);

  // Stale auth_time (>900s) rejected with 401.
  const staleRes = makeRes();
  await app({
    method: 'POST',
    path: '/account/delete',
    body: { confirmation: 'DELETE' },
    rawBody: Buffer.from('{"confirmation":"DELETE"}', 'utf8'),
    ip: '203.0.113.11',
    get: (h) => (h.toLowerCase() === 'authorization' ? 'Bearer stale-tok' : h.toLowerCase() === 'content-type' ? 'application/json' : undefined),
    is: (t) => t === 'application/json',
  }, staleRes);
  assert.equal(staleRes.statusCode, 401);
  assert.equal(deletedUid, null);

  // Fresh auth_time succeeds.
  const freshRes = makeRes();
  await app({
    method: 'POST',
    path: '/account/delete',
    body: { confirmation: 'DELETE' },
    rawBody: Buffer.from('{"confirmation":"DELETE"}', 'utf8'),
    ip: '203.0.113.11',
    get: (h) => (h.toLowerCase() === 'authorization' ? 'Bearer fresh-tok' : h.toLowerCase() === 'content-type' ? 'application/json' : undefined),
    is: (t) => t === 'application/json',
  }, freshRes);
  assert.equal(freshRes.statusCode, 200);
  assert.equal(deletedUid, 'u-del');
});
