'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const BRIDGE_EXE = path.resolve(__dirname, '..', 'rfid-bridge', 'bin', 'Release', 'net48', 'RacePulseRfidBridge.exe');

function countNonEmptyLines(filePath) {
  if (!fs.existsSync(filePath)) return 0;
  return fs
    .readFileSync(filePath, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0).length;
}

function makeTempSpoolDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runBridgeHarness(scriptBody, t) {
  if (process.platform !== 'win32') {
    t.skip('RacePulseRfidBridge .NET Framework 4.8 harness only runs on Windows.');
    return null;
  }
  if (!fs.existsSync(BRIDGE_EXE)) {
    t.skip(`Compiled bridge assembly not found at ${BRIDGE_EXE}`);
    return null;
  }

  const fullScript = `
$ErrorActionPreference = 'Stop'
[void][System.Reflection.Assembly]::LoadFrom(${JSON.stringify(BRIDGE_EXE)})
${scriptBody}
`;
  const encoded = Buffer.from(fullScript, 'utf16le').toString('base64');
  const res = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    { encoding: 'utf8' }
  );

  if (res.status !== 0) {
    assert.fail(
      `PowerShell harness exited with code ${res.status}.\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`
    );
  }
  const stdoutLines = String(res.stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const lastLine = stdoutLines[stdoutLines.length - 1] || '{}';
  return JSON.parse(lastLine);
}

function runBridgeHarnessAsync(scriptBody, t) {
  if (process.platform !== 'win32') {
    t.skip('RacePulseRfidBridge .NET Framework 4.8 harness only runs on Windows.');
    return Promise.resolve(null);
  }
  if (!fs.existsSync(BRIDGE_EXE)) {
    t.skip(`Compiled bridge assembly not found at ${BRIDGE_EXE}`);
    return Promise.resolve(null);
  }

  const fullScript = `
$ErrorActionPreference = 'Stop'
[void][System.Reflection.Assembly]::LoadFrom(${JSON.stringify(BRIDGE_EXE)})
${scriptBody}
`;
  const encoded = Buffer.from(fullScript, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new assert.AssertionError({
          message: `PowerShell harness exited with code ${code}.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`,
        }));
        return;
      }
      const stdoutLines = stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      const lastLine = stdoutLines[stdoutLines.length - 1] || '{}';
      try {
        resolve(JSON.parse(lastLine));
      } catch (err) {
        reject(err);
      }
    });
  });
}

function writeSampleSpool(dir, totalPending, ackCount, deadLetterCount) {
  const spoolLines = [];
  const ackLines = [];
  for (let i = 0; i < totalPending; i += 1) {
    const id = `ev_pending_${i}`;
    spoolLines.push(
      JSON.stringify({
        Id: id,
        Epc: `E2801191A504007F354628${String(i).padStart(2, '0')}`,
        Antenna: (i % 4) + 1,
        Timestamp: '2026-12-06T00:00:00.0000000Z',
        ReaderSequence: i + 1,
        MonotonicTicks: String(1000 + i),
        MonotonicFrequency: '10000000',
        ClockSource: 'bridge-monotonic-precise',
      })
    );
    if (i < ackCount) {
      ackLines.push(id);
    }
  }
  fs.writeFileSync(path.join(dir, 'spool.ndjson'), spoolLines.join('\n') + (spoolLines.length ? '\n' : ''), 'utf8');
  if (ackLines.length > 0) {
    fs.writeFileSync(path.join(dir, 'spool.ack'), ackLines.join('\n') + '\n', 'utf8');
  }

  const deadLines = [];
  for (let i = 0; i < deadLetterCount; i += 1) {
    deadLines.push(
      JSON.stringify({
        failedAt: '2026-12-06T00:00:00.0000000Z',
        reason: 'HTTP_400: test_failure',
        ev: {
          Id: `ev_dead_${i}`,
          Epc: `E2801191A504007F354999${String(i).padStart(2, '0')}`,
          Antenna: 1,
          Timestamp: '2026-12-06T00:00:00.0000000Z',
          ReaderSequence: 100 + i,
          MonotonicTicks: String(2000 + i),
          MonotonicFrequency: '10000000',
          ClockSource: 'bridge-monotonic-precise',
        },
      })
    );
  }
  if (deadLines.length > 0) {
    fs.writeFileSync(path.join(dir, 'dead-letter.ndjson'), deadLines.join('\n') + '\n', 'utf8');
  }
}

