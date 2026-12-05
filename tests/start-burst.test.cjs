const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

async function stopChildAndRemoveDir(proc, dir) {
  if (proc && proc.exitCode === null && proc.signalCode === null) {
    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        resolve();
      };
      const killTimer = setTimeout(() => {
        try { proc.kill('SIGKILL'); } catch {}
        done();
      }, 3000);
      killTimer.unref();
      proc.once('exit', done);
      proc.once('close', done);
      try { proc.kill(); } catch { done(); }
    });
  }
  if (dir) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

const port = 31749;
const bridgeKey = 'test-pairing-key-012345678901234567890';
const operator = {
  uid: 'operator',
  permissions: { 'timing.scan': true, 'timing.view': true, 'timing.correct': true },
  scope: 'selected',
  allowedRaceIds: ['race_a'],
};

let fixture;
let child;
let directory;

async function startHub() {
  const proc = spawn(process.execPath, ['dist/server.cjs'], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      RACEPULSE_BRIDGE_KEY: bridgeKey,
      RACEPULSE_BRIDGE_RACE_ID: 'race_a',
      RACEPULSE_DATA_DIR: directory,
      RACEPULSE_ACCESS_API_URL: `http://127.0.0.1:${fixture.address().port}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverOutput = '';
  proc.stdout.on('data', (chunk) => { serverOutput += chunk; });
  proc.stderr.on('data', (chunk) => { serverOutput += chunk; });
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`Test server exited (${proc.exitCode}). ${serverOutput}`);
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return proc;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Test server did not start. ${serverOutput}`);
}

before(async () => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'racepulse-burst-test-'));
  fixture = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    const session = req.headers.authorization === 'Bearer operator' ? operator : null;
    res.statusCode = session ? 200 : 401;
    res.end(JSON.stringify(session || { error: 'Invalid session' }));
  });
  await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
  child = await startHub();
});

after(async () => {
  await stopChildAndRemoveDir(child, directory);
  await new Promise((resolve) => fixture.close(resolve));
});

const authRequest = (route, method = 'GET', body) => fetch(`http://127.0.0.1:${port}/api/${route}`, {
  method,
  headers: {
    'Content-Type': 'application/json',
    Authorization: 'Bearer operator',
  },
  ...(body ? { body: JSON.stringify(body) } : {}),
});

const bridgeBatch = (events) => fetch(`http://127.0.0.1:${port}/api/rfid-events/batch`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-RacePulse-Bridge-Key': bridgeKey,
  },
  body: JSON.stringify({ events }),
});

test('afterTimestamp returns start-window events including out-of-order late-delivered crossings', async () => {
  const baseMs = Date.parse('2026-10-28T06:00:00.000Z');
  const mkEvent = (idx, offsetSec) => ({
    id: `ev_${idx}`,
    epc: `E28011B0A503007BC7F7${String(idx).padStart(4, '0')}`,
    antenna: (idx % 4) + 1,
    timestamp: new Date(baseMs + offsetSec * 1000).toISOString(),
    readerSequence: idx + 1,
    monotonicTicks: String(1000 + idx),
    monotonicFrequency: '10000000',
  });

  // 100 events from -10s to -1s (0..99) and 100 events from 0s to +9.9s (100..199)
  const batch1 = Array.from({ length: 100 }, (_, i) => mkEvent(i, -10 + i * 0.1));
  const batch2 = Array.from({ length: 100 }, (_, i) => mkEvent(100 + i, i * 0.1));
  assert.equal((await bridgeBatch(batch1)).status, 201);
  assert.equal((await bridgeBatch(batch2)).status, 201);

  // Late-delivered crossing from -2.0s arriving AFTER +9.9s
  const late = mkEvent(999, -2);
  assert.equal((await bridgeBatch([late])).status, 201);

  const afterIso = new Date(baseMs - 5000).toISOString();
  const beforeIso = new Date(baseMs + 5000).toISOString();
  const replayRes = await authRequest(
    `rfid-events?raceId=race_a&afterTimestamp=${encodeURIComponent(afterIso)}&beforeTimestamp=${encodeURIComponent(beforeIso)}`,
  );
  assert.equal(replayRes.status, 200);
  const replayBody = await replayRes.json();
  const ids = new Set(replayBody.events.map((e) => e.id));
  assert.ok(ids.has('ev_999'), 'Out-of-order crossing at -2s must be included in afterTimestamp replay');
  assert.ok(ids.has('ev_50'), 'Boundary crossing at -5s must be included');
  assert.ok(!ids.has('ev_0'), 'Pre-window crossing at -10s must be excluded');
  assert.ok(!ids.has('ev_199'), 'Post-window crossing at +9.9s must be excluded');
});

