'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { extractSymbols } = require('../scripts/repo-map.cjs');
const { checkParity, SHARED_FILES } = require('../scripts/check-functions-parity.cjs');

const ROOT = path.resolve(__dirname, '..');
const tempDirs = [];

after(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('repo-map extracts exported functions and types with exact line spans', () => {
  const result = extractSymbols(ROOT, path.join(ROOT, 'src/lib/workspaceModes.ts'));
  assert.equal(result.file, 'src/lib/workspaceModes.ts');
  assert.ok(result.totalLines > 50);
  const names = result.symbols.map((s) => s.name);
  assert.ok(names.includes('resolveAvailableWorkspaceModes'));
  assert.ok(names.includes('resolveWorkspacePresenceMode'));
  for (const sym of result.symbols) {
    assert.ok(sym.startLine >= 1 && sym.endLine >= sym.startLine);
  }
});

test('repo-map summarizes large component TimingConsole cleanly', () => {
  const result = extractSymbols(ROOT, path.join(ROOT, 'src/components/TimingConsole.tsx'));
  assert.ok(result.totalLines > 1500);
  assert.ok(result.symbols.length >= 1 && result.symbols.length <= 80);
  assert.ok(result.symbols.some((s) => s.exported && s.name === 'TimingConsole'));
});

test('functions parity guard passes on live repo and flags drift on fixture', () => {
  const live = checkParity(ROOT);
  assert.equal(live.exitCode, 0);
  assert.equal(live.failures, 0);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'racepulse-parity-'));
  tempDirs.push(dir);
  for (const f of SHARED_FILES) {
    fs.mkdirSync(path.join(dir, 'functions', 'rbac'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'functions', f), `// ${f}\n`, 'utf8');
    fs.writeFileSync(path.join(dir, 'functions', 'rbac', f), `// ${f}\n`, 'utf8');
  }
  assert.equal(checkParity(dir).exitCode, 0);

  fs.writeFileSync(path.join(dir, 'functions', 'rbac', 'request-guard.js'), '// drifted\n', 'utf8');
  const drifted = checkParity(dir);
  assert.equal(drifted.exitCode, 1);
  assert.equal(drifted.failures, 1);
});
