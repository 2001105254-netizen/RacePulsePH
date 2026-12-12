import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Race, RunnerProfile } from '../src/types';
import {
  MAX_REGISTRATION_REDIRECT_URL_LENGTH,
  RACE_SETUP_OPERATIONAL_KEYS,
  buildRaceSetupUpdatePatch,
  buildRunnerProfileUpdatePatch,
  getRaceRegistrationRedirectUrl,
  isRaceRegistrationOpen,
  isValidRaceDocId,
  openExternalRegistrationUrl,
  resolveDeepLinkRegistrationRedirect,
  safeRegistrationRedirectUrl,
  shouldHoldForPendingRedirect,
  validateRegistrationRedirectConfig,
} from '../src/lib/raceRegistration';
import { registrationRaceIdFromUrl } from '../src/lib/appRouting';
import { summarizeRacePaymentMode } from '../src/lib/runnerRegistrationGuide';

function makeRace(overrides: Partial<Race> = {}): Race {
  return {
    id: 'race_redirect_1',
    name: 'Manila Bay 10K',
    date: '2026-12-20',
    checkpoints: [
      { id: 'start', label: 'Start', order: 0, type: 'start' },
      { id: 'finish', label: 'Finish', order: 1, type: 'finish' },
    ],
    ageCategories: [],
    distances: [{ id: 'd1', km: 10, price: 850, label: '10K' }],
    inclusions: ['Singlet', 'Medal'],
    createdBy: 'org_owner',
    createdAt: '2026-12-01T00:00:00.000Z',
    registrationOpen: true,
    ...overrides,
  };
}

test('getRaceRegistrationRedirectUrl returns normalized http(s) URL only when open and enabled', () => {
  const openHttps = makeRace({
    registrationRedirectEnabled: true,
    registrationRedirectUrl: '  https://register.example.com/events/manila-10k?ref=rp  ',
  });
  assert.equal(
    getRaceRegistrationRedirectUrl(openHttps, '2026-12-09'),
    'https://register.example.com/events/manila-10k?ref=rp',
  );

  const openHttp = makeRace({
    registrationRedirectEnabled: true,
    registrationRedirectUrl: 'http://events.example.org/signup',
  });
  assert.equal(
    getRaceRegistrationRedirectUrl(openHttp, '2026-12-09'),
    'http://events.example.org/signup',
  );
});

test('isRaceRegistrationOpen and getRaceRegistrationRedirectUrl return closed/undefined for completed, closed, disabled, or mystery races', () => {
  const baseUrl = 'https://register.example.com/manila-10k';

  const completedOpenRace = makeRace({
    completedAt: '2026-12-09T02:00:00.000Z',
    registrationOpen: true,
    registrationRedirectEnabled: true,
    registrationRedirectUrl: baseUrl,
  });
  assert.equal(isRaceRegistrationOpen(completedOpenRace, '2026-12-09'), false);
  assert.equal(getRaceRegistrationRedirectUrl(completedOpenRace, '2026-12-09'), undefined);

  assert.equal(
    getRaceRegistrationRedirectUrl(makeRace({ registrationRedirectEnabled: false, registrationRedirectUrl: baseUrl }), '2026-12-09'),
    undefined,
  );
  assert.equal(
    getRaceRegistrationRedirectUrl(makeRace({ registrationRedirectUrl: baseUrl }), '2026-12-09'),
    undefined,
  );
  assert.equal(
    getRaceRegistrationRedirectUrl(
      makeRace({ registrationOpen: false, registrationRedirectEnabled: true, registrationRedirectUrl: baseUrl }),
      '2026-12-09',
    ),
    undefined,
  );
  assert.equal(
    getRaceRegistrationRedirectUrl(
      makeRace({ registrationCloseDate: '2026-12-08', registrationRedirectEnabled: true, registrationRedirectUrl: baseUrl }),
      '2026-12-09',
    ),
    undefined,
  );
  assert.equal(
    getRaceRegistrationRedirectUrl(
      makeRace({ isMysteryRace: true, registrationRedirectEnabled: true, registrationRedirectUrl: baseUrl }),
      '2026-12-09',
    ),
    undefined,
  );
  assert.equal(getRaceRegistrationRedirectUrl(null, '2026-12-09'), undefined);
  assert.equal(getRaceRegistrationRedirectUrl(undefined, '2026-12-09'), undefined);
});

