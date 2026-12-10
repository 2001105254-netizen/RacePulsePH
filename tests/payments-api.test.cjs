'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { test } = require('node:test');

const { createPaymentsApp } = require('../functions/payments-service');

function createMockFirestore(initialDocs = {}) {
  const docs = new Map(
    Object.entries(initialDocs).map(([k, v]) => [k, structuredClone(v)]),
  );
  let txLock = Promise.resolve();
  let forceNextTxError = null;
  let forceNextGetError = null;

  const db = {
    doc(path) {
      return {
        path,
        async get() {
          if (forceNextGetError) {
            const err = forceNextGetError;
            forceNextGetError = null;
            throw err;
          }
          const exists = docs.has(path);
          return {
            exists,
            data: () => (exists ? structuredClone(docs.get(path)) : undefined),
          };
        },
        async update(patch) {
          const prev = docs.get(path) || {};
          docs.set(path, { ...prev, ...structuredClone(patch) });
        },
      };
    },
    runTransaction(fn) {
      const exec = async () => {
        if (forceNextTxError) {
          const err = forceNextTxError;
          forceNextTxError = null;
          throw err;
        }
        const staged = new Map();
        const tx = {
          async get(ref) {
            const exists = docs.has(ref.path);
            return {
              exists,
              data: () => (exists ? structuredClone(docs.get(ref.path)) : undefined),
            };
          },
          set(ref, data, opts) {
            if (opts && opts.merge && docs.has(ref.path)) {
              staged.set(ref.path, { ...docs.get(ref.path), ...structuredClone(data) });
            } else {
              staged.set(ref.path, structuredClone(data));
            }
          },
          update(ref, patch) {
            const base = staged.has(ref.path) ? staged.get(ref.path) : docs.get(ref.path) || {};
            staged.set(ref.path, { ...base, ...structuredClone(patch) });
          },
        };
        const result = await fn(tx);
        for (const [k, v] of staged.entries()) {
          docs.set(k, v);
        }
        return result;
      };
      const next = txLock.then(exec);
      txLock = next.catch(() => {});
      return next;
    },
  };

  return {
    db,
    docs,
    failNextTransaction(err) {
      forceNextTxError = err;
    },
    failNextGet(err) {
      forceNextGetError = err;
    },
  };
}

function createMockAdmin(usersByToken = {}) {
  return {
    auth: () => ({
      async verifyIdToken(token, checkRevoked) {
        assert.equal(checkRevoked, true);
        if (!usersByToken[token]) {
          throw new Error('Invalid token');
        }
        return usersByToken[token];
      },
    }),
  };
}

function makeReq({
  method = 'POST',
  path = '/checkout',
  headers = {},
  body = {},
  rawBody,
  ip = '203.0.113.42',
} = {}) {
  const lower = Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
  );
  const serialized = rawBody !== undefined ? rawBody : JSON.stringify(body);
  return {
    method,
    path,
    ip,
    body,
    rawBody: Buffer.from(serialized, 'utf8'),
    get(name) {
      return lower[String(name).toLowerCase()];
    },
    is(type) {
      const ct = lower['content-type'] || 'application/json';
      return ct.includes(type);
    },
  };
}

function makeRes() {
  const headers = {};
  let statusCode = 200;
  let jsonBody;
  let sentBody;
  const res = {
    headers,
    get statusCode() {
      return statusCode;
    },
    get body() {
      return jsonBody !== undefined ? jsonBody : sentBody;
    },
    set(key, val) {
      headers[String(key).toLowerCase()] = val;
    },
    status(code) {
      statusCode = code;
      return res;
    },
    json(payload) {
      jsonBody = payload;
      return res;
    },
    send(payload) {
      sentBody = payload;
      return res;
    },
  };
  return res;
}

function signWebhook({ secret, timestampSec, body, livemode = true }) {
  const rawBody = JSON.stringify(body);
  const digest = crypto.createHmac('sha256', secret).update(`${timestampSec}.${rawBody}`).digest('hex');
  return {
    rawBody,
    signature: livemode ? `t=${timestampSec},te=,li=${digest}` : `t=${timestampSec},te=${digest},li=`,
  };
}

function baseDocs() {
  return {
    'users/runner-1': { uid: 'runner-1', role: 'runner', approved: true, email: 'runner@example.com' },
    'races/race_1': {
      id: 'race_1',
      name: 'Manila Half 2026',
      registrationOpen: true,
      onlinePaymentEnabled: true,
      entryCategories: ['solo'],
      distances: [{ label: '21K', km: 21, price: 1500 }],
    },
  };
}

function validRegistration() {
  return {
    raceId: 'race_1',
    distance: '21K',
    entryCategory: 'solo',
    fullName: 'Juan Dela Cruz',
    gender: 'male',
    age: 11,
    emergencyContactName: 'Maria Dela Cruz',
    emergencyContactPhone: '09171234567',
    parentalConsentConfirmed: true,
    parentalGuardianName: 'Maria Dela Cruz',
    parentalGuardianRelationship: 'Mother',
    termsAcceptedAt: '2026-11-20T01:00:00Z',
    marketingOptIn: true,
  };
}

test('concurrent createCheckout calls while status is creating block second session with 409 + Retry-After', async () => {
  const store = createMockFirestore(baseDocs());
  const admin = createMockAdmin({ 'tok-1': { uid: 'runner-1', email: 'runner@example.com' } });
  let clock = 1_795_000_000_000;
  let paymongoCalls = 0;
  let releasePaymongo;
  const paymongoStarted = new Promise((resolve) => {
    // resolved when fetchImpl runs
    releasePaymongo = resolve;
  });
  let finishPaymongo;

  const handler = createPaymentsApp({
    admin,
    db: store.db,
    getPaymongoSecretKey: () => ['sk', 'test', 'unit000000000000'].join('_'),
    getPaymongoWebhookSecret: () => ['whsec', 'unit000000000000'].join('_'),
    getAppUrl: () => 'https://racepulseph.web.app',
    appCheckMode: 'off',
    turnstileMode: 'off',
    now: () => clock,
    fetchImpl: async () => {
      paymongoCalls += 1;
      releasePaymongo();
      await new Promise((resolve) => {
        finishPaymongo = resolve;
      });
      return {
        ok: true,
        async json() {
          return { data: { id: 'cs_123', attributes: { checkout_url: 'https://checkout.paymongo.com/cs_123' } } };
        },
      };
    },
  });

  const reqA = makeReq({ headers: { authorization: 'Bearer tok-1' }, body: { registration: validRegistration() } });
  const resA = makeRes();
  const reqB = makeReq({ headers: { authorization: 'Bearer tok-1' }, body: { registration: validRegistration() } });
  const resB = makeRes();

  const callA = handler(reqA, resA);
  await paymongoStarted;
  await handler(reqB, resB);

  assert.equal(resB.statusCode, 409);
  assert.ok(Number(resB.headers['retry-after']) >= 1);
  assert.equal(paymongoCalls, 1);

  finishPaymongo();
  await callA;
  assert.equal(resA.statusCode, 200);
  assert.equal(resA.body.checkoutUrl, 'https://checkout.paymongo.com/cs_123');
});

