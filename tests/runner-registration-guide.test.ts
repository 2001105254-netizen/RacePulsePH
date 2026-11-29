import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeRegistrationCountdown,
  evaluateRegistrationReadiness,
  resolveRunnerDesktopNavActiveKey,
  summarizeRacePaymentMode,
  validateRegistrationField,
} from '../src/lib/runnerRegistrationGuide.ts';
import type { Race } from '../src/types.ts';

function makeRace(overrides: Partial<Race> = {}): Race {
  return {
    id: 'race_1',
    name: 'Bukidnon Trail Run',
    date: '2026-12-01',
    checkpoints: [],
    ageCategories: [],
    distances: [{ id: 'd1', label: '10K', km: 10, price: 900 }],
    inclusions: [],
    createdBy: 'org_1',
    createdAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  };
}

test('computeRegistrationCountdown handles today, tomorrow, upcoming, urgent threshold, and invalid/past dates', () => {
  assert.deepEqual(computeRegistrationCountdown('2026-11-27', '2026-11-27'), {
    label: 'Race Day',
    daysUntil: 0,
    urgent: true,
  });
  assert.deepEqual(computeRegistrationCountdown('2026-11-28', '2026-11-27'), {
    label: 'Tomorrow',
    daysUntil: 1,
    urgent: true,
  });
  assert.deepEqual(computeRegistrationCountdown('2026-12-04', '2026-11-27'), {
    label: 'In 7 days',
    daysUntil: 7,
    urgent: true,
  });
  assert.deepEqual(computeRegistrationCountdown('2026-12-05', '2026-11-27'), {
    label: 'In 8 days',
    daysUntil: 8,
    urgent: false,
  });
  assert.equal(computeRegistrationCountdown('2026-11-26', '2026-11-27'), null);
  assert.equal(computeRegistrationCountdown('2026-02-30', '2026-11-27'), null);
  assert.equal(computeRegistrationCountdown('', '2026-11-27'), null);
});

test('summarizeRacePaymentMode distinguishes online checkout, manual transfer, and free entry without em dashes', () => {
  const online = summarizeRacePaymentMode(makeRace({ onlinePaymentEnabled: true }), 900);
  assert.equal(online.mode, 'online');
  assert.ok(online.badgeLabel.length > 0);
  assert.ok(online.nextStepHint.length > 0);
  assert.equal(online.badgeLabel.includes('—'), false);
  assert.equal(online.nextStepHint.includes('—'), false);

  const manual = summarizeRacePaymentMode(makeRace({ manualPaymentEnabled: true }), 500);
  assert.equal(manual.mode, 'manual');
  assert.equal(manual.badgeLabel.includes('—'), false);
  assert.equal(manual.nextStepHint.includes('—'), false);

  const dualPayment = summarizeRacePaymentMode(
    makeRace({ onlinePaymentEnabled: true, manualPaymentEnabled: true }),
    900,
  );
  assert.equal(dualPayment.mode, 'online');
  assert.equal(dualPayment.badgeLabel, 'Online Checkout');

  const freeWithOnlineFlag = summarizeRacePaymentMode(makeRace({ onlinePaymentEnabled: true }), 0);
  assert.equal(freeWithOnlineFlag.mode, 'free');
  assert.equal(freeWithOnlineFlag.badgeLabel, 'Free Entry');
  assert.equal(freeWithOnlineFlag.badgeLabel.includes('—'), false);
  assert.equal(freeWithOnlineFlag.nextStepHint.includes('—'), false);

  const directPlain = summarizeRacePaymentMode(makeRace(), 900);
  assert.equal(directPlain.mode, 'free');
  assert.equal(directPlain.badgeLabel, 'On-Site / Direct');
});

