#!/usr/bin/env node
'use strict';

/*
 * Token-efficient verification runner (ACON / TokenEconomizer).
 * Suppresses verbose passing logs into a single-line-per-gate table while
 * preserving extractive failure lines and writing full logs to tmp/last-verify.log.
 * Exit codes: 0 = all gates pass, 1 = one or more gates failed, 2 = usage error.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = process.cwd();
const LOG_PATH = path.join(ROOT, 'tmp', 'last-verify.log');

function parseArgs(argv) {
  const opts = { full: false, build: false, json: false };
  for (const arg of argv) {
    if (arg === '--full') opts.full = true;
    else if (arg === '--build') opts.build = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '-h' || arg === '--help') {
      process.stdout.write('Usage: node scripts/verify-compact.cjs [--full] [--build] [--json]\n');
      process.exit(0);
    } else {
      process.stderr.write(`Unknown option: ${arg}\n`);
      process.exit(2);
    }
  }
  return opts;
}

function summarizeOutput(gateName, stdout, stderr, exitCode) {
  const text = `${stdout}\n${stderr}`.trim();
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (exitCode === 0) {
    if (gateName === 'test' || gateName === 'test:affected') {
      const passLine = lines.find((l) => /^ℹ pass\s+\d+/.test(l) || /^PASS:/.test(l));
      const countLine = lines.find((l) => /^ℹ tests\s+\d+/.test(l));
      if (countLine && passLine) return `${countLine.replace('ℹ ', '')}; ${passLine.replace('ℹ ', '')}`;
    }
    const lastPass = [...lines].reverse().find((l) => /\bPASS\b|checks, 0 failed|Checked \d+ files|Exit 0/i.test(l));
    return lastPass ? lastPass.slice(0, 90) : 'ok';
  }
  const interesting = lines.filter((l) =>
    /^(?:FAIL|✖|×|error|Error|AssertionError)|error TS\d+|\bfailed\b/i.test(l),
  );
  const picked = (interesting.length > 0 ? interesting : lines.slice(-15)).slice(0, 25);
  return picked;
}

function runGate(gate) {
  const start = Date.now();
  const res = spawnSync(gate.cmd, gate.args, {
    cwd: ROOT,
    encoding: 'utf8',
    shell: false,
    maxBuffer: 16 * 1024 * 1024,
  });
  const durationMs = Date.now() - start;
  const exitCode = res.status === null ? 1 : res.status;
  const errMsg = res.error ? `\n${res.error.message}\n` : '';
  return {
    name: gate.name,
    exitCode,
    durationMs,
    stdout: res.stdout || '',
    stderr: (res.stderr || '') + errMsg,
  };
}

function resolveNpmRunner(nodeBin) {
  const candidates = [
    process.env.npm_execpath,
    path.join(path.dirname(nodeBin), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(path.dirname(nodeBin), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return { cmd: nodeBin, prefix: [candidate] };
    }
  }
  return { cmd: process.platform === 'win32' ? 'npm.cmd' : 'npm', prefix: [] };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const nodeBin = process.execPath;
  const npmRunner = resolveNpmRunner(nodeBin);

  const gates = [
    { name: 'lint', cmd: nodeBin, args: ['./node_modules/typescript/bin/tsc', '--noEmit'] },
    { name: 'lint:code', cmd: nodeBin, args: ['./node_modules/@biomejs/biome/bin/biome', 'lint', 'src', 'server.ts', 'scripts', 'tests'] },
    { name: 'lint:functions', cmd: nodeBin, args: ['./node_modules/typescript/bin/tsc', '-p', 'tsconfig.functions.json', '--noEmit'] },
    { name: 'functions:parity', cmd: nodeBin, args: ['scripts/check-functions-parity.cjs'] },
    { name: 'skills:check', cmd: npmRunner.cmd, args: [...npmRunner.prefix, 'run', 'skills:check'] },
    { name: 'security:check', cmd: nodeBin, args: ['scripts/security-audit.cjs'] },
    opts.full
      ? { name: 'test', cmd: npmRunner.cmd, args: [...npmRunner.prefix, 'test'] }
      : { name: 'test:affected', cmd: nodeBin, args: ['scripts/test-affected.cjs'] },
  ];

  if (opts.build) {
    gates.push({ name: 'build', cmd: npmRunner.cmd, args: [...npmRunner.prefix, 'run', 'build'] });
    gates.push({ name: 'security:dist', cmd: nodeBin, args: ['scripts/security-audit.cjs', '--dist'] });
  }

  const results = [];
  const logChunks = [];
  for (const gate of gates) {
    const r = runGate(gate);
    logChunks.push(`=== ${r.name} (exit=${r.exitCode}, ${r.durationMs}ms) ===\n${r.stdout}\n${r.stderr}\n`);
    const summary = summarizeOutput(r.name, r.stdout, r.stderr, r.exitCode);
    results.push({
      name: r.name,
      status: r.exitCode === 0 ? 'PASS' : 'FAIL',
      exitCode: r.exitCode,
      durationMs: r.durationMs,
      summary: Array.isArray(summary) ? `${summary.length} error line(s)` : summary,
      failures: Array.isArray(summary) ? summary : [],
    });
  }

  fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
  fs.writeFileSync(LOG_PATH, logChunks.join('\n'), 'utf8');

  const failed = results.filter((r) => r.exitCode !== 0);
  if (opts.json) {
    process.stdout.write(`${JSON.stringify({ ok: failed.length === 0, logPath: 'tmp/last-verify.log', results }, null, 2)}\n`);
  } else {
    for (const r of results) {
      process.stdout.write(`${r.status} | ${r.name.padEnd(16)} | exit=${r.exitCode} | ${String(r.durationMs).padStart(5)}ms | ${r.summary}\n`);
    }
    if (failed.length > 0) {
      process.stdout.write(`\nFailures (full output in tmp/last-verify.log):\n`);
      for (const f of failed) {
        process.stdout.write(`--- ${f.name} ---\n${f.failures.join('\n')}\n`);
      }
    }
  }

  process.exit(failed.length === 0 ? 0 : 1);
}

main();