test('chip-reads WAL persists 200 batch writes and delete tombstones across server restart', async () => {
  const nowIso = new Date().toISOString();
  const mkRead = (idx) => ({
    id: `cr_burst_${idx}`,
    raceId: 'race_a',
    bibNumber: `5-${String(idx + 1).padStart(3, '0')}`,
    checkpointId: 'start',
    timestamp: nowIso,
    source: 'rfid-bridge',
    recordedBy: 'operator',
    createdAt: nowIso,
  });

  const b1 = Array.from({ length: 100 }, (_, i) => mkRead(i));
  const b2 = Array.from({ length: 100 }, (_, i) => mkRead(100 + i));
  assert.equal((await authRequest('chip-reads/batch', 'POST', { chipReads: b1 })).status, 200);
  assert.equal((await authRequest('chip-reads/batch', 'POST', { chipReads: b2 })).status, 200);
  assert.equal((await authRequest('chip-reads/cr_burst_5', 'DELETE')).status, 200);

  // Verify WAL file exists on disk before restart
  const walPath = path.join(directory, 'local_chip_reads.ndjson');
  assert.equal(fs.existsSync(walPath), true, 'Chip read WAL must be written on hot path');

  // Restart hub against the same data directory
  await stopChildAndRemoveDir(child, null);
  child = await startHub();

  const res = await authRequest('chip-reads?raceId=race_a');
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.chipReads.length, 199, 'Expected 199 reads after 200 inserts + 1 delete tombstone across restart');
  assert.equal(data.chipReads.some((r) => r.id === 'cr_burst_5'), false, 'Deleted read must not resurrect on WAL replay');
});

test('authenticated SSE /api/rfid-events/stream rejects unauthenticated requests and delivers live events', async () => {
  const unauthRes = await fetch(`http://127.0.0.1:${port}/api/rfid-events/stream?raceId=race_a`);
  assert.equal(unauthRes.status, 401);

  const ac = new AbortController();
  const streamRes = await fetch(`http://127.0.0.1:${port}/api/rfid-events/stream?raceId=race_a&afterSeq=0`, {
    headers: {
      Accept: 'text/event-stream',
      Authorization: 'Bearer operator',
    },
    signal: ac.signal,
  });
  assert.equal(streamRes.status, 200);
  assert.match(streamRes.headers.get('content-type') || '', /text\/event-stream/);

  const reader = streamRes.body.getReader();
  const decoder = new TextDecoder();
  let receivedText = '';

  const liveEvent = {
    id: 'ev_sse_live_1',
    epc: 'E28011B0A503007BC7F7AAAA',
    antenna: 3,
    timestamp: new Date().toISOString(),
    readerSequence: 5000,
  };
  assert.equal((await bridgeBatch([liveEvent])).status, 201);

  const timeoutAt = Date.now() + 5000;
  while (Date.now() < timeoutAt && !receivedText.includes('ev_sse_live_1')) {
    const { value, done } = await reader.read();
    if (done) break;
    receivedText += decoder.decode(value, { stream: true });
  }
  ac.abort();
  assert.match(receivedText, /event: rfid/);
  assert.match(receivedText, /ev_sse_live_1/);
});

test('GET /api/chip-reads returns ETag and 304 Not Modified until mutated, and handles 500-event burst', async () => {
  const firstRes = await authRequest('chip-reads?raceId=race_a');
  assert.equal(firstRes.status, 200);
  const etag = firstRes.headers.get('etag');
  assert.ok(etag && etag.length > 0, 'GET /api/chip-reads should emit an ETag header');

  const cachedRes = await fetch(`http://127.0.0.1:${port}/api/chip-reads?raceId=race_a`, {
    headers: {
      Authorization: 'Bearer operator',
      'If-None-Match': etag,
    },
  });
  assert.equal(cachedRes.status, 304);

  // Burst 500 RFID events in 5 batches of 100
  const baseMs = Date.parse('2026-10-28T07:00:00.000Z');
  for (let b = 0; b < 5; b += 1) {
    const events = Array.from({ length: 100 }, (_, i) => {
      const idx = b * 100 + i;
      return {
        id: `burst500_${idx}`,
        epc: `E28011B0A503007BC7AA${String(idx).padStart(4, '0')}`,
        antenna: (idx % 4) + 1,
        timestamp: new Date(baseMs + idx * 10).toISOString(),
        readerSequence: 10_000 + idx,
      };
    });
    assert.equal((await bridgeBatch(events)).status, 201);
  }

  const headRes = await authRequest('rfid-events?raceId=race_a&headOnly=1');
  assert.equal(headRes.status, 200);
  const headData = await headRes.json();
  assert.ok(headData.latestSeq >= 500);

  // Mutate chipReads and verify ETag invalidates
  const addReadRes = await authRequest('chip-reads', 'POST', {
    id: 'cr_etag_invalidate',
    raceId: 'race_a',
    bibNumber: '5-888',
    checkpointId: 'finish',
    timestamp: new Date(baseMs + 90_000).toISOString(),
    source: 'rfid-bridge',
    recordedBy: 'operator',
    createdAt: new Date().toISOString(),
  });
  assert.equal(addReadRes.status, 200);

  const staleEtagRes = await fetch(`http://127.0.0.1:${port}/api/chip-reads?raceId=race_a`, {
    headers: {
      Authorization: 'Bearer operator',
      'If-None-Match': etag,
    },
  });
  assert.equal(staleEtagRes.status, 200);
  const newEtag = staleEtagRes.headers.get('etag');
  assert.notEqual(newEtag, etag);
});
