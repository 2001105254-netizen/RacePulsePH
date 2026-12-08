'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

let fixture;
let child;
let directory;
const port = 31749;
const BRIDGE_KEY = 'test-pairing-key-012345678901234567890';
const operator = {
  uid: 'operator',
  permissions: { 'timing.scan': true, 'timing.view': true },
  scope: 'selected',
  allowedRaceIds: ['race_a'],
};

async function stopProc(proc, dir) {
  if (proc && proc.exitCode === null && proc.signalCode === null) {
    await new Promise((resolve) => {
      const t = setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} resolve(); }, 3000);
      t.unref();
      proc.once('close', () => { clearTimeout(t); resolve(); });
      try { proc.kill(); } catch { clearTimeout(t); resolve(); }
    });
  }
  if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

before(async () => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'racepulse-bridge-summary-test-'));
  // Seed legacy binding file with ONLY { raceId } to verify backward compatibility!
  fs.writeFileSync(path.join(directory, 'bridge_race_binding.json'), JSON.stringify({ raceId: 'race_a' }), 'utf8');
  fixture = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    const session = req.headers.authorization === 'Bearer operator' ? operator : null;
    res.statusCode = session ? 200 : 401;
    res.end(JSON.stringify(session || { error: 'Invalid session' }));
  });
  await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
  child = spawn(process.execPath, ['dist/server.cjs'], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      RACEPULSE_BRIDGE_KEY: BRIDGE_KEY,
      RACEPULSE_DATA_DIR: directory,
      RACEPULSE_ACCESS_API_URL: `http://127.0.0.1:${fixture.address().port}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { out += c; });
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('Server exited early: ' + out);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('Server did not start: ' + out);
});

after(async () => {
  await stopProc(child, directory);
  if (fixture) await new Promise((resolve) => fixture.close(resolve));
});

test('GET /api/bridge/race-summary enforces auth, loads legacy binding, and reflects rich bind-race metadata', async () => {
  // Anonymous rejected
  const anon = await fetch(`http://127.0.0.1:${port}/api/bridge/race-summary`);
  assert.equal(anon.status, 401);

  // Legacy binding loads cleanly with bridge key
  const legacyRes = await fetch(`http://127.0.0.1:${port}/api/bridge/race-summary`, {
    headers: { 'X-RacePulse-Bridge-Key': BRIDGE_KEY },
  });
  assert.equal(legacyRes.status, 200);
  const legacyJson = await legacyRes.json();
  assert.equal(legacyJson.raceId, 'race_a');

  // Rich bind-race updates summary while preserving original response shape
  const bindRes = await fetch(`http://127.0.0.1:${port}/api/bridge/bind-race`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer operator' },
    body: JSON.stringify({
      raceId: 'race_a',
      raceName: 'Bukidnon Highland Trail 2026',
      status: 'live',
      activeCheckpoint: 'FINISH LINE',
      operatorLabel: 'Race Director',
      waveClocks: [{ label: '42K', state: 'live', elapsedLabel: '01:12:33' }],
      counts: { registered: 500, checkedIn: 480, started: 470, onCourse: 210, finished: 260, flagged: 2 },
    }),
  });
  assert.equal(bindRes.status, 200);
  const bindJson = await bindRes.json();
  assert.deepEqual(bindJson, { success: true, bridgeRaceId: 'race_a', bridgeConfigured: true });

  const richRes = await fetch(`http://127.0.0.1:${port}/api/bridge/race-summary`, {
    headers: { 'X-RacePulse-Bridge-Key': BRIDGE_KEY },
  });
  assert.equal(richRes.status, 200);
  const rich = await richRes.json();
  assert.equal(rich.raceName, 'Bukidnon Highland Trail 2026');
  assert.equal(rich.status, 'live');
  assert.equal(rich.activeCheckpoint, 'FINISH LINE');
  assert.equal(rich.counts.finished, 260);
  assert.equal(rich.waveClocks.length, 1);

  // Posting an identical payload should skip redundant atomic disk writes
  const bindingFile = path.join(directory, 'bridge_race_binding.json');
  const mtimeBeforeDuplicate = fs.statSync(bindingFile).mtimeMs;
  await new Promise((r) => setTimeout(r, 40));
  const duplicatePayload = {
    raceId: 'race_a',
    raceName: 'Bukidnon Highland Trail 2026',
    status: 'live',
    activeCheckpoint: 'FINISH LINE',
    operatorLabel: 'Race Director',
    waveClocks: [{ label: '42K', state: 'live', elapsedLabel: '01:12:33' }],
    counts: { registered: 500, checkedIn: 480, started: 470, onCourse: 210, finished: 260, flagged: 2 },
  };
  const dupRes = await fetch(`http://127.0.0.1:${port}/api/bridge/bind-race`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer operator' },
    body: JSON.stringify(duplicatePayload),
  });
  assert.equal(dupRes.status, 200);
  const mtimeAfterDuplicate = fs.statSync(bindingFile).mtimeMs;
  assert.equal(mtimeAfterDuplicate, mtimeBeforeDuplicate, 'Duplicate bind-race payload must not rewrite bridge_race_binding.json');

  // Changing counts must update bridge_race_binding.json on disk
  await new Promise((r) => setTimeout(r, 40));
  const changedRes = await fetch(`http://127.0.0.1:${port}/api/bridge/bind-race`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer operator' },
    body: JSON.stringify({
      ...duplicatePayload,
      counts: { registered: 500, checkedIn: 480, started: 470, onCourse: 209, finished: 261, flagged: 2 },
    }),
  });
  assert.equal(changedRes.status, 200);
  const mtimeAfterChange = fs.statSync(bindingFile).mtimeMs;
  assert.ok(mtimeAfterChange > mtimeAfterDuplicate, 'Updated counts must persist bridge_race_binding.json');
});

