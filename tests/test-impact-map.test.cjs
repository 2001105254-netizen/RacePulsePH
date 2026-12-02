'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const {
  normalizeRepoPath,
  buildImpactGraph,
  findImpactedTests,
} = require('../scripts/test-impact-graph.cjs');

const ROOT = path.resolve(__dirname, '..');
const CLI_PATH = path.join(ROOT, 'scripts', 'test-affected.cjs');
const tempDirs = [];

after(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function writeFixtureFile(baseDir, relPath, content) {
  const fullPath = path.join(baseDir, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, 'utf8');
}

function createTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'racepulse-impact-'));
  tempDirs.push(dir);

  const unitTests = [
    'tests/esm.test.ts',
    'tests/alias.test.ts',
    'tests/cjs.test.cjs',
    'tests/feature.test.ts',
    'tests/cycle.test.ts',
    'tests/raw-ref.test.cjs',
  ];

  writeFixtureFile(
    dir,
    'package.json',
    JSON.stringify({
      name: 'fixture-repo',
      private: true,
      scripts: {
        test: unitTests.map((t) => `node --test ${t}`).join(' && '),
      },
    }, null, 2),
  );

  writeFixtureFile(dir, 'src/a.ts', 'export const a = 1;\n');
  writeFixtureFile(dir, 'src/b.ts', 'export const b = 2;\n');
  writeFixtureFile(dir, 'src/reexport.ts', "export { b } from './b';\n");
  writeFixtureFile(dir, 'src/shared.ts', 'export const shared = true;\n');
  writeFixtureFile(dir, 'src/util.js', 'module.exports = { ok: true };\n');
  writeFixtureFile(dir, 'src/lazy.ts', 'export const lazy = 42;\n');

  writeFixtureFile(dir, 'src/core.ts', 'export const coreValue = 10;\n');
  writeFixtureFile(dir, 'src/mid.ts', "import { coreValue } from './core';\nexport const mid = coreValue + 1;\n");
  writeFixtureFile(dir, 'src/feature.ts', "import { mid } from './mid';\nexport const feat = mid + 1;\n");

  writeFixtureFile(dir, 'src/cycleA.ts', "import { bVal } from './cycleB';\nexport const aVal = 1;\nexport { bVal };\n");
  writeFixtureFile(dir, 'src/cycleB.ts', "import { aVal } from './cycleA';\nexport const bVal = aVal + 1;\n");

  writeFixtureFile(dir, 'src/rawTarget.ts', 'export const raw = true;\n');
  writeFixtureFile(dir, 'scripts/tool.cjs', 'module.exports = { run: () => true };\n');
  writeFixtureFile(dir, 'src/untested.ts', 'export const orphan = 0;\n');

  writeFixtureFile(
    dir,
    'tests/esm.test.ts',
    "import { a } from '../src/a';\nimport { b } from '../src/reexport';\nexport const sum = a + b;\n",
  );
  writeFixtureFile(
    dir,
    'tests/alias.test.ts',
    "import { shared } from '@/src/shared';\nexport const ok = shared;\n",
  );
  writeFixtureFile(
    dir,
    'tests/cjs.test.cjs',
    "const util = require('../src/util');\nasync function load() { return import('../src/lazy'); }\nmodule.exports = { util, load };\n",
  );
  writeFixtureFile(
    dir,
    'tests/feature.test.ts',
    "import { feat } from '../src/feature';\nexport const out = feat;\n",
  );
  writeFixtureFile(
    dir,
    'tests/cycle.test.ts',
    "import { aVal } from '../src/cycleA';\nexport const val = aVal;\n",
  );
  writeFixtureFile(
    dir,
    'tests/raw-ref.test.cjs',
    [
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      "const raw = fs.readFileSync(path.join(process.cwd(), 'src/rawTarget.ts'), 'utf8');",
      "const toolPath = path.join(__dirname, '../scripts', 'tool.cjs');",
      'module.exports = { raw, toolPath };',
      '',
    ].join('\n'),
  );

  return dir;
}

test('normalizeRepoPath normalizes separators and rejects traversal outside root', () => {
  const dir = createTempRepo();
  assert.equal(normalizeRepoPath(dir, 'src\\core.ts'), 'src/core.ts');
  assert.equal(normalizeRepoPath(dir, './src/a.ts'), 'src/a.ts');
  assert.throws(() => normalizeRepoPath(dir, '../outside.js'));
  assert.throws(() => normalizeRepoPath(dir, path.join(path.dirname(dir), 'outside.js')));
  assert.throws(() => normalizeRepoPath(dir, ''));
});

