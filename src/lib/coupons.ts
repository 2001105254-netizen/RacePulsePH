import type { RaceDistanceCoupon } from '../types';

const COUPON_CODE_PATTERN = /^[A-Z0-9_-]{3,32}$/;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DECIMAL_PESOS_PATTERN = /^\d+(?:\.\d{1,2})?$/;

export const MAX_COUPON_DISCOUNT_CENTAVOS = 100_000_000;
export const MAX_COUPON_USES = 100_000;
export const MIN_ONLINE_PAYABLE_CENTAVOS = 100;

export interface DistanceCouponDraft {
  id: string;
  code: string;
  discountAmount: string;
  maxUses: string;
  expiresAt: string;
  active: boolean;
  usedCount?: number;
  savedDocId?: string;
}

export interface FixedCouponTotals {
  originalCentavos: number;
  discountCentavos: number;
  finalCentavos: number;
  originalAmount: number;
  discountAmount: number;
  finalAmount: number;
  isFreeComp: boolean;
}

export function normalizeCouponCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toUpperCase();
  if (!COUPON_CODE_PATTERN.test(cleaned)) return null;
  return cleaned;
}

export function sanitizeDistanceKey(distanceLabel: string): string {
  const key = distanceLabel
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24);
  return key || 'DIST';
}

export function couponDocId(distanceLabel: string, code: string): string {
  const normalizedCode = normalizeCouponCode(code) || code.trim().toUpperCase().replace(/[^A-Z0-9_-]+/g, '').slice(0, 32);
  const distKey = sanitizeDistanceKey(distanceLabel);
  return `${distKey}__${normalizedCode}`.slice(0, 64);
}

export function pesosToCentavos(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) return null;
    const fixed = raw.toFixed(2);
    const parsedFromNum = pesosToCentavos(fixed);
    if (parsedFromNum === null) return null;
    if (Math.abs(raw * 100 - parsedFromNum) > 1e-6) return null;
    return parsedFromNum;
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

export function centavosToPesos(centavos: number): number {
  return Math.round(centavos) / 100;
}

