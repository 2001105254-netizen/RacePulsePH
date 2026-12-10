'use strict';

const crypto = require('node:crypto');
const defaultAccessPolicy = require('./access-policy');
const {
  computeFixedCouponTotals,
  couponDocId,
  evaluateCouponForDistance,
  normalizeCouponCode,
  pesosToCentavos,
} = require('./coupon-engine');
const {
  applyApiSecurityHeaders,
  assertHumanFormSignals,
  enforceRateLimit,
  extractClientIp,
  getDefaultAllowedOrigins,
  GuardError,
  logSecurityEvent,
  resolveRequestId,
  sendGuardError,
  setScopedCors,
  stripPrototypePollution,
  verifyAppCheckRequest,
  verifyTurnstileRequest,
} = require('./request-guard');

const ALLOWED_ENTRY_CATEGORIES = new Set(['solo', 'duo', 'trio', 'group']);
const CREATING_LOCK_WINDOW_MS = 60 * 1000;
const PENDING_REUSE_WINDOW_MS = 30 * 60 * 1000;
const WEBHOOK_MAX_AGE_SECONDS = 300;
const DEFAULT_APP_URL = 'https://racepulseph.com';
const PUBLIC_RETURN_ORIGINS = new Set([
  'https://racepulseph.com',
  'https://www.racepulseph.com',
  'https://racepulseph.web.app',
  'https://racepulseph.firebaseapp.com',
]);
const DEFAULT_PAYMENT_METHOD_TYPES = ['card', 'gcash', 'paymaya', 'qrph'];
const ALLOWED_PAYMENT_METHOD_TYPES = new Set([
  'card',
  'gcash',
  'paymaya',
  'qrph',
  'grab_pay',
  'dob',
  'dob_ubp',
  'billease',
  'brankas_bdo',
  'brankas_landbank',
  'brankas_metrobank',
]);

function normalizeSecret(value) {
  return String(value || '').trim();
}

function isValidEmailAddress(value) {
  return typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function resolveCheckoutReturnOrigin(request, configuredAppUrl) {
  const rawOrigin = typeof request?.get === 'function' ? String(request.get('origin') || '').trim() : '';
  if (PUBLIC_RETURN_ORIGINS.has(rawOrigin)) {
    return rawOrigin;
  }
  const candidate = String(configuredAppUrl || DEFAULT_APP_URL).trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'https:') {
      return parsed.origin;
    }
  } catch {
    // Fall back to canonical production origin when env config is malformed.
  }
  return DEFAULT_APP_URL;
}

function resolvePaymentMethodTypes(raw) {
  const items = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(',')
      : [];
  const filtered = [];
  const seen = new Set();
  for (const item of items) {
    const method = String(item || '').trim().toLowerCase();
    if (ALLOWED_PAYMENT_METHOD_TYPES.has(method) && !seen.has(method)) {
      seen.add(method);
      filtered.push(method);
    }
  }
  return filtered.length > 0 ? filtered : [...DEFAULT_PAYMENT_METHOD_TYPES];
}

class HttpError extends Error {
  constructor(status, message, retryAfter = 0, code = 'payment_rejected') {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.retryAfter = retryAfter;
    this.code = code;
  }
}

class PaymongoApiError extends Error {
  constructor(message, { httpStatus = 0, paymongoCode = '', paymongoPointer = '' } = {}) {
    super(message);
    this.name = 'PaymongoApiError';
    this.httpStatus = httpStatus;
    this.paymongoCode = paymongoCode;
    this.paymongoPointer = paymongoPointer;
  }
}

function getPaymentsAllowedOrigins() {
  return new Set(getDefaultAllowedOrigins());
}

function sendJson(response, status, body) {
  return response.status(status).json(body);
}

function safeText(value, maxLength, field, required = true) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (required && !text) throw new HttpError(400, `${field} is required.`);
  if (text.length > maxLength) throw new HttpError(400, `${field} is too long.`);
  return text;
}

function registrationFromRequest(input) {
  const entryCategory = safeText(input?.entryCategory, 10, 'Entry category').toLowerCase();
  if (!ALLOWED_ENTRY_CATEGORIES.has(entryCategory)) {
    throw new HttpError(400, 'Choose a valid entry category.');
  }
  const age = Number(input?.age);
  if (!Number.isInteger(age) || age < 1 || age > 120) {
    throw new HttpError(400, 'Enter a valid age.');
  }
  const parentalConsentConfirmed = Boolean(input?.parentalConsentConfirmed);
  const parentalGuardianName = safeText(input?.parentalGuardianName, 100, 'Parent or guardian name', age < 13);
  const parentalGuardianRelationship = safeText(input?.parentalGuardianRelationship, 40, 'Guardian relationship', age < 13);
  if (age < 13 && !parentalConsentConfirmed) {
    throw new HttpError(400, 'Verifiable parent or legal guardian consent is required for participants under 13.');
  }
  const gender = safeText(input?.gender, 10, 'Gender').toLowerCase();
  if (gender !== 'male' && gender !== 'female') {
    throw new HttpError(400, 'Choose a valid gender.');
  }
  const firstName = safeText(input?.firstName, 50, 'First name', false).replace(/\s+/g, ' ').toUpperCase();
  const lastName = safeText(input?.lastName, 50, 'Last name', false).replace(/\s+/g, ' ').toUpperCase();
  const rawMiddle = typeof input?.middleInitial === 'string' ? input.middleInitial.trim() : '';
  let middleInitial = '';
  if (rawMiddle) {
    const letters = rawMiddle.replace(/\.+$/, '');
    if (!/^\p{L}{1,2}$/u.test(letters)) {
      throw new HttpError(400, 'Enter 1 or 2 letters for middle initial, or leave blank.');
    }
    middleInitial = `${letters.toUpperCase()}.`;
  }
  const composedSoloName = firstName && lastName ? [firstName, middleInitial, lastName].filter(Boolean).join(' ') : '';
  const rawFullName = typeof input?.fullName === 'string' && input.fullName.trim() ? input.fullName : entryCategory === 'solo' ? composedSoloName : '';
  const fullName = safeText(rawFullName, 100, 'Full name').toUpperCase();
  const teamName = safeText(input?.teamName, 100, 'Team name', entryCategory !== 'solo').toUpperCase();
  const teamMembers = Array.isArray(input?.teamMembers)
    ? input.teamMembers.map((member) => safeText(member, 100, 'Team member').toUpperCase())
    : [];
  const memberCount = entryCategory === 'solo' ? 1 : entryCategory === 'duo' ? 2 : entryCategory === 'trio' ? 3 : 4;
  if (entryCategory !== 'solo' && teamMembers.length !== memberCount) {
    throw new HttpError(400, `A ${entryCategory} entry needs ${memberCount} member names.`);
  }
  const shirtSize = safeText(input?.shirtSize, 20, 'Shirt size', false);
  return {
    raceId: safeText(input?.raceId, 64, 'Race'),
    distance: safeText(input?.distance, 40, 'Distance'),
    entryCategory,
    fullName,
    ...(firstName ? { firstName } : {}),
    ...(middleInitial ? { middleInitial } : {}),
    ...(lastName ? { lastName } : {}),
    gender,
    age,
    emergencyContactName: safeText(input?.emergencyContactName, 100, 'Emergency contact').toUpperCase(),
    emergencyContactPhone: safeText(input?.emergencyContactPhone, 30, 'Emergency contact number'),
    ...(shirtSize ? { shirtSize: shirtSize.toUpperCase() } : {}),
    ...(entryCategory !== 'solo' ? { teamName, teamMembers } : {}),
    ...(age < 13
      ? {
          parentalConsentConfirmed: true,
          parentalGuardianName: parentalGuardianName.toUpperCase(),
          parentalGuardianRelationship: parentalGuardianRelationship.toUpperCase(),
        }
      : {}),
    ...(typeof input?.termsAcceptedAt === 'string' && input.termsAcceptedAt
      ? { termsAcceptedAt: input.termsAcceptedAt.slice(0, 64) }
      : {}),
    ...(typeof input?.marketingOptIn === 'boolean' ? { marketingOptIn: input.marketingOptIn } : {}),
  };
}

