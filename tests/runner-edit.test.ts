import test from 'node:test';
import assert from 'node:assert/strict';
import type { Race, RunnerProfile } from '../src/types.ts';
import {
  buildRunnerEditDraft,
  buildRunnerEditUpdate,
  getRunnerBibLockReason,
} from '../src/lib/runnerEdit.ts';

const baseRace: Race = {
  id: 'race-1',
  name: 'Test Trail Run',
  date: '2026-12-10',
  createdBy: 'org-1',
  createdAt: '2026-10-01T00:00:00Z',
  distances: [
    { id: 'd5', km: 5, label: '5K', price: 500 },
    { id: 'd10', km: 10, label: '10K', price: 800 },
    { id: 'd21', km: 21, label: '21K', price: 1200 },
  ],
  entryCategories: ['solo', 'duo', 'trio', 'group'],
  inclusions: [],
  checkpoints: [],
  ageCategories: [],
};

function makeRunner(overrides: Partial<RunnerProfile> = {}): RunnerProfile {
  return {
    uid: 'runner-1',
    raceId: 'race-1',
    fullName: 'JUAN DELA CRUZ',
    bibNumber: '5-101',
    distance: '5K',
    entryCategory: 'solo',
    gender: 'male',
    age: 28,
    shirtSize: 'M',
    createdAt: '2026-11-01T00:00:00Z',
    ...overrides,
  };
}

const ALLOWED_UPDATE_KEYS = new Set([
  'fullName',
  'firstName',
  'middleInitial',
  'lastName',
  'gender',
  'age',
  'ageNotProvided',
  'shirtSize',
  'emergencyContactName',
  'emergencyContactPhone',
  'entryCategory',
  'teamName',
  'teamMembers',
  'distance',
  'bibNumber',
]);

function assertAllowedPayload(setFields: Record<string, unknown>, clearFields: string[]) {
  for (const key of Object.keys(setFields)) {
    assert.equal(ALLOWED_UPDATE_KEYS.has(key), true, `Unexpected set key: ${key}`);
  }
  for (const key of clearFields) {
    assert.equal(ALLOWED_UPDATE_KEYS.has(key), true, `Unexpected clear key: ${key}`);
  }
}

test('buildRunnerEditDraft initializes solo runner fields and handles ageNotProvided', () => {
  const solo = makeRunner({
    emergencyContactName: 'MARIA DELA CRUZ',
    emergencyContactPhone: '09171234567',
  });
  const draft = buildRunnerEditDraft(solo, baseRace);
  assert.equal(draft.fullName, 'JUAN DELA CRUZ');
  assert.equal(draft.bibNumber, '5-101');
  assert.equal(draft.distance, '5K');
  assert.equal(draft.entryCategory, 'solo');
  assert.equal(draft.gender, 'male');
  assert.equal(draft.age, '28');
  assert.equal(draft.shirtSize, 'M');
  assert.equal(draft.emergencyContactName, 'MARIA DELA CRUZ');
  assert.equal(draft.emergencyContactPhone, '09171234567');

  const noAgeRunner = makeRunner({ age: 99, ageNotProvided: true });
  const noAgeDraft = buildRunnerEditDraft(noAgeRunner, baseRace);
  assert.equal(noAgeDraft.age, '');
});

test('buildRunnerEditDraft preserves five-member imported group roster', () => {
  const groupRunner = makeRunner({
    entryCategory: 'group',
    fullName: 'TEAM ALPHA',
    teamName: 'TEAM ALPHA',
    teamMembers: ['ONE', 'TWO', 'THREE', 'FOUR', 'FIVE'],
  });
  const draft = buildRunnerEditDraft(groupRunner, baseRace);
  assert.equal(draft.entryCategory, 'group');
  assert.equal(draft.teamName, 'TEAM ALPHA');
  assert.deepEqual(draft.teamMembers, ['ONE', 'TWO', 'THREE', 'FOUR', 'FIVE']);
});