test('evaluateRegistrationReadiness tracks required steps, conditional minor/team/manual fields, and targetFieldId', () => {
  const incompleteSolo = evaluateRegistrationReadiness({
    firstName: 'JUAN',
    middleInitial: '',
    lastName: '',
    distance: '10K',
    customDistance: '',
    entryCategory: 'solo',
    teamName: '',
    teamMembers: [],
    age: '26',
    parentGuardianName: '',
    parentGuardianRelationship: '',
    parentalConsentConfirmed: false,
    emergencyContactName: 'MARIA DELA CRUZ',
    emergencyContactPhone: '09171234567',
    requiresManualPaymentRef: true,
    paymentReference: '12',
    acceptedRegistrationTerms: false,
  });

  assert.equal(incompleteSolo.totalCount, 6);
  assert.equal(incompleteSolo.completedCount, 3);
  assert.equal(incompleteSolo.percent, 50);
  const nameStep = incompleteSolo.items.find((i) => i.id === 'athlete');
  assert.equal(nameStep?.done, false);
  assert.equal(nameStep?.targetFieldId, 'reg-last-name');
  const refStep = incompleteSolo.items.find((i) => i.id === 'paymentRef');
  assert.equal(refStep?.done, false);
  assert.equal(refStep?.targetFieldId, 'reg-payment-ref');
  const termsStep = incompleteSolo.items.find((i) => i.id === 'terms');
  assert.equal(termsStep?.done, false);
  assert.equal(termsStep?.targetFieldId, 'reg-terms-consent');

  const minorTeamIncomplete = evaluateRegistrationReadiness({
    firstName: 'ANA',
    middleInitial: 'B',
    lastName: 'REYES',
    distance: 'Custom',
    customDistance: '3K',
    entryCategory: 'duo',
    teamName: '',
    teamMembers: ['ANA B. REYES', ''],
    age: '10',
    parentGuardianName: '',
    parentGuardianRelationship: 'Mother',
    parentalConsentConfirmed: false,
    emergencyContactName: 'ELENA REYES',
    emergencyContactPhone: '09181234567',
    requiresManualPaymentRef: false,
    paymentReference: '',
    acceptedRegistrationTerms: true,
  });

  assert.equal(minorTeamIncomplete.totalCount, 6);
  const ageStep = minorTeamIncomplete.items.find((i) => i.id === 'age');
  assert.equal(ageStep?.done, false);
  assert.equal(ageStep?.targetFieldId, 'reg-guardian-name');
  const teamStep = minorTeamIncomplete.items.find((i) => i.id === 'team');
  assert.equal(teamStep?.done, false);
  assert.equal(teamStep?.targetFieldId, 'reg-team-name');

  const allComplete = evaluateRegistrationReadiness({
    firstName: 'JUAN',
    middleInitial: 'A',
    lastName: 'DELA CRUZ',
    distance: '10K',
    customDistance: '',
    entryCategory: 'solo',
    teamName: '',
    teamMembers: [],
    age: '28',
    parentGuardianName: '',
    parentGuardianRelationship: '',
    parentalConsentConfirmed: false,
    emergencyContactName: 'MARIA DELA CRUZ',
    emergencyContactPhone: '09171234567',
    requiresManualPaymentRef: false,
    paymentReference: '',
    acceptedRegistrationTerms: true,
  });
  assert.equal(allComplete.completedCount, allComplete.totalCount);
  assert.equal(allComplete.percent, 100);

  const sparseTrioCustomIncomplete = evaluateRegistrationReadiness({
    firstName: 'ANA',
    middleInitial: 'B',
    lastName: 'REYES',
    distance: 'Custom',
    customDistance: '',
    entryCategory: 'trio',
    teamName: 'TEAM TRAIL',
    teamMembers: ['ANA B. REYES', 'CARLO SANTOS'],
    age: '24',
    parentGuardianName: '',
    parentGuardianRelationship: '',
    parentalConsentConfirmed: false,
    emergencyContactName: 'ELENA REYES',
    emergencyContactPhone: '09181234567',
    requiresManualPaymentRef: false,
    paymentReference: '',
    acceptedRegistrationTerms: true,
  });
  assert.equal(sparseTrioCustomIncomplete.items.find((i) => i.id === 'distance')?.done, false);
  assert.equal(sparseTrioCustomIncomplete.items.find((i) => i.id === 'distance')?.targetFieldId, 'reg-custom-distance');
  assert.equal(sparseTrioCustomIncomplete.items.find((i) => i.id === 'team')?.done, false);
  assert.equal(sparseTrioCustomIncomplete.items.find((i) => i.id === 'team')?.targetFieldId, 'reg-team-member-3');
});

