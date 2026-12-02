'use strict';

/**
 * Read-only-by-default audit and safe cleanup helper for legacy orphaned
 * `removedAccounts/{uid}` tombstones that lack a matching `users/{uid}` doc.
 */

const VALID_UID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function maskEmail(email) {
  const raw = typeof email === 'string' ? email.trim() : '';
  const atIndex = raw.indexOf('@');
  if (atIndex <= 0 || atIndex === raw.length - 1) return '***';
  const local = raw.slice(0, atIndex);
  const domain = raw.slice(atIndex + 1);
  if (local.length <= 1) return `***@${domain}`;
  if (local.length === 2) return `${local[0]}***@${domain}`;
  return `${local.slice(0, 2)}***@${domain}`;
}

function classifyRemovedAccounts(usersDocs, removedDocs) {
  const userIds = new Set((usersDocs || []).map((docSnap) => docSnap.id));
  const linked = [];
  const orphaned = [];

  for (const docSnap of removedDocs || []) {
    const data = typeof docSnap.data === 'function' ? docSnap.data() || {} : {};
    const entry = {
      uid: docSnap.id,
      email: typeof data.email === 'string' ? data.email : '',
      removedAt: typeof data.removedAt === 'string' ? data.removedAt : '',
    };
    if (userIds.has(docSnap.id)) {
      linked.push(entry);
    } else {
      orphaned.push(entry);
    }
  }

  return { linked, orphaned };
}

function canClearOrphanedTombstone({ removedExists, userExists }) {
  if (!removedExists) {
    return { ok: false, reason: 'removedAccounts tombstone does not exist.' };
  }
  if (userExists) {
    return {
      ok: false,
      reason: 'Matching users/{uid} document exists; restore through Super Admin Access instead.',
    };
  }
  return { ok: true };
}

async function runCli(argv) {
  let clearUid = null;
  let apply = false;
  let showEmails = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--clear-uid') {
      clearUid = argv[++i] || '';
    } else if (arg === '--apply') {
      apply = true;
    } else if (arg === '--show-emails') {
      showEmails = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  const { connect } = require('./firebase-management.cjs');
  const db = await connect();

  if (clearUid !== null) {
    if (!VALID_UID_RE.test(clearUid)) {
      throw new Error('Invalid --clear-uid value.');
    }
    const [removedSnap, userSnap] = await Promise.all([
      db.doc(`removedAccounts/${clearUid}`).get(),
      db.doc(`users/${clearUid}`).get(),
    ]);
    const decision = canClearOrphanedTombstone({
      removedExists: removedSnap.exists,
      userExists: userSnap.exists,
    });
    if (!decision.ok) {
      throw new Error(decision.reason);
    }
    const data = removedSnap.data() || {};
    const preview = {
      action: 'clear-orphaned-tombstone',
      mode: apply ? 'apply' : 'dry-run',
      uid: clearUid,
      email: showEmails ? data.email || '' : maskEmail(data.email || ''),
      removedAt: data.removedAt || '',
    };
    if (apply) {
      await db.doc(`removedAccounts/${clearUid}`).delete();
      preview.deleted = true;
    }
    process.stdout.write(`${JSON.stringify(preview, null, 2)}\n`);
    return;
  }

  const [usersSnap, removedSnap] = await Promise.all([
    db.collection('users').get(),
    db.collection('removedAccounts').get(),
  ]);
  const { linked, orphaned } = classifyRemovedAccounts(usersSnap.docs, removedSnap.docs);
  const report = {
    mode: 'read-only',
    totalUsers: usersSnap.size,
    totalRemovedAccounts: removedSnap.size,
    linkedCount: linked.length,
    orphanedCount: orphaned.length,
    orphaned: orphaned.map((entry) => ({
      uid: entry.uid,
      email: showEmails ? entry.email : maskEmail(entry.email),
      removedAt: entry.removedAt,
    })),
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

if (require.main === module) {
  runCli(process.argv.slice(2)).catch((err) => {
    process.stderr.write(`${err.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  maskEmail,
  classifyRemovedAccounts,
  canClearOrphanedTombstone,
};
