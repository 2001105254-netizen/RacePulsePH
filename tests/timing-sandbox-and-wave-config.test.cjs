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
const port = 31755;
const BRIDGE_KEY = 'test-pairing-key-012345678901234567890';
const operator = {
  uid: 'operator',
  permissions: {
    'timing.scan': true,
    'timing.view': true,
    'timing.start': true,
    'timing.correct': true,
    'race.categories': true,
  },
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
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'racepulse-sandbox-wave-test-'));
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
      RACEPULSE_BRIDGE_RACE_ID: 'race_a',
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

test('Step 2.2: /api/wave-timing-settings persists per-wave settings and rejects invalid payloads', async () => {
  const bad = await fetch(`http://127.0.0.1:${port}/api/wave-timing-settings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer operator' },
    body: JSON.stringify({
      raceId: 'race_a',
      waveKey: '15K Solo',
      settings: { lateStartWindowMinutes: 999 },
    }),
  });
  assert.equal(bad.status, 400);

  const save = await fetch(`http://127.0.0.1:${port}/api/wave-timing-settings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer operator' },
    body: JSON.stringify({
      raceId: 'race_a',
      waveKey: '15K Solo',
      settings: {
        preStartLeadMinutes: 7,
        autoArmStartRfid: true,
        autoArmLeadSeconds: 12,
        lateStartWindowMinutes: 15,
        autoArmFinishAfterLateWindow: true,
        minExpectedFinishMinutes: 40,
      },
    }),
  });
  assert.equal(save.status, 200);
  const savedJson = await save.json();
  assert.equal(savedJson.waveTimingSettings['15K Solo'].lateStartWindowMinutes, 15);
  assert.equal(savedJson.waveTimingSettings['15K Solo'].preStartLeadMinutes, 7);
  assert.equal(savedJson.waveTimingSettings['15K Solo'].minExpectedFinishMinutes, 40);

  const getRes = await fetch(`http://127.0.0.1:${port}/api/wave-timing-settings?raceId=race_a`, {
    headers: { Authorization: 'Bearer operator' },
  });
  assert.equal(getRes.status, 200);
  const getJson = await getRes.json();
  assert.equal(getJson.waveTimingSettings['15K Solo'].autoArmLeadSeconds, 12);
});

test('Step 2.3: Production endpoints hard-block testMode requests with 409 Conflict', async () => {
  const chipBlock = await fetch(`http://127.0.0.1:${port}/api/chip-reads`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer operator' },
    body: JSON.stringify({
      id: 'blocked_test_read',
      raceId: 'race_a',
      recordedBy: 'operator',
      bibNumber: '101',
      checkpointId: 'finish',
      timestamp: new Date().toISOString(),
      testMode: true,
    }),
  });
  assert.equal(chipBlock.status, 409);

  const waveBlock = await fetch(`http://127.0.0.1:${port}/api/wave-starts`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer operator',
      'X-RacePulse-Test-Mode': 'true',
    },
    body: JSON.stringify({
      raceId: 'race_a',
      distance: '15K Solo',
      startedAt: new Date().toISOString(),
    }),
  });
  assert.equal(waveBlock.status, 409);
});