test('createCheckout recovers stale creating record (>60s) and reuses fresh pending checkoutUrl', async () => {
  let clock = 1_795_000_000_000;
  const store = createMockFirestore({
    ...baseDocs(),
    'pendingRegistrations/runner-1_race_1': {
      paymentId: 'pay_stale',
      status: 'creating',
      createdAt: new Date(clock - 65_000).toISOString(),
    },
  });
  const admin = createMockAdmin({ 'tok-1': { uid: 'runner-1', email: 'runner@example.com' } });
  let paymongoCalls = 0;

  const handler = createPaymentsApp({
    admin,
    db: store.db,
    getPaymongoSecretKey: () => ['sk', 'test', 'unit000000000000'].join('_'),
    getPaymongoWebhookSecret: () => ['whsec', 'unit000000000000'].join('_'),
    getAppUrl: () => 'https://racepulseph.web.app',
    appCheckMode: 'off',
    turnstileMode: 'off',
    now: () => clock,
    fetchImpl: async () => {
      paymongoCalls += 1;
      return {
        ok: true,
        async json() {
          return { data: { id: 'cs_fresh', attributes: { checkout_url: 'https://checkout.paymongo.com/cs_fresh' } } };
        },
      };
    },
  });

  const res1 = makeRes();
  await handler(makeReq({ headers: { authorization: 'Bearer tok-1' }, body: { registration: validRegistration() } }), res1);
  assert.equal(res1.statusCode, 200);
  assert.equal(paymongoCalls, 1);
  assert.equal(res1.body.checkoutUrl, 'https://checkout.paymongo.com/cs_fresh');

  // Second call while pending should reuse existing checkoutUrl without calling PayMongo.
  const res2 = makeRes();
  await handler(makeReq({ headers: { authorization: 'Bearer tok-1' }, body: { registration: validRegistration() } }), res2);
  assert.equal(res2.statusCode, 200);
  assert.equal(paymongoCalls, 1);
  assert.equal(res2.body.paymentId, res1.body.paymentId);
  assert.equal(res2.body.checkoutUrl, 'https://checkout.paymongo.com/cs_fresh');
});

test('verifyWebhookSignature enforces 300s timestamp window and rejects test events under live secret', async () => {
  const webhookSecret = ['whsec', 'unit000000000000'].join('_');
  const liveKey = ['sk', 'live', 'unit000000000000'].join('_');
  const store = createMockFirestore(baseDocs());
  const admin = createMockAdmin({});
  const clockMs = 1_795_000_000_000;
  const nowSec = Math.floor(clockMs / 1000);

  const handler = createPaymentsApp({
    admin,
    db: store.db,
    getPaymongoSecretKey: () => liveKey,
    getPaymongoWebhookSecret: () => webhookSecret,
    getAppUrl: () => 'https://racepulseph.web.app',
    appCheckMode: 'off',
    turnstileMode: 'off',
    now: () => clockMs,
  });

  const payload = (livemode) => ({
    data: {
      attributes: {
        livemode,
        type: 'checkout_session.payment.paid',
        data: { id: 'cs_1', attributes: { reference_number: 'pay_missing' } },
      },
    },
  });

  // 301 seconds stale must be rejected with 401.
  const stale = signWebhook({ secret: webhookSecret, timestampSec: nowSec - 301, body: payload(true), livemode: true });
  const resStale = makeRes();
  await handler(
    makeReq({
      path: '/webhooks/paymongo',
      headers: { 'paymongo-signature': stale.signature },
      body: payload(true),
      rawBody: stale.rawBody,
    }),
    resStale,
  );
  assert.equal(resStale.statusCode, 401);

  // Test-mode event under sk_live_ must be rejected with 401.
  const testMode = signWebhook({ secret: webhookSecret, timestampSec: nowSec, body: payload(false), livemode: false });
  const resTestMode = makeRes();
  await handler(
    makeReq({
      path: '/webhooks/paymongo',
      headers: { 'paymongo-signature': testMode.signature },
      body: payload(false),
      rawBody: testMode.rawBody,
    }),
    resTestMode,
  );
  assert.equal(resTestMode.statusCode, 401);

  // Invalid HMAC rejected with 401.
  const resBadSig = makeRes();
  await handler(
    makeReq({
      path: '/webhooks/paymongo',
      headers: { 'paymongo-signature': `t=${nowSec},te=,li=${'0'.repeat(64)}` },
      body: payload(true),
      rawBody: JSON.stringify(payload(true)),
    }),
    resBadSig,
  );
  assert.equal(resBadSig.statusCode, 401);
});

test('handleWebhook rejects amount/currency mismatch with 400, persists minor consent/centavos idempotently, and returns 500 on DB failures', async () => {
  const webhookSecret = ['whsec', 'unit000000000000'].join('_');
  const liveKey = ['sk', 'live', 'unit000000000000'].join('_');
  const clockMs = 1_795_000_000_000;
  const nowSec = Math.floor(clockMs / 1000);
  const reg = validRegistration();
  const store = createMockFirestore({
    ...baseDocs(),
    'payments/pay_ok': {
      paymentId: 'pay_ok',
      uid: 'runner-1',
      raceId: 'race_1',
      raceName: 'Manila Half 2026',
      km: 21,
      amount: 150_000,
      currency: 'PHP',
      passOnFees: false,
      status: 'pending',
      checkoutSessionId: 'cs_ok',
      registration: reg,
      createdAt: new Date(clockMs).toISOString(),
    },
  });

  const handler = createPaymentsApp({
    admin: createMockAdmin({}),
    db: store.db,
    getPaymongoSecretKey: () => liveKey,
    getPaymongoWebhookSecret: () => webhookSecret,
    getAppUrl: () => 'https://racepulseph.web.app',
    appCheckMode: 'off',
    turnstileMode: 'off',
    now: () => clockMs,
  });

  const makeWebhookBody = (amount, currency) => ({
    data: {
      attributes: {
        livemode: true,
        type: 'checkout_session.payment.paid',
        data: {
          id: 'cs_ok',
          attributes: {
            reference_number: 'pay_ok',
            payments: [{ attributes: { status: 'paid', amount, currency, source: { type: 'gcash' } } }],
          },
        },
      },
    },
  });

  // Underpaid / mismatched amount returns non-retryable 400.
  const badAmtBody = makeWebhookBody(100, 'PHP');
  const badAmtSig = signWebhook({ secret: webhookSecret, timestampSec: nowSec, body: badAmtBody, livemode: true });
  const resBadAmt = makeRes();
  await handler(
    makeReq({
      path: '/webhooks/paymongo',
      headers: { 'paymongo-signature': badAmtSig.signature },
      body: badAmtBody,
      rawBody: badAmtSig.rawBody,
    }),
    resBadAmt,
  );
  assert.equal(resBadAmt.statusCode, 400);
  assert.equal(store.docs.has('runners/runner-1_race_1'), false);

  // Valid paid webhook succeeds and writes runner + counter + consent metadata + amountCentavos.
  const goodBody = makeWebhookBody(150_000, 'PHP');
  const goodSig = signWebhook({ secret: webhookSecret, timestampSec: nowSec, body: goodBody, livemode: true });
  const resGood = makeRes();
  await handler(
    makeReq({
      path: '/webhooks/paymongo',
      headers: { 'paymongo-signature': goodSig.signature },
      body: goodBody,
      rawBody: goodSig.rawBody,
    }),
    resGood,
  );
  assert.equal(resGood.statusCode, 200);
  const runnerDoc = store.docs.get('runners/runner-1_race_1');
  assert.equal(runnerDoc.bibNumber, '21-001');
  assert.equal(runnerDoc.amountCentavos, 150_000);
  assert.equal(runnerDoc.paymentAmount, 1500);
  assert.equal(runnerDoc.parentalConsentConfirmed, true);
  assert.equal(runnerDoc.parentalGuardianName, 'MARIA DELA CRUZ');
  assert.equal(runnerDoc.parentalGuardianRelationship, 'MOTHER');
  assert.equal(runnerDoc.termsAcceptedAt, '2026-11-20T01:00:00Z');
  assert.equal(runnerDoc.marketingOptIn, true);

  // Duplicate paid webhook is idempotent and keeps counter at 1.
  const resDup = makeRes();
  await handler(
    makeReq({
      path: '/webhooks/paymongo',
      headers: { 'paymongo-signature': goodSig.signature },
      body: goodBody,
      rawBody: goodSig.rawBody,
    }),
    resDup,
  );
  assert.equal(resDup.statusCode, 200);
  assert.equal(store.docs.get('bibCounters/race_1_21K_solo').count, 1);

  // Transient DB failure on an unpaid payment returns retryable 500.
  store.docs.set('payments/pay_retry', {
    paymentId: 'pay_retry',
    uid: 'runner-1',
    raceId: 'race_1',
    km: 21,
    amount: 150_000,
    currency: 'PHP',
    status: 'pending',
    checkoutSessionId: 'cs_retry',
    registration: reg,
  });
  const retryBody = {
    data: {
      attributes: {
        livemode: true,
        type: 'checkout_session.payment.paid',
        data: {
          id: 'cs_retry',
          attributes: {
            reference_number: 'pay_retry',
            payments: [{ attributes: { status: 'paid', amount: 150_000, currency: 'PHP', source: { type: 'card' } } }],
          },
        },
      },
    },
  };
  const retrySig = signWebhook({ secret: webhookSecret, timestampSec: nowSec, body: retryBody, livemode: true });
  store.failNextTransaction(new Error('DEADLINE_EXCEEDED: Firestore transient error'));
  const res500 = makeRes();
  await handler(
    makeReq({
      path: '/webhooks/paymongo',
      headers: { 'paymongo-signature': retrySig.signature },
      body: retryBody,
      rawBody: retrySig.rawBody,
    }),
    res500,
  );
  assert.equal(res500.statusCode, 500);
});