test('POST /api/rfid-test-events streams ephemeral test reads over SSE without touching official rfid-events', async () => {
  // Reject unauthenticated POST
  const bad = await fetch(`http://127.0.0.1:${port}/api/rfid-test-events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ epc: 'E2801191A504007F3546AAAA', antenna: 6, rssi: -45 }),
  });
  assert.equal(bad.status, 401);

  // Open SSE stream as operator
  const ac = new AbortController();
  const sseRes = await fetch(`http://127.0.0.1:${port}/api/rfid-test-events/stream`, {
    headers: { Authorization: 'Bearer operator' },
    signal: ac.signal,
  });
  assert.equal(sseRes.status, 200);

  const postRes = await fetch(`http://127.0.0.1:${port}/api/rfid-test-events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-RacePulse-Bridge-Key': BRIDGE_KEY },
    body: JSON.stringify({ epc: 'E2801191A504007F3546AAAA', antenna: 6, rssi: -45, isTestChip: true }),
  });
  assert.equal(postRes.status, 202);

  const reader = sseRes.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && !buf.includes('E2801191A504007F3546AAAA')) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
  }
  ac.abort();
  assert.ok(buf.includes('E2801191A504007F3546AAAA'), 'Test event should arrive over /api/rfid-test-events/stream');

  // Verify official rfid-events has ZERO test chips
  const official = await (await fetch(`http://127.0.0.1:${port}/api/rfid-events?raceId=race_a`, {
    headers: { Authorization: 'Bearer operator' },
  })).json();
  assert.equal(official.events.some((e) => e.epc === 'E2801191A504007F3546AAAA'), false);
});

test('POST /api/chip-reads/batch accepts 250 items and rejects 251 items', async () => {
  const mk = (i) => ({
    id: `batch_250_${i}`,
    raceId: 'race_a',
    recordedBy: 'operator',
    bibNumber: `5-${String(i).padStart(3, '0')}`,
    checkpointId: 'finish',
    timestamp: new Date().toISOString(),
  });
  const ok250 = await fetch(`http://127.0.0.1:${port}/api/chip-reads/batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer operator' },
    body: JSON.stringify({ chipReads: Array.from({ length: 250 }, (_, i) => mk(i)) }),
  });
  assert.equal(ok250.status, 200);

  const bad251 = await fetch(`http://127.0.0.1:${port}/api/chip-reads/batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer operator' },
    body: JSON.stringify({ chipReads: Array.from({ length: 251 }, (_, i) => mk(i + 500)) }),
  });
  assert.equal(bad251.status, 400);
});