test('getRunnerBibLockReason blocks when permission missing, timing reads exist, or relay linked', () => {
  const runner = makeRunner({ bibNumber: '5-101' });
  const linkedFollower = makeRunner({ uid: 'runner-2', bibNumber: '10-101', startsAfterBib: '5-101' });

  assert.ok(getRunnerBibLockReason(runner, [runner], false, false));
  assert.ok(getRunnerBibLockReason(runner, [runner], true, true));
  assert.ok(getRunnerBibLockReason(runner, [runner, linkedFollower], false, true));
  assert.ok(getRunnerBibLockReason(linkedFollower, [runner, linkedFollower], false, true));
  assert.equal(getRunnerBibLockReason(runner, [runner], false, true), null);
});

test('buildRunnerEditUpdate returns hasChanges=false when nothing changed', () => {
  const runner = makeRunner();
  const draft = buildRunnerEditDraft(runner, baseRace);
  const result = buildRunnerEditUpdate({
    runner,
    race: baseRace,
    runnerProfiles: [runner],
    hasTimingReads: false,
    canEditProfile: true,
    canEditBib: true,
    draft,
  });
  assert.deepEqual(result, { ok: true, hasChanges: false });
});

test('buildRunnerEditUpdate normalizes solo edits, clears removed optional fields, and respects allowlist', () => {
  const runner = makeRunner({
    shirtSize: 'M',
    emergencyContactName: 'MARIA DELA CRUZ',
    emergencyContactPhone: '09171234567',
  });
  const draft = {
    ...buildRunnerEditDraft(runner, baseRace),
    fullName: '  pedro penduko ',
    distance: '10K',
    gender: 'female' as const,
    age: '31',
    shirtSize: '   ',
    emergencyContactName: '',
    emergencyContactPhone: '',
  };
  const result = buildRunnerEditUpdate({
    runner,
    race: baseRace,
    runnerProfiles: [runner],
    hasTimingReads: false,
    canEditProfile: true,
    canEditBib: true,
    draft,
  });
  assert.equal(result.ok, true);
  if (!result.ok || !result.hasChanges) return;
  assert.deepEqual(result.setFields, {
    fullName: 'PEDRO PENDUKO',
    distance: '10K',
    gender: 'female',
    age: 31,
  });
  assert.deepEqual(result.clearFields.sort(), [
    'emergencyContactName',
    'emergencyContactPhone',
    'shirtSize',
  ]);
  assertAllowedPayload(result.setFields, result.clearFields);
});

test('buildRunnerEditUpdate syncs structured name parts for solo runners and clears stale parts if oversized', () => {
  const runner = makeRunner({
    fullName: 'JUAN A. DELA CRUZ',
    firstName: 'JUAN',
    middleInitial: 'A.',
    lastName: 'DELA CRUZ',
  });
  const updated = buildRunnerEditUpdate({
    runner,
    race: baseRace,
    runnerProfiles: [runner],
    hasTimingReads: false,
    canEditProfile: true,
    canEditBib: true,
    draft: {
      ...buildRunnerEditDraft(runner, baseRace),
      fullName: 'maria santos',
    },
  });
  assert.equal(updated.ok, true);
  if (updated.ok && updated.hasChanges) {
    assert.equal(updated.setFields.fullName, 'MARIA SANTOS');
    assert.equal(updated.setFields.firstName, 'MARIA');
    assert.equal(updated.setFields.lastName, 'SANTOS');
    assert.ok(updated.clearFields.includes('middleInitial'));
    assertAllowedPayload(updated.setFields, updated.clearFields);
  }

  const singleWord = buildRunnerEditUpdate({
    runner,
    race: baseRace,
    runnerProfiles: [runner],
    hasTimingReads: false,
    canEditProfile: true,
    canEditBib: true,
    draft: {
      ...buildRunnerEditDraft(runner, baseRace),
      fullName: 'CHER',
    },
  });
  assert.equal(singleWord.ok, true);
  if (singleWord.ok && singleWord.hasChanges) {
    assert.equal(singleWord.setFields.fullName, 'CHER');
    assert.ok(singleWord.clearFields.includes('firstName'));
    assert.ok(singleWord.clearFields.includes('middleInitial'));
    assert.ok(singleWord.clearFields.includes('lastName'));
  }
});

