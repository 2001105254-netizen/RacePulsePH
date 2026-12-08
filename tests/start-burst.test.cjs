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
let spoolDirectory;

async function startHub() {
  const proc = spawn(process.execPath, ['dist/server.cjs'], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      RACEPULSE_BRIDGE_KEY: bridgeKey,
      RACEPULSE_BRIDGE_RACE_ID: 'race_a',
      RACEPULSE_DATA_DIR: directory,
      RACEPULSE_BRIDGE_SPOOL_DIR: spoolDirectory,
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
  spoolDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'racepulse-spool-test-'));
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
  if (spoolDirectory) {
    fs.rmSync(spoolDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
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

test('manual ChipRead preserves clockSource across POST /api/chip-reads/batch and WAL restart', async () => {
  const nowIso = new Date().toISOString();
  const corralRead = {
    id: 'cr_corral_gun_1',
    raceId: 'race_a',
    bibNumber: '5-777',
    checkpointId: 'start',
    timestamp: nowIso,
    clockSource: 'corral-gun-start',
    source: 'manual',
    recordedBy: 'operator',
    createdAt: nowIso,
  };
  const batchRes = await authRequest('chip-reads/batch', 'POST', { chipReads: [corralRead] });
  assert.equal(batchRes.status, 200);
  const batchBody = await batchRes.json();
  assert.equal(batchBody.chipReads?.[0]?.clockSource, 'corral-gun-start');

  await stopChildAndRemoveDir(child, null);
  child = await startHub();

  const res = await authRequest('chip-reads?raceId=race_a');
  assert.equal(res.status, 200);
  const data = await res.json();
  const persisted = data.chipReads.find((r) => r.id === 'cr_corral_gun_1');
  assert.ok(persisted, 'Expected manual corral-gun-start read to persist across WAL restart');
  assert.equal(persisted.clockSource, 'corral-gun-start');
  assert.equal(persisted.bridgeEventId, undefined);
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

test('POST /api/rfid-events/batch ingests 10,000 events across 20x500 batches well under 15s', async () => {
  const baseMs = Date.parse('2026-10-28T08:00:00.000Z');
  const startedAt = Date.now();
  for (let b = 0; b < 20; b += 1) {
    const events = Array.from({ length: 500 }, (_, i) => {
      const idx = b * 500 + i;
      return {
        id: `burst10k_${idx}`,
        epc: `E28011B0A503007BC8${String(idx).padStart(6, '0')}`,
        antenna: (idx % 4) + 1,
        timestamp: new Date(baseMs + idx * 5).toISOString(),
        readerSequence: 50_000 + idx,
      };
    });
    const res = await bridgeBatch(events);
    assert.equal(res.status, 201);
  }
  const elapsedMs = Date.now() - startedAt;
  assert.ok(elapsedMs < 15_000, `Expected 10,000 events to ingest in <15,000ms, took ${elapsedMs}ms`);
});

test('GET /api/rfid-events supports non-destructive cursor pagination via limit and nextAfterSeq', async () => {
  const seenIds = new Set();
  let afterSeq = 0;
  let pages = 0;
  let hasMore = true;

  while (hasMore && pages < 50) {
    pages += 1;
    const res = await authRequest(`rfid-events?raceId=race_a&afterSeq=${afterSeq}&limit=2500`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(typeof body.hasMore, 'boolean', 'Paginated response must include boolean hasMore');
    assert.equal(typeof body.nextAfterSeq, 'number', 'Paginated response must include numeric nextAfterSeq');
    assert.ok(body.events.length <= 2500, `Expected <= 2500 events per page, got ${body.events.length}`);
    for (const ev of body.events) {
      assert.equal(seenIds.has(ev.id), false, `Duplicate event ${ev.id} returned across pages`);
      seenIds.add(ev.id);
    }
    hasMore = body.hasMore;
    if (hasMore) {
      assert.ok(body.nextAfterSeq > afterSeq, 'nextAfterSeq must strictly advance while hasMore is true');
      afterSeq = body.nextAfterSeq;
    }
  }

  assert.equal(hasMore, false, 'Pagination should terminate cleanly');
  assert.ok(pages >= 4, `Expected multiple pages for >10,000 events, got ${pages}`);
  assert.ok(seenIds.size >= 10_500, `Expected >= 10,500 unique events across pages, got ${seenIds.size}`);

  // Non-destructive check: reading again from afterSeq=0 still sees the first page intact.
  const verifyRes = await authRequest('rfid-events?raceId=race_a&afterSeq=0&limit=10');
  assert.equal(verifyRes.status, 200);
  const verifyBody = await verifyRes.json();
  assert.equal(verifyBody.events.length, 10);
  assert.equal(verifyBody.hasMore, true);
});

test('GET /api/bridge/spool/summary and /events stream station spool read-only without deleting files', async () => {
  const baseMs = Date.parse('2026-12-06T22:30:00.000Z');
  const spoolLines = [];
  for (let i = 0; i < 6200; i += 1) {
    spoolLines.push(JSON.stringify({
      Id: `st_spool_${i}`,
      Epc: `E2801191A504007F${String(i % 250).padStart(8, '0')}`,
      Antenna: (i % 4) + 1,
      Timestamp: new Date(baseMs + i * 50).toISOString(),
      ReaderSequence: i + 1,
      MonotonicTicks: String(100_000 + i),
      MonotonicFrequency: '10000000',
      ClockSource: 'bridge-monotonic-precise',
    }));
  }
  spoolLines.push('{corrupt_line_1');
  const deadLines = [];
  for (let i = 0; i < 25; i += 1) {
    deadLines.push(JSON.stringify({
      failedAt: '2026-12-06T22:45:00.000Z',
      reason: 'HTTP_400: test',
      ev: {
        Id: `st_dead_${i}`,
        Epc: `E2801191A504007F9999${String(i).padStart(4, '0')}`,
        Antenna: 1,
        Timestamp: new Date(baseMs + 400_000 + i * 100).toISOString(),
        ReaderSequence: 9000 + i,
      },
    }));
  }
  deadLines.push('{corrupt_dead_line');

  const spoolPath = path.join(spoolDirectory, 'spool.ndjson');
  const ackPath = path.join(spoolDirectory, 'spool.ack');
  const deadPath = path.join(spoolDirectory, 'dead-letter.ndjson');
  fs.writeFileSync(spoolPath, `${spoolLines.join('\n')}\n`, 'utf8');
  fs.writeFileSync(ackPath, 'st_spool_0\nst_spool_1\n', 'utf8');
  fs.writeFileSync(deadPath, `${deadLines.join('\n')}\n`, 'utf8');

  const spoolBefore = fs.readFileSync(spoolPath, 'utf8');
  const ackBefore = fs.readFileSync(ackPath, 'utf8');
  const deadBefore = fs.readFileSync(deadPath, 'utf8');

  // Unauthenticated and out-of-scope requests must be rejected.
  const anonSummary = await fetch(`http://127.0.0.1:${port}/api/bridge/spool/summary?raceId=race_a`);
  assert.equal(anonSummary.status, 401);
  const wrongRace = await authRequest('bridge/spool/summary?raceId=race_other');
  assert.equal(wrongRace.status, 403);

  const summaryRes = await authRequest('bridge/spool/summary?raceId=race_a');
  assert.equal(summaryRes.status, 200);
  const summary = await summaryRes.json();
  assert.equal(summary.available, true);
  assert.equal(summary.spoolCount, 6200);
  assert.equal(summary.deadLetterCount, 25);
  assert.equal(summary.totalCount, 6225);
  assert.equal(summary.malformedLines, 2);
  assert.ok(summary.serverWalCount >= 10_500);

  // Paginate all 6,225 events in 2,500-event pages.
  const collectedIds = new Set();
  let offset = 0;
  let hasMore = true;
  let pages = 0;
  while (hasMore && pages < 20) {
    pages += 1;
    const pageRes = await authRequest(`bridge/spool/events?raceId=race_a&offset=${offset}&limit=2500&includeDeadLetter=1`);
    assert.equal(pageRes.status, 200);
    const page = await pageRes.json();
    assert.equal(page.totalEvents, 6225);
    assert.equal(page.malformedLines, 2);
    for (const ev of page.events) {
      assert.equal(collectedIds.has(ev.id), false, `Duplicate event ${ev.id}`);
      collectedIds.add(ev.id);
    }
    hasMore = page.hasMore;
    offset = page.nextOffset;
  }

  assert.equal(hasMore, false);
  assert.equal(pages, 3);
  assert.equal(collectedIds.size, 6225);
  assert.equal(collectedIds.has('st_spool_0'), true, 'Already-acked spool lines must still be readable for recovery');
  assert.equal(collectedIds.has('st_dead_24'), true, 'Dead-letter events must be unwrapped and readable');

  // CRITICAL NON-DESTRUCTIVE CHECK: source spool files are byte-for-byte untouched!
  assert.equal(fs.readFileSync(spoolPath, 'utf8'), spoolBefore);
  assert.equal(fs.readFileSync(ackPath, 'utf8'), ackBefore);
  assert.equal(fs.readFileSync(deadPath, 'utf8'), deadBefore);
});

test('POST /api/bridge/spool/summary and /ack isolate by race EPCs and zero out after transfer', async () => {
  const matchingEpc = 'E2801191A504007F00000001';
  const unrelatedEpc = 'E2801191A504007FDEADBEEF';

  // Scoped query for a race with unrelated or empty EPCs never exposes another race's queued scans.
  const emptyScopeRes = await authRequest('bridge/spool/summary', 'POST', {
    raceId: 'race_a',
    epcs: [],
  });
  assert.equal(emptyScopeRes.status, 200);
  const emptyScope = await emptyScopeRes.json();
  assert.equal(emptyScope.spoolCount, 0);
  assert.equal(emptyScope.deadLetterCount, 0);
  assert.equal(emptyScope.totalCount, 0);

  const unrelatedScopeRes = await authRequest('bridge/spool/summary', 'POST', {
    raceId: 'race_a',
    epcs: [unrelatedEpc],
  });
  assert.equal(unrelatedScopeRes.status, 200);
  const unrelatedScope = await unrelatedScopeRes.json();
  assert.equal(unrelatedScope.totalCount, 0);

  // Scoped query for the race owning matchingEpc counts only its matching scans.
  const matchedBeforeRes = await authRequest('bridge/spool/summary', 'POST', {
    raceId: 'race_a',
    epcs: [matchingEpc],
  });
  assert.equal(matchedBeforeRes.status, 200);
  const matchedBefore = await matchedBeforeRes.json();
  assert.ok(matchedBefore.spoolCount > 0);
  assert.equal(matchedBefore.deadLetterCount, 0);

  // Acknowledge successful transfer for race_a and verify queued count drops to 0.
  const ackRes = await authRequest('bridge/spool/ack', 'POST', {
    raceId: 'race_a',
    epcs: [matchingEpc],
    ackAllMatchingForRace: true,
  });
  assert.equal(ackRes.status, 200);
  const ackBody = await ackRes.json();
  assert.equal(ackBody.success, true);
  assert.equal(ackBody.spoolCount, 0);
  assert.equal(ackBody.deadLetterCount, 0);
  assert.equal(ackBody.totalCount, 0);
  assert.equal(ackBody.serverWalCount, 0);
  assert.ok(ackBody.transferredCount >= matchedBefore.spoolCount);

  const afterAckRes = await authRequest('bridge/spool/summary', 'POST', {
    raceId: 'race_a',
    epcs: [matchingEpc],
  });
  assert.equal(afterAckRes.status, 200);
  const afterAck = await afterAckRes.json();
  assert.equal(afterAck.totalCount, 0);
  assert.equal(afterAck.serverWalCount, 0);
});
