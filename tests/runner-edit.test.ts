import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChipRead, Race, RunnerProfile } from '../src/types.ts';
import {
  applyRunnerEditToProfile,
  buildRunnerEditDraft,
  buildRunnerEditUpdate,
  getRunnerBibLockReason,
} from '../src/lib/runnerEdit.ts';
import { groupRankingFolders } from '../src/lib/rankingFolders.ts';
import { buildDistanceDivisionViews } from '../src/lib/liveRankings.ts';
import { buildPublicLiveResultsSnapshot } from '../src/lib/liveResultsPayload.ts';
import { isUnnamedFreeSlot, runnerDivisionLabel } from '../src/lib/raceEntry.ts';
import { computeResults } from '../src/lib/timing.ts';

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

test('applyRunnerEditToProfile updates edited fields and deletes cleared fields', () => {
  const runner = makeRunner({
    age: 99,
    ageNotProvided: true,
    shirtSize: 'M',
    emergencyContactName: 'MARIA DELA CRUZ',
  });
  const updated = applyRunnerEditToProfile(
    runner,
    {
      fullName: 'ELENA REYES',
      gender: 'female',
      age: 34,
      distance: '10K',
      emergencyContactPhone: '09171234567',
    },
    ['ageNotProvided', 'shirtSize', 'emergencyContactName'],
  );

  assert.equal(updated.fullName, 'ELENA REYES');
  assert.equal(updated.gender, 'female');
  assert.equal(updated.age, 34);
  assert.equal(updated.distance, '10K');
  assert.equal(updated.emergencyContactPhone, '09171234567');
  assert.equal('ageNotProvided' in updated, false);
  assert.equal('shirtSize' in updated, false);
  assert.equal('emergencyContactName' in updated, false);
  assert.equal(updated.bibNumber, '5-101');
});