test('buildRunnerEditUpdate preserves ageNotProvided when left blank and clears it once numeric age is entered', () => {
  const runner = makeRunner({ age: 99, ageNotProvided: true });
  const keepBlank = buildRunnerEditUpdate({
    runner,
    race: baseRace,
    runnerProfiles: [runner],
    hasTimingReads: false,
    canEditProfile: true,
    canEditBib: true,
    draft: {
      ...buildRunnerEditDraft(runner, baseRace),
      shirtSize: 'L',
    },
  });
  assert.equal(keepBlank.ok, true);
  if (keepBlank.ok && keepBlank.hasChanges) {
    assert.deepEqual(keepBlank.setFields, { shirtSize: 'L' });
    assert.deepEqual(keepBlank.clearFields, []);
  }

  const setAge = buildRunnerEditUpdate({
    runner,
    race: baseRace,
    runnerProfiles: [runner],
    hasTimingReads: false,
    canEditProfile: true,
    canEditBib: true,
    draft: {
      ...buildRunnerEditDraft(runner, baseRace),
      age: '29',
    },
  });
  assert.equal(setAge.ok, true);
  if (setAge.ok && setAge.hasChanges) {
    assert.deepEqual(setAge.setFields, { age: 29 });
    assert.deepEqual(setAge.clearFields, ['ageNotProvided']);
  }
});

test('buildRunnerEditUpdate handles team edits and converting team back to solo', () => {
  const soloWithStructuredName = makeRunner({
    firstName: 'JUAN',
    lastName: 'DELA CRUZ',
  });
  const toDuo = buildRunnerEditUpdate({
    runner: soloWithStructuredName,
    race: baseRace,
    runnerProfiles: [soloWithStructuredName],
    hasTimingReads: false,
    canEditProfile: true,
    canEditBib: true,
    draft: {
      ...buildRunnerEditDraft(soloWithStructuredName, baseRace),
      entryCategory: 'duo',
      teamName: 'team rocket',
      teamMembers: ['jessie', 'james'],
    },
  });
  assert.equal(toDuo.ok, true);
  if (toDuo.ok && toDuo.hasChanges) {
    assert.equal(toDuo.setFields.entryCategory, 'duo');
    assert.equal(toDuo.setFields.teamName, 'TEAM ROCKET');
    assert.equal(toDuo.setFields.fullName, 'TEAM ROCKET');
    assert.deepEqual(toDuo.setFields.teamMembers, ['JESSIE', 'JAMES']);
    assert.ok(toDuo.clearFields.includes('firstName'));
    assert.ok(toDuo.clearFields.includes('lastName'));
    assertAllowedPayload(toDuo.setFields, toDuo.clearFields);
  }

  const duoRunner = makeRunner({
    entryCategory: 'duo',
    fullName: 'TEAM ROCKET',
    teamName: 'TEAM ROCKET',
    teamMembers: ['JESSIE', 'JAMES'],
  });
  const toSolo = buildRunnerEditUpdate({
    runner: duoRunner,
    race: baseRace,
    runnerProfiles: [duoRunner],
    hasTimingReads: false,
    canEditProfile: true,
    canEditBib: true,
    draft: {
      ...buildRunnerEditDraft(duoRunner, baseRace),
      entryCategory: 'solo',
      fullName: 'JESSIE',
    },
  });
  assert.equal(toSolo.ok, true);
  if (toSolo.ok && toSolo.hasChanges) {
    assert.equal(toSolo.setFields.entryCategory, 'solo');
    assert.equal(toSolo.setFields.fullName, 'JESSIE');
    assert.deepEqual(toSolo.clearFields.sort(), ['teamMembers', 'teamName']);
  }
});

