'use strict';

const COUPON_CODE_PATTERN = /^[A-Z0-9_-]{3,32}$/;
const DECIMAL_PESOS_PATTERN = /^\d+(?:\.\d{1,2})?$/;
const MAX_COUPON_DISCOUNT_CENTAVOS = 100_000_000;
const MIN_ONLINE_PAYABLE_CENTAVOS = 100;

function normalizeCouponCode(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toUpperCase();
  if (!COUPON_CODE_PATTERN.test(cleaned)) return null;
  return cleaned;
}

function sanitizeDistanceKey(distanceLabel) {
  const key = String(distanceLabel || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24);
  return key || 'DIST';
}

function couponDocId(distanceLabel, code) {
  const normalizedCode = normalizeCouponCode(code) || String(code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]+/g, '').slice(0, 32);
  return `${sanitizeDistanceKey(distanceLabel)}__${normalizedCode}`.slice(0, 64);
}

function pesosToCentavos(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) return null;
    const fixed = raw.toFixed(2);
    const parsed = pesosToCentavos(fixed);
    if (parsed === null || Math.abs(raw * 100 - parsed) > 1e-6) return null;
    return parsed;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || !DECIMAL_PESOS_PATTERN.test(trimmed)) return null;
  const [wholePart, fracPart = ''] = trimmed.split('.');
  const whole = Number(wholePart);
  const frac = Number(fracPart.padEnd(2, '0'));
  if (!Number.isSafeInteger(whole) || !Number.isSafeInteger(frac)) return null;
  const centavos = whole * 100 + frac;
  if (!Number.isSafeInteger(centavos) || centavos < 0 || centavos > MAX_COUPON_DISCOUNT_CENTAVOS) return null;
  return centavos;
}

function computeFixedCouponTotals(originalCentavos, couponDiscountCentavos) {
  const safeOriginal = Math.max(0, Math.round(originalCentavos));
  const safeDiscount = Math.max(0, Math.round(couponDiscountCentavos));
  const appliedDiscountCentavos = Math.min(safeOriginal, safeDiscount);
  const finalCentavos = safeOriginal - appliedDiscountCentavos;
  return {
    originalCentavos: safeOriginal,
    discountCentavos: appliedDiscountCentavos,
    finalCentavos,
    originalAmount: safeOriginal / 100,
    discountAmount: appliedDiscountCentavos / 100,
    finalAmount: finalCentavos / 100,
    isFreeComp: finalCentavos === 0,
  };
}

function evaluateCouponForDistance({
  coupon,
  distanceLabel,
  originalCentavos,
  todayManila,
  isOnlinePayment,
  alreadyReservedByCaller = false,
}) {
  if (!coupon || coupon.active !== true || coupon.distanceLabel !== distanceLabel) {
    return { ok: false, status: 404, code: 'coupon_invalid', message: 'This coupon code is invalid or not available for this distance.' };
  }
  if (coupon.expiresAt && typeof coupon.expiresAt === 'string' && coupon.expiresAt < todayManila) {
    return { ok: false, status: 400, code: 'coupon_expired', message: 'This coupon code has expired.' };
  }
  const discountCentavos = Number.isInteger(coupon.discountCentavos)
    ? coupon.discountCentavos
    : pesosToCentavos(coupon.discountAmount);
  if (!Number.isInteger(discountCentavos) || discountCentavos <= 0) {
    return { ok: false, status: 400, code: 'coupon_invalid', message: 'This coupon has an invalid discount amount.' };
  }
  const usedCount = Number.isInteger(coupon.usedCount) && coupon.usedCount >= 0 ? coupon.usedCount : 0;
  const maxUses = coupon.maxUses === null || coupon.maxUses === undefined ? null : Number(coupon.maxUses);
  if (maxUses !== null && (!Number.isInteger(maxUses) || maxUses < 1)) {
    return { ok: false, status: 400, code: 'coupon_invalid', message: 'This coupon configuration is invalid.' };
  }
  if (!alreadyReservedByCaller && maxUses !== null && usedCount >= maxUses) {
    return { ok: false, status: 409, code: 'coupon_exhausted', message: 'This coupon has reached its redemption limit.' };
  }
  const totals = computeFixedCouponTotals(originalCentavos, discountCentavos);
  if (isOnlinePayment && totals.finalCentavos > 0 && totals.finalCentavos < MIN_ONLINE_PAYABLE_CENTAVOS) {
    return {
      ok: false,
      status: 400,
      code: 'coupon_below_online_minimum',
      message: 'Discounted online total must be PHP 0.00 (free comp) or at least PHP 1.00.',
    };
  }
  return {
    ok: true,
    couponId: coupon.id || couponDocId(distanceLabel, coupon.code),
    code: coupon.code,
    usedCount,
    maxUses,
    totals,
  };
}

module.exports = {
  MIN_ONLINE_PAYABLE_CENTAVOS,
  computeFixedCouponTotals,
  couponDocId,
  evaluateCouponForDistance,
  normalizeCouponCode,
  pesosToCentavos,
  sanitizeDistanceKey,
};
