import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeLocationError } from '../src/lib/routes/deviceGeolocation.ts';
import { formatAccuracy, resolveGeolocationFilterConfig } from '../src/lib/routes/useRunnerGeolocation.ts';

test('resolveGeolocationFilterConfig differentiates viewer and tracking profiles', () => {
  assert.deepEqual(resolveGeolocationFilterConfig('viewer'), {
    maxAccuracyM: 35,
    initialCoarseLimitM: 5000,
  });
  assert.deepEqual(resolveGeolocationFilterConfig('tracking'), {
    maxAccuracyM: 35,
    initialCoarseLimitM: 100,
  });
});

test('normalizeLocationError maps numeric, string, and disabled GPS messages cleanly', () => {
  assert.equal(normalizeLocationError({ code: 1, message: 'User denied' }).code, 1);
  assert.equal(
    normalizeLocationError({ code: 'OS-PLUG-GLOC-0003', message: 'Location permission denied' }).code,
    1,
  );
  assert.equal(normalizeLocationError('Timeout expired').code, 3);

  const disabled = normalizeLocationError({ message: 'Location services are not enabled' });
  assert.equal(disabled.code, 2);
  assert.match(disabled.message, /Turn on Location \(GPS\)/);

  assert.equal(normalizeLocationError(new Error('Unexpected failure')).code, 2);
});

test('formatAccuracy renders meters below 1 km and kilometers from 1 km up', () => {
  assert.equal(formatAccuracy(35), '±35 m');
  assert.equal(formatAccuracy(1250), '±1.3 km');
});
