import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCouponBatchOperations,
  computeFixedCouponTotals,
  couponDocId,
  normalizeCouponCode,
  pesosToCentavos,
  validateDistanceCouponDrafts,
} from '../src/lib/coupons';

test('normalizeCouponCode normalizes valid codes and rejects invalid characters or lengths', () => {
  assert.equal(normalizeCouponCode(' early_21k '), 'EARLY_21K');
  assert.equal(normalizeCouponCode('vip-2026'), 'VIP-2026');
  assert.equal(normalizeCouponCode('ab'), null);
  assert.equal(normalizeCouponCode('A'.repeat(33)), null);
  assert.equal(normalizeCouponCode('EARLY 21K'), null);
  assert.equal(normalizeCouponCode('DROP;TABLE'), null);
  assert.equal(normalizeCouponCode(''), null);
});

test('couponDocId creates deterministic Firestore-safe IDs per distance and code', () => {
  assert.equal(couponDocId('21K', 'early21k'), '21K__EARLY21K');
  assert.equal(couponDocId('5.5K', 'club-50'), '5_5K__CLUB-50');
  const id = couponDocId('42.195K Marathon Distance Label', 'A'.repeat(32));
  assert.ok(id.length <= 64);
  assert.match(id, /^[A-Z0-9_-]+$/);
});

test('pesosToCentavos converts exact decimal pesos into integer centavos without float drift', () => {
  assert.equal(pesosToCentavos('19.99'), 1999);
  assert.equal(pesosToCentavos(19.99), 1999);
  assert.equal(pesosToCentavos('1500'), 150000);
  assert.equal(pesosToCentavos('0.50'), 50);
  assert.equal(pesosToCentavos('0'), 0);
  assert.equal(pesosToCentavos('-10'), null);
  assert.equal(pesosToCentavos('10.999'), null);
  assert.equal(pesosToCentavos(Number.NaN), null);
  assert.equal(pesosToCentavos(Number.POSITIVE_INFINITY), null);
});

test('computeFixedCouponTotals calculates fixed peso discounts in integer centavos', () => {
  const partial = computeFixedCouponTotals(150_000, 30_000);
  assert.deepEqual(partial, {
    originalCentavos: 150_000,
    discountCentavos: 30_000,
    finalCentavos: 120_000,
    originalAmount: 1500,
    discountAmount: 300,
    finalAmount: 1200,
    isFreeComp: false,
  });

  const fullComp = computeFixedCouponTotals(150_000, 150_000);
  assert.equal(fullComp.finalCentavos, 0);
  assert.equal(fullComp.discountCentavos, 150_000);
  assert.equal(fullComp.isFreeComp, true);

  const capped = computeFixedCouponTotals(100_000, 150_000);
  assert.equal(capped.discountCentavos, 100_000);
  assert.equal(capped.finalCentavos, 0);
  assert.equal(capped.isFreeComp, true);
});

test('validateDistanceCouponDrafts enforces per-distance code uniqueness, price bounds, and online minimum', () => {
  const ok = validateDistanceCouponDrafts(
    [
      {
        id: 'd5',
        label: '5K',
        price: 800,
        coupons: [
          { id: 'c1', code: 'EARLYBIRD', discountAmount: '150', maxUses: '50', expiresAt: '2026-12-31', active: true },
        ],
      },
      {
        id: 'd21',
        label: '21K',
        price: 1500,
        coupons: [
          // Same code allowed on a different distance with its own fixed peso discount.
          { id: 'c2', code: 'EARLYBIRD', discountAmount: '300', maxUses: '', expiresAt: '', active: true },
          { id: 'c3', code: 'PACERFREE', discountAmount: '1500', maxUses: '5', expiresAt: '', active: true },
        ],
      },
    ],
    { onlinePaymentEnabled: true },
  );
  assert.equal(ok.ok, true);

  const dupSameDistance = validateDistanceCouponDrafts(
    [
      {
        id: 'd21',
        label: '21K',
        price: 1500,
        coupons: [
          { id: 'c1', code: 'early21', discountAmount: '100', maxUses: '', expiresAt: '', active: true },
          { id: 'c2', code: 'EARLY21', discountAmount: '200', maxUses: '', expiresAt: '', active: true },
        ],
      },
    ],
    { onlinePaymentEnabled: true },
  );
  assert.equal(dupSameDistance.ok, false);
  assert.match(dupSameDistance.error || '', /duplicate/i);

  const exceedsPrice = validateDistanceCouponDrafts(
    [
      {
        id: 'd5',
        label: '5K',
        price: 500,
        coupons: [{ id: 'c1', code: 'TOOBIG', discountAmount: '600', maxUses: '', expiresAt: '', active: true }],
      },
    ],
    { onlinePaymentEnabled: false },
  );
  assert.equal(exceedsPrice.ok, false);
  assert.match(exceedsPrice.error || '', /exceed/i);

  const subOnePesoOnline = validateDistanceCouponDrafts(
    [
      {
        id: 'd5',
        label: '5K',
        price: 500,
        coupons: [{ id: 'c1', code: 'ALMOSTFREE', discountAmount: '499.50', maxUses: '', expiresAt: '', active: true }],
      },
    ],
    { onlinePaymentEnabled: true },
  );
  assert.equal(subOnePesoOnline.ok, false);
  assert.match(subOnePesoOnline.error || '', /1\.00/);
});

test('buildCouponBatchOperations preserves existing usedCount on updates and deletes removed coupons', () => {
  const existing = [
    {
      id: '21K__EARLY21K',
      raceId: 'race_1',
      distanceId: 'd21',
      distanceLabel: '21K',
      code: 'EARLY21K',
      discountCentavos: 20_000,
      discountAmount: 200,
      active: true,
      maxUses: 50,
      usedCount: 12,
      expiresAt: null,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    },
    {
      id: '21K__OLDCLUB',
      raceId: 'race_1',
      distanceId: 'd21',
      distanceLabel: '21K',
      code: 'OLDCLUB',
      discountCentavos: 10_000,
      discountAmount: 100,
      active: true,
      maxUses: null,
      usedCount: 3,
      expiresAt: null,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    },
  ];

  const ops = buildCouponBatchOperations({
    raceId: 'race_1',
    existingCoupons: existing,
    distances: [
      {
        id: 'd21',
        label: '21K',
        price: 1500,
        coupons: [
          // Edited amount on existing coupon
          { id: 'c1', code: 'EARLY21K', discountAmount: '250', maxUses: '60', expiresAt: '2026-12-31', active: true },
          // Brand new coupon
          { id: 'c2', code: 'VIP300', discountAmount: '300', maxUses: '10', expiresAt: '', active: true },
        ],
      },
    ],
    nowIso: '2026-12-08T15:00:00.000Z',
  });

  assert.deepEqual(ops.deletes, ['21K__OLDCLUB']);
  assert.equal(ops.creates.length, 1);
  assert.equal(ops.creates[0].id, '21K__VIP300');
  assert.equal(ops.creates[0].usedCount, 0);
  assert.equal(ops.creates[0].discountCentavos, 30_000);

  assert.equal(ops.updates.length, 1);
  assert.equal(ops.updates[0].id, '21K__EARLY21K');
  assert.equal(ops.updates[0].patch.discountCentavos, 25_000);
  assert.equal('usedCount' in ops.updates[0].patch, false);
});