function publicPayment(payment) {
  return {
    paymentId: payment.paymentId,
    raceId: payment.raceId,
    raceName: payment.raceName,
    amount: payment.amount / 100,
    status: payment.status,
    ...(payment.registrationId ? { registrationId: payment.registrationId } : {}),
    ...(payment.couponCode ? { couponCode: payment.couponCode } : {}),
    ...(Number.isInteger(payment.originalAmountCentavos) ? { originalAmount: payment.originalAmountCentavos / 100 } : {}),
    ...(Number.isInteger(payment.discountCentavos) ? { discountAmount: payment.discountCentavos / 100 } : {}),
  };
}

function buildRunnerRecord({
  uid,
  raceId,
  registration,
  bibNumber,
  createdAt,
  paymentFields,
}) {
  return {
    uid,
    raceId,
    fullName: registration.fullName,
    ...(registration.firstName ? { firstName: registration.firstName } : {}),
    ...(registration.middleInitial ? { middleInitial: registration.middleInitial } : {}),
    ...(registration.lastName ? { lastName: registration.lastName } : {}),
    bibNumber,
    distance: registration.distance,
    entryCategory: registration.entryCategory,
    gender: registration.gender,
    age: registration.age,
    emergencyContactName: registration.emergencyContactName,
    emergencyContactPhone: registration.emergencyContactPhone,
    ...(registration.shirtSize ? { shirtSize: registration.shirtSize } : {}),
    ...(registration.teamName ? { teamName: registration.teamName, teamMembers: registration.teamMembers } : {}),
    ...(registration.parentalConsentConfirmed
      ? {
          parentalConsentConfirmed: true,
          parentalGuardianName: String(registration.parentalGuardianName || '').toUpperCase(),
          parentalGuardianRelationship: String(registration.parentalGuardianRelationship || '').toUpperCase(),
        }
      : {}),
    ...(registration.termsAcceptedAt ? { termsAcceptedAt: registration.termsAcceptedAt } : {}),
    ...(typeof registration.marketingOptIn === 'boolean' ? { marketingOptIn: registration.marketingOptIn } : {}),
    ...paymentFields,
    createdAt,
  };
}

function manilaDateToday(nowMs = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(nowMs));
}

