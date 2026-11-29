import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeNamePart,
  normalizeMiddleInitial,
  isValidMiddleInitialInput,
  formatFullName,
  validatePersonNameParts,
  splitLegacyFullName,
} from '../src/lib/personName.ts';

test('normalizeNamePart collapses internal whitespace and trims', () => {
  assert.equal(normalizeNamePart('  Juan   Carlos  '), 'Juan Carlos');
  assert.equal(normalizeNamePart(''), '');
  assert.equal(normalizeNamePart('   '), '');
});

test('normalizeMiddleInitial formats 1-2 letters with trailing period uppercase', () => {
  assert.equal(normalizeMiddleInitial(''), '');
  assert.equal(normalizeMiddleInitial('   '), '');
  assert.equal(normalizeMiddleInitial('a'), 'A.');
  assert.equal(normalizeMiddleInitial('a.'), 'A.');
  assert.equal(normalizeMiddleInitial(' ma '), 'MA.');
  assert.equal(normalizeMiddleInitial('M..'), 'M.');
  assert.equal(normalizeMiddleInitial('ñ'), 'Ñ.');
});

test('isValidMiddleInitialInput accepts blank or 1-2 letters with optional dots, rejects invalid', () => {
  assert.equal(isValidMiddleInitialInput(''), true);
  assert.equal(isValidMiddleInitialInput('   '), true);
  assert.equal(isValidMiddleInitialInput('M'), true);
  assert.equal(isValidMiddleInitialInput('m.'), true);
  assert.equal(isValidMiddleInitialInput('Ma'), true);
  assert.equal(isValidMiddleInitialInput('ma.'), true);
  assert.equal(isValidMiddleInitialInput('ñ.'), true);

  assert.equal(isValidMiddleInitialInput('ABC'), false);
  assert.equal(isValidMiddleInitialInput('1'), false);
  assert.equal(isValidMiddleInitialInput('A1'), false);
  assert.equal(isValidMiddleInitialInput('--'), false);
  assert.equal(isValidMiddleInitialInput('.'), false);
});

test('formatFullName composes firstName, optional middleInitial, and lastName', () => {
  assert.equal(
    formatFullName({ firstName: 'Juan', middleInitial: 'a', lastName: 'Dela Cruz' }),
    'Juan A. Dela Cruz',
  );
  assert.equal(
    formatFullName({ firstName: 'Juan', middleInitial: '', lastName: 'Dela Cruz' }),
    'Juan Dela Cruz',
  );
  assert.equal(
    formatFullName({ firstName: '  Juan  ', middleInitial: 'm.', lastName: '  Dela   Cruz ' }, { uppercase: true }),
    'JUAN M. DELA CRUZ',
  );
});

test('validatePersonNameParts enforces required first/last, bounds, and valid middle initial', () => {
  const missingFirst = validatePersonNameParts({ firstName: '  ', middleInitial: 'A', lastName: 'Cruz' });
  assert.equal(missingFirst.ok, false);
  if (!missingFirst.ok) assert.equal(missingFirst.field, 'firstName');

  const missingLast = validatePersonNameParts({ firstName: 'Juan', middleInitial: 'A', lastName: '' });
  assert.equal(missingLast.ok, false);
  if (!missingLast.ok) assert.equal(missingLast.field, 'lastName');

  const longFirst = validatePersonNameParts({ firstName: 'A'.repeat(51), middleInitial: '', lastName: 'Cruz' });
  assert.equal(longFirst.ok, false);
  if (!longFirst.ok) assert.equal(longFirst.field, 'firstName');

  const longLast = validatePersonNameParts({ firstName: 'Juan', middleInitial: '', lastName: 'B'.repeat(51) });
  assert.equal(longLast.ok, false);
  if (!longLast.ok) assert.equal(longLast.field, 'lastName');

  const badMiddle = validatePersonNameParts({ firstName: 'Juan', middleInitial: 'ABC', lastName: 'Cruz' });
  assert.equal(badMiddle.ok, false);
  if (!badMiddle.ok) assert.equal(badMiddle.field, 'middleInitial');

  const numMiddle = validatePersonNameParts({ firstName: 'Juan', middleInitial: '1', lastName: 'Cruz' });
  assert.equal(numMiddle.ok, false);
  if (!numMiddle.ok) assert.equal(numMiddle.field, 'middleInitial');

  const tooLongCombined = validatePersonNameParts({
    firstName: 'A'.repeat(50),
    middleInitial: 'M.',
    lastName: 'B'.repeat(50),
  });
  assert.equal(tooLongCombined.ok, false);

  const validWithMi = validatePersonNameParts({ firstName: 'Juan', middleInitial: 'a', lastName: 'Dela Cruz' });
  assert.deepEqual(validWithMi, {
    ok: true,
    firstName: 'Juan',
    middleInitial: 'A.',
    lastName: 'Dela Cruz',
    fullName: 'Juan A. Dela Cruz',
  });

  const validNoMi = validatePersonNameParts(
    { firstName: 'juan', middleInitial: '', lastName: 'dela cruz' },
    { uppercase: true },
  );
  assert.deepEqual(validNoMi, {
    ok: true,
    firstName: 'JUAN',
    middleInitial: '',
    lastName: 'DELA CRUZ',
    fullName: 'JUAN DELA CRUZ',
  });
});

test('splitLegacyFullName handles explicit fields, middle initials, multi-word Filipino names, and single words', () => {
  assert.deepEqual(
    splitLegacyFullName('Ignored Name', {
      firstName: 'Juan',
      middleInitial: 'A',
      lastName: 'Dela Cruz',
    }),
    { firstName: 'Juan', middleInitial: 'A.', lastName: 'Dela Cruz' },
  );

  assert.deepEqual(splitLegacyFullName('Juan A. Dela Cruz'), {
    firstName: 'Juan',
    middleInitial: 'A.',
    lastName: 'Dela Cruz',
  });

  assert.deepEqual(splitLegacyFullName('Patrick Josh R. Añedez'), {
    firstName: 'Patrick Josh',
    middleInitial: 'R.',
    lastName: 'Añedez',
  });

  assert.deepEqual(splitLegacyFullName('Juan Dela Cruz'), {
    firstName: 'Juan',
    middleInitial: '',
    lastName: 'Dela Cruz',
  });

  assert.deepEqual(splitLegacyFullName('Maria De Los Santos'), {
    firstName: 'Maria',
    middleInitial: '',
    lastName: 'De Los Santos',
  });

  assert.deepEqual(splitLegacyFullName('Patrick Josh Añedez'), {
    firstName: 'Patrick Josh',
    middleInitial: '',
    lastName: 'Añedez',
  });

  assert.deepEqual(splitLegacyFullName('Juan Cruz'), {
    firstName: 'Juan',
    middleInitial: '',
    lastName: 'Cruz',
  });

  assert.deepEqual(splitLegacyFullName('Cher'), {
    firstName: 'Cher',
    middleInitial: '',
    lastName: '',
  });

  assert.deepEqual(splitLegacyFullName(undefined), {
    firstName: '',
    middleInitial: '',
    lastName: '',
  });
});
