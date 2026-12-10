import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDaysToIsoDate,
  addMonths,
  buildMonthMatrix,
  formatDisplayDate,
  formatIsoDate,
  formatIsoDateTime,
  isDateOutOfRange,
  parseIsoDate,
  parseIsoDateTime,
} from '../src/lib/datePicker';

test('parseIsoDate validates real calendar dates and rejects impossible dates', () => {
  assert.deepEqual(parseIsoDate('2026-12-09'), { year: 2026, month0: 11, day: 9 });
  assert.deepEqual(parseIsoDate('2024-02-29'), { year: 2024, month0: 1, day: 29 });
  assert.equal(parseIsoDate('2026-02-29'), null);
  assert.equal(parseIsoDate('2026-02-30'), null);
  assert.equal(parseIsoDate('2026-13-01'), null);
  assert.equal(parseIsoDate('not-a-date'), null);
  assert.equal(parseIsoDate(''), null);
});

test('parseIsoDateTime and formatIsoDateTime round-trip minute and second precision without timezone shift', () => {
  const withoutSec = parseIsoDateTime('2026-12-09T05:30');
  assert.deepEqual(withoutSec, { year: 2026, month0: 11, day: 9, hour: 5, minute: 30, second: 0 });
  assert.equal(formatIsoDateTime(withoutSec!, false), '2026-12-09T05:30');

  const withSec = parseIsoDateTime('2026-12-09T05:30:45');
  assert.deepEqual(withSec, { year: 2026, month0: 11, day: 9, hour: 5, minute: 30, second: 45 });
  assert.equal(formatIsoDateTime(withSec!, true), '2026-12-09T05:30:45');

  assert.equal(parseIsoDateTime('2026-12-09T25:00'), null);
  assert.equal(parseIsoDateTime('2026-12-09T12:60'), null);
});

test('formatDisplayDate renders readable wall-clock labels for date and datetime modes', () => {
  assert.equal(formatDisplayDate('2026-12-09', 'date'), 'Dec 9, 2026');
  assert.equal(formatDisplayDate('2026-12-09T05:30', 'datetime', false), 'Dec 9, 2026 · 05:30');
  assert.equal(formatDisplayDate('2026-12-09T05:30:09', 'datetime', true), 'Dec 9, 2026 · 05:30:09');
  assert.equal(formatDisplayDate('', 'date'), '');
});

test('buildMonthMatrix always returns 42 aligned Sunday-Saturday cells', () => {
  const dec2026 = buildMonthMatrix(2026, 11);
  assert.equal(dec2026.length, 42);
  // Dec 1, 2026 is a Tuesday (index 2), so index 0 is Sun Nov 29, 2026.
  assert.equal(dec2026[0].dateKey, '2026-11-29');
  assert.equal(dec2026[0].inCurrentMonth, false);
  assert.equal(dec2026[2].dateKey, '2026-12-01');
  assert.equal(dec2026[2].inCurrentMonth, true);
  assert.equal(dec2026[32].dateKey, '2026-12-31');
  assert.equal(dec2026[32].inCurrentMonth, true);
  assert.equal(dec2026[33].dateKey, '2027-01-01');
  assert.equal(dec2026[33].inCurrentMonth, false);
});

test('addDaysToIsoDate, addMonths, and isDateOutOfRange handle year boundaries cleanly', () => {
  assert.equal(addDaysToIsoDate('2026-12-31', 1), '2027-01-01');
  assert.equal(addDaysToIsoDate('2027-01-01', -1), '2026-12-31');
  assert.deepEqual(addMonths(2026, 11, 1), { year: 2027, month0: 0 });
  assert.deepEqual(addMonths(2026, 0, -1), { year: 2025, month0: 11 });
  assert.equal(formatIsoDate(2026, 0, 5), '2026-01-05');

  assert.equal(isDateOutOfRange('2026-12-08', '2026-12-09', '2026-12-31'), true);
  assert.equal(isDateOutOfRange('2026-12-09', '2026-12-09', '2026-12-31'), false);
  assert.equal(isDateOutOfRange('2027-01-01', '2026-12-09', '2026-12-31'), true);
});