test('safeRegistrationRedirectUrl and getRaceRegistrationRedirectUrl reject unsafe schemes, whitespace, and > 2048 chars', () => {
  const longPath = 'a'.repeat(MAX_REGISTRATION_REDIRECT_URL_LENGTH);
  for (const badUrl of [
    '',
    '   ',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'ftp://files.example.com/reg',
    'example.com/no-scheme',
    'https://example.com/has space',
    `https://example.com/${longPath}`,
  ]) {
    assert.equal(safeRegistrationRedirectUrl(badUrl), undefined);
    assert.equal(
      getRaceRegistrationRedirectUrl(
        makeRace({ registrationRedirectEnabled: true, registrationRedirectUrl: badUrl }),
        '2026-12-09',
      ),
      undefined,
      `Expected rejection for ${badUrl.slice(0, 40)}`,
    );
  }
});

test('validateRegistrationRedirectConfig enforces required valid URL when enabled and preserves valid URL when disabled', () => {
  assert.deepEqual(validateRegistrationRedirectConfig(false, ''), { ok: true, normalizedUrl: '' });
  assert.deepEqual(validateRegistrationRedirectConfig(false, '   '), { ok: true, normalizedUrl: '' });
  assert.deepEqual(validateRegistrationRedirectConfig(false, 'https://partner.example.ph/join'), {
    ok: true,
    normalizedUrl: 'https://partner.example.ph/join',
  });
  assert.deepEqual(validateRegistrationRedirectConfig(true, '  https://partner.example.ph/join  '), {
    ok: true,
    normalizedUrl: 'https://partner.example.ph/join',
  });

  assert.equal(validateRegistrationRedirectConfig(true, '').ok, false);
  assert.equal(validateRegistrationRedirectConfig(false, 'javascript:alert(1)').ok, false);
  assert.equal(validateRegistrationRedirectConfig(true, 'partner.example.ph/join').ok, false);
  assert.equal(validateRegistrationRedirectConfig(true, 'https://partner.example.ph/my race').ok, false);
  assert.equal(
    validateRegistrationRedirectConfig(
      true,
      `https://partner.example.ph/${'x'.repeat(MAX_REGISTRATION_REDIRECT_URL_LENGTH)}`,
    ).ok,
    false,
  );
});

test('openExternalRegistrationUrl honors WHATWG window.open semantics without double-navigating the current tab', () => {
  // Real browser WHATWG behavior: passing noopener/noreferrer forces window.open to return null
  // even when the tab opens. Opening a blank tab first, severing opener, and calling replace avoids
  // both tabnapping and spurious location.assign fallbacks.
  const openCalls: Array<[string | undefined, string | undefined, string | undefined]> = [];
  const childReplaced: string[] = [];
  const parentAssigned: string[] = [];
  let childOpener: unknown = { parent: true };

  const realSpecWindow = {
    open: (url?: string, target?: string, features?: string) => {
      openCalls.push([url, target, features]);
      if (features && /\b(noopener|noreferrer)\b/i.test(features)) {
        return null;
      }
      return {
        get opener() {
          return childOpener;
        },
        set opener(val: unknown) {
          childOpener = val;
        },
        location: {
          replace: (nextUrl: string) => {
            childReplaced.push(nextUrl);
          },
        },
      } as unknown as Window;
    },
    location: {
      assign: (url: string) => {
        parentAssigned.push(url);
      },
    } as Location,
  };

  assert.equal(openExternalRegistrationUrl('https://partner.example.ph/join', realSpecWindow), true);
  assert.equal(childOpener, null, 'Opened child tab must have opener severed before navigating');
  assert.deepEqual(childReplaced, ['https://partner.example.ph/join']);
  assert.deepEqual(parentAssigned, [], 'Current tab must NOT be hijacked when new tab opened');

  // Genuine popup blocker: window.open returns null even without noopener/noreferrer -> fallback to location.assign
  const blockedParentAssigned: string[] = [];
  const blockedWindow = {
    open: () => null,
    location: {
      assign: (url: string) => {
        blockedParentAssigned.push(url);
      },
    } as Location,
  };

  assert.equal(openExternalRegistrationUrl('https://partner.example.ph/join', blockedWindow), true);
  assert.deepEqual(blockedParentAssigned, ['https://partner.example.ph/join']);

  // Unsafe URL never calls open or assign
  const unsafeCalls: string[] = [];
  const guardWindow = {
    open: (url?: string) => {
      unsafeCalls.push(String(url));
      return null;
    },
    location: {
      assign: (url: string) => {
        unsafeCalls.push(url);
      },
    } as Location,
  };
  assert.equal(openExternalRegistrationUrl('javascript:alert(1)', guardWindow), false);
  assert.deepEqual(unsafeCalls, []);
});

