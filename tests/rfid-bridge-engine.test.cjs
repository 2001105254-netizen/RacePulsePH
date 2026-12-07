'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const BRIDGE_EXE = path.resolve(__dirname, '..', 'rfid-bridge', 'bin', 'Release', 'net48', 'RacePulseRfidBridge.exe');

function runBridgeScript(scriptBody, t) {
  if (process.platform !== 'win32') {
    t.skip('RacePulseRfidBridge .NET Framework 4.8 tests only run on Windows.');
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
  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    encoding: 'utf8',
    timeout: 30000,
  });
  if (res.status !== 0) {
    assert.fail(`PowerShell harness exited ${res.status}.\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`);
  }
  const lines = String(res.stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return JSON.parse(lines[lines.length - 1] || '{}');
}

function runBridgeScriptAsync(scriptBody, t) {
  if (process.platform !== 'win32') {
    t.skip('RacePulseRfidBridge .NET Framework 4.8 tests only run on Windows.');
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
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new assert.AssertionError({ message: `PowerShell exited ${code}.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}` }));
        return;
      }
      const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      try {
        resolve(JSON.parse(lines[lines.length - 1] || '{}'));
      } catch (err) {
        reject(err);
      }
    });
  });
}

test('ElasticSpscRing preserves strict FIFO order across elastic tier expansion with zero drops', (t) => {
  const result = runBridgeScript(`
$ring = New-Object 'RacePulseRfidBridge.ElasticSpscRing[RacePulseRfidBridge.RawTagSample]' 64
$enqueued = 0
for ($i = 0; $i -lt 50; $i++) {
  $sample = New-Object RacePulseRfidBridge.RawTagSample
  $sample.Epc = ('E2801191A504007F3546' + $i.ToString('X4'))
  $sample.Antenna = [byte](($i % 8) + 1)
  $sample.Rssi = [int16](-50 - ($i % 15))
  $sample.MonotonicTicks = [int64](1000 + $i)
  if ($ring.TryEnqueue([ref]$sample)) { $enqueued++ }
}
$expanded = $ring.TryExpandCapacity(256)
for ($i = 50; $i -lt 200; $i++) {
  $sample = New-Object RacePulseRfidBridge.RawTagSample
  $sample.Epc = ('E2801191A504007F3546' + $i.ToString('X4'))
  $sample.Antenna = [byte](($i % 8) + 1)
  $sample.Rssi = [int16](-45 - ($i % 10))
  $sample.MonotonicTicks = [int64](1000 + $i)
  if ($ring.TryEnqueue([ref]$sample)) { $enqueued++ }
}
$inOrder = $true
$dequeued = 0
$item = New-Object RacePulseRfidBridge.RawTagSample
while ($ring.TryDequeue([ref]$item)) {
  if ($item.MonotonicTicks -ne (1000 + $dequeued)) { $inOrder = $false }
  $dequeued++
}
[pscustomobject]@{
  enqueued = $enqueued
  expanded = $expanded
  capacity = $ring.Capacity
  dequeued = $dequeued
  inOrder = $inOrder
  drops = $ring.DroppedCount
} | ConvertTo-Json -Compress
`, t);
  if (!result) return;
  assert.equal(result.enqueued, 200);
  assert.equal(result.expanded, true);
  assert.equal(result.capacity, 256);
  assert.equal(result.dequeued, 200);
  assert.equal(result.inOrder, true);
  assert.equal(result.drops, 0);
});