test('synthetic graph resolves ESM, re-exports, @ alias, CJS require, dynamic import, transitive hops, cycles, file refs, and self tests', () => {
  const dir = createTempRepo();
  const graph = buildImpactGraph(dir);

  const esmDirect = findImpactedTests(graph, ['src/a.ts']);
  assert.ok(esmDirect.unitTests.some((t) => t.testFile === 'tests/esm.test.ts' && t.reason === 'direct' && t.score === 0.95));

  const reexportHit = findImpactedTests(graph, ['src/b.ts']);
  assert.ok(reexportHit.unitTests.some((t) => t.testFile === 'tests/esm.test.ts' && t.hops === 2 && t.reason === 'transitive'));

  const aliasHit = findImpactedTests(graph, ['src/shared.ts']);
  assert.ok(aliasHit.unitTests.some((t) => t.testFile === 'tests/alias.test.ts' && t.reason === 'direct'));

  const cjsRequireHit = findImpactedTests(graph, ['src/util.js']);
  assert.ok(cjsRequireHit.unitTests.some((t) => t.testFile === 'tests/cjs.test.cjs' && t.reason === 'direct'));

  const dynamicHit = findImpactedTests(graph, ['src/lazy.ts']);
  assert.ok(dynamicHit.unitTests.some((t) => t.testFile === 'tests/cjs.test.cjs' && t.reason === 'direct'));

  const transitive = findImpactedTests(graph, ['src/core.ts']);
  const featHit = transitive.unitTests.find((t) => t.testFile === 'tests/feature.test.ts');
  assert.ok(featHit, 'Expected 3-hop chain to select tests/feature.test.ts');
  assert.equal(featHit.hops, 3);
  assert.equal(featHit.reason, 'transitive');
  assert.ok(featHit.score >= 0.45 && featHit.score <= 0.80, `Unexpected transitive score: ${featHit.score}`);

  const cycleHit = findImpactedTests(graph, ['src/cycleB.ts']);
  assert.ok(cycleHit.unitTests.some((t) => t.testFile === 'tests/cycle.test.ts'));

  const rawRefHit = findImpactedTests(graph, ['src/rawTarget.ts']);
  assert.ok(rawRefHit.unitTests.some((t) => t.testFile === 'tests/raw-ref.test.cjs' && t.reason === 'file-ref' && t.score === 0.85));

  const joinedRefHit = findImpactedTests(graph, ['scripts/tool.cjs']);
  assert.ok(joinedRefHit.unitTests.some((t) => t.testFile === 'tests/raw-ref.test.cjs' && t.reason === 'file-ref' && t.score === 0.85));

  const selfHit = findImpactedTests(graph, ['tests/esm.test.ts']);
  assert.ok(selfHit.unitTests.some((t) => t.testFile === 'tests/esm.test.ts' && t.hops === 0 && t.score === 1 && t.reason === 'self'));

  const untested = findImpactedTests(graph, ['src/untested.ts']);
  assert.deepEqual(untested.unitTests, []);
  assert.deepEqual(untested.unmappedFiles, ['src/untested.ts']);

  const auditDir = fs.mkdtempSync(path.join(os.tmpdir(), 'racepulse-audit-rule-'));
  tempDirs.push(auditDir);
  writeFixtureFile(
    auditDir,
    'package.json',
    JSON.stringify({
      name: 'audit-fixture',
      private: true,
      scripts: { test: 'node --test tests/leaf.test.ts && npx tsx --test tests/auth-lifecycle-audit.test.ts' },
    }),
  );
  writeFixtureFile(auditDir, 'src/leaf.ts', 'export const leaf = 1;\n');
  writeFixtureFile(auditDir, 'tests/leaf.test.ts', "import { leaf } from '../src/leaf';\nexport const x = leaf;\n");
  writeFixtureFile(auditDir, 'tests/auth-lifecycle-audit.test.ts', 'export const ok = true;\n');
  const auditGraph = buildImpactGraph(auditDir);
  const withAudit = findImpactedTests(auditGraph, ['src/leaf.ts']);
  assert.ok(
    withAudit.unitTests.some((t) => t.testFile === 'tests/auth-lifecycle-audit.test.ts' && t.reason === 'directory-audit:src' && t.score === 0.6),
  );
  const withoutAudit = findImpactedTests(auditGraph, ['src/leaf.ts'], { includeAudit: false });
  assert.equal(withoutAudit.unitTests.some((t) => t.testFile === 'tests/auth-lifecycle-audit.test.ts'), false);
});