test('isValidRaceDocId and registrationRaceIdFromUrl reject multi-segment paths and traversal IDs', () => {
  assert.equal(isValidRaceDocId('race_123-abc'), true);
  assert.equal(isValidRaceDocId('foo/bar'), false);
  assert.equal(isValidRaceDocId('a/b/c'), false);
  assert.equal(isValidRaceDocId('..'), false);
  assert.equal(isValidRaceDocId('.'), false);
  assert.equal(isValidRaceDocId(''), false);
  assert.equal(isValidRaceDocId('a'.repeat(65)), false);

  assert.equal(registrationRaceIdFromUrl('?register=race_123-abc'), 'race_123-abc');
  assert.equal(registrationRaceIdFromUrl('?register=foo/bar'), null);
  assert.equal(registrationRaceIdFromUrl('?register=a/b/c'), null);
  assert.equal(registrationRaceIdFromUrl('?register=..'), null);
  assert.equal(registrationRaceIdFromUrl('?register='), null);
});

test('shouldHoldForPendingRedirect gates rendering while cold ?register=<raceId> lookup is unresolved', () => {
  assert.equal(shouldHoldForPendingRedirect(null, null), false);
  assert.equal(shouldHoldForPendingRedirect('race_1', null), true);
  assert.equal(shouldHoldForPendingRedirect('race_1', 'race_other'), true);
  assert.equal(shouldHoldForPendingRedirect('race_1', 'race_1'), false);
});

test('buildRaceSetupUpdatePatch prevents collaborators without payment.configure from patching distances or omitted payment fields', () => {
  const existingPaidRace = makeRace({
    id: 'race_paid_legacy',
    onlinePaymentEnabled: true,
    distances: [{ id: 'd1', km: 10, price: 850, label: '10K', hasCoupons: true }],
  });
  // Simulates RaceSetupPanel save by collaborator without payment.configure:
  // coupons were not fetched so hasCoupons dropped, and default paymentFeeMode/manualPaymentEnabled populated.
  const nextRecord: Race = {
    ...existingPaidRace,
    registrationRedirectEnabled: true,
    registrationRedirectUrl: 'https://partner.example.ph/paid',
    paymentFeeMode: 'absorbed',
    manualPaymentEnabled: false,
    distances: [{ id: 'd1', km: 10, price: 850, label: '10K' }],
  };

  const sentinel = Symbol('deleteField');
  const collabPatch = buildRaceSetupUpdatePatch(existingPaidRace, nextRecord, {
    operationalKeys: ['id', 'createdBy', 'createdAt'],
    canConfigurePayments: false,
    deleteSentinel: sentinel,
  });

  assert.deepEqual(collabPatch, {
    registrationRedirectEnabled: true,
    registrationRedirectUrl: 'https://partner.example.ph/paid',
  });

  const adminPatch = buildRaceSetupUpdatePatch(existingPaidRace, nextRecord, {
    operationalKeys: ['id', 'createdBy', 'createdAt'],
    canConfigurePayments: true,
    deleteSentinel: sentinel,
  });
  assert.equal(adminPatch.paymentFeeMode, 'absorbed');
  assert.equal(adminPatch.manualPaymentEnabled, false);
  assert.ok(Array.isArray(adminPatch.distances));
});

test('resolveDeepLinkRegistrationRedirect resolves only open redirected races', () => {
  const active = makeRace({
    registrationRedirectEnabled: true,
    registrationRedirectUrl: 'https://partner.example.ph/register',
  });
  const closed = makeRace({
    registrationOpen: false,
    registrationRedirectEnabled: true,
    registrationRedirectUrl: 'https://partner.example.ph/register',
  });
  const normal = makeRace({
    registrationRedirectEnabled: false,
    registrationRedirectUrl: 'https://partner.example.ph/register',
  });

  assert.equal(resolveDeepLinkRegistrationRedirect(active, '2026-12-09'), 'https://partner.example.ph/register');
  assert.equal(resolveDeepLinkRegistrationRedirect(closed, '2026-12-09'), undefined);
  assert.equal(resolveDeepLinkRegistrationRedirect(normal, '2026-12-09'), undefined);
  assert.equal(resolveDeepLinkRegistrationRedirect(null, '2026-12-09'), undefined);
});

