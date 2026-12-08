import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildScheduledIsoFromRaceDate,
  computeCutoffMinutesFromTimes,
  formatDistanceClockTime,
  formatDistanceScheduleSummary,
  formatDurationHoursMinutes,
  isOvernightDistanceWindow,
  isValidClockTimeHm,
} from '../src/lib/distanceSchedule.ts';

test('validates HH:mm clock strings and formats 12-hour display labels', () => {
  assert.equal(isValidClockTimeHm('00:00'), true);
  assert.equal(isValidClockTimeHm('23:59'), true);
  assert.equal(isValidClockTimeHm('24:00'), false);
  assert.equal(isValidClockTimeHm('5:00'), false);
  assert.equal(isValidClockTimeHm(''), false);

  assert.equal(formatDistanceClockTime('00:00'), '12:00 AM');
  assert.equal(formatDistanceClockTime('05:30'), '5:30 AM');
  assert.equal(formatDistanceClockTime('12:00'), '12:00 PM');
  assert.equal(formatDistanceClockTime('16:00'), '4:00 PM');
  assert.equal(formatDistanceClockTime('23:00'), '11:00 PM');
  assert.equal(formatDistanceClockTime('invalid'), '');
});

test('computes same-day and overnight cutoff minutes per distance', () => {
  // Same-day: 12:00 AM -> 4:00 PM = 16 hours (960 min)
  assert.equal(isOvernightDistanceWindow('00:00', '16:00'), false);
  assert.equal(computeCutoffMinutesFromTimes('00:00', '16:00'), 960);
  assert.equal(formatDurationHoursMinutes(960), '16h');

  // Same-day with minutes: 5:15 AM -> 9:45 AM = 4h 30m (270 min)
  assert.equal(computeCutoffMinutesFromTimes('05:15', '09:45'), 270);
  assert.equal(formatDurationHoursMinutes(270), '4h 30m');

  // Overnight trail ultra: 11:00 PM -> 4:00 PM next day = 17 hours (1020 min)
  assert.equal(isOvernightDistanceWindow('23:00', '16:00'), true);
  assert.equal(computeCutoffMinutesFromTimes('23:00', '16:00'), 1020);
  assert.equal(formatDurationHoursMinutes(1020), '17h');
});

test('builds scheduled wave ISO timestamps and distance schedule summaries', () => {
  const iso = buildScheduledIsoFromRaceDate('2026-12-06', '05:30');
  assert.ok(iso);
  const parsed = new Date(iso);
  assert.equal(Number.isNaN(parsed.getTime()), false);
  assert.equal(parsed.getFullYear(), 2026);
  assert.equal(parsed.getMonth(), 11);
  assert.equal(parsed.getDate(), 6);
  assert.equal(parsed.getHours(), 5);
  assert.equal(parsed.getMinutes(), 30);

  assert.equal(buildScheduledIsoFromRaceDate('bad-date', '05:30'), undefined);
  assert.equal(buildScheduledIsoFromRaceDate('2026-12-06', 'bad-time'), undefined);

  assert.equal(
    formatDistanceScheduleSummary({ startTime: '00:00', finishTime: '16:00' }),
    '12:00 AM - 4:00 PM',
  );
  assert.equal(formatDistanceScheduleSummary({ startTime: '05:00' }), 'Start 5:00 AM');
  assert.equal(formatDistanceScheduleSummary({ finishTime: '18:00' }), 'Finish 6:00 PM');
  assert.equal(formatDistanceScheduleSummary({}), undefined);
});