test('editing runner gender and age in rankings moves them into the updated ranking folder', () => {
  const raceWithCategories: Race = {
    ...baseRace,
    checkpoints: [
      { id: 'cp-start', label: 'Start', order: 0, type: 'start' },
      { id: 'cp-finish', label: 'Finish', order: 1, type: 'finish' },
    ],
    ageCategories: [
      { id: 'm-18', label: 'Male 18-29', gender: 'male', minAge: 18, maxAge: 29 },
      { id: 'f-30', label: 'Female 30-39', gender: 'female', minAge: 30, maxAge: 39 },
    ],
  };

  const fastFinishers = [1, 2, 3].map((num) =>
    makeRunner({
      uid: `fast-${num}`,
      bibNumber: `5-00${num}`,
      fullName: `OVERALL LEADER ${num}`,
      gender: 'male',
      age: 26,
    }),
  );
  const editedTarget = makeRunner({
    uid: 'runner-1',
    bibNumber: '5-101',
    fullName: 'JUAN DELA CRUZ',
    gender: 'male',
    age: 22,
  });
  const malePeer = makeRunner({
    uid: 'runner-2',
    bibNumber: '5-102',
    fullName: 'CARLO MENDOZA',
    gender: 'male',
    age: 25,
  });
  const femalePeer = makeRunner({
    uid: 'runner-3',
    bibNumber: '5-103',
    fullName: 'SOFIA SANTOS',
    gender: 'female',
    age: 32,
  });

  const makePairReads = (bib: string, finishSecond: number): ChipRead[] => [
    {
      id: `s-${bib}`,
      raceId: raceWithCategories.id,
      bibNumber: bib,
      checkpointId: 'cp-start',
      timestamp: '2026-12-10T06:00:00.000Z',
      source: 'rfid-bridge',
      recordedBy: 'system',
      createdAt: '2026-12-10T06:00:00.000Z',
    },
    {
      id: `f-${bib}`,
      raceId: raceWithCategories.id,
      bibNumber: bib,
      checkpointId: 'cp-finish',
      timestamp: `2026-12-10T06:${String(finishSecond).padStart(2, '0')}:00.000Z`,
      source: 'rfid-bridge',
      recordedBy: 'system',
      createdAt: `2026-12-10T06:${String(finishSecond).padStart(2, '0')}:00.000Z`,
    },
  ];

  // Top 3 overall finishers take the overall podium; bibs 5-101..5-103 compete in age brackets.
  const reads: ChipRead[] = [
    ...makePairReads('5-001', 15),
    ...makePairReads('5-002', 16),
    ...makePairReads('5-003', 17),
    ...makePairReads('5-101', 22),
    ...makePairReads('5-102', 24),
    ...makePairReads('5-103', 26),
  ];

  const initialProfiles = [...fastFinishers, editedTarget, malePeer, femalePeer];
  const initialFolders = groupRankingFolders(
    computeResults(raceWithCategories.checkpoints, reads, initialProfiles, raceWithCategories.ageCategories, raceWithCategories),
  );
  const initialMaleSubcat = initialFolders[0].subcategories.find((s) => s.label === 'Solo · Male 18-29');
  assert.ok(initialMaleSubcat);
  assert.equal(initialMaleSubcat.results[0].bibNumber, '5-101');

  const draft = {
    ...buildRunnerEditDraft(editedTarget, raceWithCategories),
    fullName: 'CARLOS REYES',
    age: '34',
  };
  const built = buildRunnerEditUpdate({
    runner: editedTarget,
    race: raceWithCategories,
    runnerProfiles: initialProfiles,
    hasTimingReads: true,
    canEditProfile: true,
    canEditBib: true,
    draft,
  });
  assert.equal(built.ok, true);
  if (!built.ok || !built.hasChanges) return;

  const updatedRunner = applyRunnerEditToProfile(editedTarget, built.setFields, built.clearFields);
  const updatedGenderDraft = {
    ...buildRunnerEditDraft(updatedRunner, raceWithCategories),
    fullName: 'ELENA REYES',
    gender: 'female' as const,
    age: '34',
  };
  const builtFemale = buildRunnerEditUpdate({
    runner: updatedRunner,
    race: raceWithCategories,
    runnerProfiles: [...fastFinishers, updatedRunner, malePeer, femalePeer],
    hasTimingReads: true,
    canEditProfile: true,
    canEditBib: true,
    draft: updatedGenderDraft,
  });
  assert.equal(builtFemale.ok, true);
  if (!builtFemale.ok || !builtFemale.hasChanges) return;

  const finalRunner = applyRunnerEditToProfile(updatedRunner, builtFemale.setFields, builtFemale.clearFields);
  // Add 3 fast female peers ahead of 5-101 so 5-101 competes in Female 30-39 rather than Female Overall top-3.
  const femalePodium = [1, 2, 3].map((num) =>
    makeRunner({
      uid: `fp-${num}`,
      bibNumber: `5-01${num}`,
      fullName: `FAST FEMALE ${num}`,
      gender: 'female',
      age: 26,
    }),
  );
  const allReads = [
    ...reads,
    ...makePairReads('5-011', 18),
    ...makePairReads('5-012', 19),
    ...makePairReads('5-013', 20),
  ];
  const updatedFolders = groupRankingFolders(
    computeResults(
      raceWithCategories.checkpoints,
      allReads,
      [...fastFinishers, ...femalePodium, finalRunner, malePeer, femalePeer],
      raceWithCategories.ageCategories,
      raceWithCategories,
    ),
  );

  const femaleSubcat = updatedFolders[0].subcategories.find((s) => s.label === 'Solo · Female 30-39');
  assert.ok(femaleSubcat);
  assert.equal(femaleSubcat.results[0].bibNumber, '5-101');
  assert.equal(femaleSubcat.results[0].categoryRank, 1);
  assert.equal(femaleSubcat.results[0].runnerProfile?.fullName, 'ELENA REYES');
  assert.equal(femaleSubcat.results[1].bibNumber, '5-103');
  assert.equal(femaleSubcat.results[1].categoryRank, 2);

  const maleSubcatAfter = updatedFolders[0].subcategories.find((s) => s.label === 'Solo · Male 18-29');
  assert.ok(maleSubcatAfter);
  assert.deepEqual(maleSubcatAfter.results.map((r) => r.bibNumber), ['5-102']);
});

