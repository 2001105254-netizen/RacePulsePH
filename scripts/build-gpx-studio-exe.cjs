#!/usr/bin/env node
'use strict';

/**
 * Builds the 100% native Rust desktop executable for RacePulse GPX Studio:
 *   1. Runs pure Rust unit tests (cargo test)
 *   2. Compiles the native release binary (RacePulseGpxStudio.exe)
 *   3. Stages release/gpx-studio/RacePulseGpxStudio.exe with SHA256SUMS.txt
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = process.cwd();
const STUDIO_DIR = path.join(ROOT, 'gpx-studio');
const RELEASE_DIR = path.join(ROOT, 'release', 'gpx-studio');

function runOrThrow(command, args, cwd = STUDIO_DIR) {
  const env = { ...process.env };
  if (command === 'cargo' && env.SSL_CERT_FILE && !env.CARGO_HTTP_CAINFO) {
    env.CARGO_HTTP_CAINFO = env.SSL_CERT_FILE;
    if (!env.CARGO_HTTP_CHECK_REVOKE) {
      env.CARGO_HTTP_CHECK_REVOKE = 'false';
    }
  }
  const res = spawnSync(command, args, {
    cwd,
    env,
    stdio: 'inherit',
    shell: false,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`Command failed (${res.status}): ${command} ${args.join(' ')}`);
  }
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function main() {
  const skipTests = process.argv.includes('--skip-tests');

  if (!skipTests) {
    process.stdout.write('\n[1/3] Running native Rust GPX Studio unit tests...\n');
    runOrThrow('cargo', ['test'], STUDIO_DIR);
  }

  process.stdout.write('\n[2/3] Compiling native Rust release executable (RacePulseGpxStudio.exe)...\n');
  runOrThrow('cargo', ['build', '--release'], STUDIO_DIR);

  const exeName = process.platform === 'win32' ? 'RacePulseGpxStudio.exe' : 'RacePulseGpxStudio';
  const builtExe = path.join(STUDIO_DIR, 'target', 'release', exeName);
  if (!fs.existsSync(builtExe)) {
    throw new Error(`Expected built binary not found at ${builtExe}`);
  }

  process.stdout.write('\n[3/3] Staging release artifact and SHA-256 checksum...\n');
  fs.mkdirSync(RELEASE_DIR, { recursive: true });
  const stagedExe = path.join(RELEASE_DIR, exeName);
  fs.copyFileSync(builtExe, stagedExe);

  const stat = fs.statSync(stagedExe);
  const digest = sha256File(stagedExe);
  const checksumPath = path.join(RELEASE_DIR, 'SHA256SUMS.txt');
  fs.writeFileSync(checksumPath, `${digest}  ${exeName}\n`, 'utf8');

  process.stdout.write(
    `\nSUCCESS: ${stagedExe}\nSize: ${(stat.size / (1024 * 1024)).toFixed(2)} MB\nSHA-256: ${digest}\n`,
  );
}

main();
