import assert from 'node:assert/strict';
import test from 'node:test';
import { parsePaymentReturnParams, stripPaymentReturnParamsFromUrl } from '../src/lib/paymentReturn';

test('parsePaymentReturnParams parses valid payment return query and cancel status', () => {
  assert.deepEqual(parsePaymentReturnParams('?payment=pay_1795000000000_abcdef123456'), {
    paymentId: 'pay_1795000000000_abcdef123456',
    cancelled: false,
  });

  assert.deepEqual(parsePaymentReturnParams('?payment=pay_1795000000000_abcdef123456&payment_status=cancelled'), {
    paymentId: 'pay_1795000000000_abcdef123456',
    cancelled: true,
  });
});

test('parsePaymentReturnParams rejects invalid or unsafe payment IDs', () => {
  assert.deepEqual(parsePaymentReturnParams(''), { paymentId: null, cancelled: false });
  assert.deepEqual(parsePaymentReturnParams('?payment=../evil'), { paymentId: null, cancelled: false });
  assert.deepEqual(parsePaymentReturnParams('?payment=not_a_pay_id&payment_status=cancelled'), {
    paymentId: null,
    cancelled: false,
  });
});

test('stripPaymentReturnParamsFromUrl removes payment and payment_status while preserving other params and hash', () => {
  assert.equal(
    stripPaymentReturnParamsFromUrl('https://racepulseph.com/?payment=pay_123&payment_status=cancelled&foo=1#events'),
    '/?foo=1#events',
  );
  assert.equal(
    stripPaymentReturnParamsFromUrl('https://racepulseph.com/?payment=pay_123'),
    '/',
  );
});
