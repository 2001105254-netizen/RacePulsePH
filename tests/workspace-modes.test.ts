import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as workspaceModes from '../src/lib/workspaceModes.ts';

function makeCan(allowed: readonly string[]) {
  const set = new Set(allowed);
  return (action: string) => set.has(action);
}

test('hasNonSocialPersonalCapability excludes personal.social and recognizes participation actions', () => {
  assert.equal(workspaceModes.hasNonSocialPersonalCapability(makeCan([])), false);
  assert.equal(workspaceModes.hasNonSocialPersonalCapability(makeCan(['race.view', 'timing.view'])), false);
  assert.equal(workspaceModes.hasNonSocialPersonalCapability(makeCan(['personal.social'])), false);

  for (const action of [
    'personal.register',
    'personal.results',
    'personal.bibs',
    'personal.certificates',
    'personal.engraving',
    'personal.friends',
    'personal.record',
    'personal.clubs',
    'personal.inbox',
  ]) {
    assert.equal(
      workspaceModes.hasNonSocialPersonalCapability(makeCan([action])),
      true,
      `Expected ${action} to count as non-social personal capability`,
    );
  }
});

test('resolveAvailableWorkspaceModes returns canonical mode permutations', () => {
  assert.deepEqual(
    workspaceModes.resolveAvailableWorkspaceModes({
      operations: true,
      can: makeCan(['personal.register', 'personal.social']),
    }),
    ['operations', 'personal', 'socials'],
  );

  assert.deepEqual(
    workspaceModes.resolveAvailableWorkspaceModes({
      operations: false,
      can: makeCan(['personal.record', 'personal.social']),
    }),
    ['personal', 'socials'],
  );

  assert.deepEqual(
    workspaceModes.resolveAvailableWorkspaceModes({
      operations: true,
      can: makeCan(['personal.social']),
    }),
    ['operations', 'socials'],
  );

  assert.deepEqual(
    workspaceModes.resolveAvailableWorkspaceModes({
      operations: true,
      can: makeCan([]),
    }),
    ['operations'],
  );

  assert.deepEqual(
    workspaceModes.resolveAvailableWorkspaceModes({
      operations: false,
      can: makeCan(['personal.social']),
    }),
    ['socials'],
  );

  assert.deepEqual(
    workspaceModes.resolveAvailableWorkspaceModes({
      operations: false,
      can: makeCan(['personal.register']),
    }),
    ['personal'],
  );

  assert.deepEqual(
    workspaceModes.resolveAvailableWorkspaceModes({
      operations: false,
      can: makeCan([]),
    }),
    [],
  );
});

test('resolveDefaultWorkspaceMode and resolveEffectiveWorkspaceMode honor deep links and revocations', () => {
  const adminModes = ['operations', 'personal', 'socials'] as const;
  assert.equal(workspaceModes.resolveDefaultWorkspaceMode({ available: adminModes }), 'operations');
  assert.equal(
    workspaceModes.resolveDefaultWorkspaceMode({ available: adminModes, hasPaymentReturn: true }),
    'personal',
  );
  assert.equal(
    workspaceModes.resolveDefaultWorkspaceMode({ available: adminModes, hasRaceDeepLink: true }),
    'personal',
  );

  const runnerModes = ['personal', 'socials'] as const;
  assert.equal(workspaceModes.resolveDefaultWorkspaceMode({ available: runnerModes }), 'personal');
  assert.equal(
    workspaceModes.resolveDefaultWorkspaceMode({ available: runnerModes, hasRaceDeepLink: true }),
    'personal',
  );

  const socialOnlyModes = ['socials'] as const;
  assert.equal(
    workspaceModes.resolveDefaultWorkspaceMode({ available: socialOnlyModes, hasPaymentReturn: true }),
    'socials',
  );
  assert.equal(workspaceModes.resolveDefaultWorkspaceMode({ available: [] }), null);

  assert.equal(workspaceModes.resolveEffectiveWorkspaceMode('socials', adminModes), 'socials');
  assert.equal(workspaceModes.resolveEffectiveWorkspaceMode('socials', ['operations', 'personal'], 'operations'), 'operations');
  assert.equal(workspaceModes.resolveEffectiveWorkspaceMode('personal', ['operations']), 'operations');
  assert.equal(workspaceModes.resolveEffectiveWorkspaceMode('operations', []), null);
});

test('resolveWorkspacePresenceMode tracks operations, personal, and socials distinctly', () => {
  assert.equal(workspaceModes.resolveWorkspacePresenceMode('operations'), 'operations');
  assert.equal(workspaceModes.resolveWorkspacePresenceMode('personal'), 'personal');
  assert.equal(workspaceModes.resolveWorkspacePresenceMode('socials'), 'socials');
});

test('resolveWorkspaceDirection orders operations -> personal -> socials transitions', () => {
  assert.equal(workspaceModes.resolveWorkspaceDirection('operations', 'personal'), 'forward');
  assert.equal(workspaceModes.resolveWorkspaceDirection('personal', 'socials'), 'forward');
  assert.equal(workspaceModes.resolveWorkspaceDirection('operations', 'socials'), 'forward');
  assert.equal(workspaceModes.resolveWorkspaceDirection('socials', 'personal'), 'back');
  assert.equal(workspaceModes.resolveWorkspaceDirection('personal', 'operations'), 'back');
  assert.equal(workspaceModes.resolveWorkspaceDirection('socials', 'operations'), 'back');
});
