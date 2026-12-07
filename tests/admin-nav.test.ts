import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as adminNav from '../src/lib/adminNav.ts';

function makeAllowed(keys: readonly adminNav.AdminTab[]): Record<adminNav.AdminTab, boolean> {
  const allowedSet = new Set<adminNav.AdminTab>(keys);
  return {
    events: allowedSet.has('events'),
    timing: allowedSet.has('timing'),
    hub: allowedSet.has('hub'),
    engraving: allowedSet.has('engraving'),
    race: allowedSet.has('race'),
    routes: allowedSet.has('routes'),
    bibstudio: allowedSet.has('bibstudio'),
    frames: allowedSet.has('frames'),
    highlights: allowedSet.has('highlights'),
    badges: allowedSet.has('badges'),
    clubs: allowedSet.has('clubs'),
    moderation: allowedSet.has('moderation'),
    organizers: allowedSet.has('organizers'),
    runners: allowedSet.has('runners'),
    access: allowedSet.has('access'),
  };
}

test('ADMIN_NAV_GROUPS and ADMIN_TAB_ORDER cover all 15 tabs cleanly without duplicates or em dashes', () => {
  const groupTabKeys = adminNav.ADMIN_NAV_GROUPS.flatMap((group) => group.tabs);
  assert.equal(groupTabKeys.length, 15);
  assert.equal(new Set(groupTabKeys).size, 15);
  assert.deepEqual([...adminNav.ADMIN_TAB_ORDER], groupTabKeys);

  for (const group of adminNav.ADMIN_NAV_GROUPS) {
    assert.equal(group.label.includes('\u2014'), false, `Em dash found in group label: ${group.label}`);
  }
  for (const key of adminNav.ADMIN_TAB_ORDER) {
    const meta = adminNav.ADMIN_NAV_ITEM_META[key];
    assert.ok(meta, `Missing metadata for ${key}`);
    assert.equal(meta.label.includes('\u2014'), false, `Em dash found in item label: ${meta.label}`);
    assert.equal(meta.shortLabel.includes('\u2014'), false, `Em dash found in shortLabel: ${meta.shortLabel}`);
    assert.equal(adminNav.resolveAdminNavGroupForTab(key), meta.groupId);
  }
});

test('buildPermittedAdminNavGroups prunes empty groups by permission scope', () => {
  const superAdminGroups = adminNav.buildPermittedAdminNavGroups(makeAllowed(adminNav.ADMIN_TAB_ORDER));
  assert.deepEqual(
    superAdminGroups.map((g) => g.id),
    ['race-day', 'race-build', 'community', 'people-access'],
  );

  const organizerGroups = adminNav.buildPermittedAdminNavGroups(
    makeAllowed(['events', 'timing', 'hub', 'race', 'routes']),
  );
  assert.deepEqual(
    organizerGroups.map((g) => g.id),
    ['race-day', 'race-build'],
  );
  assert.deepEqual(
    organizerGroups[0].items.map((item) => item.key),
    ['events', 'timing', 'hub'],
  );
  assert.deepEqual(
    organizerGroups[1].items.map((item) => item.key),
    ['race', 'routes'],
  );

  const moderationOnly = adminNav.buildPermittedAdminNavGroups(makeAllowed(['moderation']));
  assert.deepEqual(
    moderationOnly.map((g) => g.id),
    ['community'],
  );
  assert.deepEqual(
    moderationOnly[0].items.map((item) => item.key),
    ['moderation'],
  );
});

test('partitionAdminMobileNav keeps <= 5 tabs unsplit and extracts 4 primary + overflow when > 5', () => {
  const organizerFive = adminNav.partitionAdminMobileNav(['events', 'timing', 'hub', 'race', 'routes'], 4);
  assert.deepEqual(organizerFive.primary, ['events', 'timing', 'hub', 'race', 'routes']);
  assert.deepEqual(organizerFive.overflow, []);

  const fullOps = adminNav.partitionAdminMobileNav(adminNav.ADMIN_TAB_ORDER, 4);
  assert.deepEqual(fullOps.primary, ['events', 'timing', 'hub', 'race']);
  assert.equal(fullOps.overflow.length, 11);
  assert.ok(fullOps.overflow.includes('access'));
  assert.ok(fullOps.overflow.includes('engraving'));
  assert.ok(fullOps.overflow.includes('frames'));

  const noEventsBackfill = adminNav.partitionAdminMobileNav(
    ['timing', 'engraving', 'routes', 'bibstudio', 'badges', 'access'],
    4,
  );
  assert.deepEqual(noEventsBackfill.primary, ['timing', 'engraving', 'routes', 'bibstudio']);
  assert.deepEqual(noEventsBackfill.overflow, ['badges', 'access']);
});

test('resolveInitialCollapsedGroups honors defaults, ignores invalid storage, and opens active tab group', () => {
  const allGroups = adminNav.buildPermittedAdminNavGroups(makeAllowed(adminNav.ADMIN_TAB_ORDER));

  const defaults = adminNav.resolveInitialCollapsedGroups(null, allGroups, 'events');
  assert.deepEqual(defaults, {
    'race-day': false,
    'race-build': false,
    community: true,
    'people-access': true,
  });

  const malformed = adminNav.resolveInitialCollapsedGroups('{bad-json', allGroups, 'badges');
  assert.equal(malformed.community, false, 'Active tab group must start expanded');
  assert.equal(malformed['people-access'], true);

  const persisted = adminNav.resolveInitialCollapsedGroups(
    JSON.stringify({ 'race-day': true, 'race-build': false, community: false, 'people-access': true }),
    allGroups,
    'access',
  );
  assert.equal(persisted['race-day'], true);
  assert.equal(persisted.community, false);
  assert.equal(persisted['people-access'], false, 'Stored collapsed state must yield to active tab');
});