test('requireUser returns 401/403 accurately and internal Firestore errors return 500 without leaking raw messages', async () => {
  const store = createMockFirestore({
    ...baseDocs(),
    'users/denied': { uid: 'denied', role: 'runner', approved: true },
    'userAccess/denied': { status: 'suspended', overrides: {} },
  });
  const admin = createMockAdmin({
    'tok-valid': { uid: 'runner-1', email: 'runner@example.com' },
    'tok-noprofile': { uid: 'ghost', email: 'ghost@example.com' },
    'tok-denied': { uid: 'denied', email: 'denied@example.com' },
  });

  const handler = createPaymentsApp({
    admin,
    db: store.db,
    getPaymongoSecretKey: () => ['sk', 'test', 'unit000000000000'].join('_'),
    getPaymongoWebhookSecret: () => ['whsec', 'unit000000000000'].join('_'),
    getAppUrl: () => 'https://racepulseph.web.app',
    appCheckMode: 'off',
    turnstileMode: 'off',
  });

  // Missing bearer -> 401
  const resNoAuth = makeRes();
  await handler(makeReq({ body: { registration: validRegistration() } }), resNoAuth);
  assert.equal(resNoAuth.statusCode, 401);

  // Missing profile -> 403
  const resNoProf = makeRes();
  await handler(makeReq({ headers: { authorization: 'Bearer tok-noprofile' }, body: { registration: validRegistration() } }), resNoProf);
  assert.equal(resNoProf.statusCode, 403);

  // Suspended user -> 403
  const resDenied = makeRes();
  await handler(makeReq({ headers: { authorization: 'Bearer tok-denied' }, body: { registration: validRegistration() } }), resDenied);
  assert.equal(resDenied.statusCode, 403);

  // Unexpected Firestore error on getStatus -> 500 with safe message
  store.failNextGet(new Error('INTERNAL_GRPC_SECRET_HOST: timeout'));
  const resGetErr = makeRes();
  await handler(makeReq({ method: 'GET', path: '/payments/pay_123', headers: { authorization: 'Bearer tok-valid' } }), resGetErr);
  assert.equal(resGetErr.statusCode, 500);
  assert.ok(!JSON.stringify(resGetErr.body).includes('INTERNAL_GRPC_SECRET_HOST'));

  // Unexpected Firestore transaction error on createCheckout -> 500 with safe message
  store.failNextTransaction(new Error('INTERNAL_TX_FAILURE'));
  const resTxErr = makeRes();
  await handler(makeReq({ headers: { authorization: 'Bearer tok-valid' }, body: { registration: validRegistration() } }), resTxErr);
  assert.equal(resTxErr.statusCode, 500);
  assert.ok(!JSON.stringify(resTxErr.body).includes('INTERNAL_TX_FAILURE'));
});

test('CORS gates localhost origins unless emulator or RACEPULSE_ALLOW_LOCALHOST_CORS is enabled', async () => {
  const prevEmul = process.env.FUNCTIONS_EMULATOR;
  const prevLocal = process.env.RACEPULSE_ALLOW_LOCALHOST_CORS;
  delete process.env.FUNCTIONS_EMULATOR;
  delete process.env.RACEPULSE_ALLOW_LOCALHOST_CORS;

  try {
    const store = createMockFirestore(baseDocs());
    const handler = createPaymentsApp({
      admin: createMockAdmin({}),
      db: store.db,
      getPaymongoSecretKey: () => ['sk', 'test', 'unit000000000000'].join('_'),
      getPaymongoWebhookSecret: () => ['whsec', 'unit000000000000'].join('_'),
      getAppUrl: () => 'https://racepulseph.web.app',
    });

    const prodLocalhostRes = makeRes();
    await handler(makeReq({ method: 'OPTIONS', headers: { origin: 'http://localhost:5173' } }), prodLocalhostRes);
    assert.equal(prodLocalhostRes.statusCode, 403);
    assert.equal(prodLocalhostRes.headers['access-control-allow-origin'], undefined);

    const prodOriginRes = makeRes();
    await handler(makeReq({ method: 'OPTIONS', headers: { origin: 'https://racepulseph.com' } }), prodOriginRes);
    assert.equal(prodOriginRes.statusCode, 204);
    assert.equal(prodOriginRes.headers['access-control-allow-origin'], 'https://racepulseph.com');
    assert.match(prodOriginRes.headers['strict-transport-security'] || '', /max-age=31536000/);
    assert.equal(prodOriginRes.headers['content-security-policy'], "default-src 'none'; frame-ancestors 'none'");

    process.env.RACEPULSE_ALLOW_LOCALHOST_CORS = 'true';
    const devLocalhostRes = makeRes();
    await handler(makeReq({ method: 'OPTIONS', headers: { origin: 'http://localhost:5173' } }), devLocalhostRes);
    assert.equal(devLocalhostRes.headers['access-control-allow-origin'], 'http://localhost:5173');
  } finally {
    if (prevEmul === undefined) delete process.env.FUNCTIONS_EMULATOR;
    else process.env.FUNCTIONS_EMULATOR = prevEmul;
    if (prevLocal === undefined) delete process.env.RACEPULSE_ALLOW_LOCALHOST_CORS;
    else process.env.RACEPULSE_ALLOW_LOCALHOST_CORS = prevLocal;
  }
});

