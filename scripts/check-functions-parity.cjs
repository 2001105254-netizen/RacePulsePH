#!/usr/bin/env node
'use strict';

/*
 * Ensures shared runtime modules stay byte-identical between functions/ and functions/rbac/.
 * Usage:
 *   node scripts/check-functions-parity.cjs        # exits 1 on drift or missing file
 *   node scripts/check-functions-parity.cjs --sync # copies canonical functions/<file> -> functions/rbac/<file>
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SHARED_FILES = [
  'access-api.js',
  'access-service.js',
  'request-guard.js',
  'telemetry-service.js',
  'telemetry-engine.js',
  'access-policy.js',
];

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function checkParity(rootDir = process.cwd(), options = {}) {
  const sync = Boolean(options.sync);
  const results = [];
  let failures = 0;

  for (const name of SHARED_FILES) {
    const src = path.join(rootDir, 'functions', name);
    const dst = path.join(rootDir, 'functions', 'rbac', name);

    if (!fs.existsSync(src)) {
      failures += 1;
      results.push({ file: name, status: 'MISSING_SOURCE' });
      continue;
    }

    if (sync) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
      results.push({ file: name, status: 'SYNCED' });
      continue;
    }

    if (!fs.existsSync(dst)) {
      failures += 1;
      results.push({ file: name, status: 'MISSING_RBAC_COPY' });
      continue;
    }

    if (sha256(src) !== sha256(dst)) {
      failures += 1;
      results.push({ file: name, status: 'DRIFT' });
    } else {
      results.push({ file: name, status: 'OK' });
    }
  }

  return { exitCode: failures > 0 ? 1 : 0, failures, results };
}

function main() {
  const sync = process.argv.includes('--sync');
  const report = checkParity(process.cwd(), { sync });
  for (const r of report.results) {
    process.stdout.write(`${r.status.padEnd(18)} ${r.file}\n`);
  }
  if (report.exitCode !== 0) {
    process.stderr.write('Run `node scripts/check-functions-parity.cjs --sync` to sync functions/rbac/.\n');
  }
  process.exit(report.exitCode);
}

if (require.main === module) {
  main();
}

module.exports = { checkParity, SHARED_FILES };
