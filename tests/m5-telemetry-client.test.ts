import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildDevE2eTelemetrySnapshot,
  detectClientPlatform,
  formatBytes,
  formatCompactCount,
  formatTelemetryTimestampPht,
  shouldSendThrottledHeartbeat,
  triggerPercent,
  triggerStatusLabel,
} from '../src/lib/telemetry/formatters';
import {
  createClientErrorThrottle,
  redactClientErrorMessage,
  sanitizeErrorRoute,
  shouldIgnoreRuntimeError,
} from '../src/lib/telemetry/errorReporter';

test('formatBytes formats byte sizes cleanly across B, KB, MB, and GB', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1_572_864), '1.5 MB');
  assert.equal(formatBytes(2_523_293_286), '2.35 GB');
  assert.equal(formatBytes(-50), '0 B');
  assert.equal(formatBytes(Number.NaN), '0 B');
});

test('formatCompactCount formats counts cleanly across units, K, and M', () => {
  assert.equal(formatCompactCount(0), '0');
  assert.equal(formatCompactCount(999), '999');
  assert.equal(formatCompactCount(1_240), '1.2K');
  assert.equal(formatCompactCount(5_000_000), '5.0M');

  const phtLabel = formatTelemetryTimestampPht('2026-11-25T08:00:00.000Z');
  assert.equal(phtLabel.includes('PHT'), true);
  assert.equal(phtLabel.includes('0000000'), false);
  assert.equal(formatTelemetryTimestampPht('not-a-date'), 'not-a-date');
});

test('triggerPercent and triggerStatusLabel bound percentages and map statuses cleanly', () => {
  assert.equal(triggerPercent(350, 500), 70);
  assert.equal(triggerPercent(10_000, 500), 999);
  assert.equal(triggerPercent(10, 0), 0);

  assert.equal(triggerStatusLabel('ok'), 'OK');
  assert.equal(triggerStatusLabel('watch'), 'Watch');
  assert.equal(triggerStatusLabel('scale'), 'Scale');
});

test('detectClientPlatform identifies Capacitor native platforms and web fallback', () => {
  assert.equal(detectClientPlatform('Mozilla/5.0 Android', true, 'android'), 'android');
  assert.equal(detectClientPlatform('Mozilla/5.0 iPhone', true, 'ios'), 'ios');
  assert.equal(detectClientPlatform('Mozilla/5.0 Windows', false, 'web'), 'web');
});

test('shouldSendThrottledHeartbeat enforces 15-minute cross-tab interval cleanly', () => {
  const intervalMs = 15 * 60 * 1000;
  const now = 1_700_000_000_000;
  assert.equal(shouldSendThrottledHeartbeat(null, now, intervalMs), true);
  assert.equal(shouldSendThrottledHeartbeat(0, now, intervalMs), true);
  assert.equal(shouldSendThrottledHeartbeat(Number.NaN, now, intervalMs), true);
  assert.equal(shouldSendThrottledHeartbeat(now - intervalMs + 5_000, now, intervalMs), false);
  assert.equal(shouldSendThrottledHeartbeat(now - intervalMs, now, intervalMs), true);
});

test('buildDevE2eTelemetrySnapshot returns deterministic non-empty snapshot with zero PII', () => {
  const snap = buildDevE2eTelemetrySnapshot();
  assert.equal(snap.onlineNow.total > 0, true);
  assert.equal(snap.triggers.length, 4);
  assert.equal(snap.rollups.dailySeries.length, 14);
  assert.equal(snap.firestore.collections.length > 0, true);

  const json = JSON.stringify(snap);
  assert.equal(json.includes('@'), false);
  assert.equal(/"(uid|email|ip)"\s*:/i.test(json), false);
  assert.equal(typeof snap.onlineNow.byWorkspace.socials, 'number');
});

test('errorReporter redacts PII/tokens, sanitizes routes, and throttles bursts cleanly', () => {
  const redacted = redactClientErrorMessage(
    'Failed for runner@example.com with Bearer eyJhbGciOiJIUzI1NiJ9.abc.def at https://racepulseph.com/run?token=secret123',
  );
  assert.equal(redacted.includes('runner@example.com'), false);
  assert.equal(redacted.includes('eyJhbGciOiJIUzI1NiJ9'), false);
  assert.equal(redacted.includes('secret123'), false);
  assert.equal(redacted.includes('[email-redacted]'), true);
  assert.equal(redacted.includes('Bearer [redacted]'), true);

  assert.equal(sanitizeErrorRoute('/runner/home?payment=paid#top'), '/runner/home');
  assert.equal(shouldIgnoreRuntimeError('ResizeObserver loop completed with undelivered notifications'), true);
  assert.equal(shouldIgnoreRuntimeError('Cannot read properties of undefined'), false);

  const throttle = createClientErrorThrottle(60_000, 2);
  assert.equal(throttle.canSend('Boundary|TypeError|/run', 1000), true);
  assert.equal(throttle.canSend('Boundary|TypeError|/run', 20_000), false);
  assert.equal(throttle.canSend('Boundary|RangeError|/run', 25_000), true);
  assert.equal(throttle.canSend('Boundary|Error|/home', 90_000), false);
});