test('buildRunnerEditUpdate validates bib rules and emits bibCounterBump for generated bibs', () => {
  const r1 = makeRunner({ uid: 'runner-1', bibNumber: '5-101', distance: '5K' });
  const r2 = makeRunner({ uid: 'runner-2', bibNumber: '5-102', distance: '5K' });

  const duplicate = buildRunnerEditUpdate({
    runner: r1,
    race: baseRace,
    runnerProfiles: [r1, r2],
    hasTimingReads: false,
    canEditProfile: true,
    canEditBib: true,
    draft: { ...buildRunnerEditDraft(r1, baseRace), bibNumber: '#5-102' },
  });
  assert.equal(duplicate.ok, false);

  const locked = buildRunnerEditUpdate({
    runner: r1,
    race: baseRace,
    runnerProfiles: [r1, r2],
    hasTimingReads: true,
    canEditProfile: true,
    canEditBib: true,
    draft: { ...buildRunnerEditDraft(r1, baseRace), bibNumber: '5-205' },
  });
  assert.equal(locked.ok, false);

  const validBibBump = buildRunnerEditUpdate({
    runner: r1,
    race: baseRace,
    runnerProfiles: [r1, r2],
    hasTimingReads: false,
    canEditProfile: true,
    canEditBib: true,
    draft: { ...buildRunnerEditDraft(r1, baseRace), bibNumber: ' 10-999 ', distance: '10K' },
  });
  assert.equal(validBibBump.ok, true);
  if (validBibBump.ok && validBibBump.hasChanges) {
    assert.equal(validBibBump.bibChanged, true);
    assert.equal(validBibBump.nextBib, '10-999');
    assert.deepEqual(validBibBump.bibCounterBump, {
      counterId: 'race-1_10K_solo',
      sequence: 999,
    });
  }
});

test('buildRunnerEditUpdate enforces RBAC isolation for profile-only and bib-only callers', () => {
  const runner = makeRunner({ bibNumber: '5-101', fullName: 'JUAN DELA CRUZ' });

  const profileOnlyWithBibChange = buildRunnerEditUpdate({
    runner,
    race: baseRace,
    runnerProfiles: [runner],
    hasTimingReads: false,
    canEditProfile: true,
    canEditBib: false,
    draft: { ...buildRunnerEditDraft(runner, baseRace), bibNumber: '5-999' },
  });
  assert.equal(profileOnlyWithBibChange.ok, false);

  const bibOnlyValid = buildRunnerEditUpdate({
    runner,
    race: baseRace,
    runnerProfiles: [runner],
    hasTimingReads: false,
    canEditProfile: false,
    canEditBib: true,
    draft: {
      ...buildRunnerEditDraft(runner, baseRace),
      fullName: 'TAMPERED NAME',
      bibNumber: '5-333',
    },
  });
  assert.equal(bibOnlyValid.ok, true);
  if (bibOnlyValid.ok && bibOnlyValid.hasChanges) {
    assert.deepEqual(bibOnlyValid.setFields, { bibNumber: '5-333' });
    assert.deepEqual(bibOnlyValid.clearFields, []);
    assert.equal(bibOnlyValid.nextFullName, 'JUAN DELA CRUZ');
  }
});

test('buildRunnerEditUpdate rejects invalid age, shirtSize, and emergency phone bounds', () => {
  const runner = makeRunner();
  const baseDraft = buildRunnerEditDraft(runner, baseRace);

  const badAge = buildRunnerEditUpdate({
    runner,
    race: baseRace,
    runnerProfiles: [runner],
    hasTimingReads: false,
    canEditProfile: true,
    canEditBib: true,
    draft: { ...baseDraft, age: '0' },
  });
  assert.equal(badAge.ok, false);

  const badPhone = buildRunnerEditUpdate({
    runner,
    race: baseRace,
    runnerProfiles: [runner],
    hasTimingReads: false,
    canEditProfile: true,
    canEditBib: true,
    draft: { ...baseDraft, emergencyContactPhone: '12' },
  });
  assert.equal(badPhone.ok, false);

  const longShirt = buildRunnerEditUpdate({
    runner,
    race: baseRace,
    runnerProfiles: [runner],
    hasTimingReads: false,
    canEditProfile: true,
    canEditBib: true,
    draft: { ...baseDraft, shirtSize: 'S'.repeat(21) },
  });
  assert.equal(longShirt.ok, false);
});