test('createCheckout validates and persists split name fields while remaining backward-compatible with legacy fullName', async () => {
  const webhookSecret = ['whsec', 'unit000000000000'].join('_');
  const liveKey = ['sk', 'live', 'unit000000000000'].join('_');
  const clockMs = 1_795_000_000_000;
  const nowSec = Math.floor(clockMs / 1000);
  const store = createMockFirestore({
    ...baseDocs(),
    'users/runner-2': { uid: 'runner-2', role: 'runner', approved: true, email: 'runner2@example.com' },
  });
  const admin = createMockAdmin({
    'tok-1': { uid: 'runner-1', email: 'runner@example.com' },
    'tok-2': { uid: 'runner-2', email: 'runner2@example.com' },
  });

  const handler = createPaymentsApp({
    admin,
    db: store.db,
    getPaymongoSecretKey: () => liveKey,
    getPaymongoWebhookSecret: () => webhookSecret,
    getAppUrl: () => 'https://racepulseph.web.app',
    appCheckMode: 'off',
    turnstileMode: 'off',
    now: () => clockMs,
    fetchImpl: async () => ({
      ok: true,
      async json() {
        return { data: { id: 'cs_split', attributes: { checkout_url: 'https://checkout.paymongo.com/cs_split' } } };
      },
    }),
  });

  // Invalid middle initial (>2 letters or digits) -> 400
  const badMiddleRes = makeRes();
  await handler(
    makeReq({
      headers: { authorization: 'Bearer tok-1' },
      body: {
        registration: {
          ...validRegistration(),
          firstName: 'Juan',
          middleInitial: 'ABC',
          lastName: 'Dela Cruz',
        },
      },
    }),
    badMiddleRes,
  );
  assert.equal(badMiddleRes.statusCode, 400);

  const digitMiddleRes = makeRes();
  await handler(
    makeReq({
      headers: { authorization: 'Bearer tok-1' },
      body: {
        registration: {
          ...validRegistration(),
          firstName: 'Juan',
          middleInitial: '12',
          lastName: 'Dela Cruz',
        },
      },
    }),
    digitMiddleRes,
  );
  assert.equal(digitMiddleRes.statusCode, 400);

  // Structured split fields without fullName compose fullName and normalize middleInitial
  const splitRes = makeRes();
  await handler(
    makeReq({
      headers: { authorization: 'Bearer tok-1' },
      body: {
        registration: {
          ...validRegistration(),
          fullName: undefined,
          firstName: 'juan',
          middleInitial: 'a',
          lastName: 'dela cruz',
        },
      },
    }),
    splitRes,
  );
  assert.equal(splitRes.statusCode, 200);
  const pendingDoc = store.docs.get('pendingRegistrations/runner-1_race_1');
  assert.equal(pendingDoc.registration.fullName, 'JUAN A. DELA CRUZ');
  assert.equal(pendingDoc.registration.firstName, 'JUAN');
  assert.equal(pendingDoc.registration.middleInitial, 'A.');
  assert.equal(pendingDoc.registration.lastName, 'DELA CRUZ');

  // Webhook persists structured split fields onto runners/{uid}_{raceId}
  const webhookBody = {
    data: {
      attributes: {
        livemode: true,
        type: 'checkout_session.payment.paid',
        data: {
          id: 'cs_split',
          attributes: {
            reference_number: splitRes.body.paymentId,
            payments: [{ attributes: { status: 'paid', amount: 150_000, currency: 'PHP', source: { type: 'gcash' } } }],
          },
        },
      },
    },
  };
  const sig = signWebhook({ secret: webhookSecret, timestampSec: nowSec, body: webhookBody, livemode: true });
  const webhookRes = makeRes();
  await handler(
    makeReq({
      path: '/webhooks/paymongo',
      headers: { 'paymongo-signature': sig.signature },
      body: webhookBody,
      rawBody: sig.rawBody,
    }),
    webhookRes,
  );
  assert.equal(webhookRes.statusCode, 200);
  const runnerDoc = store.docs.get('runners/runner-1_race_1');
  assert.equal(runnerDoc.fullName, 'JUAN A. DELA CRUZ');
  assert.equal(runnerDoc.firstName, 'JUAN');
  assert.equal(runnerDoc.middleInitial, 'A.');
  assert.equal(runnerDoc.lastName, 'DELA CRUZ');

  // Legacy payload with only fullName continues to succeed
  const legacyRes = makeRes();
  await handler(
    makeReq({
      headers: { authorization: 'Bearer tok-2' },
      body: { registration: validRegistration() },
    }),
    legacyRes,
  );
  assert.equal(legacyRes.statusCode, 200);
  const legacyPending = store.docs.get('pendingRegistrations/runner-2_race_1');
  assert.equal(legacyPending.registration.fullName, 'JUAN DELA CRUZ');
  assert.equal(legacyPending.registration.firstName, undefined);
});

test('POST /coupons/preview validates fixed per-distance coupons, expiry, maxUses, and online minimum', async () => {
  const clockMs = Date.parse('2026-12-08T10:00:00.000Z');
  const store = createMockFirestore({
    ...baseDocs(),
    'races/race_1/coupons/21K__EARLY300': {
      id: '21K__EARLY300',
      raceId: 'race_1',
      distanceId: 'd21',
      distanceLabel: '21K',
      code: 'EARLY300',
      discountCentavos: 30_000,
      discountAmount: 300,
      active: true,
      maxUses: 10,
      usedCount: 2,
      expiresAt: '2026-12-31',
    },
    'races/race_1/coupons/21K__EXPIRED': {
      id: '21K__EXPIRED',
      raceId: 'race_1',
      distanceId: 'd21',
      distanceLabel: '21K',
      code: 'EXPIRED',
      discountCentavos: 20_000,
      discountAmount: 200,
      active: true,
      maxUses: null,
      usedCount: 0,
      expiresAt: '2026-12-01',
    },
    'races/race_1/coupons/21K__MAXED': {
      id: '21K__MAXED',
      raceId: 'race_1',
      distanceId: 'd21',
      distanceLabel: '21K',
      code: 'MAXED',
      discountCentavos: 20_000,
      discountAmount: 200,
      active: true,
      maxUses: 5,
      usedCount: 5,
      expiresAt: null,
    },
    'races/race_1/coupons/21K__COMP1500': {
      id: '21K__COMP1500',
      raceId: 'race_1',
      distanceId: 'd21',
      distanceLabel: '21K',
      code: 'COMP1500',
      discountCentavos: 150_000,
      discountAmount: 1500,
      active: true,
      maxUses: 2,
      usedCount: 0,
      expiresAt: null,
    },
    'races/race_1/coupons/21K__SUBPESO': {
      id: '21K__SUBPESO',
      raceId: 'race_1',
      distanceId: 'd21',
      distanceLabel: '21K',
      code: 'SUBPESO',
      discountCentavos: 149_950,
      discountAmount: 1499.5,
      active: true,
      maxUses: null,
      usedCount: 0,
      expiresAt: null,
    },
  });
  const admin = createMockAdmin({ 'tok-1': { uid: 'runner-1', email: 'runner@example.com' } });
  const handler = createPaymentsApp({
    admin,
    db: store.db,
    getPaymongoSecretKey: () => ['sk', 'test', 'unit000000000000'].join('_'),
    getPaymongoWebhookSecret: () => ['whsec', 'unit000000000000'].join('_'),
    getAppUrl: () => 'https://racepulseph.web.app',
    appCheckMode: 'off',
    turnstileMode: 'off',
    now: () => clockMs,
  });

  // Valid coupon preview
  const okRes = makeRes();
  await handler(
    makeReq({
      path: '/coupons/preview',
      headers: { authorization: 'Bearer tok-1' },
      body: { raceId: 'race_1', distance: '21K', couponCode: ' early300 ' },
    }),
    okRes,
  );
  assert.equal(okRes.statusCode, 200);
  assert.equal(okRes.body.valid, true);
  assert.equal(okRes.body.code, 'EARLY300');
  assert.equal(okRes.body.originalCentavos, 150_000);
  assert.equal(okRes.body.discountCentavos, 30_000);
  assert.equal(okRes.body.finalCentavos, 120_000);
  assert.equal(okRes.body.isFreeComp, false);

  // Full comp coupon preview
  const compRes = makeRes();
  await handler(
    makeReq({
      path: '/coupons/preview',
      headers: { authorization: 'Bearer tok-1' },
      body: { raceId: 'race_1', distance: '21K', couponCode: 'COMP1500' },
    }),
    compRes,
  );
  assert.equal(compRes.statusCode, 200);
  assert.equal(compRes.body.finalCentavos, 0);
  assert.equal(compRes.body.isFreeComp, true);

  // Expired -> 400
  const expRes = makeRes();
  await handler(
    makeReq({
      path: '/coupons/preview',
      headers: { authorization: 'Bearer tok-1' },
      body: { raceId: 'race_1', distance: '21K', couponCode: 'EXPIRED' },
    }),
    expRes,
  );
  assert.equal(expRes.statusCode, 400);

  // Maxed out -> 409
  const maxRes = makeRes();
  await handler(
    makeReq({
      path: '/coupons/preview',
      headers: { authorization: 'Bearer tok-1' },
      body: { raceId: 'race_1', distance: '21K', couponCode: 'MAXED' },
    }),
    maxRes,
  );
  assert.equal(maxRes.statusCode, 409);

  // Sub-1-peso online charge -> 400
  const subRes = makeRes();
  await handler(
    makeReq({
      path: '/coupons/preview',
      headers: { authorization: 'Bearer tok-1' },
      body: { raceId: 'race_1', distance: '21K', couponCode: 'SUBPESO' },
    }),
    subRes,
  );
  assert.equal(subRes.statusCode, 400);

  // Unknown code -> 404
  const missingRes = makeRes();
  await handler(
    makeReq({
      path: '/coupons/preview',
      headers: { authorization: 'Bearer tok-1' },
      body: { raceId: 'race_1', distance: '21K', couponCode: 'NOPE999' },
    }),
    missingRes,
  );
  assert.equal(missingRes.statusCode, 404);
});