test('AdaptiveResourceManager escalates cores and memory on Live/Burst and enforces RAM safety cap', (t) => {
  const result = runBridgeScript(`
$idle = [RacePulseRfidBridge.AdaptiveResourceManager]::ComputeRecommendedDecision(
  [RacePulseRfidBridge.ResourceAllocationMode]::Auto, $true, $true, 512,
  [RacePulseRfidBridge.BridgeOperatingMode]::Standby, 0, 0.0, 0,
  8, 8192, 64
)
$live8 = [RacePulseRfidBridge.AdaptiveResourceManager]::ComputeRecommendedDecision(
  [RacePulseRfidBridge.ResourceAllocationMode]::Auto, $true, $true, 512,
  [RacePulseRfidBridge.BridgeOperatingMode]::ArmedCapture, 80, 0.05, 10,
  8, 8192, 90
)
$burst8 = [RacePulseRfidBridge.AdaptiveResourceManager]::ComputeRecommendedDecision(
  [RacePulseRfidBridge.ResourceAllocationMode]::Auto, $true, $true, 512,
  [RacePulseRfidBridge.BridgeOperatingMode]::ArmedCapture, 850, 0.65, 900,
  8, 8192, 120
)
$lowRam = [RacePulseRfidBridge.AdaptiveResourceManager]::ComputeRecommendedDecision(
  [RacePulseRfidBridge.ResourceAllocationMode]::Auto, $true, $true, 512,
  [RacePulseRfidBridge.BridgeOperatingMode]::ArmedCapture, 900, 0.70, 900,
  8, 300, 120
)
$capHit = [RacePulseRfidBridge.AdaptiveResourceManager]::ComputeRecommendedDecision(
  [RacePulseRfidBridge.ResourceAllocationMode]::Auto, $true, $true, 512,
  [RacePulseRfidBridge.BridgeOperatingMode]::ArmedCapture, 900, 0.70, 900,
  8, 8192, 420
)
$dualCore = [RacePulseRfidBridge.AdaptiveResourceManager]::ComputeRecommendedDecision(
  [RacePulseRfidBridge.ResourceAllocationMode]::Auto, $true, $true, 512,
  [RacePulseRfidBridge.BridgeOperatingMode]::ArmedCapture, 300, 0.20, 50,
  2, 4096, 80
)
$osDefault = [RacePulseRfidBridge.AdaptiveResourceManager]::ComputeRecommendedDecision(
  [RacePulseRfidBridge.ResourceAllocationMode]::OsDefault, $true, $true, 512,
  [RacePulseRfidBridge.BridgeOperatingMode]::ArmedCapture, 1200, 0.80, 1500,
  8, 8192, 80
)
[pscustomobject]@{
  idleTier = $idle.Tier.ToString()
  idleRing = $idle.TargetRingCapacity
  idlePin = $idle.PinDedicatedCores
  idleLowLatGc = $idle.UseSustainedLowLatencyGc
  liveTier = $live8.Tier.ToString()
  liveRing = $live8.TargetRingCapacity
  livePin = $live8.PinDedicatedCores
  burstTier = $burst8.Tier.ToString()
  burstRing = $burst8.TargetRingCapacity
  burstLowLatGc = $burst8.UseSustainedLowLatencyGc
  lowRamLowLatGc = $lowRam.UseSustainedLowLatencyGc
  lowRamRing = $lowRam.TargetRingCapacity
  capHitLowLatGc = $capHit.UseSustainedLowLatencyGc
  dualCorePin = $dualCore.PinDedicatedCores
  osDefaultPin = $osDefault.PinDedicatedCores
  osDefaultLowLatGc = $osDefault.UseSustainedLowLatencyGc
} | ConvertTo-Json -Compress
`, t);
  if (!result) return;
  assert.equal(result.idleTier, 'Idle');
  assert.equal(result.idleRing, 4096);
  assert.equal(result.idlePin, false);
  assert.equal(result.idleLowLatGc, false);

  assert.equal(result.liveTier, 'LiveReady');
  assert.equal(result.liveRing, 65536);
  assert.equal(result.livePin, true);

  assert.equal(result.burstTier, 'BurstBoost');
  assert.equal(result.burstRing, 131072);
  assert.equal(result.burstLowLatGc, true);

  assert.equal(result.lowRamLowLatGc, false, 'Must refuse SustainedLowLatency when free system RAM < 512 MB');
  assert.ok(result.lowRamRing <= 4096, 'Must stay on compact ring when free system RAM is critically low');
  assert.equal(result.capHitLowLatGc, false, 'Must disable SustainedLowLatency when managed heap exceeds 75% of cap');
  assert.equal(result.dualCorePin, false, 'Must never pin dedicated cores on 2-core CPUs');
  assert.equal(result.osDefaultPin, false);
  assert.equal(result.osDefaultLowLatGc, false);
});