test('validateRegistrationField validates individual fields after interaction without em dashes', () => {
  const base = {
    firstName: 'JUAN',
    middleInitial: '',
    lastName: 'DELA CRUZ',
    distance: '10K',
    customDistance: '',
    entryCategory: 'solo' as const,
    teamName: '',
    teamMembers: ['', ''],
    age: '25',
    parentGuardianName: '',
    parentGuardianRelationship: '',
    parentalConsentConfirmed: false,
    emergencyContactName: 'MARIA',
    emergencyContactPhone: '09171234567',
    requiresManualPaymentRef: true,
    paymentReference: 'GCASH1234',
    acceptedRegistrationTerms: true,
  };

  assert.equal(validateRegistrationField('firstName', { ...base, firstName: '' })?.includes('first name'), true);
  assert.equal(validateRegistrationField('firstName', base), null);
  assert.equal(validateRegistrationField('middleInitial', { ...base, middleInitial: 'ABC' }) !== null, true);
  assert.equal(validateRegistrationField('lastName', { ...base, lastName: '' })?.includes('last name'), true);
  assert.equal(validateRegistrationField('age', { ...base, age: '0' }) !== null, true);
  assert.equal(validateRegistrationField('age', { ...base, age: '121' }) !== null, true);
  assert.equal(validateRegistrationField('age', base), null);
  assert.equal(validateRegistrationField('emergencyContactName', { ...base, emergencyContactName: '' }) !== null, true);
  assert.equal(validateRegistrationField('emergencyContactPhone', { ...base, emergencyContactPhone: '12' }) !== null, true);
  assert.equal(validateRegistrationField('paymentReference', { ...base, paymentReference: '12' }) !== null, true);
  assert.equal(validateRegistrationField('paymentReference', { ...base, requiresManualPaymentRef: false, paymentReference: '' }), null);
  assert.equal(validateRegistrationField('acceptedRegistrationTerms', { ...base, acceptedRegistrationTerms: false }) !== null, true);

  const minorErr = validateRegistrationField('parentGuardianName', { ...base, age: '11', parentGuardianName: '' });
  assert.ok(minorErr && !minorErr.includes('—'));
});

test('resolveRunnerDesktopNavActiveKey resolves exactly one active key across all runner routes', () => {
  assert.equal(
    resolveRunnerDesktopNavActiveKey({ tab: 'home', exploreSection: 'races', exploreRacesFilter: 'open', youSection: 'overview' }),
    'home',
  );
  assert.equal(
    resolveRunnerDesktopNavActiveKey({ tab: 'explore', exploreSection: 'races', exploreRacesFilter: 'open', youSection: 'overview' }),
    'events',
  );
  assert.equal(
    resolveRunnerDesktopNavActiveKey({ tab: 'explore', exploreSection: 'races', exploreRacesFilter: 'joined', youSection: 'overview' }),
    'events',
  );
  assert.equal(
    resolveRunnerDesktopNavActiveKey({ tab: 'explore', exploreSection: 'races', exploreRacesFilter: 'all', youSection: 'overview' }),
    'all-races',
  );
  assert.equal(
    resolveRunnerDesktopNavActiveKey({ tab: 'explore', exploreSection: 'races', exploreRacesFilter: 'upcoming', youSection: 'overview' }),
    'all-races',
  );
  assert.equal(
    resolveRunnerDesktopNavActiveKey({ tab: 'explore', exploreSection: 'routes', exploreRacesFilter: 'open', youSection: 'overview' }),
    'routes-clubs',
  );
  assert.equal(
    resolveRunnerDesktopNavActiveKey({ tab: 'explore', exploreSection: 'clubs', exploreRacesFilter: 'open', youSection: 'overview' }),
    'routes-clubs',
  );
  assert.equal(
    resolveRunnerDesktopNavActiveKey({ tab: 'record', exploreSection: 'races', exploreRacesFilter: 'open', youSection: 'overview' }),
    'record',
  );
  assert.equal(
    resolveRunnerDesktopNavActiveKey({ tab: 'inbox', exploreSection: 'races', exploreRacesFilter: 'open', youSection: 'overview' }),
    'inbox',
  );
  assert.equal(
    resolveRunnerDesktopNavActiveKey({ tab: 'you', exploreSection: 'races', exploreRacesFilter: 'open', youSection: 'passes' }),
    'my-races',
  );
  assert.equal(
    resolveRunnerDesktopNavActiveKey({ tab: 'you', exploreSection: 'races', exploreRacesFilter: 'open', youSection: 'friends' }),
    'friends',
  );
  assert.equal(
    resolveRunnerDesktopNavActiveKey({ tab: 'you', exploreSection: 'races', exploreRacesFilter: 'open', youSection: 'engraving' }),
    'engraving',
  );
  assert.equal(
    resolveRunnerDesktopNavActiveKey({ tab: 'you', exploreSection: 'races', exploreRacesFilter: 'open', youSection: 'badges' }),
    'profile-badges',
  );
});