function counterIdFor(raceId, distance, entryCategory) {
  return `${raceId}_${distance}_${entryCategory}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
}

function bibPrefix(km, entryCategory) {
  const numericKm = Number(km);
  const base = Number.isFinite(numericKm) && numericKm > 0 ? String(numericKm) : 'CUSTOM';
  if (entryCategory === 'duo') return `${base}-D`;
  if (entryCategory === 'trio') return `${base}-T`;
  if (entryCategory === 'group') return `${base}-G`;
  return base;
}

function createPaymentsApp({
  admin,
  db,
  accessPolicy = defaultAccessPolicy,
  fetchImpl = globalThis.fetch,
  getPaymongoSecretKey,
  getPaymongoWebhookSecret,
  getAppUrl = () => DEFAULT_APP_URL,
  getPaymentMethodTypes = () => '',
  getRateLimitSecret = () => process.env.RATE_LIMIT_SALT || '',
  appCheckMode,
  turnstileMode,
  now = Date.now,
}) {
  async function requireUser(request, action) {
    const header = request.get('authorization') || '';
    if (!header.startsWith('Bearer ')) {
      throw new HttpError(401, 'Please sign in to continue.');
    }
    let user;
    try {
      user = await admin.auth().verifyIdToken(header.slice(7), true);
    } catch {
      throw new HttpError(401, 'Your session has expired. Please sign in again.');
    }
    const [profile, access] = await Promise.all([
      db.doc(`users/${user.uid}`).get(),
      db.doc(`userAccess/${user.uid}`).get(),
    ]);
    if (!profile.exists) {
      throw new HttpError(403, 'Finish creating your account before continuing.');
    }
    if (action && !accessPolicy.can(profile.data(), access.data(), action)) {
      throw new HttpError(403, 'This action is disabled for your account.');
    }
    return user;
  }

  function verifyWebhookSignature(request) {
    const signature = request.get('paymongo-signature');
    if (!signature) return false;
    const fields = Object.fromEntries(
      signature.split(',').map((part) => {
        const [key, ...rest] = part.trim().split('=');
        return [key, rest.join('=')];
      }),
    );
    const timestamp = fields.t;
    const tsSeconds = Number(timestamp);
    const rawBody = Buffer.isBuffer(request.rawBody)
      ? request.rawBody.toString('utf8')
      : JSON.stringify(request.body || {});
    const nowSec = now() / 1000;
    if (
      !timestamp ||
      !Number.isFinite(tsSeconds) ||
      Math.abs(nowSec - tsSeconds) > WEBHOOK_MAX_AGE_SECONDS ||
      !rawBody
    ) {
      return false;
    }

    const secretKey = normalizeSecret(getPaymongoSecretKey());
    const webhookSecret = normalizeSecret(getPaymongoWebhookSecret());
    if (!webhookSecret) return false;
    const expectsLive = secretKey.startsWith('sk_' + 'live_');
    const payload = request.body || {};
    const livemode = Boolean(payload?.data?.attributes?.livemode ?? payload?.data?.livemode);
    if (expectsLive && !livemode) {
      return false;
    }

    const candidate = livemode ? fields.li : fields.te;
    const expected = crypto
      .createHmac('sha256', webhookSecret)
      .update(`${timestamp}.${rawBody}`)
      .digest('hex');
    if (!candidate || candidate.length !== expected.length) return false;
    return crypto.timingSafeEqual(Buffer.from(candidate, 'utf8'), Buffer.from(expected, 'utf8'));
  }

  async function previewCoupon(request, response) {
    let decoded;
    let raceId;
    let distanceLabel;
    let couponCode;
    try {
      await verifyAppCheckRequest(request, { admin, mode: appCheckMode });
      decoded = await requireUser(request, 'personal.register');
      const clientIp = extractClientIp(request);
      const secret = getRateLimitSecret();
      await Promise.all([
        enforceRateLimit({
          db,
          secret,
          namespace: 'pay_cpn_u',
          identifier: decoded.uid,
          limit: 20,
          windowMs: 10 * 60 * 1000,
          message: 'Too many coupon checks. Please wait a moment before trying another code.',
          memoryOnly: true,
          now,
        }),
        enforceRateLimit({
          db,
          secret,
          namespace: 'pay_cpn_i',
          identifier: clientIp,
          limit: 60,
          windowMs: 60 * 60 * 1000,
          message: 'Too many coupon checks from this network. Please try again later.',
          memoryOnly: true,
          now,
        }),
      ]);
      raceId = safeText(request.body?.raceId, 64, 'Race');
      distanceLabel = safeText(request.body?.distance, 40, 'Distance');
      const rawCode = safeText(request.body?.couponCode, 40, 'Coupon code');
      couponCode = normalizeCouponCode(rawCode);
      if (!couponCode) {
        throw new HttpError(400, 'Enter a valid coupon code (3 to 32 letters, numbers, hyphens, or underscores).', 0, 'coupon_invalid');
      }
    } catch (error) {
      if (error instanceof GuardError || error instanceof HttpError) {
        return sendGuardError(response, error);
      }
      console.error('Coupon preview precheck failed', { code: error?.code || 'internal' });
      return sendJson(response, 500, { error: 'Unable to verify this coupon right now. Please try again.' });
    }

    try {
      const docId = couponDocId(distanceLabel, couponCode);
      const [raceSnapshot, couponSnapshot] = await Promise.all([
        db.doc(`races/${raceId}`).get(),
        db.doc(`races/${raceId}/coupons/${docId}`).get(),
      ]);
      if (!raceSnapshot.exists) {
        throw new HttpError(400, 'This race is no longer available.');
      }
      const race = raceSnapshot.data();
      if (race.registrationRedirectEnabled === true) {
        throw new HttpError(400, 'Registration for this race uses an external link.');
      }
      if (
        race.registrationOpen === false ||
        race.isMysteryRace === true ||
        (!race.onlinePaymentEnabled && !race.manualPaymentEnabled)
      ) {
        throw new HttpError(400, 'Discounts are not open for this race.');
      }
      if (race.registrationCloseDate && race.registrationCloseDate < manilaDateToday(now())) {
        throw new HttpError(400, 'Registration for this race has closed.');
      }
      const distance = (race.distances || []).find((item) => item.label === distanceLabel);
      const originalCentavos = distance ? pesosToCentavos(distance.price) : null;
      if (!distance || originalCentavos === null || originalCentavos <= 0) {
        throw new HttpError(400, 'Choose a paid race distance configured by the organizer.');
      }
      const evaluated = evaluateCouponForDistance({
        coupon: couponSnapshot.exists ? couponSnapshot.data() : null,
        distanceLabel,
        originalCentavos,
        todayManila: manilaDateToday(now()),
        isOnlinePayment: Boolean(race.onlinePaymentEnabled),
      });
      if (!evaluated.ok) {
        throw new HttpError(evaluated.status, evaluated.message, 0, evaluated.code);
      }
      return sendJson(response, 200, {
        valid: true,
        code: evaluated.code,
        distance: distanceLabel,
        ...evaluated.totals,
      });
    } catch (error) {
      if (error instanceof HttpError || error instanceof GuardError) {
        return sendGuardError(response, error);
      }
      console.error('Coupon preview lookup failed', { raceId, code: error?.code || 'internal' });
      return sendJson(response, 500, { error: 'Unable to verify this coupon right now. Please try again.' });
    }
  }

  async function createCheckout(request, response) {
    let decoded;
    let registration;
    let requestedCouponCode = null;
    try {
      await verifyAppCheckRequest(request, { admin, mode: appCheckMode });
      assertHumanFormSignals(request.body);
      await verifyTurnstileRequest(request, { expectedAction: 'checkout', mode: turnstileMode });
      decoded = await requireUser(request, 'personal.checkout');
      const clientIp = extractClientIp(request);
      const secret = getRateLimitSecret();
      await Promise.all([
        enforceRateLimit({
          db,
          secret,
          namespace: 'pay_chk_u',
          identifier: decoded.uid,
          limit: 8,
          windowMs: 15 * 60 * 1000,
          message: 'Too many checkout attempts. Please wait a few minutes before retrying.',
          penaltyMultiplier: 1.5,
          now,
        }),
        enforceRateLimit({
          db,
          secret,
          namespace: 'pay_chk_i',
          identifier: clientIp,
          limit: 30,
          windowMs: 60 * 60 * 1000,
          message: 'Too many checkout attempts from this network. Please try again later.',
          penaltyMultiplier: 1.5,
          now,
        }),
      ]);
      registration = registrationFromRequest(request.body?.registration);
      const rawCoupon =
        typeof request.body?.couponCode === 'string'
          ? request.body.couponCode
          : typeof request.body?.registration?.couponCode === 'string'
            ? request.body.registration.couponCode
            : '';
      if (rawCoupon.trim()) {
        requestedCouponCode = normalizeCouponCode(rawCoupon);
        if (!requestedCouponCode) {
          throw new HttpError(400, 'Enter a valid coupon code (3 to 32 letters, numbers, hyphens, or underscores).', 0, 'coupon_invalid');
        }
      }
    } catch (error) {
      if (error instanceof GuardError || error instanceof HttpError) {
        return sendGuardError(response, error);
      }
      console.error('Checkout precheck failed', { code: error?.code || 'internal' });
      return sendJson(response, 500, { error: 'Unable to prepare checkout right now. Please try again.' });
    }

    const raceRef = db.doc(`races/${registration.raceId}`);
    const runnerRef = db.doc(`runners/${decoded.uid}_${registration.raceId}`);
    const pendingRef = db.doc(`pendingRegistrations/${decoded.uid}_${registration.raceId}`);
    let race;
    try {
      const raceSnapshot = await raceRef.get();
      if (!raceSnapshot.exists) throw new HttpError(400, 'This race is no longer available.');
      race = raceSnapshot.data();
      if (race.registrationRedirectEnabled === true) {
        throw new HttpError(400, 'Registration for this race uses an external link.');
      }
      if (race.registrationOpen === false || race.isMysteryRace === true || !race.onlinePaymentEnabled) {
        throw new HttpError(400, 'Online registration is not open for this race.');
      }
      if (race.registrationCloseDate && race.registrationCloseDate < manilaDateToday(now())) {
        throw new HttpError(400, 'Registration for this race has closed.');
      }
      const distance = (race.distances || []).find((item) => item.label === registration.distance);
      const parsedOriginalCentavos = distance ? pesosToCentavos(distance.price) : null;
      if (!distance || parsedOriginalCentavos === null || parsedOriginalCentavos <= 0) {
        throw new HttpError(400, 'Choose a paid race distance configured by the organizer.');
      }
      const allowedEntries = Array.isArray(race.entryCategories) && race.entryCategories.length
        ? race.entryCategories
        : ['solo'];
      if (!allowedEntries.includes(registration.entryCategory)) {
        throw new HttpError(400, 'This entry category is unavailable for the selected race.');
      }
    } catch (error) {
      if (error instanceof HttpError) {
        return sendJson(response, error.status, { error: error.message });
      }
      console.error('Race checkout validation failed', { raceId: registration.raceId, code: error?.code || 'internal' });
      return sendJson(response, 500, { error: 'Unable to validate this race right now. Please try again.' });
    }

    const distance = race.distances.find((item) => item.label === registration.distance);
    const originalCentavos = pesosToCentavos(distance.price);
    const passOnFees = race.paymentFeeMode === 'passed_on';
    const returnOrigin = resolveCheckoutReturnOrigin(request, getAppUrl());
    const currentMs = now();
    const todayManila = manilaDateToday(currentMs);
    const paymentId = `pay_${currentMs}_${crypto.randomBytes(9).toString('hex')}`;
    const paymentRef = db.doc(`payments/${paymentId}`);
    const requestedCouponId = requestedCouponCode ? couponDocId(registration.distance, requestedCouponCode) : null;
    const couponRef = requestedCouponId ? db.doc(`races/${registration.raceId}/coupons/${requestedCouponId}`) : null;
    const counterRef = db.doc(`bibCounters/${counterIdFor(registration.raceId, registration.distance, registration.entryCategory)}`);

    let reusable;
    let compResult;
    let checkoutAmount = originalCentavos;
    let appliedCouponCode = null;

    try {
      await db.runTransaction(async (transaction) => {
        const readList = [transaction.get(runnerRef), transaction.get(pendingRef)];
        if (couponRef) {
          readList.push(transaction.get(couponRef), transaction.get(counterRef));
        }
        const [runnerSnapshot, pendingSnapshot, couponSnapshot, counterSnapshot] = await Promise.all(readList);

        const pending = pendingSnapshot.exists ? pendingSnapshot.data() : null;
        const prevCouponId =
          pending && pending.status !== 'paid' && pending.couponConsumed && pending.couponId
            ? pending.couponId
            : null;
        const prevPaymentRef =
          prevCouponId && pending.paymentId && pending.paymentId !== paymentId
            ? db.doc(`payments/${pending.paymentId}`)
            : null;
        const prevCouponRef =
          prevCouponId && prevCouponId !== requestedCouponId
            ? db.doc(`races/${registration.raceId}/coupons/${prevCouponId}`)
            : null;

        let prevPaymentSnapshot = null;
        let prevCouponSnapshot = null;
        if (prevPaymentRef || prevCouponRef) {
          const extraReads = [];
          if (prevPaymentRef) extraReads.push(transaction.get(prevPaymentRef));
          if (prevCouponRef) extraReads.push(transaction.get(prevCouponRef));
          const extraResults = await Promise.all(extraReads);
          let cursor = 0;
          if (prevPaymentRef) prevPaymentSnapshot = extraResults[cursor++];
          if (prevCouponRef) prevCouponSnapshot = extraResults[cursor++];
        }

        if (runnerSnapshot.exists) {
          throw new HttpError(409, 'You are already registered for this race.');
        }
        if (pending && pending.status === 'creating') {
          const creatingAgeMs = currentMs - new Date(pending.createdAt || 0).getTime();
          if (Number.isFinite(creatingAgeMs) && creatingAgeMs < CREATING_LOCK_WINDOW_MS) {
            throw new HttpError(
              409,
              'A checkout session is already being prepared for this registration. Wait a moment and retry.',
              5,
              'checkout_in_progress',
            );
          }
        }

        const prevPaymentActiveReservation = Boolean(
          prevCouponId &&
          (!prevPaymentSnapshot ||
            (prevPaymentSnapshot.exists &&
              prevPaymentSnapshot.data().couponConsumed === true &&
              prevPaymentSnapshot.data().status !== 'paid')),
        );
        const holdingSameCoupon = Boolean(
          requestedCouponId && prevCouponId === requestedCouponId && prevPaymentActiveReservation,
        );

        let totals = computeFixedCouponTotals(originalCentavos, 0);
        let evaluatedCoupon = null;
        if (requestedCouponId) {
          evaluatedCoupon = evaluateCouponForDistance({
            coupon: couponSnapshot && couponSnapshot.exists ? couponSnapshot.data() : null,
            distanceLabel: registration.distance,
            originalCentavos,
            todayManila,
            isOnlinePayment: true,
            alreadyReservedByCaller: holdingSameCoupon,
          });
          if (!evaluatedCoupon.ok) {
            throw new HttpError(evaluatedCoupon.status, evaluatedCoupon.message, 0, evaluatedCoupon.code);
          }
          totals = evaluatedCoupon.totals;
          appliedCouponCode = evaluatedCoupon.code;
        }
        checkoutAmount = totals.finalCentavos;

        const freshPending =
          pending &&
          pending.status === 'pending' &&
          currentMs - new Date(pending.createdAt || 0).getTime() < PENDING_REUSE_WINDOW_MS &&
          pending.registration?.distance === registration.distance &&
          pending.registration?.entryCategory === registration.entryCategory &&
          (pending.couponCode || null) === (appliedCouponCode || null) &&
          Boolean(pending.passOnFees) === passOnFees &&
          (!pending.returnOrigin || pending.returnOrigin === returnOrigin) &&
          pending.amount === totals.finalCentavos;
        if (freshPending && pending.checkoutUrl && pending.paymentId && !totals.isFreeComp) {
          reusable = { paymentId: pending.paymentId, checkoutUrl: pending.checkoutUrl };
          return;
        }

        const nowIso = new Date(currentMs).toISOString();

        // Release any superseded reservation from an earlier unpaid checkout attempt.
        if (prevPaymentActiveReservation && prevCouponId !== requestedCouponId) {
          if (prevCouponRef && prevCouponSnapshot && prevCouponSnapshot.exists) {
            const prevUsed = Number(prevCouponSnapshot.data().usedCount || 0);
            transaction.update(prevCouponRef, {
              usedCount: Math.max(0, prevUsed - 1),
              updatedAt: nowIso,
            });
          }
          if (prevPaymentRef && prevPaymentSnapshot && prevPaymentSnapshot.exists) {
            transaction.update(prevPaymentRef, {
              couponConsumed: false,
              status: 'expired',
              updatedAt: nowIso,
            });
          }
        } else if (holdingSameCoupon && prevPaymentRef && prevPaymentSnapshot && prevPaymentSnapshot.exists) {
          transaction.update(prevPaymentRef, {
            couponConsumed: false,
            status: 'expired',
            updatedAt: nowIso,
          });
        }

        if (couponRef && evaluatedCoupon && !holdingSameCoupon) {
          transaction.update(couponRef, {
            usedCount: evaluatedCoupon.usedCount + 1,
            updatedAt: nowIso,
          });
        }

        const couponRecordFields = evaluatedCoupon
          ? {
              couponId: evaluatedCoupon.couponId,
              couponCode: evaluatedCoupon.code,
              originalAmountCentavos: totals.originalCentavos,
              discountCentavos: totals.discountCentavos,
              couponConsumed: true,
            }
          : {};

        if (totals.isFreeComp && evaluatedCoupon) {
          const next = Number(counterSnapshot && counterSnapshot.exists ? counterSnapshot.data().count : 0) + 1;
          const bibNumber = `${bibPrefix(distance.km, registration.entryCategory)}-${String(next).padStart(3, '0')}`;
          const registrationId = `${decoded.uid}_${registration.raceId}`;
          const runnerRecord = buildRunnerRecord({
            uid: decoded.uid,
            raceId: registration.raceId,
            registration,
            bibNumber,
            createdAt: nowIso,
            paymentFields: {
              paymentStatus: 'paid',
              paymentId,
              paymentMethod: 'coupon',
              amountCentavos: 0,
              paymentAmount: 0,
              originalAmountCentavos: totals.originalCentavos,
              originalAmount: totals.originalAmount,
              discountCentavos: totals.discountCentavos,
              discountAmount: totals.discountAmount,
              couponCode: evaluatedCoupon.code,
              paymentPaidAt: nowIso,
            },
          });
          const compRecord = {
            paymentId,
            uid: decoded.uid,
            raceId: registration.raceId,
            raceName: race.name,
            km: distance.km,
            amount: 0,
            currency: 'PHP',
            passOnFees: false,
            status: 'paid',
            paymentMethod: 'coupon',
            paidAt: nowIso,
            registrationId,
            registration,
            ...couponRecordFields,
            createdAt: nowIso,
            updatedAt: nowIso,
          };
          transaction.set(counterRef, { count: next, raceId: registration.raceId }, { merge: true });
          transaction.set(runnerRef, runnerRecord);
          transaction.set(paymentRef, compRecord);
          transaction.set(pendingRef, compRecord);
          compResult = {
            compCompleted: true,
            paymentId,
            registrationId,
            bibNumber,
            amount: 0,
            couponCode: evaluatedCoupon.code,
            originalAmount: totals.originalAmount,
            discountAmount: totals.discountAmount,
            registration: runnerRecord,
          };
          return;
        }

        const record = {
          paymentId,
          uid: decoded.uid,
          raceId: registration.raceId,
          raceName: race.name,
          km: distance.km,
          amount: totals.finalCentavos,
          currency: 'PHP',
          passOnFees,
          returnOrigin,
          status: 'creating',
          registration,
          ...couponRecordFields,
          createdAt: nowIso,
        };
        transaction.set(paymentRef, record);
        transaction.set(pendingRef, { ...record, status: 'creating' });
      });
    } catch (error) {
      if (error instanceof HttpError || error instanceof GuardError) {
        return sendGuardError(response, error);
      }
      console.error('Checkout reservation transaction failed', { uid: decoded.uid, raceId: registration.raceId, code: error?.code || 'internal' });
      return sendJson(response, 500, { error: 'Unable to start checkout right now. Please try again.' });
    }

    if (reusable) return sendJson(response, 200, reusable);
    if (compResult) return sendJson(response, 200, compResult);

    try {
      const secretKey = normalizeSecret(getPaymongoSecretKey());
      if (!secretKey) {
        throw new Error('PayMongo secret key is not configured.');
      }
      const lineItemName = appliedCouponCode
        ? `${race.name}: ${registration.distance} (Coupon ${appliedCouponCode})`
        : `${race.name}: ${registration.distance}`;
      const billingEmail = typeof decoded.email === 'string' ? decoded.email.trim() : '';
      const billingPhone = typeof registration.emergencyContactPhone === 'string'
        ? registration.emergencyContactPhone.trim()
        : '';
      const billing = {
        name: registration.fullName,
        ...(isValidEmailAddress(billingEmail) ? { email: billingEmail } : {}),
        ...(billingPhone ? { phone: billingPhone } : {}),
      };
      const paymentMethodTypes = resolvePaymentMethodTypes(getPaymentMethodTypes());
      const paymongoResponse = await fetchImpl('https://api.paymongo.com/v2/checkout_sessions', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${secretKey}:`).toString('base64')}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': paymentId,
        },
        body: JSON.stringify({
          data: {
            attributes: {
              billing,
              description: lineItemName,
              line_items: [{ name: lineItemName, amount: checkoutAmount, currency: 'PHP', quantity: 1 }],
              payment_method_types: paymentMethodTypes,
              reference_number: paymentId,
              success_url: `${returnOrigin}/?payment=${encodeURIComponent(paymentId)}`,
              cancel_url: `${returnOrigin}/?payment=${encodeURIComponent(paymentId)}&payment_status=cancelled`,
              send_email_receipt: true,
              show_description: true,
              show_line_items: true,
              ...(passOnFees ? { pass_on_fees: true } : {}),
            },
          },
        }),
        signal: AbortSignal.timeout(15000),
      });
      const result = await paymongoResponse.json().catch(() => ({}));
      const checkoutUrl = result?.data?.attributes?.checkout_url;
      if (!paymongoResponse.ok || !checkoutUrl) {
        const firstErr = result?.errors?.[0];
        const detail = firstErr?.detail || 'PayMongo did not create a checkout session.';
        throw new PaymongoApiError(detail, {
          httpStatus: paymongoResponse.status,
          paymongoCode: firstErr?.code || '',
          paymongoPointer: firstErr?.source?.pointer || '',
        });
      }
      const checkoutSessionId = result.data.id;
      const updatedIso = new Date(now()).toISOString();
      await Promise.all([
        paymentRef.update({ status: 'pending', checkoutSessionId, checkoutUrl, updatedAt: updatedIso }),
        pendingRef.update({ status: 'pending', checkoutSessionId, checkoutUrl, updatedAt: updatedIso }),
      ]);
      return sendJson(response, 200, { paymentId, checkoutUrl });
    } catch (error) {
      console.error('PayMongo checkout creation failed', {
        paymentId,
        httpStatus: error?.httpStatus || 0,
        paymongoCode: error?.paymongoCode || '',
        paymongoPointer: error?.paymongoPointer || '',
        message: error.message,
      });
      const failedIso = new Date(now()).toISOString();
      try {
        if (couponRef) {
          await db.runTransaction(async (transaction) => {
            const [paymentSnap, couponSnap] = await Promise.all([
              transaction.get(paymentRef),
              transaction.get(couponRef),
            ]);
            if (paymentSnap.exists && paymentSnap.data().couponConsumed === true && couponSnap.exists) {
              const currentUsed = Number(couponSnap.data().usedCount || 0);
              transaction.update(couponRef, {
                usedCount: Math.max(0, currentUsed - 1),
                updatedAt: failedIso,
              });
            }
            transaction.update(paymentRef, {
              status: 'failed',
              failureReason: 'checkout_creation_failed',
              couponConsumed: false,
              updatedAt: failedIso,
            });
            transaction.update(pendingRef, {
              status: 'failed',
              couponConsumed: false,
              updatedAt: failedIso,
            });
          });
        } else {
          await Promise.all([
            paymentRef
              .update({ status: 'failed', failureReason: 'checkout_creation_failed', updatedAt: failedIso })
              .catch((cleanupErr) => console.warn('Payment failure record update failed', { paymentId, code: cleanupErr?.code || 'unknown' })),
            pendingRef
              .update({ status: 'failed', updatedAt: failedIso })
              .catch((cleanupErr) => console.warn('Pending registration failure update failed', { paymentId, code: cleanupErr?.code || 'unknown' })),
          ]);
        }
      } catch (cleanupErr) {
        console.warn('Payment failure cleanup transaction failed', { paymentId, code: cleanupErr?.code || 'unknown' });
      }
      return sendJson(response, 502, { error: 'Unable to open secure checkout. Please try again.' });
    }
  }

  async function createManualRegistration(request, response) {
    let decoded;
    let registration;
    let requestedCouponCode;
    let paymentReference = '';
    try {
      await verifyAppCheckRequest(request, { admin, mode: appCheckMode });
      assertHumanFormSignals(request.body);
      decoded = await requireUser(request, 'personal.register');
      const clientIp = extractClientIp(request);
      const secret = getRateLimitSecret();
      await Promise.all([
        enforceRateLimit({
          db,
          secret,
          namespace: 'pay_man_u',
          identifier: decoded.uid,
          limit: 8,
          windowMs: 15 * 60 * 1000,
          message: 'Too many registration attempts. Please wait a few minutes before retrying.',
          penaltyMultiplier: 1.5,
          now,
        }),
        enforceRateLimit({
          db,
          secret,
          namespace: 'pay_man_i',
          identifier: clientIp,
          limit: 30,
          windowMs: 60 * 60 * 1000,
          message: 'Too many registration attempts from this network. Please try again later.',
          penaltyMultiplier: 1.5,
          now,
        }),
      ]);
      registration = registrationFromRequest(request.body?.registration);
      const rawCoupon =
        typeof request.body?.couponCode === 'string'
          ? request.body.couponCode
          : typeof request.body?.registration?.couponCode === 'string'
            ? request.body.registration.couponCode
            : '';
      requestedCouponCode = normalizeCouponCode(rawCoupon);
      if (!requestedCouponCode) {
        throw new HttpError(400, 'Enter a valid coupon code (3 to 32 letters, numbers, hyphens, or underscores).', 0, 'coupon_invalid');
      }
      paymentReference = safeText(request.body?.paymentReference, 100, 'Payment reference', false).toUpperCase();
    } catch (error) {
      if (error instanceof GuardError || error instanceof HttpError) {
        return sendGuardError(response, error);
      }
      console.error('Manual registration precheck failed', { code: error?.code || 'internal' });
      return sendJson(response, 500, { error: 'Unable to complete registration right now. Please try again.' });
    }

    const raceRef = db.doc(`races/${registration.raceId}`);
    let race;
    try {
      const raceSnapshot = await raceRef.get();
      if (!raceSnapshot.exists) throw new HttpError(400, 'This race is no longer available.');
      race = raceSnapshot.data();
      if (race.registrationRedirectEnabled === true) {
        throw new HttpError(400, 'Registration for this race uses an external link.');
      }
      if (
        race.registrationOpen === false ||
        race.isMysteryRace === true ||
        race.onlinePaymentEnabled ||
        !race.manualPaymentEnabled
      ) {
        throw new HttpError(400, 'Manual payment registration is not enabled for this race.');
      }
      if (race.registrationCloseDate && race.registrationCloseDate < manilaDateToday(now())) {
        throw new HttpError(400, 'Registration for this race has closed.');
      }
      const distance = (race.distances || []).find((item) => item.label === registration.distance);
      const parsedOriginalCentavos = distance ? pesosToCentavos(distance.price) : null;
      if (!distance || parsedOriginalCentavos === null || parsedOriginalCentavos <= 0) {
        throw new HttpError(400, 'Choose a paid race distance configured by the organizer.');
      }
      const allowedEntries = Array.isArray(race.entryCategories) && race.entryCategories.length
        ? race.entryCategories
        : ['solo'];
      if (!allowedEntries.includes(registration.entryCategory)) {
        throw new HttpError(400, 'This entry category is unavailable for the selected race.');
      }
    } catch (error) {
      if (error instanceof HttpError) {
        return sendJson(response, error.status, { error: error.message });
      }
      console.error('Manual registration race validation failed', { raceId: registration.raceId, code: error?.code || 'internal' });
      return sendJson(response, 500, { error: 'Unable to validate this race right now. Please try again.' });
    }

    const distance = race.distances.find((item) => item.label === registration.distance);
    const originalCentavos = pesosToCentavos(distance.price);
    const currentMs = now();
    const todayManila = manilaDateToday(currentMs);
    const nowIso = new Date(currentMs).toISOString();
    const docId = couponDocId(registration.distance, requestedCouponCode);
    const runnerRef = db.doc(`runners/${decoded.uid}_${registration.raceId}`);
    const couponRef = db.doc(`races/${registration.raceId}/coupons/${docId}`);
    const counterRef = db.doc(`bibCounters/${counterIdFor(registration.raceId, registration.distance, registration.entryCategory)}`);

    try {
      const outcome = await db.runTransaction(async (transaction) => {
        const [runnerSnapshot, couponSnapshot, counterSnapshot] = await Promise.all([
          transaction.get(runnerRef),
          transaction.get(couponRef),
          transaction.get(counterRef),
        ]);

        if (runnerSnapshot.exists) {
          const existing = runnerSnapshot.data();
          const sameCoupon = existing.couponCode === requestedCouponCode && existing.distance === registration.distance;
          const sameReplay =
            sameCoupon &&
            ((existing.paymentMethod === 'coupon' && existing.paymentAmount === 0) ||
              (existing.paymentMethod === 'manual' && existing.paymentReference === paymentReference));
          if (sameReplay) {
            return { registration: existing, replayed: true };
          }
          throw new HttpError(409, 'You are already registered for this race.');
        }

        const evaluated = evaluateCouponForDistance({
          coupon: couponSnapshot.exists ? couponSnapshot.data() : null,
          distanceLabel: registration.distance,
          originalCentavos,
          todayManila,
          isOnlinePayment: false,
        });
        if (!evaluated.ok) {
          throw new HttpError(evaluated.status, evaluated.message, 0, evaluated.code);
        }

        const { totals } = evaluated;
        if (!totals.isFreeComp && paymentReference.length < 4) {
          throw new HttpError(400, 'Enter the payment reference number from your GCash or bank transaction.');
        }

        const next = Number(counterSnapshot.exists ? counterSnapshot.data().count : 0) + 1;
        const bibNumber = `${bibPrefix(distance.km, registration.entryCategory)}-${String(next).padStart(3, '0')}`;
        const couponPaymentId = `coupon_${currentMs}_${crypto.randomBytes(6).toString('hex')}`;
        const paymentFields = totals.isFreeComp
          ? {
              paymentStatus: 'paid',
              paymentId: couponPaymentId,
              paymentMethod: 'coupon',
              amountCentavos: 0,
              paymentAmount: 0,
              originalAmountCentavos: totals.originalCentavos,
              originalAmount: totals.originalAmount,
              discountCentavos: totals.discountCentavos,
              discountAmount: totals.discountAmount,
              couponCode: evaluated.code,
              paymentPaidAt: nowIso,
            }
          : {
              paymentStatus: 'pending',
              paymentMethod: 'manual',
              amountCentavos: totals.finalCentavos,
              paymentAmount: totals.finalAmount,
              originalAmountCentavos: totals.originalCentavos,
              originalAmount: totals.originalAmount,
              discountCentavos: totals.discountCentavos,
              discountAmount: totals.discountAmount,
              couponCode: evaluated.code,
              paymentReference,
            };

        const runnerRecord = buildRunnerRecord({
          uid: decoded.uid,
          raceId: registration.raceId,
          registration,
          bibNumber,
          createdAt: nowIso,
          paymentFields,
        });

        transaction.update(couponRef, {
          usedCount: evaluated.usedCount + 1,
          updatedAt: nowIso,
        });
        transaction.set(counterRef, { count: next, raceId: registration.raceId }, { merge: true });
        transaction.set(runnerRef, runnerRecord);
        return { registration: runnerRecord, replayed: false };
      });

      return sendJson(response, 200, outcome);
    } catch (error) {
      if (error instanceof HttpError || error instanceof GuardError) {
        return sendGuardError(response, error);
      }
      console.error('Manual registration transaction failed', { uid: decoded.uid, raceId: registration.raceId, code: error?.code || 'internal' });
      return sendJson(response, 500, { error: 'Unable to complete registration right now. Please try again.' });
    }
  }

  async function getStatus(request, response, paymentId) {
    try {
      await verifyAppCheckRequest(request, { admin, mode: appCheckMode });
      const decoded = await requireUser(request);
      await enforceRateLimit({
        db,
        secret: getRateLimitSecret(),
        namespace: 'pay_stat_u',
        identifier: decoded.uid,
        limit: 45,
        windowMs: 10 * 60 * 1000,
        message: 'Too many payment status checks. Please wait a moment before refreshing.',
        memoryOnly: true,
        now,
      });
      const paymentSnapshot = await db.doc(`payments/${paymentId}`).get();
      if (!paymentSnapshot.exists || paymentSnapshot.data().uid !== decoded.uid) {
        return sendJson(response, 404, { error: 'Payment not found.' });
      }
      return sendJson(response, 200, publicPayment(paymentSnapshot.data()));
    } catch (error) {
      if (error instanceof GuardError || error instanceof HttpError) {
        return sendGuardError(response, error);
      }
      console.error('Payment status lookup failed', { paymentId, code: error?.code || 'internal' });
      return sendJson(response, 500, { error: 'Unable to check payment status right now.' });
    }
  }

  async function handleWebhook(request, response) {
    const clientIp = extractClientIp(request);
    if (!verifyWebhookSignature(request)) {
      try {
        await enforceRateLimit({
          db,
          secret: getRateLimitSecret(),
          namespace: 'pay_wh_bad',
          identifier: clientIp,
          limit: 20,
          windowMs: 5 * 60 * 1000,
          message: 'Too many invalid webhook signatures.',
          memoryOnly: true,
          penaltyMultiplier: 2,
          now,
        });
      } catch (error) {
        return sendGuardError(response, error);
      }
      return sendJson(response, 401, { error: 'Invalid webhook signature.' });
    }

    const event = request.body?.data?.attributes;
    if (event?.type !== 'checkout_session.payment.paid') {
      return sendJson(response, 200, { received: true });
    }
    const checkoutSession = event.data;
    const checkoutAttributes = checkoutSession?.attributes || {};
    const paymentId = checkoutAttributes.reference_number;
    if (typeof paymentId !== 'string' || !paymentId.startsWith('pay_')) {
      return sendJson(response, 200, { received: true });
    }

    const paymentRef = db.doc(`payments/${paymentId}`);
    try {
      await db.runTransaction(async (transaction) => {
        const paymentSnapshot = await transaction.get(paymentRef);
        if (!paymentSnapshot.exists) {
          throw new HttpError(400, 'Unknown payment reference.');
        }
        const payment = paymentSnapshot.data();
        if (payment.status === 'paid') return;
        if (payment.checkoutSessionId && payment.checkoutSessionId !== checkoutSession.id) {
          throw new HttpError(400, 'Checkout session does not match payment reference.');
        }

        const paidPayment = checkoutAttributes.payments?.find((entry) => entry?.attributes?.status === 'paid');
        if (!paidPayment) {
          throw new HttpError(400, 'No paid payment entry was attached to this checkout session.');
        }
        const paidAmount = Number(paidPayment?.attributes?.amount);
        const paidCurrency = String(paidPayment?.attributes?.currency || '').toUpperCase();
        const expectedCurrency = String(payment.currency || 'PHP').toUpperCase();
        const validAmount = payment.passOnFees
          ? Number.isInteger(paidAmount) && paidAmount >= payment.amount
          : Number.isInteger(paidAmount) && paidAmount === payment.amount;
        if (!validAmount || paidCurrency !== expectedCurrency) {
          throw new HttpError(400, 'Paid amount or currency does not match payment record.');
        }

        const registration = payment.registration;
        const runnerRef = db.doc(`runners/${payment.uid}_${payment.raceId}`);
        const pendingRef = db.doc(`pendingRegistrations/${payment.uid}_${payment.raceId}`);
        const counterRef = db.doc(
          `bibCounters/${counterIdFor(payment.raceId, registration.distance, registration.entryCategory)}`,
        );
        const [runnerSnapshot, counterSnapshot] = await Promise.all([
          transaction.get(runnerRef),
          transaction.get(counterRef),
        ]);
        if (runnerSnapshot.exists && runnerSnapshot.data().paymentId !== paymentId) {
          throw new HttpError(409, 'Registration already exists for this runner.');
        }
        const next = Number(counterSnapshot.exists ? counterSnapshot.data().count : 0) + 1;
        const bibNumber = `${bibPrefix(payment.km, registration.entryCategory)}-${String(next).padStart(3, '0')}`;
        const paidAt = new Date(now()).toISOString();
        const paymentMethod = paidPayment?.attributes?.source?.type || 'paymongo';

        transaction.set(counterRef, { count: next, raceId: payment.raceId }, { merge: true });
        transaction.set(
          runnerRef,
          buildRunnerRecord({
            uid: payment.uid,
            raceId: payment.raceId,
            registration,
            bibNumber,
            createdAt: paidAt,
            paymentFields: {
              paymentStatus: 'paid',
              paymentId,
              paymentMethod,
              amountCentavos: payment.amount,
              paymentAmount: payment.amount / 100,
              ...(payment.couponCode
                ? {
                    couponCode: payment.couponCode,
                    originalAmountCentavos: payment.originalAmountCentavos,
                    originalAmount: payment.originalAmountCentavos / 100,
                    discountCentavos: payment.discountCentavos,
                    discountAmount: payment.discountCentavos / 100,
                  }
                : {}),
              paymentPaidAt: paidAt,
            },
          }),
          { merge: true },
        );
        transaction.set(
          paymentRef,
          {
            status: 'paid',
            paymentMethod,
            paidAt,
            registrationId: `${payment.uid}_${payment.raceId}`,
            updatedAt: paidAt,
          },
          { merge: true },
        );
        transaction.set(
          pendingRef,
          {
            status: 'paid',
            paymentId,
            registrationId: `${payment.uid}_${payment.raceId}`,
            updatedAt: paidAt,
          },
          { merge: true },
        );
      });
    } catch (error) {
      if (error instanceof HttpError) {
        console.warn('PayMongo webhook rejected', { paymentId, status: error.status, code: error.code });
        return sendJson(response, error.status, { error: error.message });
      }
      console.error('PayMongo webhook processing failed', { paymentId, code: error?.code || 'internal' });
      return sendJson(response, 500, { error: 'Webhook processing failed.' });
    }

    return sendJson(response, 200, { received: true });
  }

  return async function handlePaymentsRequest(request, response) {
    applyApiSecurityHeaders(response);
    const requestId = resolveRequestId(request, response);
    const path = (request.path || '/').replace(/\/+$/, '') || '/';
    const cors = setScopedCors(request, response, {
      allowedOrigins: getPaymentsAllowedOrigins(),
      methods: 'GET, POST, OPTIONS',
    });
    if (request.method === 'OPTIONS') return response.status(cors.hasOrigin && !cors.originAllowed ? 403 : 204).send('');
    if (path !== '/webhooks/paymongo' && cors.hasOrigin && !cors.originAllowed) {
      logSecurityEvent({ event: 'cors_origin_rejected', decision: 'deny', route: path, requestId, status: 403, code: 'cors_origin_denied', ipBucket: extractClientIp(request) });
      return sendJson(response, 403, { error: 'Origin is not allowed.' });
    }
    if (
      request.method === 'POST' &&
      (!request.is('application/json') ||
        (request.rawBody?.length || 0) > 65536 ||
        !request.body ||
        typeof request.body !== 'object' ||
        Array.isArray(request.body))
    ) {
      return sendJson(response, 400, { error: 'Invalid request.' });
    }
    if (request.method === 'POST' && path !== '/webhooks/paymongo') {
      try {
        request.body = stripPrototypePollution(request.body);
      } catch (err) {
        return sendGuardError(response, err);
      }
    }
    if (request.method === 'GET' && path === '/health') {
      const configured = Boolean(
        normalizeSecret(getPaymongoSecretKey()) && normalizeSecret(getPaymongoWebhookSecret()),
      );
      return sendJson(response, 200, { ok: true, configured });
    }
    if (request.method === 'POST' && path === '/coupons/preview') return previewCoupon(request, response);
    if (request.method === 'POST' && path === '/checkout') return createCheckout(request, response);
    if (request.method === 'POST' && path === '/manual-register') return createManualRegistration(request, response);
    if (request.method === 'POST' && path === '/webhooks/paymongo') return handleWebhook(request, response);
    const statusMatch = request.method === 'GET' && path.match(/^\/payments\/(pay_[a-zA-Z0-9_]+)$/);
    if (statusMatch) return getStatus(request, response, statusMatch[1]);
    return sendJson(response, 404, { error: 'Route not found.' });
  };
}

module.exports = {
  createPaymentsApp,
  getPaymentsAllowedOrigins,
  HttpError,
};