test('groupRankingFolders and buildDistanceDivisionViews include Overall Male & Overall Female for 30K even without age categories', () => {
  const race30k: Race = {
    ...baseRace,
    distances: [{ id: 'd30', km: 30, label: '30K', price: 1500 }],
    checkpoints: [
      { id: 'cp-start', label: 'Start', type: 'start', order: 0 },
      { id: 'cp-finish', label: 'Finish', type: 'finish', order: 1 },
    ],
    ageCategories: [],
  };
  const runners30k: RunnerProfile[] = [
    makeRunner({ uid: 'm1', bibNumber: '30-001', fullName: 'MARCO SANTOS', distance: '30K', gender: 'male', age: 29 }),
    makeRunner({ uid: 'f1', bibNumber: '30-081', fullName: 'ANGELICA MONSALUD', distance: '30K', gender: 'female', age: 26 }),
    makeRunner({ uid: 'm2', bibNumber: '30-002', fullName: 'PAOLO REYES', distance: '30K', gender: 'male', age: 31 }),
    makeRunner({ uid: 'f2', bibNumber: '30-082', fullName: 'CLAIRE TAN', distance: '30K', gender: 'female', age: 28 }),
  ];
  const makeReads = (bib: string, minute: number): ChipRead[] => [
    {
      id: `s-${bib}`,
      raceId: race30k.id,
      bibNumber: bib,
      checkpointId: 'cp-start',
      timestamp: '2026-12-10T05:00:00.000Z',
      source: 'rfid-bridge',
      recordedBy: 'system',
      createdAt: '2026-12-10T05:00:00.000Z',
    },
    {
      id: `f-${bib}`,
      raceId: race30k.id,
      bibNumber: bib,
      checkpointId: 'cp-finish',
      timestamp: `2026-12-10T07:${String(minute).padStart(2, '0')}:00.000Z`,
      source: 'rfid-bridge',
      recordedBy: 'system',
      createdAt: `2026-12-10T07:${String(minute).padStart(2, '0')}:00.000Z`,
    },
  ];
  const reads = [
    ...makeReads('30-001', 10),
    ...makeReads('30-081', 12),
    ...makeReads('30-002', 14),
    ...makeReads('30-082', 16),
  ];

  const results = computeResults(race30k.checkpoints, reads, runners30k, race30k.ageCategories, race30k);
  const folders = groupRankingFolders(results, '', race30k);
  assert.equal(folders.length, 1);
  assert.equal(folders[0].distance, '30K');
  assert.deepEqual(
    folders[0].subcategories.map((s) => s.label),
    ['Solo rankings', 'Solo · Overall Male', 'Solo · Overall Female'],
  );

  const maleFolder = folders[0].subcategories.find((s) => s.id === 'solo-male-overall')!;
  assert.deepEqual(maleFolder.results.map((r) => r.bibNumber), ['30-001', '30-002']);
  assert.deepEqual(maleFolder.ranks, { '30-001': 1, '30-002': 2 });

  const femaleFolder = folders[0].subcategories.find((s) => s.id === 'solo-female-overall')!;
  assert.deepEqual(femaleFolder.results.map((r) => r.bibNumber), ['30-081', '30-082']);
  assert.deepEqual(femaleFolder.ranks, { '30-081': 1, '30-082': 2 });

  // Searching preserves true 1-based gender-overall rank.
  const filteredFolders = groupRankingFolders(results, 'CLAIRE', race30k);
  const filteredFemale = filteredFolders[0].subcategories.find((s) => s.id === 'solo-female-overall')!;
  assert.deepEqual(filteredFemale.results.map((r) => r.bibNumber), ['30-082']);
  assert.equal(filteredFemale.ranks?.['30-082'], 2);

  // Female overall overrides reorder Solo · Overall Female and update ranks.
  const raceWithOverride: Race = {
    ...race30k,
    femaleOverallRankOverrides: { '30K Solo': ['30-082', '30-081'] },
  };
  const overrideFolders = groupRankingFolders(results, '', raceWithOverride);
  const overrideFemale = overrideFolders[0].subcategories.find((s) => s.id === 'solo-female-overall')!;
  assert.deepEqual(overrideFemale.results.map((r) => r.bibNumber), ['30-082', '30-081']);
  assert.deepEqual(overrideFemale.ranks, { '30-082': 1, '30-081': 2 });

  // buildDistanceDivisionViews maps them cleanly without duplicates.
  const views = buildDistanceDivisionViews(raceWithOverride, results, '30K');
  assert.deepEqual(
    views.map((v) => v.id),
    ['solo', 'solo-male-overall', 'solo-female-overall'],
  );
  assert.deepEqual(views[2].results.map((r) => r.bibNumber), ['30-082', '30-081']);

  // Works even when only one female has finished (<= 3 finishers).
  const singleFemaleOnly = results.filter((r) => r.bibNumber === '30-081');
  const singleFemaleViews = buildDistanceDivisionViews(race30k, singleFemaleOnly, '30K');
  assert.deepEqual(singleFemaleViews.map((v) => v.id), ['solo', 'solo-female-overall']);
});