test('POST /checkout applies fixed coupon, enforces maxUses under concurrency, compensates on PayMongo failure, and persists coupon audit fields via webhook', async () => {
  const webhookSecret = ['whsec', 'unit000000000000'].join('_');
  const liveKey = ['sk', 'live', 'unit000000000000'].join('_');
  const clockMs = Date.parse('2026-12-08T10:00:00.000Z');
  const nowSec = Math.floor(clockMs / 1000);
  const store = createMockFirestore({
    ...baseDocs(),
    'users/runner-2': { uid: 'runner-2', role: 'runner', approved: true, email: 'runner2@example.com' },
    'races/race_1/coupons/21K__ONELEFT': {
      id: '21K__ONELEFT',
      raceId: 'race_1',
      distanceId: 'd21',
      distanceLabel: '21K',
      code: 'ONELEFT',
      discountCentavos: 30_000,
      discountAmount: 300,
      active: true,
      maxUses: 1,
      usedCount: 0,
      expiresAt: null,
    },
  });
  const admin = createMockAdmin({
    'tok-1': { uid: 'runner-1', email: 'runner@example.com' },
    'tok-2': { uid: 'runner-2', email: 'runner2@example.com' },
  });

  let paymongoPayloads = [];
  let failNextPaymongo = false;
  const handler = createPaymentsApp({
    admin,
    db: store.db,
    getPaymongoSecretKey: () => liveKey,
    getPaymongoWebhookSecret: () => webhookSecret,
    getAppUrl: () => 'https://racepulseph.web.app',
    appCheckMode: 'off',
    turnstileMode: 'off',
    now: () => clockMs,
    fetchImpl: async (_url, init) => {
      paymongoPayloads.push(JSON.parse(init.body));
      if (failNextPaymongo) {
        failNextPaymongo = false;
        return {
          ok: false,
          async json() {
            return { errors: [{ detail: 'Gateway down' }] };
          },
        };
      }
      return {
        ok: true,
        async json() {
          return { data: { id: 'cs_coupon_1', attributes: { checkout_url: 'https://checkout.paymongo.com/cs_coupon_1' } } };
        },
      };
    },
  });

  // First attempt fails at PayMongo -> must release coupon quota back to 0!
  failNextPaymongo = true;
  const resFail = makeRes();
  await handler(
    makeReq({
      headers: { authorization: 'Bearer tok-1' },
      body: { registration: { ...validRegistration(), couponCode: 'ONELEFT' } },
    }),
    resFail,
  );
  assert.equal(resFail.statusCode, 502);
  assert.equal(store.docs.get('races/race_1/coupons/21K__ONELEFT').usedCount, 0);

  // Two concurrent checkouts racing for the single remaining use
  const resA = makeRes();
  const resB = makeRes();
  await Promise.all([
    handler(
      makeReq({
        headers: { authorization: 'Bearer tok-1' },
        body: { registration: { ...validRegistration(), couponCode: 'ONELEFT' } },
      }),
      resA,
    ),
    handler(
      makeReq({
        headers: { authorization: 'Bearer tok-2' },
        body: { registration: { ...validRegistration(), couponCode: 'ONELEFT' } },
      }),
      resB,
    ),
  ]);
  const statuses = [resA.statusCode, resB.statusCode].sort();
  assert.deepEqual(statuses, [200, 409]);
  assert.equal(store.docs.get('races/race_1/coupons/21K__ONELEFT').usedCount, 1);

  // PayMongo received discounted centavos (150000 - 30000 = 120000)
  const successPayload = paymongoPayloads[paymongoPayloads.length - 1];
  assert.equal(successPayload.data.attributes.line_items[0].amount, 120_000);
  assert.match(successPayload.data.attributes.line_items[0].name, /ONELEFT/);

  const winnerRes = resA.statusCode === 200 ? resA : resB;
  const winnerUid = resA.statusCode === 200 ? 'runner-1' : 'runner-2';
  const webhookBody = {
    data: {
      attributes: {
        livemode: true,
        type: 'checkout_session.payment.paid',
        data: {
          id: 'cs_coupon_1',
          attributes: {
            reference_number: winnerRes.body.paymentId,
            payments: [{ attributes: { status: 'paid', amount: 120_000, currency: 'PHP', source: { type: 'gcash' } } }],
          },
        },
      },
    },
  };
  const sig = signWebhook({ secret: webhookSecret, timestampSec: nowSec, body: webhookBody, livemode: true });
  const whRes = makeRes();
  await handler(
    makeReq({
      path: '/webhooks/paymongo',
      headers: { 'paymongo-signature': sig.signature },
      body: webhookBody,
      rawBody: sig.rawBody,
    }),
    whRes,
  );
  assert.equal(whRes.statusCode, 200);
  const runnerDoc = store.docs.get(`runners/${winnerUid}_race_1`);
  assert.equal(runnerDoc.paymentAmount, 1200);
  assert.equal(runnerDoc.amountCentavos, 120_000);
  assert.equal(runnerDoc.originalAmount, 1500);
  assert.equal(runnerDoc.originalAmountCentavos, 150_000);
  assert.equal(runnerDoc.discountAmount, 300);
  assert.equal(runnerDoc.discountCentavos, 30_000);
  assert.equal(runnerDoc.couponCode, 'ONELEFT');
});

