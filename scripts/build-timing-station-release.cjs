#!/usr/bin/env node
'use strict';

/**
 * Builds, validates, smoke-tests, and packages the Windows RacePulse Timing Station
 * portable ZIP and Inno Setup installer into release/timing-station/ with SHA-256 checksums.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const http = require('http');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const ROOT = process.cwd();

const REQUIRED_STAGE_FILES = [
  'RacePulseTimingStation.exe',
  'Vup.dll',
  'rfid.dll',
  'rfid_core.dll',
  'runtime/node.exe',
  'app/server.cjs',
  'app/dist/index.html',
  'tools/RacePulseRfidBridge.exe',
];

const FORBIDDEN_STAGE_PATTERNS = [
  { id: 'env-file', re: /(?:^|\/)\.env(?!\.example$)(?:\.|$)/i, reason: 'Environment files (.env*) must never be packaged.' },
  { id: 'secret-file', re: /(?:^|\/)\.secret/i, reason: 'Local secret files (.secret*) must never be packaged.' },
  { id: 'keystore-file', re: /\.(?:jks|keystore)$/i, reason: 'Keystore files must never be packaged.' },
  { id: 'keystore-manifest', re: /(?:^|\/)keystore\.txt$/i, reason: 'Keystore credential manifests must never be packaged.' },
  { id: 'local-orders', re: /(?:^|\/)local_orders\.json$/i, reason: 'Runtime race order data must not be packaged.' },
  { id: 'local-chip-reads', re: /(?:^|\/)local_chip_reads\./i, reason: 'Runtime chip read data must not be packaged.' },
  { id: 'local-rfid-events', re: /(?:^|\/)local_rfid_events\./i, reason: 'Runtime RFID event data must not be packaged.' },
  { id: 'local-wave-starts', re: /(?:^|\/)local_wave_starts\.json$/i, reason: 'Runtime wave start data must not be packaged.' },
  { id: 'lan-lease-key', re: /(?:^|\/)\.lan_lease\.key$/i, reason: 'Runtime LAN lease key must not be packaged.' },
  { id: 'node-modules', re: /(?:^|\/)node_modules(?:\/|$)/i, reason: 'Development node_modules must not be packaged.' },
  { id: 'dist-server-bundle', re: /^app\/dist\/server\.cjs(?:\.map)?$/i, reason: 'Server bundle must not be exposed under static app/dist assets.' },
];

function normalizeRelPath(relPath) {
  return String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
}

function findMissingStageFiles(relPaths, required = REQUIRED_STAGE_FILES) {
  const present = new Set(relPaths.map((p) => normalizeRelPath(p).toLowerCase()));
  return required.filter((reqFile) => !present.has(normalizeRelPath(reqFile).toLowerCase()));
}

function findForbiddenStageFiles(relPaths, patterns = FORBIDDEN_STAGE_PATTERNS) {
  const findings = [];
  for (const rawPath of relPaths) {
    const norm = normalizeRelPath(rawPath);
    for (const rule of patterns) {
      if (rule.re.test(norm)) {
        findings.push({ rule: rule.id, file: norm, reason: rule.reason });
      }
    }
  }
  return findings;
}

function defaultWhereIscc() {
  const res = spawnSync('where.exe', ['iscc'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  if (res.status !== 0 || !res.stdout) return null;
  const firstLine = res.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
  return firstLine || null;
}

function resolveIsccPath(env = process.env, existsSyncFn = fs.existsSync, whereFn = defaultWhereIscc) {
  const candidates = [];
  if (env.ISCC_PATH && String(env.ISCC_PATH).trim()) {
    candidates.push(String(env.ISCC_PATH).trim());
  }
  if (env.LOCALAPPDATA && String(env.LOCALAPPDATA).trim()) {
    candidates.push(path.win32.join(String(env.LOCALAPPDATA).trim(), 'Programs', 'Inno Setup 6', 'ISCC.exe'));
  }
  candidates.push('C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe');
  candidates.push('C:\\Program Files\\Inno Setup 6\\ISCC.exe');

  for (const candidate of candidates) {
    if (candidate && existsSyncFn(candidate)) {
      return candidate;
    }
  }

  if (typeof whereFn === 'function') {
    const found = whereFn();
    if (found && existsSyncFn(found)) {
      return found;
    }
  }
  return null;
}

function formatSha256Line(hash, filename) {
  return `${String(hash).toLowerCase()}  ${filename}\n`;
}

function formatChecksumsManifest(entries) {
  return entries.map((entry) => `${String(entry.hash).toLowerCase()}  ${entry.filename}`).join('\n') + '\n';
}

function walkStageRelativePaths(rootDir) {
  const results = [];
  function walk(currentDir, prefix) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        results.push(`${rel}/`);
        walk(full, rel);
      } else {
        results.push(rel);
      }
    }
  }
  walk(rootDir, '');
  return results;
}

function runSyncOrThrow(cmd, args, cwd = ROOT) {
  const res = spawnSync(cmd, args, { cwd, stdio: 'inherit' });
  if (res.status !== 0) {
    throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(' ')}`);
  }
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function pickUnusedPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close((closeErr) => {
        if (closeErr) reject(closeErr);
        else resolve(port);
      });
    });
  });
}

function httpGetText(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: 1500 }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8') });
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error('HTTP smoke request timed out'));
    });
    req.on('error', reject);
  });
}

async function runStandaloneSmokeTest(stageDir) {
  const nodeExe = path.join(stageDir, 'runtime', 'node.exe');
  const appDir = path.join(stageDir, 'app');
  const serverCjs = path.join(appDir, 'server.cjs');
  const port = await pickUnusedPort();
  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), `racepulse-timing-smoke-${process.pid}-`));

  let logs = '';
  const child = spawn(nodeExe, [serverCjs], {
    cwd: appDir,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      RACEPULSE_DATA_DIR: tempDataDir,
    },
  });

  child.stdout?.on('data', (chunk) => {
    logs += chunk.toString('utf8');
  });
  child.stderr?.on('data', (chunk) => {
    logs += chunk.toString('utf8');
  });

  try {
    const deadline = Date.now() + 8000;
    let lastErr = null;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`Bundled Timing Station server exited early with code ${child.exitCode}.\n${logs}`);
      }
      try {
        const res = await httpGetText(`http://127.0.0.1:${port}/`);
        if (res.status === 200 && /<!doctype html/i.test(res.body)) {
          process.stdout.write(`PASS: Standalone bundled server responded HTTP 200 with index.html on port ${port}.\n`);
          return;
        }
        lastErr = new Error(`Unexpected response: HTTP ${res.status}`);
      } catch (err) {
        lastErr = err;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`Standalone bundled server smoke test timed out after 8s: ${lastErr?.message || 'unknown error'}\n${logs}`);
  } finally {
    if (child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 1500);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  }
}

function createPortableZip(stageDir, zipPath) {
  const psCommand = [
    'Add-Type -AssemblyName System.IO.Compression.FileSystem;',
    `$src = '${stageDir.replace(/'/g, "''")}';`,
    `$dst = '${zipPath.replace(/'/g, "''")}';`,
    'if (Test-Path -LiteralPath $dst) { Remove-Item -LiteralPath $dst -Force };',
    '[System.IO.Compression.ZipFile]::CreateFromDirectory($src, $dst, [System.IO.Compression.CompressionLevel]::Optimal, $true);',
  ].join(' ');
  runSyncOrThrow('powershell.exe', ['-NoProfile', '-Command', psCommand]);
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const requireInstaller = args.has('--require-installer');
  const freshDeps = args.has('--fresh-deps');

  runSyncOrThrow(process.execPath, ['scripts/release-version.cjs', '--check']);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const version = pkg.version;

  if (process.platform !== 'win32') {
    throw new Error('RacePulse Timing Station Windows release packaging must run on Windows.');
  }

  for (const dllName of ['Vup.dll', 'rfid.dll', 'rfid_core.dll']) {
    const dllPath = path.join(ROOT, 'rfid-bridge', 'vendor', dllName);
    if (!fs.existsSync(dllPath)) {
      throw new Error(`Missing required vendor SDK DLL: ${dllPath}`);
    }
  }

  const psArgs = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'rfid-station', 'package-station.ps1')];
  if (!freshDeps) {
    psArgs.push('-UseInstalledDependencies');
  }
  runSyncOrThrow('powershell.exe', psArgs);

  const stageDir = path.join(ROOT, 'release', 'RacePulseTimingStation');
  if (!fs.existsSync(stageDir)) {
    throw new Error(`Expected staged directory missing at ${stageDir}`);
  }

  const stageFiles = walkStageRelativePaths(stageDir);
  const missing = findMissingStageFiles(stageFiles);
  if (missing.length > 0) {
    throw new Error(`Timing Station staging missing required file(s): ${missing.join(', ')}`);
  }
  const forbidden = findForbiddenStageFiles(stageFiles);
  if (forbidden.length > 0) {
    const summary = forbidden.map((f) => `[${f.rule}] ${f.file}: ${f.reason}`).join('\n');
    throw new Error(`Timing Station staging contains forbidden file(s):\n${summary}`);
  }

  await runStandaloneSmokeTest(stageDir);

  const outDir = path.join(ROOT, 'release', 'timing-station');
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const zipName = 'RacePulseTimingStation-win-x64.zip';
  const zipPath = path.join(outDir, zipName);
  createPortableZip(stageDir, zipPath);
  if (!fs.existsSync(zipPath)) {
    throw new Error(`Expected portable ZIP missing at ${zipPath}`);
  }

  const checksumEntries = [];
  const zipHash = sha256File(zipPath);
  fs.writeFileSync(path.join(outDir, `${zipName}.sha256`), formatSha256Line(zipHash, zipName), 'utf8');
  checksumEntries.push({ filename: zipName, hash: zipHash, path: zipPath });

  const isccPath = resolveIsccPath();
  const setupName = 'RacePulseTimingStation-Setup.exe';
  if (isccPath) {
    runSyncOrThrow(isccPath, [path.join(ROOT, 'rfid-station', 'RacePulseTimingStation.iss')]);
    const builtInstaller = path.join(ROOT, 'release', 'installer', setupName);
    if (!fs.existsSync(builtInstaller)) {
      throw new Error(`Expected Inno Setup installer missing at ${builtInstaller}`);
    }
    const stagedInstaller = path.join(outDir, setupName);
    fs.copyFileSync(builtInstaller, stagedInstaller);
    const setupHash = sha256File(stagedInstaller);
    fs.writeFileSync(path.join(outDir, `${setupName}.sha256`), formatSha256Line(setupHash, setupName), 'utf8');
    checksumEntries.push({ filename: setupName, hash: setupHash, path: stagedInstaller });
  } else if (requireInstaller) {
    throw new Error('Inno Setup 6 compiler (ISCC.exe) was not found, and --require-installer was specified.');
  } else {
    process.stdout.write('WARN: ISCC.exe not found; skipped RacePulseTimingStation-Setup.exe.\n');
  }

  fs.writeFileSync(path.join(outDir, 'SHA256SUMS.txt'), formatChecksumsManifest(checksumEntries), 'utf8');

  process.stdout.write(`PASS: RacePulse Timing Station v${version} packaged in ${outDir}:\n`);
  for (const item of checksumEntries) {
    const sizeMb = (fs.statSync(item.path).size / (1024 * 1024)).toFixed(2);
    process.stdout.write(`- ${item.filename} (${sizeMb} MB) SHA-256: ${item.hash}\n`);
  }
}

if (require.main === module) {
  main().catch((err) => {
    process.stderr.write(`FAIL: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}

module.exports = {
  REQUIRED_STAGE_FILES,
  FORBIDDEN_STAGE_PATTERNS,
  findMissingStageFiles,
  findForbiddenStageFiles,
  resolveIsccPath,
  formatSha256Line,
  formatChecksumsManifest,
};