export function isValidIsoDateYmd(value: string): boolean {
  const match = ISO_DATE_PATTERN.exec(value.trim());
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

export function computeFixedCouponTotals(
  originalCentavos: number,
  couponDiscountCentavos: number,
): FixedCouponTotals {
  const safeOriginal = Math.max(0, Math.round(originalCentavos));
  const safeDiscount = Math.max(0, Math.round(couponDiscountCentavos));
  const appliedDiscountCentavos = Math.min(safeOriginal, safeDiscount);
  const finalCentavos = safeOriginal - appliedDiscountCentavos;
  return {
    originalCentavos: safeOriginal,
    discountCentavos: appliedDiscountCentavos,
    finalCentavos,
    originalAmount: centavosToPesos(safeOriginal),
    discountAmount: centavosToPesos(appliedDiscountCentavos),
    finalAmount: centavosToPesos(finalCentavos),
    isFreeComp: finalCentavos === 0,
  };
}

export interface DistanceWithCouponsInput {
  id: string;
  label: string;
  price: number;
  coupons: DistanceCouponDraft[];
}

export function validateDistanceCouponDrafts(
  distances: readonly DistanceWithCouponsInput[],
  options: { onlinePaymentEnabled: boolean },
): { ok: true } | { ok: false; error: string } {
  for (const dist of distances) {
    const coupons = dist.coupons || [];
    if (coupons.length === 0) continue;
    const priceCentavos = pesosToCentavos(dist.price);
    if (priceCentavos === null || priceCentavos <= 0) {
      return {
        ok: false,
        error: `${dist.label}: set a distance price above ₱0 before adding discount coupons.`,
      };
    }
    const seenCodes = new Set<string>();
    for (const coupon of coupons) {
      const code = normalizeCouponCode(coupon.code);
      if (!code) {
        return {
          ok: false,
          error: `${dist.label}: coupon codes must be 3 to 32 characters using letters, numbers, hyphens, or underscores.`,
        };
      }
      if (seenCodes.has(code)) {
        return {
          ok: false,
          error: `${dist.label}: duplicate coupon code "${code}". Use unique codes per distance.`,
        };
      }
      seenCodes.add(code);

      const discountCentavos = pesosToCentavos(coupon.discountAmount);
      if (discountCentavos === null || discountCentavos <= 0) {
        return {
          ok: false,
          error: `${dist.label} (${code}): enter a fixed peso discount greater than ₱0.`,
        };
      }
      if (discountCentavos > priceCentavos) {
        return {
          ok: false,
          error: `${dist.label} (${code}): fixed discount cannot exceed the ₱${(priceCentavos / 100).toFixed(2)} distance fee.`,
        };
      }
      const totals = computeFixedCouponTotals(priceCentavos, discountCentavos);
      if (
        options.onlinePaymentEnabled &&
        totals.finalCentavos > 0 &&
        totals.finalCentavos < MIN_ONLINE_PAYABLE_CENTAVOS
      ) {
        return {
          ok: false,
          error: `${dist.label} (${code}): discounted online total must be ₱0.00 (free comp) or at least ₱1.00.`,
        };
      }
      const rawMaxUses = coupon.maxUses.trim();
      if (rawMaxUses) {
        const parsedMax = Number(rawMaxUses);
        if (!Number.isInteger(parsedMax) || parsedMax < 1 || parsedMax > MAX_COUPON_USES) {
          return {
            ok: false,
            error: `${dist.label} (${code}): max uses must be a whole number from 1 to ${MAX_COUPON_USES}.`,
          };
        }
      }
      const rawExpires = coupon.expiresAt.trim();
      if (rawExpires && !isValidIsoDateYmd(rawExpires)) {
        return {
          ok: false,
          error: `${dist.label} (${code}): expiry date must be a valid YYYY-MM-DD date.`,
        };
      }
    }
  }
  return { ok: true };
}

export interface CouponBatchUpdate {
  id: string;
  patch: {
    distanceId: string;
    discountCentavos: number;
    discountAmount: number;
    active: boolean;
    maxUses: number | null;
    expiresAt: string | null;
    updatedAt: string;
  };
}

export interface CouponBatchOperations {
  creates: RaceDistanceCoupon[];
  updates: CouponBatchUpdate[];
  deletes: string[];
}

export function buildCouponBatchOperations(input: {
  raceId: string;
  existingCoupons: readonly RaceDistanceCoupon[];
  distances: readonly DistanceWithCouponsInput[];
  nowIso: string;
}): CouponBatchOperations {
  const existingById = new Map<string, RaceDistanceCoupon>();
  for (const coupon of input.existingCoupons) {
    existingById.set(coupon.id, coupon);
  }

  const nextIds = new Set<string>();
  const creates: RaceDistanceCoupon[] = [];
  const updates: CouponBatchUpdate[] = [];

  for (const dist of input.distances) {
    for (const draft of dist.coupons || []) {
      const code = normalizeCouponCode(draft.code);
      const discountCentavos = pesosToCentavos(draft.discountAmount);
      if (!code || discountCentavos === null || discountCentavos <= 0) continue;
      const docId = couponDocId(dist.label, code);
      nextIds.add(docId);

      const rawMaxUses = draft.maxUses.trim();
      const maxUses = rawMaxUses ? Number(rawMaxUses) : null;
      const rawExpires = draft.expiresAt.trim();
      const expiresAt = rawExpires || null;
      const discountAmount = centavosToPesos(discountCentavos);

      const prior = existingById.get(docId);
      if (prior) {
        const changed =
          prior.distanceId !== dist.id ||
          prior.discountCentavos !== discountCentavos ||
          prior.discountAmount !== discountAmount ||
          prior.active !== draft.active ||
          (prior.maxUses ?? null) !== maxUses ||
          (prior.expiresAt ?? null) !== expiresAt;
        if (changed) {
          updates.push({
            id: docId,
            patch: {
              distanceId: dist.id,
              discountCentavos,
              discountAmount,
              active: draft.active,
              maxUses,
              expiresAt,
              updatedAt: input.nowIso,
            },
          });
        }
      } else {
        creates.push({
          id: docId,
          raceId: input.raceId,
          distanceId: dist.id,
          distanceLabel: dist.label,
          code,
          discountCentavos,
          discountAmount,
          active: draft.active,
          maxUses,
          usedCount: 0,
          expiresAt,
          createdAt: input.nowIso,
          updatedAt: input.nowIso,
        });
      }
    }
  }

  const deletes: string[] = [];
  for (const existing of input.existingCoupons) {
    if (!nextIds.has(existing.id)) {
      deletes.push(existing.id);
    }
  }

  return { creates, updates, deletes };
}