test('summarizeRacePaymentMode reports external link mode only for valid redirect URLs matching redirect guard', () => {
  const redirectedPaidRace = makeRace({
    onlinePaymentEnabled: true,
    manualPaymentEnabled: false,
    registrationRedirectEnabled: true,
    registrationRedirectUrl: 'https://partner.example.ph/register',
  });
  const summary = summarizeRacePaymentMode(redirectedPaidRace, 850);
  assert.equal(summary.mode, 'external');
  assert.equal(summary.badgeLabel, 'External Link');

  // Whitespace or > 2048 chars must NOT show External Link when getRaceRegistrationRedirectUrl would reject it
  const spaceUrlRace = makeRace({
    onlinePaymentEnabled: true,
    registrationRedirectEnabled: true,
    registrationRedirectUrl: 'https://partner.example.ph/has space',
  });
  assert.equal(summarizeRacePaymentMode(spaceUrlRace, 850).mode, 'online');

  const overlongUrlRace = makeRace({
    onlinePaymentEnabled: true,
    registrationRedirectEnabled: true,
    registrationRedirectUrl: `https://partner.example.ph/${'x'.repeat(MAX_REGISTRATION_REDIRECT_URL_LENGTH)}`,
  });
  assert.equal(summarizeRacePaymentMode(overlongUrlRace, 850).mode, 'online');

  const disabledRedirectPaidRace = makeRace({
    onlinePaymentEnabled: true,
    registrationRedirectEnabled: false,
    registrationRedirectUrl: 'https://partner.example.ph/register',
  });
  assert.equal(summarizeRacePaymentMode(disabledRedirectPaidRace, 850).mode, 'online');
});

test('RACE_SETUP_OPERATIONAL_KEYS preserves podiumIneligibleBibs and waveTimingSettings when saving payment settings', () => {
  const existingRace = makeRace({
    id: 'race_asturias',
    onlinePaymentEnabled: false,
    manualPaymentEnabled: false,
    podiumIneligibleBibs: { '8K-001': 'Sub-runner' },
    waveTimingSettings: {
      '8K': {
        autoArmStartRfid: true,
        autoArmLeadSeconds: 5,
        lateStartWindowMinutes: 10,
        autoArmFinishAfterLateWindow: true,
      },
    },
    disqualifiedBibs: { '8K-099': 'Cut course' },
    gearPenalties: { '8K-012': { penaltySeconds: 1800, penaltyLabel: 'Without Mandatory Gear', missingGearNote: 'Headlamp' } },
  });
  // RaceSetupPanel constructs a record without timing-owned operational maps.
  const nextRecord = makeRace({
    id: 'race_asturias',
    onlinePaymentEnabled: false,
    manualPaymentEnabled: true,
    manualPaymentInstructions: 'Pay via GCash',
    paymentFeeMode: 'absorbed',
  });

  const sentinel = Symbol('deleteField');
  const patch = buildRaceSetupUpdatePatch(existingRace, nextRecord, {
    operationalKeys: RACE_SETUP_OPERATIONAL_KEYS,
    canConfigurePayments: true,
    deleteSentinel: sentinel,
  });

  assert.equal('podiumIneligibleBibs' in patch, false);
  assert.equal('waveTimingSettings' in patch, false);
  assert.equal('disqualifiedBibs' in patch, false);
  assert.equal('gearPenalties' in patch, false);
  assert.equal(patch.manualPaymentEnabled, true);
  assert.equal(patch.manualPaymentInstructions, 'Pay via GCash');
});

test('buildRunnerProfileUpdatePatch emits only changed runner-editable fields and never touches consent or payment metadata', () => {
  const existing: RunnerProfile = {
    uid: 'runner_1',
    raceId: 'race_kibalabag',
    fullName: 'JUAN DELA CRUZ',
    firstName: 'JUAN',
    lastName: 'DELA CRUZ',
    bibNumber: '70-001',
    distance: '70K',
    entryCategory: 'solo',
    gender: 'male',
    age: 30,
    emergencyContactName: 'MARIA',
    emergencyContactPhone: '09171234567',
    shirtSize: 'M',
    createdAt: '2026-12-01T00:00:00.000Z',
    paymentStatus: 'pending',
    paymentMethod: 'manual',
    paymentAmount: 4700,
    paymentReference: 'GCASH12345',
  };
  const next: RunnerProfile = {
    ...existing,
    shirtSize: 'L',
    emergencyContactPhone: '09189998888',
    termsAcceptedAt: '2026-12-12T00:00:00.000Z',
    marketingOptIn: true,
  };

  const patch = buildRunnerProfileUpdatePatch(existing, next);
  assert.deepEqual(patch, {
    shirtSize: 'L',
    emergencyContactPhone: '09189998888',
  });
  assert.equal('termsAcceptedAt' in patch, false);
  assert.equal('marketingOptIn' in patch, false);
  assert.equal('paymentStatus' in patch, false);
  assert.equal('distance' in patch, false);
});