test('RacePulsePH repository graph maps core modules, scripts, rules, and server boundaries accurately', () => {
  const graph = buildImpactGraph(ROOT);

  const routingImpact = findImpactedTests(graph, ['src/lib/appRouting.ts']);
  const routingDirect = routingImpact.unitTests.find((t) => t.testFile === 'tests/app-routing.test.ts');
  assert.ok(routingDirect, 'Expected tests/app-routing.test.ts to be impacted');
  assert.equal(routingDirect.score, 0.95);
  assert.equal(routingDirect.reason, 'direct');
  assert.ok(
    routingImpact.unitTests.some((t) => t.testFile === 'tests/auth-lifecycle-audit.test.ts' && t.reason === 'transitive'),
  );

  const spreadsheetWithAudit = findImpactedTests(graph, ['src/lib/spreadsheet.ts']);
  assert.ok(
    spreadsheetWithAudit.unitTests.some(
      (t) => t.testFile === 'tests/auth-lifecycle-audit.test.ts' && t.reason === 'directory-audit:src',
    ),
  );
  const spreadsheetNoAudit = findImpactedTests(graph, ['src/lib/spreadsheet.ts'], { includeAudit: false });
  const spreadsheetAuditEntry = spreadsheetNoAudit.unitTests.find((t) => t.testFile === 'tests/auth-lifecycle-audit.test.ts');
  assert.ok(!spreadsheetAuditEntry || !spreadsheetAuditEntry.reason.startsWith('directory-audit'));

  const timingHit = findImpactedTests(graph, ['src/lib/timing.ts']);
  assert.ok(timingHit.unitTests.some((t) => t.testFile === 'tests/timing-sequence.test.cjs'));

  const policyHit = findImpactedTests(graph, ['functions/access-policy.js']);
  assert.ok(policyHit.unitTests.some((t) => t.testFile === 'tests/access-policy.test.cjs'));
  assert.equal(policyHit.unitTests.some((t) => t.testFile === 'tests/access-rules.test.cjs'), false);
  assert.ok(policyHit.rbacTests.some((t) => t.testFile === 'tests/access-rules.test.cjs'));

  const auditScriptHit = findImpactedTests(graph, ['scripts/audit-removed-accounts.cjs']);
  assert.ok(auditScriptHit.unitTests.some((t) => t.testFile === 'tests/audit-removed-accounts.test.cjs'));

  const serverHit = findImpactedTests(graph, ['server.ts']);
  assert.ok(serverHit.unitTests.some((t) => t.testFile === 'tests/auth-lifecycle-audit.test.ts'));
  assert.ok(serverHit.rbacTests.some((t) => t.testFile === 'tests/lan-http.test.cjs'));

  const baseRulesHit = findImpactedTests(graph, ['scripts/firestore-base.rules']);
  assert.ok(baseRulesHit.rbacTests.some((t) => t.testFile === 'tests/access-rules.test.cjs'));
});

test('test-affected CLI supports --dry-run --json, --map --file, and rejects unsafe refs and traversal', () => {
  const dryRun = spawnSync(
    process.execPath,
    [CLI_PATH, '--dry-run', '--json', 'src/lib/appRouting.ts'],
    { cwd: ROOT, encoding: 'utf8', shell: false },
  );
  assert.equal(dryRun.status, 0, dryRun.stderr);
  const parsed = JSON.parse(dryRun.stdout);
  assert.ok(parsed.unitTests.some((t) => t.testFile === 'tests/app-routing.test.ts'));
  assert.ok(Array.isArray(parsed.commands) && parsed.commands.length >= 1);
  assert.ok(parsed.commands.every((cmd) => cmd.command === process.execPath || path.basename(cmd.command).startsWith('node')));

  const mapRes = spawnSync(
    process.execPath,
    [CLI_PATH, '--map', '--file', 'src/lib/appRouting.ts'],
    { cwd: ROOT, encoding: 'utf8', shell: false },
  );
  assert.equal(mapRes.status, 0, mapRes.stderr);
  assert.match(mapRes.stdout, /src\/lib\/appRouting\.ts ->/);
  assert.match(mapRes.stdout, /tests\/app-routing\.test\.ts/);

  const badRef = spawnSync(
    process.execPath,
    [CLI_PATH, '--dry-run', '--base', 'main; echo pwned'],
    { cwd: ROOT, encoding: 'utf8', shell: false },
  );
  assert.equal(badRef.status, 2);

  const badPath = spawnSync(
    process.execPath,
    [CLI_PATH, '--dry-run', '../outside.js'],
    { cwd: ROOT, encoding: 'utf8', shell: false },
  );
  assert.equal(badPath.status, 2);
});