test('POST /checkout handles 100%-off comp coupon directly without calling PayMongo and refreshes stale pending session when coupon changes', async () => {
  const clockMs = Date.parse('2026-12-08T10:00:00.000Z');
  const store = createMockFirestore({
    ...baseDocs(),
    'users/runner-2': { uid: 'runner-2', role: 'runner', approved: true, email: 'runner2@example.com' },
    'races/race_1/coupons/21K__FREE21K': {
      id: '21K__FREE21K',
      raceId: 'race_1',
      distanceId: 'd21',
      distanceLabel: '21K',
      code: 'FREE21K',
      discountCentavos: 150_000,
      discountAmount: 1500,
      active: true,
      maxUses: 1,
      usedCount: 0,
      expiresAt: null,
    },
    'races/race_1/coupons/21K__SAVE200': {
      id: '21K__SAVE200',
      raceId: 'race_1',
      distanceId: 'd21',
      distanceLabel: '21K',
      code: 'SAVE200',
      discountCentavos: 20_000,
      discountAmount: 200,
      active: true,
      maxUses: 5,
      usedCount: 0,
      expiresAt: null,
    },
  });
  const admin = createMockAdmin({
    'tok-1': { uid: 'runner-1', email: 'runner@example.com' },
    'tok-2': { uid: 'runner-2', email: 'runner2@example.com' },
  });

  let paymongoCalls = 0;
  let lastAmount = null;
  const handler = createPaymentsApp({
    admin,
    db: store.db,
    getPaymongoSecretKey: () => ['sk', 'test', 'unit000000000000'].join('_'),
    getPaymongoWebhookSecret: () => ['whsec', 'unit000000000000'].join('_'),
    getAppUrl: () => 'https://racepulseph.web.app',
    appCheckMode: 'off',
    turnstileMode: 'off',
    now: () => clockMs,
    fetchImpl: async (_url, init) => {
      paymongoCalls += 1;
      lastAmount = JSON.parse(init.body).data.attributes.line_items[0].amount;
      return {
        ok: true,
        async json() {
          return { data: { id: `cs_${paymongoCalls}`, attributes: { checkout_url: `https://checkout.paymongo.com/cs_${paymongoCalls}` } } };
        },
      };
    },
  });

  // 100%-off comp completes immediately without hitting PayMongo
  const compRes = makeRes();
  await handler(
    makeReq({
      headers: { authorization: 'Bearer tok-1' },
      body: { registration: { ...validRegistration(), couponCode: 'FREE21K' } },
    }),
    compRes,
  );
  assert.equal(compRes.statusCode, 200);
  assert.equal(compRes.body.compCompleted, true);
  assert.equal(paymongoCalls, 0);
  const compRunner = store.docs.get('runners/runner-1_race_1');
  assert.equal(compRunner.paymentStatus, 'paid');
  assert.equal(compRunner.paymentMethod, 'coupon');
  assert.equal(compRunner.paymentAmount, 0);
  assert.equal(compRunner.couponCode, 'FREE21K');
  assert.equal(store.docs.get('races/race_1/coupons/21K__FREE21K').usedCount, 1);

  // Runner 2 starts checkout without coupon (150000), then applies SAVE200 (130000) -> must NOT reuse full-price session!
  const fullRes = makeRes();
  await handler(
    makeReq({
      headers: { authorization: 'Bearer tok-2' },
      body: { registration: validRegistration() },
    }),
    fullRes,
  );
  assert.equal(fullRes.statusCode, 200);
  assert.equal(lastAmount, 150_000);

  const discRes = makeRes();
  await handler(
    makeReq({
      headers: { authorization: 'Bearer tok-2' },
      body: { registration: { ...validRegistration(), couponCode: 'SAVE200' } },
    }),
    discRes,
  );
  assert.equal(discRes.statusCode, 200);
  assert.equal(paymongoCalls, 2);
  assert.equal(lastAmount, 130_000);
  assert.notEqual(discRes.body.paymentId, fullRes.body.paymentId);
  assert.equal(store.docs.get('races/race_1/coupons/21K__SAVE200').usedCount, 1);

  // Runner 2 changes mind and submits without coupon again -> releases SAVE200 back to 0!
  const revertRes = makeRes();
  await handler(
    makeReq({
      headers: { authorization: 'Bearer tok-2' },
      body: { registration: validRegistration() },
    }),
    revertRes,
  );
  assert.equal(revertRes.statusCode, 200);
  assert.equal(store.docs.get('races/race_1/coupons/21K__SAVE200').usedCount, 0);
});

test('POST /manual-register validates fixed coupon atomically, supports idempotent retries, enforces maxUses, and auto-confirms 100%-off comp', async () => {
  const clockMs = Date.parse('2026-12-08T10:00:00.000Z');
  const store = createMockFirestore({
    'users/runner-1': { uid: 'runner-1', role: 'runner', approved: true, email: 'runner@example.com' },
    'users/runner-2': { uid: 'runner-2', role: 'runner', approved: true, email: 'runner2@example.com' },
    'users/runner-3': { uid: 'runner-3', role: 'runner', approved: true, email: 'runner3@example.com' },
    'races/race_manual': {
      id: 'race_manual',
      name: 'Cebu Trail 2026',
      registrationOpen: true,
      onlinePaymentEnabled: false,
      manualPaymentEnabled: true,
      entryCategories: ['solo'],
      distances: [{ id: 'd21', label: '21K', km: 21, price: 1500, hasCoupons: true }],
    },
    'races/race_manual/coupons/21K__MAN300': {
      id: '21K__MAN300',
      raceId: 'race_manual',
      distanceId: 'd21',
      distanceLabel: '21K',
      code: 'MAN300',
      discountCentavos: 30_000,
      discountAmount: 300,
      active: true,
      maxUses: 1,
      usedCount: 0,
      expiresAt: null,
    },
    'races/race_manual/coupons/21K__MANFREE': {
      id: '21K__MANFREE',
      raceId: 'race_manual',
      distanceId: 'd21',
      distanceLabel: '21K',
      code: 'MANFREE',
      discountCentavos: 150_000,
      discountAmount: 1500,
      active: true,
      maxUses: 5,
      usedCount: 0,
      expiresAt: null,
    },
  });
  const admin = createMockAdmin({
    'tok-1': { uid: 'runner-1', email: 'runner@example.com' },
    'tok-2': { uid: 'runner-2', email: 'runner2@example.com' },
    'tok-3': { uid: 'runner-3', email: 'runner3@example.com' },
  });

  const handler = createPaymentsApp({
    admin,
    db: store.db,
    getPaymongoSecretKey: () => ['sk', 'test', 'unit000000000000'].join('_'),
    getPaymongoWebhookSecret: () => ['whsec', 'unit000000000000'].join('_'),
    getAppUrl: () => 'https://racepulseph.web.app',
    appCheckMode: 'off',
    turnstileMode: 'off',
    now: () => clockMs,
  });

  const manualReg = { ...validRegistration(), raceId: 'race_manual' };

  // Missing paymentReference when final amount > 0 -> 400
  const noRefRes = makeRes();
  await handler(
    makeReq({
      path: '/manual-register',
      headers: { authorization: 'Bearer tok-1' },
      body: { registration: manualReg, couponCode: 'MAN300', paymentReference: '' },
    }),
    noRefRes,
  );
  assert.equal(noRefRes.statusCode, 400);

  // Two concurrent runners racing for maxUses: 1 manual coupon
  const res1 = makeRes();
  const res2 = makeRes();
  await Promise.all([
    handler(
      makeReq({
        path: '/manual-register',
        headers: { authorization: 'Bearer tok-1' },
        body: { registration: manualReg, couponCode: 'MAN300', paymentReference: 'GCASH-1111' },
      }),
      res1,
    ),
    handler(
      makeReq({
        path: '/manual-register',
        headers: { authorization: 'Bearer tok-2' },
        body: { registration: manualReg, couponCode: 'MAN300', paymentReference: 'GCASH-2222' },
      }),
      res2,
    ),
  ]);
  assert.deepEqual([res1.statusCode, res2.statusCode].sort(), [200, 409]);
  assert.equal(store.docs.get('races/race_manual/coupons/21K__MAN300').usedCount, 1);

  const winnerToken = res1.statusCode === 200 ? 'tok-1' : 'tok-2';
  const winnerRef = res1.statusCode === 200 ? 'GCASH-1111' : 'GCASH-2222';
  const winnerUid = res1.statusCode === 200 ? 'runner-1' : 'runner-2';
  const savedWinner = store.docs.get(`runners/${winnerUid}_race_manual`);
  assert.equal(savedWinner.paymentStatus, 'pending');
  assert.equal(savedWinner.paymentMethod, 'manual');
  assert.equal(savedWinner.paymentAmount, 1200);
  assert.equal(savedWinner.originalAmount, 1500);
  assert.equal(savedWinner.discountAmount, 300);
  assert.equal(savedWinner.couponCode, 'MAN300');
  assert.equal(savedWinner.paymentReference, winnerRef);

  // Idempotent retry by winner returns 200 replayed without incrementing counters
  const replayRes = makeRes();
  await handler(
    makeReq({
      path: '/manual-register',
      headers: { authorization: `Bearer ${winnerToken}` },
      body: { registration: manualReg, couponCode: 'MAN300', paymentReference: winnerRef },
    }),
    replayRes,
  );
  assert.equal(replayRes.statusCode, 200);
  assert.equal(replayRes.body.replayed, true);
  assert.equal(store.docs.get('races/race_manual/coupons/21K__MAN300').usedCount, 1);
  assert.equal(store.docs.get('bibCounters/race_manual_21K_solo').count, 1);

  // Runner 3 uses 100%-off comp coupon without paymentReference -> paid immediately
  const compRes = makeRes();
  await handler(
    makeReq({
      path: '/manual-register',
      headers: { authorization: 'Bearer tok-3' },
      body: { registration: manualReg, couponCode: 'MANFREE' },
    }),
    compRes,
  );
  assert.equal(compRes.statusCode, 200);
  const savedComp = store.docs.get('runners/runner-3_race_manual');
  assert.equal(savedComp.paymentStatus, 'paid');
  assert.equal(savedComp.paymentMethod, 'coupon');
  assert.equal(savedComp.paymentAmount, 0);
  assert.equal(savedComp.couponCode, 'MANFREE');
  assert.equal(savedComp.bibNumber, '21-002');
});

