const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAccessService } = require('../functions/access-service');

function createInMemoryDb(initialDocs = {}) {
  const store = new Map(Object.entries(initialDocs));

  const makeSnap = (path) => ({
    exists: store.has(path),
    id: path.split('/').pop(),
    data: () => (store.has(path) ? structuredClone(store.get(path)) : undefined),
  });

  const makeRef = (path) => ({
    path,
    get: async () => makeSnap(path),
    set: async (data, opts) => {
      if (opts && opts.merge && store.has(path)) {
        store.set(path, { ...store.get(path), ...structuredClone(data) });
      } else {
        store.set(path, structuredClone(data));
      }
    },
    update: async (patch) => {
      const prev = store.get(path) || {};
      store.set(path, { ...prev, ...structuredClone(patch) });
    },
    delete: async () => {
      store.delete(path);
    },
  });

  return {
    _store: store,
    doc: (path) => makeRef(path),
    runTransaction: async (fn) => {
      const tx = {
        get: async (ref) => ref.get(),
        set: (ref, data, opts) => ref.set(data, opts),
        update: (ref, patch) => ref.update(patch),
        create: (ref, data) => ref.set(data),
        delete: (ref) => ref.delete(),
      };
      return fn(tx);
    },
  };
}

function makeSeedDb() {
  return createInMemoryDb({
    'users/u_runner': { uid: 'u_runner', role: 'runner', approved: true, displayName: 'Test Runner' },
    'users/u_org': { uid: 'u_org', role: 'organizer', approved: true, displayName: 'Race Organizer' },
    'users/u_admin': { uid: 'u_admin', role: 'admin', approved: true, displayName: 'Race Admin' },
    'users/u_super': { uid: 'u_super', role: 'superadmin', approved: true, displayName: 'Super Admin' },
  });
}

test('dev-mode/status reports unconfigured initially and never leaks hash/salt', async () => {
  const db = makeSeedDb();
  const service = createAccessService(db);

  const status = await service.execute('u_runner', '/dev-mode/status', {});
  assert.deepEqual(status, {
    configured: false,
    updatedAt: null,
    updatedByName: null,
  });

  await assert.rejects(
    service.execute('u_runner', '/dev-mode/verify', { pin: '1234' }),
    (err) => err.status === 409 && /not configured/i.test(err.message),
  );
});

test('non-admin accounts cannot set or clear the Developer Mode PIN', async () => {
  const db = makeSeedDb();
  const service = createAccessService(db);

  await assert.rejects(
    service.execute('u_runner', '/dev-mode/pin', { pin: '1234' }),
    (err) => err.status === 403 && /Admin access required/i.test(err.message),
  );
  await assert.rejects(
    service.execute('u_org', '/dev-mode/pin', { pin: '1234' }),
    (err) => err.status === 403 && /Admin access required/i.test(err.message),
  );
});

test('admin and superadmin can set salted scrypt PIN, runners verify in constant time, and admin can clear', async () => {
  const db = makeSeedDb();
  const service = createAccessService(db);

  await assert.rejects(
    service.execute('u_admin', '/dev-mode/pin', { pin: '12' }),
    (err) => err.status === 400 && /4 to 12/i.test(err.message),
  );

  const saved = await service.execute('u_admin', '/dev-mode/pin', { pin: 'Pulse2026' });
  assert.equal(saved.configured, true);
  assert.equal(saved.updatedByName, 'Race Admin');
  assert.ok(saved.updatedAt);

  const rawStored = db._store.get('accessSystem/devMode');
  assert.ok(rawStored.pinHash && rawStored.pinSalt);
  assert.equal(rawStored.pin, undefined);
  assert.notEqual(rawStored.pinHash, 'Pulse2026');

  const status = await service.execute('u_runner', '/dev-mode/status', {});
  assert.equal(status.configured, true);
  assert.equal(status.pinHash, undefined);
  assert.equal(status.pinSalt, undefined);

  await assert.rejects(
    service.execute('u_runner', '/dev-mode/verify', { pin: 'WrongPin' }),
    (err) => err.status === 403 && /Incorrect Developer Mode PIN/i.test(err.message),
  );

  const ok = await service.execute('u_runner', '/dev-mode/verify', { pin: 'Pulse2026' });
  assert.equal(ok.ok, true);
  assert.ok(ok.unlockedAt);

  const cleared = await service.execute('u_super', '/dev-mode/pin', { clear: true });
  assert.equal(cleared.configured, false);
  assert.equal(cleared.updatedByName, 'Super Admin');

  await assert.rejects(
    service.execute('u_runner', '/dev-mode/verify', { pin: 'Pulse2026' }),
    (err) => err.status === 409 && /not configured/i.test(err.message),
  );
});