test('GetQueueCounts reports on-disk pending and dead-letter counts before Start()', async (t) => {
  const dir = makeTempSpoolDir('rp-q-counts-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  writeSampleSpool(dir, 5, 2, 3);

  const out = await runBridgeHarnessAsync(
    `
$bridge = New-Object RacePulseRfidBridge.RfidBridgeService
try {
  $counts = $bridge.GetQueueCounts(${JSON.stringify(dir)})
  @{
    countsPending = $counts.PendingCount
    countsDead = $counts.DeadLetterCount
    countsTotal = $counts.TotalCount
    propPending = $bridge.PendingCount
    propDead = $bridge.DeadLetterCount
  } | ConvertTo-Json -Compress
} finally {
  $bridge.Dispose()
}
`,
    t
  );
  if (!out) return;

  assert.equal(out.countsPending, 3);
  assert.equal(out.countsDead, 3);
  assert.equal(out.countsTotal, 6);
  assert.equal(out.propPending, 3);
  assert.equal(out.propDead, 3);
});

test('ResetQueues clears both pending spool and dead-letter files and notifies HealthChanged', async (t) => {
  const dir = makeTempSpoolDir('rp-q-reset-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  writeSampleSpool(dir, 5, 2, 3);
  fs.writeFileSync(path.join(dir, 'spool.ndjson.tmp'), 'stale-temp', 'utf8');

  const out = await runBridgeHarnessAsync(
    `
$bridge = New-Object RacePulseRfidBridge.RfidBridgeService
$events = New-Object System.Collections.ArrayList
$bridge.add_HealthChanged([System.EventHandler[RacePulseRfidBridge.BridgeHealthEventArgs]]{
  param($s, $e)
  [void]$events.Add(@{ pending = $e.PendingCount; dead = $e.DeadLetterCount; detail = $e.Detail })
})
try {
  $res = $bridge.ResetQueues(${JSON.stringify(dir)}, $true)
  @{
    clearedPending = $res.ClearedPendingCount
    clearedDead = $res.ClearedDeadLetterCount
    totalCleared = $res.TotalCleared
    propPending = $bridge.PendingCount
    propDead = $bridge.DeadLetterCount
    healthCount = $events.Count
    lastHealth = if ($events.Count -gt 0) { $events[$events.Count - 1] } else { $null }
  } | ConvertTo-Json -Compress -Depth 4
} finally {
  $bridge.Dispose()
}
`,
    t
  );
  if (!out) return;

  assert.equal(out.clearedPending, 3);
  assert.equal(out.clearedDead, 3);
  assert.equal(out.totalCleared, 6);
  assert.equal(out.propPending, 0);
  assert.equal(out.propDead, 0);
  assert.equal(countNonEmptyLines(path.join(dir, 'spool.ndjson')), 0);
  assert.equal(countNonEmptyLines(path.join(dir, 'spool.ack')), 0);
  assert.equal(countNonEmptyLines(path.join(dir, 'dead-letter.ndjson')), 0);
  assert.equal(fs.existsSync(path.join(dir, 'spool.ndjson.tmp')), false);
  assert.ok(out.healthCount >= 1);
  assert.equal(out.lastHealth.pending, 0);
  assert.equal(out.lastHealth.dead, 0);
});

test('ClearPendingSpool preserves dead-letter queue when resetting only pending spool', async (t) => {
  const dir = makeTempSpoolDir('rp-q-pending-only-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  writeSampleSpool(dir, 2, 0, 2);

  const out = await runBridgeHarnessAsync(
    `
$bridge = New-Object RacePulseRfidBridge.RfidBridgeService
try {
  $cleared = $bridge.ClearPendingSpool(${JSON.stringify(dir)})
  @{
    cleared = $cleared
    propPending = $bridge.PendingCount
    propDead = $bridge.DeadLetterCount
  } | ConvertTo-Json -Compress
} finally {
  $bridge.Dispose()
}
`,
    t
  );
  if (!out) return;

  assert.equal(out.cleared, 2);
  assert.equal(out.propPending, 0);
  assert.equal(countNonEmptyLines(path.join(dir, 'spool.ndjson')), 0);
  assert.equal(countNonEmptyLines(path.join(dir, 'dead-letter.ndjson')), 2);
});

test('ResetQueues is idempotent on an empty spool directory', async (t) => {
  const dir = makeTempSpoolDir('rp-q-empty-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const out = await runBridgeHarnessAsync(
    `
$bridge = New-Object RacePulseRfidBridge.RfidBridgeService
try {
  $res = $bridge.ResetQueues(${JSON.stringify(dir)}, $true)
  @{
    clearedPending = $res.ClearedPendingCount
    clearedDead = $res.ClearedDeadLetterCount
    totalCleared = $res.TotalCleared
  } | ConvertTo-Json -Compress
} finally {
  $bridge.Dispose()
}
`,
    t
  );
  if (!out) return;

  assert.equal(out.clearedPending, 0);
  assert.equal(out.clearedDead, 0);
  assert.equal(out.totalCleared, 0);
});

test('ReplayDeadLetter batches failed scans back into spool.ndjson', async (t) => {
  const dir = makeTempSpoolDir('rp-q-replay-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  writeSampleSpool(dir, 0, 0, 4);

  const out = await runBridgeHarnessAsync(
    `
$bridge = New-Object RacePulseRfidBridge.RfidBridgeService
try {
  $replayed = $bridge.ReplayDeadLetter(${JSON.stringify(dir)})
  @{
    replayed = $replayed
    propPending = $bridge.PendingCount
    propDead = $bridge.DeadLetterCount
  } | ConvertTo-Json -Compress
} finally {
  $bridge.Dispose()
}
`,
    t
  );
  if (!out) return;

  assert.equal(out.replayed, 4);
  assert.equal(out.propPending, 4);
  assert.equal(out.propDead, 0);
  assert.equal(countNonEmptyLines(path.join(dir, 'dead-letter.ndjson')), 0);
  assert.equal(countNonEmptyLines(path.join(dir, 'spool.ndjson')), 4);
});

test('RfidBridgeService guards SendLoop timeout cancellation, raises limits, and preserves health detail', async (t) => {
  const bridgeSrc = fs.readFileSync(
    path.resolve(__dirname, '..', 'rfid-bridge', 'RfidBridgeService.cs'),
    'utf8',
  );
  assert.match(bridgeSrc, /catch\s*\(\s*OperationCanceledException\s*\)\s*when\s*\(\s*stopToken\.IsCancellationRequested\s*\)/);
  assert.match(bridgeSrc, /private\s+const\s+int\s+MaxSpoolQueuedEvents\s*=\s*150000\s*;/);
  assert.match(bridgeSrc, /private\s+const\s+int\s+DeliveryBatchSize\s*=\s*500\s*;/);
  assert.match(bridgeSrc, /private\s+const\s+int\s+AckCompactionThreshold\s*=\s*25000\s*;/);

  const out = await runBridgeHarnessAsync(
    `
$bridge = New-Object RacePulseRfidBridge.RfidBridgeService
try {
  $flags = [System.Reflection.BindingFlags]'NonPublic,Instance'
  $httpField = $bridge.GetType().GetField('_http', $flags)
  $localHttpField = $bridge.GetType().GetField('_localHttp', $flags)
  $httpTimeoutSec = $httpField.GetValue($bridge).Timeout.TotalSeconds
  $localTimeoutSec = $localHttpField.GetValue($bridge).Timeout.TotalSeconds

  $details = New-Object System.Collections.ArrayList
  $bridge.add_HealthChanged([System.EventHandler[RacePulseRfidBridge.BridgeHealthEventArgs]]{
    param($s, $e)
    [void]$details.Add($e.Detail)
  })
  $setHealth = $bridge.GetType().GetMethod('SetHealth', $flags)
  $notifyHealth = $bridge.GetType().GetMethod('NotifyHealth', $flags)
  $waitingState = [RacePulseRfidBridge.BridgeHealthState]::WaitingForRace
  $setHealth.Invoke($bridge, @($waitingState, 'Open a race in Timing Console'))
  $notifyHealth.Invoke($bridge, @('', $true))

  @{
    httpTimeoutSec = $httpTimeoutSec
    localTimeoutSec = $localTimeoutSec
    preservedDetail = if ($details.Count -gt 0) { $details[$details.Count - 1] } else { '' }
  } | ConvertTo-Json -Compress
} finally {
  $bridge.Dispose()
}
`,
    t,
  );
  if (!out) return;

  assert.ok(out.httpTimeoutSec >= 15, `Expected _http timeout >= 15s, got ${out.httpTimeoutSec}`);
  assert.ok(out.localTimeoutSec >= 15, `Expected _localHttp timeout >= 15s, got ${out.localTimeoutSec}`);
  assert.equal(out.preservedDetail, 'Open a race in Timing Console');
});

test('FlushSpoolPreservingQueue sends all spooled events without a reader and without modifying or deleting spool files', async (t) => {
  const dir = makeTempSpoolDir('rp-q-preserve-flush-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  writeSampleSpool(dir, 1200, 100, 5);

  const spoolPath = path.join(dir, 'spool.ndjson');
  const ackPath = path.join(dir, 'spool.ack');
  const deadPath = path.join(dir, 'dead-letter.ndjson');
  const spoolBefore = fs.readFileSync(spoolPath, 'utf8');
  const ackBefore = fs.readFileSync(ackPath, 'utf8');
  const deadBefore = fs.readFileSync(deadPath, 'utf8');

  const bridgeKey = 'test_preserve_bridge_key_0123456789abcdef0123456789abcdef';
  const receivedIds = [];
  const batchSizes = [];
  let badSignatures = 0;

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const ts = String(req.headers['x-racepulse-bridge-timestamp'] || '');
      const nonce = String(req.headers['x-racepulse-bridge-nonce'] || '');
      const sig = String(req.headers['x-racepulse-bridge-signature'] || '');
      const expectedSig = crypto
        .createHmac('sha256', bridgeKey)
        .update(`${ts}.${nonce}.${rawBody}`)
        .digest('hex');
      if (sig !== expectedSig) {
        badSignatures += 1;
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 'invalid_signature', error: 'Bad HMAC' }));
        return;
      }
      const body = JSON.parse(rawBody);
      const events = Array.isArray(body.events) ? body.events : [body];
      batchSizes.push(events.length);
      for (const ev of events) receivedIds.push(ev.id);
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, accepted: events.length, newCount: events.length }));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const endpoint = `http://127.0.0.1:${port}/api/rfid-events`;

  const out = await runBridgeHarnessAsync(
    `
$bridge = New-Object RacePulseRfidBridge.RfidBridgeService
$cfg = New-Object RacePulseRfidBridge.BridgeConfig
$cfg.ReaderIp = '192.0.2.254'
$cfg.ReaderPort = 1969
$cfg.RacePulseEndpoint = ${JSON.stringify(endpoint)}
$cfg.BridgeKey = ${JSON.stringify(bridgeKey)}
$cfg.SpoolDirectory = ${JSON.stringify(dir)}
try {
  $r1 = $bridge.FlushSpoolPreservingQueue($cfg, $true, $false, [System.Threading.CancellationToken]::None, $null)
  $r2 = $bridge.FlushSpoolPreservingQueue($cfg, $true, $false, [System.Threading.CancellationToken]::None, $null)
  $r3 = $bridge.FlushSpoolPreservingQueue($cfg, $true, $true, [System.Threading.CancellationToken]::None, $null)
  $exportPath = [System.IO.Path]::Combine(${JSON.stringify(dir)}, 'exported-copy.ndjson')
  $exported = $bridge.ExportSpoolBackupCopy(${JSON.stringify(dir)}, $exportPath, $true)
  @{
    r1Total = $r1.TotalCandidateCount
    r1Sent = $r1.DeliveredCount
    r1Skipped = $r1.SkippedAlreadySentCount
    r1Failed = $r1.FailedCount
    r2Sent = $r2.DeliveredCount
    r2Skipped = $r2.SkippedAlreadySentCount
    r3Sent = $r3.DeliveredCount
    exportedLines = $exported
  } | ConvertTo-Json -Compress
} finally {
  $bridge.Dispose()
}
`,
    t,
  );
  if (!out) return;

  assert.equal(badSignatures, 0);
  // 1200 in spool.ndjson + 5 in dead-letter.ndjson = 1205 total scans delivered (ignores spool.ack so nothing is missed!)
  assert.equal(out.r1Total, 1205);
  assert.equal(out.r1Sent, 1205);
  assert.equal(out.r1Failed, 0);
  assert.deepEqual(batchSizes.slice(0, 3), [500, 500, 205]);
  // Second run without includeAlreadySent skips all 1205 already sent via preserved cursor
  assert.equal(out.r2Sent, 0);
  assert.equal(out.r2Skipped, 1205);
  // Third run with includeAlreadySent=true re-sends all 1205 idempotently
  assert.equal(out.r3Sent, 1205);
  assert.equal(out.exportedLines, 1205);
  assert.equal(receivedIds.length, 2410);

  // CRITICAL NON-DESTRUCTIVE GUARANTEE: source spool files are byte-for-byte untouched!
  assert.equal(fs.readFileSync(spoolPath, 'utf8'), spoolBefore);
  assert.equal(fs.readFileSync(ackPath, 'utf8'), ackBefore);
  assert.equal(fs.readFileSync(deadPath, 'utf8'), deadBefore);
});

