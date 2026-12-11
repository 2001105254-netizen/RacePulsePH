const crypto = require('crypto');
const policy = require('./access-policy');
const { getSystemTelemetrySnapshot, recordClientErrorEvent, recordPresenceHeartbeat } = require('./telemetry-service');
const DEV_PIN_RE = /^[a-zA-Z0-9]{4,12}$/;
function hashDevPin(pin, saltHex) {
  return crypto.scryptSync(pin, saltHex, 32).toString('hex');
}
function verifyDevPinHash(pin, saltHex, expectedHex) {
  const actualBuf = Buffer.from(hashDevPin(pin, saltHex), 'hex');
  const expectedBuf = Buffer.from(String(expectedHex || ''), 'hex');
  return actualBuf.length === expectedBuf.length && crypto.timingSafeEqual(actualBuf, expectedBuf);
}
function fail(message, status = 400) { throw Object.assign(new Error(message), { status }); }
function createAccessService(db, auth = null) {
  const userRef = uid => db.doc(`users/${uid}`), accessRef = uid => db.doc(`userAccess/${uid}`);
  async function execute(actorUid, path, input) {
    const [actorDoc, actorState] = await Promise.all([userRef(actorUid).get(), accessRef(actorUid).get()]);
    const actor = actorDoc.exists ? { ...actorDoc.data(), uid: actorUid } : null;
    if (!actor) fail('Your app account is unavailable.', 403);
    const actorAccess = policy.accessFor(actor, actorState.data());
    if (actorAccess.status !== 'active') fail('Your account access is suspended.', 403);
    if (actor.accessRemoved === true) fail('Your app account is unavailable.', 403);
    if (path === '/presence/heartbeat') {
      return recordPresenceHeartbeat(db, {
        uid: actorUid,
        role: actor.role,
        platform: input?.platform || 'web',
        workspace: input?.workspace || 'personal',
      });
    }
    if (path === '/telemetry/client-error') {
      return recordClientErrorEvent(db, {
        uid: actorUid,
        role: actor.role,
        platform: input?.platform || 'web',
        workspace: input?.workspace || 'personal',
        boundary: input?.boundary,
        errorName: input?.errorName,
        message: input?.message,
        route: input?.route,
        appVersion: input?.appVersion,
      });
    }
    if (path === '/session') {
      const existingPerms = actorState.exists ? (actorState.data()?.permissions || {}) : null;
      const missingPermissionKey = !actorState.exists || policy.keys.some(key => typeof existingPerms[key] !== 'boolean');
      if (missingPermissionKey) {
        await db.runTransaction(async tx => {
          const [latestUser, latestAccess] = await Promise.all([tx.get(userRef(actorUid)), tx.get(accessRef(actorUid))]);
          if (!latestUser.exists) return;
          if (!latestAccess.exists) {
            /** @type {any} */
            const baseline = policy.accessFor(latestUser.data());
            baseline.permissions = Object.fromEntries(policy.keys.map(key => [key, policy.can(latestUser.data(), baseline, key)]));
            tx.create(accessRef(actorUid), baseline);
            return;
          }
          const current = latestAccess.data() || {};
          const latestPerms = current.permissions || {};
          if (policy.keys.some(key => typeof latestPerms[key] !== 'boolean')) {
            const merged = policy.accessFor(latestUser.data(), current);
            const permissions = Object.fromEntries(policy.keys.map(key => [key, policy.can(latestUser.data(), merged, key)]));
            tx.update(accessRef(actorUid), { permissions });
          }
        });
      }
      if (input?.scanningRaceId) {
        if (typeof input.scanningRaceId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(input.scanningRaceId)) fail('Invalid race.');
        const race = await db.doc(`races/${input.scanningRaceId}`).get();
        if (!race.exists || race.data().completedAt || !policy.can(actor, actorAccess, 'timing.scan') || !policy.inScope(actor, actorAccess, { ...race.data(), id: race.id })) fail('Timing is unavailable for this race.', 403);
      }
      let allowedRaceIds = actorAccess.raceIds;
      if (actorAccess.scope === 'owned-assigned') {
        const lists = await Promise.all([db.collection('races').where('createdBy', '==', actorUid).get(), db.collection('races').where('organizerIds', 'array-contains', actorUid).get()]);
        allowedRaceIds = [...new Set(lists.flatMap(list => list.docs.map(doc => doc.id)))];
      }
      const ownSplits = policy.can(actor, actorAccess, 'personal.results') ? (await db.collection('runners').where('uid', '==', actorUid).get()).docs.map(doc => ({ raceId: doc.data().raceId, bibNumber: doc.data().bibNumber })) : [];
      return { uid: actorUid, role: actor.role, authority: policy.isAuthority(actor, actorAccess), permissions: Object.fromEntries(policy.keys.map(key => [key, policy.can(actor, actorAccess, key)])), scope: actorAccess.scope, allowedRaceIds, ownSplits, revision: actorAccess.revision };
    }
    if (path === '/dev-mode/status') {
      const snap = await db.doc('accessSystem/devMode').get();
      const data = snap.exists ? snap.data() : null;
      return {
        configured: Boolean(data?.pinHash && data?.pinSalt),
        updatedAt: data?.updatedAt || null,
        updatedByName: data?.updatedByName || null,
      };
    }
    if (path === '/dev-mode/verify') {
      const pin = typeof input?.pin === 'string' ? input.pin.trim() : '';
      const snap = await db.doc('accessSystem/devMode').get();
      const data = snap.exists ? snap.data() : null;
      if (!data?.pinHash || !data?.pinSalt) {
        fail('Developer Mode PIN is not configured yet. Ask an Admin to set it in Admin settings.', 409);
      }
      if (!DEV_PIN_RE.test(pin) || !verifyDevPinHash(pin, data.pinSalt, data.pinHash)) {
        fail('Incorrect Developer Mode PIN.', 403);
      }
      return { ok: true, unlockedAt: new Date().toISOString() };
    }
    if (path === '/dev-mode/pin') {
      if (!['admin', 'superadmin'].includes(actor.role) || actorAccess.status !== 'active') {
        fail('Admin access required to update the Developer Mode PIN.', 403);
      }
      const devModeRef = db.doc('accessSystem/devMode');
      const nowIso = new Date().toISOString();
      const updatedByName = String(actor.displayName || actor.email || actorUid).slice(0, 80);
      if (input?.clear === true) {
        await devModeRef.set({
          pinHash: null,
          pinSalt: null,
          updatedAt: nowIso,
          updatedBy: actorUid,
          updatedByName,
        });
        return { configured: false, updatedAt: nowIso, updatedByName };
      }
      const pin = typeof input?.pin === 'string' ? input.pin.trim() : '';
      if (!DEV_PIN_RE.test(pin)) {
        fail('PIN must be 4 to 12 letters or digits.', 400);
      }
      const pinSalt = crypto.randomBytes(16).toString('hex');
      const pinHash = hashDevPin(pin, pinSalt);
      await devModeRef.set({
        pinHash,
        pinSalt,
        updatedAt: nowIso,
        updatedBy: actorUid,
        updatedByName,
      });
      return { configured: true, updatedAt: nowIso, updatedByName };
    }
    if (!policy.isAuthority(actor, actorAccess)) fail('Super Admin access required.', 403);
    if (path === '/telemetry') {
      return getSystemTelemetrySnapshot(db, {
        forceRefresh: input?.forceRefresh === true,
      });
    }
    if (typeof input?.uid !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(input.uid)) fail('Invalid user.');
    if (path === '/history') {
      const rows = await db.collection('accessHistory').where('targetUid', '==', input.uid).orderBy('at', 'desc').limit(100).get();
      return { history: rows.docs.map(doc => ({ id: doc.id, ...doc.data() })) };
    }
    if (!['/save', '/restore', '/remove'].includes(path)) fail('Unknown access command.', 404);
    if (typeof input.requestId !== 'string' || !/^[a-zA-Z0-9-]{16,64}$/.test(input.requestId)) fail('Invalid request ID.');
    if (!Number.isInteger(input.revision) || input.revision < 0) fail('Invalid revision.');
    const rollout = await db.doc('accessSystem/rollout').get();
    if (rollout.data()?.enforcementReady !== true) fail('Access changes are awaiting rollout activation.', 409);
    const digest = crypto.createHash('sha256').update(JSON.stringify({ path, input })).digest('hex');
    const historyRef = db.doc(`accessHistory/${actorUid}_${input.requestId}`);
    let shouldRevokeTokens = false;
    await db.runTransaction(async tx => {
      const registryRef = db.doc('accessSystem/authority');
      const [freshActor, freshActorAccess, target, access, previous, registry, restore] = await Promise.all([
        tx.get(userRef(actorUid)), tx.get(accessRef(actorUid)), tx.get(userRef(input.uid)), tx.get(accessRef(input.uid)), tx.get(historyRef), tx.get(registryRef),
        path === '/restore' && typeof input.historyId === 'string' && /^[a-zA-Z0-9_-]{1,256}$/.test(input.historyId) ? tx.get(db.doc(`accessHistory/${input.historyId}`)) : Promise.resolve(null),
      ]);
      if (!policy.isAuthority(freshActor.data(), freshActorAccess.data())) fail('Super Admin access required.', 403);
      if (previous.exists) { if (previous.data().digest !== digest) fail('Request ID already used.', 409); return; }
      if (!target.exists) fail('User no longer exists.', 404);
      if ((access.data()?.revision || 0) !== input.revision) fail('Access changed. Reload this user and review your changes.', 409);
      let change = input;
      if (path === '/restore') {
        if (!restore?.exists || restore.data().targetUid !== input.uid || !restore.data().after?.access) fail('Invalid history entry.');
        change = { ...restore.data().after.access, role: restore.data().after.role, approved: restore.data().after.approved, revision: input.revision };
      }
      if (path === '/remove') change = { ...policy.accessFor(target.data(), access.data()), revision: input.revision, role: target.data().role, status: 'suspended' };
      let next;
      try {
        next = policy.validate(change);
      } catch (err) {
        fail(err.message, 400);
      }
      const wasPrivileged = ['superadmin', 'admin'].includes(target.data().role);
      const isDemoted = wasPrivileged && change.role !== target.data().role;
      shouldRevokeTokens = path === '/remove' || next.status !== 'active' || isDemoted;
      const approved = change.role === 'organizer' ? (path === '/remove' ? false : change.approved ?? target.data().approved ?? false) : true;
      if (input.uid === actorUid && (change.role !== 'superadmin' || next.status !== 'active' || path === '/remove')) fail('You cannot remove your own Super Admin access.');
      if (target.data().role === 'superadmin' || change.role === 'superadmin') {
        if (!registry.exists || !Array.isArray(registry.data().members)) fail('Authority registry is unavailable.', 409);
        const members = new Set(registry.data().members);
        if (change.role === 'superadmin' && next.status === 'active' && path !== '/remove') members.add(input.uid); else members.delete(input.uid);
        if (!members.size) fail('At least one active Super Admin must remain.');
        tx.set(registryRef, { members: [...members] });
      }
      const at = new Date().toISOString();
      /** @type {any} */
      const after = { ...next, revision: input.revision + 1, updatedBy: actorUid, updatedAt: at };
      after.permissions = Object.fromEntries(policy.keys.map(key => [key, policy.can({ ...target.data(), role: change.role, approved }, after, key)]));
      tx.set(accessRef(input.uid), after);
      const accessRemoved = path === '/remove' || (next.status !== 'active' && target.data().accessRemoved === true);
      tx.update(userRef(input.uid), { role: change.role, approved, accessRemoved });
      if (path === '/remove') tx.set(db.doc(`removedAccounts/${input.uid}`), { removedAt: at, email: target.data().email || '' });
      else if (next.status === 'active' && target.data().accessRemoved) tx.delete(db.doc(`removedAccounts/${input.uid}`));
      tx.create(historyRef, { targetUid: input.uid, actorUid, actorName: actor.displayName || actor.email || actorUid, at, digest, action: path.slice(1), restoreSource: path === '/restore' ? input.historyId : null,
        before: { role: target.data().role, approved: target.data().approved, access: policy.accessFor(target.data(), access.data()) }, after: { role: change.role, approved, access: after } });
    });
    if (shouldRevokeTokens && auth && typeof auth.revokeRefreshTokens === 'function') {
      let tokensRevoked = false;
      try {
        await auth.revokeRefreshTokens(input.uid);
        tokensRevoked = true;
      } catch (err) {
        if (err?.code !== 'auth/user-not-found') {
          console.warn('Refresh token revocation warning', { code: err?.code || 'revoke_failed' });
        }
      }
      return { saved: true, tokensRevoked };
    }
    return { saved: true };
  }
  return { execute };
}
module.exports = { createAccessService };