test('POST /coupons/preview, /checkout, and /manual-register reject races with registrationRedirectEnabled', async () => {
  const clockMs = Date.parse('2026-12-09T02:00:00Z');
  const store = createMockFirestore({
    'users/runner-1': { uid: 'runner-1', role: 'runner', approved: true, email: 'runner@example.com' },
    'races/race_redirect_online': {
      id: 'race_redirect_online',
      name: 'Redirected Online Race',
      date: '2026-12-20',
      registrationOpen: true,
      registrationRedirectEnabled: true,
      registrationRedirectUrl: 'https://partner.example.ph/register',
      onlinePaymentEnabled: true,
      paymentFeeMode: 'absorbed',
      distances: [{ id: 'd1', label: '21K', km: 21, price: 1500, hasCoupons: true }],
      entryCategories: ['solo'],
    },
    'races/race_redirect_manual': {
      id: 'race_redirect_manual',
      name: 'Redirected Manual Race',
      date: '2026-12-20',
      registrationOpen: true,
      registrationRedirectEnabled: true,
      registrationRedirectUrl: 'https://partner.example.ph/register',
      onlinePaymentEnabled: false,
      manualPaymentEnabled: true,
      manualPaymentInstructions: 'GCash',
      distances: [{ id: 'd1', label: '21K', km: 21, price: 1500, hasCoupons: true }],
      entryCategories: ['solo'],
    },
    'races/race_redirect_online/coupons/21K__SAVE200': {
      id: '21K__SAVE200',
      raceId: 'race_redirect_online',
      distanceLabel: '21K',
      code: 'SAVE200',
      discountCentavos: 20000,
      discountAmount: 200,
      active: true,
      maxUses: null,
      usedCount: 0,
      expiresAt: null,
    },
    'races/race_redirect_manual/coupons/21K__MAN300': {
      id: '21K__MAN300',
      raceId: 'race_redirect_manual',
      distanceLabel: '21K',
      code: 'MAN300',
      discountCentavos: 30000,
      discountAmount: 300,
      active: true,
      maxUses: null,
      usedCount: 0,
      expiresAt: null,
    },
  });
  const admin = createMockAdmin({
    'tok-1': { uid: 'runner-1', email: 'runner@example.com' },
  });
  const handler = createPaymentsApp({
    admin,
    db: store.db,
    getPaymongoSecretKey: () => ['sk', 'test', 'unit000000000000'].join('_'),
    getPaymongoWebhookSecret: () => ['whsec', 'unit000000000000'].join('_'),
    getAppUrl: () => 'https://racepulseph.web.app',
    appCheckMode: 'off',
    turnstileMode: 'off',
    now: () => clockMs,
  });

  const previewRes = makeRes();
  await handler(
    makeReq({
      path: '/coupons/preview',
      headers: { authorization: 'Bearer tok-1' },
      body: { raceId: 'race_redirect_online', distance: '21K', couponCode: 'SAVE200' },
    }),
    previewRes,
  );
  assert.equal(previewRes.statusCode, 400);
  assert.match(previewRes.body.error, /external link/i);

  const checkoutRes = makeRes();
  await handler(
    makeReq({
      path: '/checkout',
      headers: { authorization: 'Bearer tok-1' },
      body: { registration: { ...validRegistration(), raceId: 'race_redirect_online' } },
    }),
    checkoutRes,
  );
  assert.equal(checkoutRes.statusCode, 400);
  assert.match(checkoutRes.body.error, /external link/i);

  const manualRes = makeRes();
  await handler(
    makeReq({
      path: '/manual-register',
      headers: { authorization: 'Bearer tok-1' },
      body: {
        registration: { ...validRegistration(), raceId: 'race_redirect_manual' },
        couponCode: 'MAN300',
        paymentReference: 'GCASH-9999',
      },
    }),
    manualRes,
  );
  assert.equal(manualRes.statusCode, 400);
  assert.match(manualRes.body.error, /external link/i);
});

test('POST /checkout defaults to racepulseph.com, preserves allowed HTTPS web Origin, and adds payment_status=cancelled to cancel_url', async () => {
  const clockMs = Date.parse('2026-12-09T09:00:00Z');
  const store = createMockFirestore({
    ...baseDocs(),
    'users/runner-2': { uid: 'runner-2', role: 'runner', approved: true, email: 'runner2@example.com' },
    'users/runner-3': { uid: 'runner-3', role: 'runner', approved: true, email: 'runner3@example.com' },
  });
  const admin = createMockAdmin({
    'tok-1': { uid: 'runner-1', email: 'runner@example.com' },
    'tok-2': { uid: 'runner-2', email: 'runner2@example.com' },
    'tok-3': { uid: 'runner-3', email: 'runner3@example.com' },
  });

  const capturedPayloads = [];
  const handler = createPaymentsApp({
    admin,
    db: store.db,
    getPaymongoSecretKey: () => ['sk', 'live', 'unit000000000000'].join('_'),
    getPaymongoWebhookSecret: () => ['whsec', 'unit000000000000'].join('_'),
    appCheckMode: 'off',
    turnstileMode: 'off',
    now: () => clockMs,
    fetchImpl: async (_url, init) => {
      capturedPayloads.push(JSON.parse(init.body));
      return {
        ok: true,
        async json() {
          return { data: { id: `cs_orig_${capturedPayloads.length}`, attributes: { checkout_url: 'https://checkout.paymongo.com/cs_orig' } } };
        },
      };
    },
  });

  // 1) No Origin -> defaults to https://racepulseph.com
  const resDefault = makeRes();
  await handler(
    makeReq({ headers: { authorization: 'Bearer tok-1' }, body: { registration: validRegistration() } }),
    resDefault,
  );
  assert.equal(resDefault.statusCode, 200);
  const attrsDefault = capturedPayloads[0].data.attributes;
  assert.equal(attrsDefault.success_url, `https://racepulseph.com/?payment=${encodeURIComponent(resDefault.body.paymentId)}`);
  assert.equal(
    attrsDefault.cancel_url,
    `https://racepulseph.com/?payment=${encodeURIComponent(resDefault.body.paymentId)}&payment_status=cancelled`,
  );

  // 2) Allowed HTTPS web origin https://racepulseph.web.app -> preserved so Firebase Auth session stays intact
  const resWebApp = makeRes();
  await handler(
    makeReq({
      headers: { authorization: 'Bearer tok-2', origin: 'https://racepulseph.web.app' },
      body: { registration: validRegistration() },
    }),
    resWebApp,
  );
  assert.equal(resWebApp.statusCode, 200);
  const attrsWebApp = capturedPayloads[1].data.attributes;
  assert.equal(attrsWebApp.success_url, `https://racepulseph.web.app/?payment=${encodeURIComponent(resWebApp.body.paymentId)}`);
  assert.equal(
    attrsWebApp.cancel_url,
    `https://racepulseph.web.app/?payment=${encodeURIComponent(resWebApp.body.paymentId)}&payment_status=cancelled`,
  );

  // 3) Capacitor native origin https://localhost -> falls back to public https://racepulseph.com
  const resNative = makeRes();
  await handler(
    makeReq({
      headers: { authorization: 'Bearer tok-3', origin: 'https://localhost' },
      body: { registration: validRegistration() },
    }),
    resNative,
  );
  assert.equal(resNative.statusCode, 200);
  const attrsNative = capturedPayloads[2].data.attributes;
  assert.equal(attrsNative.success_url, `https://racepulseph.com/?payment=${encodeURIComponent(resNative.body.paymentId)}`);
});