test('CrossingWindowAggregator prioritizes 0.00m Ground Mat peak over earlier fringe reads and falls back to Pre/Post crossover centroid', (t) => {
  const result = runBridgeScript(`
$freq = [int64]10000000 # 10 ticks/us -> 10,000 ticks/ms
$agg = New-Object RacePulseRfidBridge.CrossingWindowAggregator 300, 600, $freq

# Runner 1: Early Pre-Line ANT1 at 0ms (-64 dBm), Mat ANT6 at 140ms (-49), 180ms (-43), 210ms (-48), Post ANT3 at 260ms (-57)
$s1 = New-Object RacePulseRfidBridge.RawTagSample; $s1.Epc = 'E2801191A504007F35460001'; $s1.Antenna = 1; $s1.Rssi = -64; $s1.MonotonicTicks = 1000000
$s2 = New-Object RacePulseRfidBridge.RawTagSample; $s2.Epc = 'E2801191A504007F35460001'; $s2.Antenna = 6; $s2.Rssi = -49; $s2.MonotonicTicks = 1000000 + (140 * 10000)
$s3 = New-Object RacePulseRfidBridge.RawTagSample; $s3.Epc = 'E2801191A504007F35460001'; $s3.Antenna = 6; $s3.Rssi = -43; $s3.MonotonicTicks = 1000000 + (180 * 10000)
$s4 = New-Object RacePulseRfidBridge.RawTagSample; $s4.Epc = 'E2801191A504007F35460001'; $s4.Antenna = 6; $s4.Rssi = -48; $s4.MonotonicTicks = 1000000 + (210 * 10000)
$s5 = New-Object RacePulseRfidBridge.RawTagSample; $s5.Epc = 'E2801191A504007F35460001'; $s5.Antenna = 3; $s5.Rssi = -57; $s5.MonotonicTicks = 1000000 + (260 * 10000)
$agg.AddSample([ref]$s1); $agg.AddSample([ref]$s2); $agg.AddSample([ref]$s3); $agg.AddSample([ref]$s4); $agg.AddSample([ref]$s5)

# Runner 2: No mat hits, Pre-Line ANT2 at 0ms (-52), Post-Line ANT4 at 200ms (-51)
$r1 = New-Object RacePulseRfidBridge.RawTagSample; $r1.Epc = 'E2801191A504007F35460002'; $r1.Antenna = 2; $r1.Rssi = -52; $r1.MonotonicTicks = 1000000
$r2 = New-Object RacePulseRfidBridge.RawTagSample; $r2.Epc = 'E2801191A504007F35460002'; $r2.Antenna = 4; $r2.Rssi = -51; $r2.MonotonicTicks = 1000000 + (200 * 10000)
$agg.AddSample([ref]$r1); $agg.AddSample([ref]$r2)

$out = New-Object 'System.Collections.Generic.List[RacePulseRfidBridge.CrossingResolution]'
$agg.FlushReady(1000000 + (620 * 10000), $out)

$res1 = $out | Where-Object { $_.Epc -eq 'E2801191A504007F35460001' } | Select-Object -First 1
$res2 = $out | Where-Object { $_.Epc -eq 'E2801191A504007F35460002' } | Select-Object -First 1

[pscustomobject]@{
  count = $out.Count
  r1Method = $res1.CrossingMethod
  r1PeakAnt = $res1.PeakAntenna
  r1EntryAnt = $res1.EntryAntenna
  r1ExitAnt = $res1.ExitAntenna
  r1DeltaMs = $res1.FirstSeenDeltaMs
  r1HitCount = $res1.HitCount
  r2Method = $res2.CrossingMethod
  r2DeltaMs = $res2.FirstSeenDeltaMs
} | ConvertTo-Json -Compress
`, t);
  if (!result) return;
  assert.equal(result.count, 2);
  assert.equal(result.r1Method, 'mat-peak');
  assert.equal(result.r1PeakAnt, 6);
  assert.equal(result.r1EntryAnt, 1);
  assert.equal(result.r1ExitAnt, 3);
  assert.ok(result.r1DeltaMs >= 160 && result.r1DeltaMs <= 195, `Expected mat peak near 180ms, got ${result.r1DeltaMs}ms`);
  assert.equal(result.r1HitCount, 5);
  assert.equal(result.r2Method, 'crossfire-centroid');
  assert.ok(result.r2DeltaMs >= 90 && result.r2DeltaMs <= 110, `Expected Pre/Post midpoint near 100ms, got ${result.r2DeltaMs}ms`);
});

