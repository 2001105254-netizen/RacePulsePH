import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createDefaultScheduleSlot,
  formatWeeklySchedule,
  parseWeeklySchedule,
} from '../src/lib/clubs/schedule';

test('formatWeeklySchedule formats weekday presets, day pairs, lists, and multi-slots within 140 chars', () => {
  assert.equal(
    formatWeeklySchedule(
      [{ id: 's1', days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], time24: '05:30' }],
      'PHT',
    ),
    'Weekdays 05:30 AM PHT',
  );

  assert.equal(
    formatWeeklySchedule(
      [{ id: 's1', days: ['Sat', 'Sun'], time24: '05:00' }],
      'PHT',
    ),
    'Weekends 05:00 AM PHT',
  );

  assert.equal(
    formatWeeklySchedule(
      [{ id: 's1', days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], time24: '05:30' }],
      'PHT',
    ),
    'Daily 05:30 AM PHT',
  );

  assert.equal(
    formatWeeklySchedule(
      [{ id: 's1', days: ['Sat', 'Tue'], time24: '05:30' }],
      'PHT',
    ),
    'Tue & Sat 05:30 AM PHT',
  );

  assert.equal(
    formatWeeklySchedule(
      [{ id: 's1', days: ['Fri', 'Mon', 'Wed'], time24: '18:00' }],
      'PHT',
    ),
    'Mon, Wed & Fri 06:00 PM PHT',
  );

  assert.equal(
    formatWeeklySchedule(
      [
        { id: 's1', days: ['Tue', 'Thu'], time24: '18:00' },
        { id: 's2', days: ['Sat'], time24: '05:30' },
      ],
      'PHT',
    ),
    'Tue & Thu 06:00 PM, Sat 05:30 AM PHT',
  );

  assert.equal(
    formatWeeklySchedule(
      [{ id: 's1', days: ['Tue', 'Sat'], time24: '05:30' }],
      '',
    ),
    'Tue & Sat 05:30 AM',
  );

  assert.equal(
    formatWeeklySchedule(
      [{ id: 's1', days: ['Tue', 'Sat'], time24: '05:30' }],
      'UTC+8',
    ),
    'Tue & Sat 05:30 AM UTC+8',
  );

  assert.equal(
    formatWeeklySchedule([{ id: 's1', days: [], time24: '05:30' }], 'PHT'),
    '',
  );
});

test('parseWeeklySchedule round-trips formatted strings, seed formats, and preserves legacy freeform fallback', () => {
  const inputs = [
    'Weekdays 05:30 AM PHT',
    'Weekends 05:00 AM PHT',
    'Daily 05:30 AM PHT',
    'Tue & Sat 05:30 AM PHT',
    'Mon, Wed & Fri 06:00 PM PHT',
    'Tue & Thu 06:00 PM, Sat 05:30 AM PHT',
    'Thu 06:00 PM UTC+8',
  ];

  for (const input of inputs) {
    const parsed = parseWeeklySchedule(input);
    assert.equal(parsed.structured, true, `Expected structured parse for "${input}"`);
    assert.equal(formatWeeklySchedule(parsed.slots, parsed.timezone), input);
  }

  const singleDigitHour = parseWeeklySchedule('Sat 5:30 AM');
  assert.equal(singleDigitHour.structured, true);
  assert.equal(singleDigitHour.timezone, '');
  assert.deepEqual(singleDigitHour.slots[0]?.days, ['Sat']);
  assert.equal(singleDigitHour.slots[0]?.time24, '05:30');

  const legacy = parseWeeklySchedule('First Sunday of every month');
  assert.equal(legacy.structured, false);
  assert.equal(legacy.rawFallback, 'First Sunday of every month');
  assert.equal(legacy.slots.length, 1);

  const blank = parseWeeklySchedule('   ');
  assert.equal(blank.structured, true);
  assert.equal(blank.timezone, 'PHT');
  assert.deepEqual(blank.slots[0]?.days, createDefaultScheduleSlot().days);
});