test('POST /checkout trims secret newlines, omits empty billing.email, sets description, supports custom payment methods, and verifies trimmed webhook secret', async () => {
  const clockMs = Date.parse('2026-12-09T09:00:00Z');
  const nowSec = Math.floor(clockMs / 1000);
  const rawSecret = ['sk', 'live', 'trimmedsecret123'].join('_');
  const rawWebhook = ['whsec', 'trimmedwebhook123'].join('_');
  const store = createMockFirestore({
    ...baseDocs(),
    'users/runner-no-email': { uid: 'runner-no-email', role: 'runner', approved: true },
  });
  const admin = createMockAdmin({
    'tok-no-email': { uid: 'runner-no-email', email: '' },
  });

  let capturedAuthHeader = '';
  let capturedPayload = null;
  const handler = createPaymentsApp({
    admin,
    db: store.db,
    getPaymongoSecretKey: () => `  ${rawSecret}\r\n`,
    getPaymongoWebhookSecret: () => `${rawWebhook}\r\n`,
    getPaymentMethodTypes: () => 'gcash, qrph, invalid_channel, card',
    appCheckMode: 'off',
    turnstileMode: 'off',
    now: () => clockMs,
    fetchImpl: async (_url, init) => {
      capturedAuthHeader = init.headers.Authorization;
      capturedPayload = JSON.parse(init.body);
      return {
        ok: true,
        async json() {
          return { data: { id: 'cs_clean', attributes: { checkout_url: 'https://checkout.paymongo.com/cs_clean' } } };
        },
      };
    },
  });

  const res = makeRes();
  await handler(
    makeReq({
      headers: { authorization: 'Bearer tok-no-email', origin: 'https://racepulseph.com' },
      body: { registration: validRegistration() },
    }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(capturedAuthHeader, `Basic ${Buffer.from(`${rawSecret}:`).toString('base64')}`);
  const attrs = capturedPayload.data.attributes;
  assert.equal('email' in attrs.billing, false);
  assert.equal(typeof attrs.description, 'string');
  assert.ok(attrs.description.length > 0);
  assert.deepEqual(attrs.payment_method_types, ['gcash', 'qrph', 'card']);

  // Webhook signed with clean rawWebhook succeeds even though secret store had trailing \r\n
  const webhookBody = {
    data: {
      attributes: {
        livemode: true,
        type: 'checkout_session.payment.paid',
        data: {
          id: 'cs_clean',
          attributes: {
            reference_number: res.body.paymentId,
            payments: [{ attributes: { status: 'paid', amount: 150_000, currency: 'PHP', source: { type: 'qrph' } } }],
          },
        },
      },
    },
  };
  const sig = signWebhook({ secret: rawWebhook, timestampSec: nowSec, body: webhookBody, livemode: true });
  const whRes = makeRes();
  await handler(
    makeReq({
      path: '/webhooks/paymongo',
      headers: { 'paymongo-signature': sig.signature },
      body: webhookBody,
      rawBody: sig.rawBody,
    }),
    whRes,
  );
  assert.equal(whRes.statusCode, 200);
  assert.equal(store.docs.get('runners/runner-no-email_race_1').paymentMethod, 'qrph');
});

test('POST /checkout creates a new session when race paymentFeeMode changes between absorbed and passed_on', async () => {
  const clockMs = Date.parse('2026-12-09T09:00:00Z');
  const store = createMockFirestore(baseDocs());
  const admin = createMockAdmin({ 'tok-1': { uid: 'runner-1', email: 'runner@example.com' } });
  const payloads = [];

  const handler = createPaymentsApp({
    admin,
    db: store.db,
    getPaymongoSecretKey: () => ['sk', 'test', 'unit000000000000'].join('_'),
    getPaymongoWebhookSecret: () => ['whsec', 'unit000000000000'].join('_'),
    appCheckMode: 'off',
    turnstileMode: 'off',
    now: () => clockMs,
    fetchImpl: async (_url, init) => {
      payloads.push(JSON.parse(init.body));
      return {
        ok: true,
        async json() {
          return {
            data: {
              id: `cs_fee_${payloads.length}`,
              attributes: { checkout_url: `https://checkout.paymongo.com/cs_fee_${payloads.length}` },
            },
          };
        },
      };
    },
  });

  // First checkout under absorbed fee mode
  const resAbsorbed = makeRes();
  await handler(
    makeReq({ headers: { authorization: 'Bearer tok-1' }, body: { registration: validRegistration() } }),
    resAbsorbed,
  );
  assert.equal(resAbsorbed.statusCode, 200);
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].data.attributes.pass_on_fees, undefined);

  // Organizer switches race to passed_on fee mode within 30m window
  const race = store.docs.get('races/race_1');
  store.docs.set('races/race_1', { ...race, paymentFeeMode: 'passed_on' });

  const resPassedOn = makeRes();
  await handler(
    makeReq({ headers: { authorization: 'Bearer tok-1' }, body: { registration: validRegistration() } }),
    resPassedOn,
  );
  assert.equal(resPassedOn.statusCode, 200);
  assert.equal(payloads.length, 2);
  assert.equal(payloads[1].data.attributes.pass_on_fees, true);
  assert.notEqual(resPassedOn.body.paymentId, resAbsorbed.body.paymentId);
});

test('GET /health reports safe readiness without leaking secrets', async () => {
  const store = createMockFirestore(baseDocs());
  const configuredHandler = createPaymentsApp({
    admin: createMockAdmin({}),
    db: store.db,
    getPaymongoSecretKey: () => ['sk', 'live', 'unit000000000000'].join('_'),
    getPaymongoWebhookSecret: () => ['whsec', 'unit000000000000'].join('_'),
  });
  const okRes = makeRes();
  await configuredHandler(makeReq({ method: 'GET', path: '/health' }), okRes);
  assert.equal(okRes.statusCode, 200);
  assert.deepEqual(okRes.body, { ok: true, configured: true });

  const missingHandler = createPaymentsApp({
    admin: createMockAdmin({}),
    db: store.db,
    getPaymongoSecretKey: () => '',
    getPaymongoWebhookSecret: () => '',
  });
  const missingRes = makeRes();
  await missingHandler(makeReq({ method: 'GET', path: '/health' }), missingRes);
  assert.equal(missingRes.statusCode, 200);
  assert.deepEqual(missingRes.body, { ok: true, configured: false });
});