test('all Free Slots are ranked inside normal division, gender-overall, and age rankings', () => {
  const race30k: Race = {
    ...baseRace,
    distances: [
      { id: 'd30', km: 30, label: '30K', price: 1500 },
      { id: 'd10', km: 10, label: '10K', price: 800 },
    ],
    checkpoints: [
      { id: 'cp-start', label: 'Start', type: 'start', order: 0 },
      { id: 'cp-finish', label: 'Finish', type: 'finish', order: 1 },
    ],
    ageCategories: [
      { id: 'm-18-29', gender: 'male', minAge: 18, maxAge: 29, label: 'Male 18-29' },
      { id: 'f-20-29', gender: 'female', minAge: 20, maxAge: 29, label: 'Female 20-29' },
    ],
  };

  const registeredFast: RunnerProfile[] = [
    makeRunner({ uid: 'r1', bibNumber: '30-001', fullName: 'REG MALE 1', distance: '30K', gender: 'male', age: 25 }),
    makeRunner({ uid: 'r2', bibNumber: '30-002', fullName: 'REG FEMALE 1', distance: '30K', gender: 'female', age: 24 }),
    makeRunner({ uid: 'r3', bibNumber: '30-003', fullName: 'REG FEMALE 2', distance: '30K', gender: 'female', age: 25 }),
    makeRunner({ uid: 'r4', bibNumber: '30-004', fullName: 'REG FEMALE 3', distance: '30K', gender: 'female', age: 27 }),
  ];
  const unnamedFreeSlot = makeRunner({
    uid: 'fs-1',
    bibNumber: '30-901',
    fullName: 'FREE SOLO SLOT',
    distance: '30K',
    gender: 'male',
    age: 18,
    ageNotProvided: true,
    isFreeSlot: true,
  });
  // A Free Slot edited by the organizer (name/gender/age populated, ageNotProvided cleared; isFreeSlot remains true).
  const editedFreeSlot = makeRunner({
    uid: 'fs-2',
    bibNumber: '30-902',
    fullName: 'ANGELICA MONSALUD',
    distance: '30K',
    gender: 'female',
    age: 26,
    isFreeSlot: true,
  });
  const duoRegistered = makeRunner({
    uid: 'd1',
    bibNumber: '10-D01',
    fullName: 'TEAM ALPHA',
    distance: '10K',
    entryCategory: 'duo',
    teamName: 'TEAM ALPHA',
    teamMembers: ['A', 'B'],
  });
  const duoFreeSlot = makeRunner({
    uid: 'd2',
    bibNumber: '10-D99',
    fullName: 'FREE DUO SLOT',
    distance: '10K',
    entryCategory: 'duo',
    ageNotProvided: true,
    isFreeSlot: true,
  });

  assert.equal(isUnnamedFreeSlot(unnamedFreeSlot), true);
  assert.equal(isUnnamedFreeSlot(editedFreeSlot), false);
  assert.equal(runnerDivisionLabel(unnamedFreeSlot), '30K Solo');
  assert.equal(runnerDivisionLabel(duoFreeSlot), '10K Duo');

  const makeReads = (bib: string, minute: number): ChipRead[] => [
    {
      id: `s-${bib}`,
      raceId: race30k.id,
      bibNumber: bib,
      checkpointId: 'cp-start',
      timestamp: '2026-12-10T05:00:00.000Z',
      source: 'rfid-bridge',
      recordedBy: 'system',
      createdAt: '2026-12-10T05:00:00.000Z',
    },
    {
      id: `f-${bib}`,
      raceId: race30k.id,
      bibNumber: bib,
      checkpointId: 'cp-finish',
      timestamp: `2026-12-10T07:${String(minute).padStart(2, '0')}:00.000Z`,
      source: 'rfid-bridge',
      recordedBy: 'system',
      createdAt: `2026-12-10T07:${String(minute).padStart(2, '0')}:00.000Z`,
    },
  ];

  const reads = [
    ...makeReads('30-001', 10),
    ...makeReads('30-002', 12),
    ...makeReads('30-003', 14),
    ...makeReads('30-004', 16),
    ...makeReads('30-901', 18), // unnamed Free Slot finishes #5 overall (#2 male)
    ...makeReads('30-902', 20), // edited Free Slot finishes #6 overall (#4 female -> #1 in Female 20-29)
    ...makeReads('10-D01', 30),
    ...makeReads('10-D99', 28), // Duo Free Slot finishes #1 in 10K Duo
  ];

  const allProfiles = [...registeredFast, unnamedFreeSlot, editedFreeSlot, duoRegistered, duoFreeSlot];
  const results = computeResults(race30k.checkpoints, reads, allProfiles, race30k.ageCategories, race30k);
  const folders = groupRankingFolders(results, '', race30k);

  const folder30k = folders.find((f) => f.distance === '30K')!;
  assert.ok(folder30k);
  assert.equal(
    folder30k.subcategories.some((s) => /free slot/i.test(s.label) || s.id.endsWith('-free')),
    false,
    'Free Slots must not have a separate Free Slots subcategory',
  );

  const soloOverall = folder30k.subcategories.find((s) => s.id === 'solo')!;
  assert.deepEqual(
    soloOverall.results.map((r) => [r.bibNumber, r.overallRank]),
    [
      ['30-001', 1],
      ['30-002', 2],
      ['30-003', 3],
      ['30-004', 4],
      ['30-901', 5],
      ['30-902', 6],
    ],
  );

  const maleOverall = folder30k.subcategories.find((s) => s.id === 'solo-male-overall')!;
  assert.deepEqual(maleOverall.results.map((r) => r.bibNumber), ['30-001', '30-901']);
  assert.deepEqual(maleOverall.ranks, { '30-001': 1, '30-901': 2 });

  const femaleOverall = folder30k.subcategories.find((s) => s.id === 'solo-female-overall')!;
  assert.deepEqual(femaleOverall.results.map((r) => r.bibNumber), ['30-002', '30-003', '30-004', '30-902']);
  assert.equal(femaleOverall.ranks?.['30-902'], 4);

  // Unnamed Free Slot with ageNotProvided=true does not falsely enter Male 18-29.
  assert.equal(folder30k.subcategories.find((s) => s.label === 'Solo · Male 18-29'), undefined);

  // Edited Free Slot with real age=26 ranks #1 in Female 20-29 and is searchable by name.
  const femaleAge = folder30k.subcategories.find((s) => s.label === 'Solo · Female 20-29')!;
  assert.ok(femaleAge);
  assert.deepEqual(femaleAge.results.map((r) => [r.bibNumber, r.categoryRank]), [['30-902', 1]]);
  const searchByName = groupRankingFolders(results, 'MONSALUD', race30k);
  assert.equal(searchByName.length, 1);
  assert.equal(searchByName[0].subcategories[0].results[0].bibNumber, '30-902');

  // Duo Free Slot merges directly into 10K Duo rankings (#1 ahead of regular Duo).
  const folder10k = folders.find((f) => f.distance === '10K')!;
  assert.deepEqual(folder10k.subcategories.map((s) => s.id), ['duo']);
  assert.deepEqual(
    folder10k.subcategories[0].results.map((r) => [r.bibNumber, r.overallRank]),
    [
      ['10-D99', 1],
      ['10-D01', 2],
    ],
  );
});