test('Step 2.4: /api/test-runs/:sessionId isolates sandbox scans/waves and evaluates SASE anomalies without touching production files', async () => {
  const sessionId = 'sandbox_verify_1';
  const gunIso = '2026-12-07T05:30:00.000Z';

  const waveRes = await fetch(`http://127.0.0.1:${port}/api/test-runs/${sessionId}/waves`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer operator' },
    body: JSON.stringify({
      raceId: 'race_a',
      distance: '15K Solo',
      startedAt: gunIso,
      settings: { lateStartWindowMinutes: 10, preStartLeadMinutes: 5, autoArmStartRfid: true, autoArmLeadSeconds: 5, autoArmFinishAfterLateWindow: true },
    }),
  });
  assert.equal(waveRes.status, 200);

  // Inject a Finish scan 12m after gun with NO check-in and NO start scan -> MISSING_CHECKIN + LATE_NO_START + OUT_OF_SEQUENCE
  const scanRes = await fetch(`http://127.0.0.1:${port}/api/test-runs/${sessionId}/scans`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer operator' },
    body: JSON.stringify({
      raceId: 'race_a',
      bibNumber: '15-009',
      checkpointId: 'finish',
      checkpointType: 'finish',
      hasCheckInCheckpoint: true,
      hasStartCheckpoint: true,
      waveKey: '15K Solo',
      timestamp: '2026-12-07T05:42:00.000Z',
    }),
  });
  assert.equal(scanRes.status, 200);
  const scanJson = await scanRes.json();
  assert.equal(scanJson.sandboxed, true);
  assert.ok(scanJson.sequenceAnomalies.includes('MISSING_CHECKIN'));
  assert.ok(scanJson.sequenceAnomalies.includes('LATE_NO_START'));
  assert.ok(scanJson.sequenceAnomalies.includes('OUT_OF_SEQUENCE'));

  const stateRes = await fetch(`http://127.0.0.1:${port}/api/test-runs/${sessionId}?raceId=race_a`, {
    headers: { Authorization: 'Bearer operator' },
  });
  assert.equal(stateRes.status, 200);
  const stateJson = await stateRes.json();
  assert.equal(stateJson.chipReads.length, 1);

  // Confirm production WAL & DB files were NEVER created/polluted by sandbox writes
  assert.equal(fs.existsSync(path.join(directory, 'local_chip_reads.ndjson')), false);
  assert.equal(fs.existsSync(path.join(directory, 'local_chip_reads.json')), false);
  assert.equal(fs.existsSync(path.join(directory, 'local_wave_starts.json')), false);

  const resetRes = await fetch(`http://127.0.0.1:${port}/api/test-runs/${sessionId}/reset`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer operator' },
    body: JSON.stringify({ raceId: 'race_a' }),
  });
  assert.equal(resetRes.status, 200);
});

test('Step 2.5: /api/chip-reads preserves scan and returns sequenceAnomalies; /api/media/normalize strips EXIF and skips WebP recompression', async () => {
  const readRes = await fetch(`http://127.0.0.1:${port}/api/chip-reads`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer operator' },
    body: JSON.stringify({
      id: 'seq_preserve_1',
      raceId: 'race_a',
      recordedBy: 'operator',
      bibNumber: '15-777',
      checkpointId: 'finish',
      checkpointType: 'finish',
      hasCheckInCheckpoint: true,
      hasStartCheckpoint: true,
      timestamp: '2026-12-07T06:30:00.000Z',
    }),
  });
  assert.equal(readRes.status, 200);
  const readJson = await readRes.json();
  assert.equal(readJson.success, true);
  assert.ok(Array.isArray(readJson.sequenceAnomalies));
  assert.ok(readJson.sequenceAnomalies.includes('MISSING_CHECKIN'));
  assert.ok(readJson.sequenceAnomalies.includes('OUT_OF_SEQUENCE'));

  const webpBuf = Buffer.alloc(24, 0);
  webpBuf.write('RIFF', 0, 'ascii');
  webpBuf.writeUInt32LE(16, 4);
  webpBuf.write('WEBP', 8, 'ascii');
  webpBuf.write('VP8 ', 12, 'ascii');
  webpBuf.writeUInt32LE(4, 16);

  const mediaRes = await fetch(`http://127.0.0.1:${port}/api/media/normalize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer operator' },
    body: JSON.stringify({
      mimeType: 'image/webp',
      dataBase64: webpBuf.toString('base64'),
    }),
  });
  assert.equal(mediaRes.status, 200);
  const mediaJson = await mediaRes.json();
  assert.equal(mediaJson.mimeType, 'image/webp');
  assert.equal(mediaJson.skippedRecompression, true);
});
