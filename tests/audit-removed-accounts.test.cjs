const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  maskEmail,
  classifyRemovedAccounts,
  canClearOrphanedTombstone,
} = require('../scripts/audit-removed-accounts.cjs');

test('maskEmail redacts local part while keeping domain readable and handles short/empty emails safely', () => {
  assert.equal(maskEmail('patrickjoshanedez35@gmail.com'), 'pa***@gmail.com');
  assert.equal(maskEmail('ab@example.com'), 'a***@example.com');
  assert.equal(maskEmail('a@example.com'), '***@example.com');
  assert.equal(maskEmail('invalid-email'), '***');
  assert.equal(maskEmail(''), '***');
  assert.equal(maskEmail(null), '***');
});

test('classifyRemovedAccounts separates linked tombstones from orphaned tombstones', () => {
  const usersDocs = [
    { id: 'uid_active', data: () => ({ email: 'active@example.com' }) },
    { id: 'uid_linked', data: () => ({ email: 'linked@example.com', accessRemoved: true }) },
  ];
  const removedDocs = [
    { id: 'uid_linked', data: () => ({ email: 'linked@example.com', removedAt: '2026-11-20T00:00:00Z' }) },
    { id: 'uid_orphan_1', data: () => ({ email: 'orphan1@example.com', removedAt: '2026-09-11T11:32:17.148Z' }) },
    { id: 'uid_orphan_2', data: () => ({ removedAt: '2026-09-12T00:00:00Z' }) },
  ];

  const classified = classifyRemovedAccounts(usersDocs, removedDocs);
  assert.equal(classified.linked.length, 1);
  assert.equal(classified.linked[0].uid, 'uid_linked');
  assert.equal(classified.orphaned.length, 2);
  assert.deepEqual(classified.orphaned.map((entry) => entry.uid), ['uid_orphan_1', 'uid_orphan_2']);
  assert.equal(classified.orphaned[0].email, 'orphan1@example.com');
  assert.equal(classified.orphaned[1].email, '');
});

test('canClearOrphanedTombstone only allows clearing when removedAccounts exists and users doc does not', () => {
  assert.deepEqual(canClearOrphanedTombstone({ removedExists: true, userExists: false }), { ok: true });

  const missing = canClearOrphanedTombstone({ removedExists: false, userExists: false });
  assert.equal(missing.ok, false);
  assert.match(missing.reason, /does not exist/i);

  const linked = canClearOrphanedTombstone({ removedExists: true, userExists: true });
  assert.equal(linked.ok, false);
  assert.match(linked.reason, /users\/.*exists|Access/i);
});