test('ResetQueues preserves immutable raw archive files under spool/archive', async (t) => {
  const dir = makeTempSpoolDir('rp-q-archive-safe-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  writeSampleSpool(dir, 3, 0, 1);
  const archiveDir = path.join(dir, 'archive');
  fs.mkdirSync(archiveDir, { recursive: true });
  const archiveFile = path.join(archiveDir, 'scans-20261206.ndjson');
  const archiveContent = '{"Id":"arch_1","Epc":"E2801191A504007F35462801","Antenna":1,"Timestamp":"2026-12-06T00:00:00Z"}\n';
  fs.writeFileSync(archiveFile, archiveContent, 'utf8');

  const psDir = `'${dir.replace(/'/g, "''")}'`;
  const out = await runBridgeHarnessAsync(
    `
$bridge = New-Object RacePulseRfidBridge.RfidBridgeService
try {
  $res = $bridge.ResetQueues(${psDir}, $true)
  $resolvedDir = $bridge.GetSpoolDirectoryPath(${psDir})
  @{ cleared = $res.TotalCleared; resolvedDir = $resolvedDir } | ConvertTo-Json -Compress
} finally {
  $bridge.Dispose()
}
`,
    t,
  );
  if (!out) return;

  assert.equal(out.cleared, 4);
  assert.equal(out.resolvedDir, dir);
  assert.equal(fs.existsSync(archiveFile), true);
  assert.equal(fs.readFileSync(archiveFile, 'utf8'), archiveContent);
});