test('BridgeJsonWriter serializes valid batch JSON with crossing telemetry and escapes special characters', (t) => {
  const result = runBridgeScript(`
$ev = New-Object RacePulseRfidBridge.BridgeEvent
$ev.Id = 'ev_1'
$ev.Epc = 'E2801191A504007F35460001'
$ev.Antenna = 6
$ev.Timestamp = '2026-12-07T08:14:22.4182910Z'
$ev.ReaderSequence = 42
$ev.MonotonicTicks = '999999'
$ev.MonotonicFrequency = '10000000'
$ev.ClockSource = 'bridge-monotonic-precise'
$ev.PeakRssi = -44
$ev.HitCount = 5
$ev.EntryAntenna = 1
$ev.PeakAntenna = 6
$ev.ExitAntenna = 3
$ev.CrossingMethod = 'mat-peak'
$ev.FirstSeenDeltaMs = 178
$ev.ReaderId = 'reader-"1"'

$list = New-Object 'System.Collections.Generic.List[RacePulseRfidBridge.BridgeEvent]'
$list.Add($ev)
$batchJson = [RacePulseRfidBridge.BridgeJsonWriter]::SerializeWireBatch($list)
$spoolLine = [RacePulseRfidBridge.BridgeJsonWriter]::SerializeSpoolLine($ev)
[pscustomobject]@{
  batchJson = $batchJson
  spoolLine = $spoolLine
} | ConvertTo-Json -Compress
`, t);
  if (!result) return;
  const parsedBatch = JSON.parse(result.batchJson);
  assert.equal(Array.isArray(parsedBatch.events), true);
  assert.equal(parsedBatch.events.length, 1);
  assert.equal(parsedBatch.events[0].epc, 'E2801191A504007F35460001');
  assert.equal(parsedBatch.events[0].peakRssi, -44);
  assert.equal(parsedBatch.events[0].peakAntenna, 6);
  assert.equal(parsedBatch.events[0].crossingMethod, 'mat-peak');
  assert.equal(parsedBatch.events[0].readerId, 'reader-"1"');

  const parsedSpool = JSON.parse(result.spoolLine);
  assert.equal(parsedSpool.Id, 'ev_1');
  assert.equal(parsedSpool.PeakRssi, -44);
});