test('editing a Free Slot name propagates to published final results and keeps all Free Slots in overall rankings', () => {
  // Placeholder detection covers raw Free Slot titles and published Bib placeholders without false positives.
  assert.equal(isUnnamedFreeSlot({ isFreeSlot: true, fullName: 'FREE SOLO SLOT' }), true);
  assert.equal(isUnnamedFreeSlot({ isFreeSlot: true, fullName: 'Free Slot 15-155' }), true);
  assert.equal(isUnnamedFreeSlot({ isFreeSlot: true, fullName: 'Free Slots' }), true);
  assert.equal(isUnnamedFreeSlot({ isFreeSlot: true, fullName: 'Bib 15-155' }), true);
  assert.equal(isUnnamedFreeSlot({ isFreeSlot: true, fullName: 'Bib #15-155' }), true);
  assert.equal(isUnnamedFreeSlot({ isFreeSlot: true, fullName: 'JUNE L. BASTIDA' }), false);
  assert.equal(isUnnamedFreeSlot({ isFreeSlot: true, fullName: 'BIBOY CRUZ' }), false);

  const race15k: Race = {
    ...baseRace,
    completedAt: '2026-12-06T12:00:00.000Z',
    distances: [{ id: 'd15', km: 15, label: '15K', price: 1000 }],
    checkpoints: [
      { id: 'cp-start', label: 'Start', type: 'start', order: 0 },
      { id: 'cp-finish', label: 'Finish', type: 'finish', order: 1 },
    ],
    ageCategories: [
      { id: 'm-30-39', gender: 'male', minAge: 30, maxAge: 39, label: 'Male 30-39' },
    ],
  };

  const registeredRunner = makeRunner({
    uid: 'reg-1',
    bibNumber: '15-001',
    fullName: 'JUAN DELA CRUZ',
    distance: '15K',
    gender: 'male',
    age: 31,
  });
  const freeSlotToEdit = makeRunner({
    uid: 'free_race15_1',
    bibNumber: '15-155',
    fullName: 'FREE SOLO SLOT',
    distance: '15K',
    gender: 'male',
    age: 18,
    ageNotProvided: true,
    isFreeSlot: true,
  });
  const unnamedFreeSlot = makeRunner({
    uid: 'free_race15_2',
    bibNumber: '15-156',
    fullName: 'FREE SOLO SLOT',
    distance: '15K',
    gender: 'male',
    age: 18,
    ageNotProvided: true,
    isFreeSlot: true,
  });

  // Organizer edits Free Slot #15-155 (already has timing reads so bib is locked) with name + age.
  const draft = {
    ...buildRunnerEditDraft(freeSlotToEdit, race15k),
    fullName: 'JUNE L. BASTIDA',
    gender: 'male' as const,
    age: '34',
  };
  const built = buildRunnerEditUpdate({
    runner: freeSlotToEdit,
    race: race15k,
    runnerProfiles: [registeredRunner, freeSlotToEdit, unnamedFreeSlot],
    hasTimingReads: true,
    canEditProfile: true,
    canEditBib: true,
    draft,
  });
  assert.equal(built.ok, true);
  if (!built.ok || !built.hasChanges) throw new Error('Expected runner edit changes');
  const editedProfile = applyRunnerEditToProfile(freeSlotToEdit, built.setFields, built.clearFields);
  assert.equal(editedProfile.fullName, 'JUNE L. BASTIDA');
  assert.equal(editedProfile.age, 34);
  assert.equal(editedProfile.ageNotProvided, undefined);
  assert.equal(editedProfile.isFreeSlot, true);

  const makeReads = (bib: string, minute: number): ChipRead[] => [
    {
      id: `s-${bib}`,
      raceId: race15k.id,
      bibNumber: bib,
      checkpointId: 'cp-start',
      timestamp: '2026-12-06T05:00:00.000Z',
      source: 'rfid-bridge',
      recordedBy: 'system',
      createdAt: '2026-12-06T05:00:00.000Z',
    },
    {
      id: `f-${bib}`,
      raceId: race15k.id,
      bibNumber: bib,
      checkpointId: 'cp-finish',
      timestamp: `2026-12-06T06:${String(minute).padStart(2, '0')}:00.000Z`,
      source: 'rfid-bridge',
      recordedBy: 'system',
      createdAt: `2026-12-06T06:${String(minute).padStart(2, '0')}:00.000Z`,
    },
  ];

  const chipReads = [
    ...makeReads('15-001', 10),
    ...makeReads('15-155', 12),
    ...makeReads('15-156', 14),
  ];
  const nextProfiles = [registeredRunner, editedProfile, unnamedFreeSlot];
  const results = computeResults(race15k.checkpoints, chipReads, nextProfiles, race15k.ageCategories, race15k);
  const snapshot = buildPublicLiveResultsSnapshot({
    race: race15k,
    runnerProfiles: nextProfiles,
    chipReads,
    results,
    updatedAt: '2026-12-06T12:15:00.000Z',
    completed: true,
    canPublishTiming: true,
  });

  // All runners (registered, edited Free Slot, unnamed Free Slot) share "15K Solo" overall ranking.
  assert.equal(
    snapshot.officialResults.some((entry) => /free slot/i.test(entry.distance)),
    false,
    'Published official results must not have a Free Slots division',
  );
  assert.deepEqual(
    snapshot.officialResults.map((entry) => ({
      bib: entry.bibNumber,
      name: entry.fullName,
      distance: entry.distance,
      rank: entry.overallRank,
      isFreeSlot: Boolean(entry.isFreeSlot),
    })),
    [
      { bib: '15-001', name: 'JUAN DELA CRUZ', distance: '15K Solo', rank: 1, isFreeSlot: false },
      { bib: '15-155', name: 'JUNE L. BASTIDA', distance: '15K Solo', rank: 2, isFreeSlot: false },
      { bib: '15-156', name: 'Bib 15-156', distance: '15K Solo', rank: 3, isFreeSlot: true },
    ],
  );
  assert.equal(
    snapshot.leaders.find((leader) => leader.bibNumber === '15-155')?.fullName,
    'JUNE L. BASTIDA',
  );
});