test('RfidBridgeService enforces Standby/AlignmentTest/ArmedCapture isolation, TestChip filtering, USB mirror, and immediate wake', async (t) => {
  const spoolDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-engine-spool-'));
  const usbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-engine-usb-'));
  const delivered = [];
  let acceptRace = false;

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c.toString('utf8'); });
    req.on('end', () => {
      if (req.url === '/api/rfid-test-events') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.url === '/__enable-race') {
        acceptRace = true;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (!acceptRace) {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 'bridge_race_unset', error: 'No race bound' }));
        return;
      }
      const parsed = JSON.parse(body || '{}');
      const items = Array.isArray(parsed.events) ? parsed.events : [parsed];
      delivered.push(...items);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, count: items.length }));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  try {
    const res = await runBridgeScriptAsync(`
$cfg = New-Object RacePulseRfidBridge.BridgeConfig
$cfg.RacePulseEndpoint = 'http://127.0.0.1:${port}/api/rfid-events'
$cfg.BridgeKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
$cfg.SpoolDirectory = ${JSON.stringify(spoolDir)}
$cfg.UsbMirrorDirectory = ${JSON.stringify(usbDir)}
$cfg.Antennas = @(1, 2, 3, 4, 5, 6, 7, 8)
$cfg.DedupeMilliseconds = 4000
$cfg.CrossingWindowEnabled = $false
$cfg.LockedTestChipEpc = 'E2801191A504007F3546AAAA'

$svc = New-Object RacePulseRfidBridge.RfidBridgeService
$svc.StartSimulated($cfg, [RacePulseRfidBridge.BridgeOperatingMode]::Standby)

# 1. Standby must drop everything
$svc.InjectSimulatedRead('E2801191A504007F35460010', 1, -55, 0, 915000)
Start-Sleep -Milliseconds 120
$standbyPending = $svc.PendingCount

# 2. AlignmentTest must increment TestChipReadCount and NEVER write to spool/pending
$svc.SetOperatingMode([RacePulseRfidBridge.BridgeOperatingMode]::AlignmentTest)
$svc.InjectSimulatedRead('E2801191A504007F3546AAAA', 6, -45, 10, 915000)
Start-Sleep -Milliseconds 150
$alignPending = $svc.PendingCount
$alignTestCount = $svc.TestChipReadCount

# 3. ArmedCapture must filter out LockedTestChipEpc and capture real runner EPC (stays queued while server returns 409)
$svc.SetOperatingMode([RacePulseRfidBridge.BridgeOperatingMode]::ArmedCapture)
$svc.InjectSimulatedRead('E2801191A504007F3546AAAA', 6, -45, 10, 915000)
$svc.InjectSimulatedRead('E2801191A504007F35460099', 6, -46, 12, 915000)
Start-Sleep -Milliseconds 250
$armedPendingBeforeWake = $svc.PendingCount
$svc.ForceUsbMirrorNow()

# 4. Bind race on server & call WakeSendLoopImmediate -> must flush in << 3000ms
[void](Invoke-RestMethod -Uri 'http://127.0.0.1:${port}/__enable-race' -Method Post)
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$svc.WakeSendLoopImmediate()
while ($svc.PendingCount -gt 0 -and $sw.ElapsedMilliseconds -lt 2000) {
  Start-Sleep -Milliseconds 15
}
$sw.Stop()
$wakeFlushMs = $sw.ElapsedMilliseconds
$pendingAfterWake = $svc.PendingCount

# 5. Burst stress check: 3,000 raw reads ingested with 0 ring drops
for ($b = 0; $b -lt 3000; $b++) {
  $svc.InjectSimulatedRead(('E2801191A504007F' + $b.ToString('X8')), (($b % 8) + 1), -50, 0, 915000)
}
Start-Sleep -Milliseconds 350
$telemetry = $svc.GetResourceTelemetry()
$svc.Stop()
$svc.Dispose()

[pscustomobject]@{
  standbyPending = $standbyPending
  alignPending = $alignPending
  alignTestCount = $alignTestCount
  armedPendingBeforeWake = $armedPendingBeforeWake
  pendingAfterWake = $pendingAfterWake
  wakeFlushMs = $wakeFlushMs
  ringCapacity = $telemetry.IngestRingCapacity
  ringDrops = $telemetry.IngestRingDrops
} | ConvertTo-Json -Compress
`, t);
    if (!res) return;
    assert.equal(res.standbyPending, 0, 'Standby must queue 0 scans');
    assert.equal(res.alignPending, 0, 'AlignmentTest must queue 0 official scans');
    assert.ok(res.alignTestCount >= 1, 'AlignmentTest must record TestChipRead events');
    assert.equal(res.armedPendingBeforeWake, 1, 'ArmedCapture must ignore LockedTestChipEpc and queue only the runner EPC');
    assert.equal(res.pendingAfterWake, 0, 'WakeSendLoopImmediate must drain queued scan immediately');
    assert.ok(res.wakeFlushMs < 1000, `Expected immediate wake flush under 1000ms (well below 3000ms backoff), took ${res.wakeFlushMs}ms`);
    assert.equal(res.ringDrops, 0, '3,000-read burst must incur 0 ring drops');
    assert.equal(delivered.some((e) => e.epc === 'E2801191A504007F3546AAAA'), false, 'Locked test chip must NEVER be delivered');
    assert.equal(delivered.some((e) => e.epc === 'E2801191A504007F35460099'), true, 'Official runner EPC must be delivered');

    // Verify USB mirror received the daily archive copy
    const usbFiles = fs.readdirSync(usbDir).filter((f) => f.endsWith('.ndjson'));
    assert.ok(usbFiles.length >= 1, 'USB mirror directory should contain mirrored daily ndjson file');
  } finally {
    server.close();
    fs.rmSync(spoolDir, { recursive: true, force: true });
    fs.rmSync(usbDir, { recursive: true, force: true });
  }
});
