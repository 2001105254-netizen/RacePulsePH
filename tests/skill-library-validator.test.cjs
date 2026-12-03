'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { validateSkillLibrary } = require('../.agents/skills/racepulse-skill-maker/scripts/validate-skill-library.cjs');

const ROOT = path.resolve(__dirname, '..');
const VALIDATOR_PATH = path.join(ROOT, '.agents', 'skills', 'racepulse-skill-maker', 'scripts', 'validate-skill-library.cjs');
const tempDirs = [];

after(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function writeFile(baseDir, relPath, content) {
  const full = path.join(baseDir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

function createFixtureRepo(customSkills = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'racepulse-skill-val-'));
  tempDirs.push(dir);

  writeFile(dir, 'AGENTS.md', '# Fixture Agents\n');
  writeFile(dir, '.agents/rules/frontend.md', '# Fixture Frontend\n');
  writeFile(dir, 'src/lib/timing.ts', 'export const ok = true;\n');

  const antislopDesc = 'Core anti-slop discipline for workspace engineering. Use on all code edits.';
  writeFile(dir, '.agents/skills/antislop/VERSION', '3.2.27\n');
  writeFile(
    dir,
    '.agents/skills/antislop/SKILL.md',
    [
      '---',
      'name: antislop',
      `description: ${antislopDesc}`,
      '---',
      '# Antislop',
      '### Group 1: Hard Gate',
      '#### R-02',
      '### Group 2: Purpose Gate',
      '#### R-01',
      '### Group 3: Quality Locks',
      '#### R-05',
      '',
    ].join('\n'),
  );

  const registrySkills = [
    {
      name: 'antislop',
      origin: 'vendor',
      status: 'active',
      description: antislopDesc,
      rules: ['R-02'],
    },
  ];

  for (const skill of customSkills) {
    const skillMd = [
      '---',
      `name: ${skill.name}`,
      `description: ${skill.description}`,
      '---',
      skill.body,
      '',
    ].join('\n');
    writeFile(dir, `.agents/skills/${skill.name}/SKILL.md`, skillMd);
    writeFile(dir, `skills/${skill.name}/SKILL.md`, skillMd);
    for (const [refName, refBody] of Object.entries(skill.references || {})) {
      writeFile(dir, `.agents/skills/${skill.name}/references/${refName}`, refBody);
      writeFile(dir, `skills/${skill.name}/references/${refName}`, refBody);
    }
    registrySkills.push({
      name: skill.name,
      origin: 'repo',
      status: 'active',
      description: skill.description,
      mirror: `skills/${skill.name}`,
      dependsOn: ['antislop'],
      rules: ['R-02'],
      references: Object.keys(skill.references || {}),
    });
  }

  writeFile(
    dir,
    '.agents/skills/skills-library.json',
    JSON.stringify(
      {
        version: 1,
        canonicalRoot: '.agents/skills',
        mirrorRoot: 'skills',
        namingConvention: {
          repoPrefix: 'racepulse-',
          allowedRepoExceptions: [],
          descriptionLength: [20, 400],
        },
        rulesSources: ['AGENTS.md', '.agents/rules/frontend.md', '.agents/skills/antislop/SKILL.md'],
        coreRules: {
          skill: 'antislop',
          version: '3.2.27',
          criteria: ['C-1'],
          tiers: {
            hardGate: ['R-02'],
            purposeGate: ['R-01'],
            qualityLocks: ['R-05'],
          },
        },
        projectGates: [{ id: 'no-em-dash', summary: 'No em dash', rule: 'R-02' }],
        skills: registrySkills,
        backlog: [],
        deferredTopics: [],
        knownGaps: [],
      },
      null,
      2,
    ),
  );

  return dir;
}

test('live RacePulsePH skill library passes --strict validation with zero failures and zero warnings', () => {
  const report = validateSkillLibrary(ROOT, { strict: true });
  assert.equal(report.failures, 0, JSON.stringify(report.results.filter((r) => r.level === 'FAIL')));
  assert.equal(report.warnings, 0, JSON.stringify(report.results.filter((r) => r.level === 'WARN')));
  assert.equal(report.exitCode, 0);

  const cli = spawnSync(
    process.execPath,
    [VALIDATOR_PATH, '--root', ROOT, '--strict', '--json'],
    { cwd: ROOT, encoding: 'utf8', shell: false },
  );
  assert.equal(cli.status, 0, cli.stderr || cli.stdout);
  const parsed = JSON.parse(cli.stdout);
  assert.equal(parsed.failures, 0);
  assert.equal(parsed.warnings, 0);
});

test('flags missing backticked repository paths in repo SKILL.md files', () => {
  const dir = createFixtureRepo([
    {
      name: 'racepulse-timing',
      description: 'Validate race timing state transitions accurately. Use when editing race timing calculators.',
      body: [
        '# RacePulse timing',
        'Inspect `src/lib/doesNotExist.ts` before changing split rules.',
        '## Guardrails',
        'Never mutate raw chip reads after import.',
        '## Verify',
        'Run `npm test` and confirm exit `0`.',
      ].join('\n'),
    },
  ]);

  const report = validateSkillLibrary(dir);
  assert.equal(report.exitCode, 1);
  assert.ok(report.failures >= 1);
  assert.ok(
    report.results.some((r) => r.level === 'FAIL' && r.message.includes('src/lib/doesNotExist.ts')),
    JSON.stringify(report.results),
  );
});

test('warns on missing description trigger phrase (CSD) and fails under strict mode', () => {
  const dir = createFixtureRepo([
    {
      name: 'racepulse-timing',
      description: 'Manage race timing helpers and split calculations accurately.',
      body: [
        '# RacePulse timing',
        'Inspect `src/lib/timing.ts` cleanly.',
        '## Guardrails',
        'Never discard clock ticks.',
        '## Verify',
        'Run `npm test` and verify exit `0`.',
      ].join('\n'),
    },
  ]);

  const standard = validateSkillLibrary(dir, { strict: false });
  assert.equal(standard.exitCode, 0);
  assert.ok(standard.results.some((r) => r.level === 'WARN' && r.message.includes('(CSD)')));

  const strict = validateSkillLibrary(dir, { strict: true });
  assert.equal(strict.exitCode, 1);
});

test('warns on missing validation steps (NVS) and missing guardrails (BG) across SKILL.md and references', () => {
  const dir = createFixtureRepo([
    {
      name: 'racepulse-sample',
      description: 'Format race summaries consistently for organizer export. Use when formatting summaries.',
      body: '# Summary formatter\nFormat organizer summaries cleanly using helper defaults.\n',
    },
  ]);

  const report = validateSkillLibrary(dir, { strict: true });
  assert.equal(report.exitCode, 1);
  assert.ok(report.results.some((r) => r.level === 'WARN' && r.message.includes('(NVS)')));
  assert.ok(report.results.some((r) => r.level === 'WARN' && r.message.includes('(BG)')));
});

test('warns on high description overlap between repo skills', () => {
  const dir = createFixtureRepo([
    {
      name: 'racepulse-alpha',
      description: 'Audit Firestore rules, Storage permissions, and Cloud Functions access tokens cleanly. Use when auditing rules or tokens.',
      body: '# Alpha\nNever skip checks.\nVerify with `npm test` (exit `0`).',
    },
    {
      name: 'racepulse-beta',
      description: 'Audit Firestore rules, Storage permissions, and Cloud Functions access tokens strictly. Use when auditing rules or tokens.',
      body: '# Beta\nAvoid bypassing checks.\nValidate with `npm run lint` (exit `0`).',
    },
  ]);

  const report = validateSkillLibrary(dir, { strict: true });
  assert.equal(report.exitCode, 1);
  assert.ok(report.results.some((r) => r.level === 'WARN' && r.id === 'skill-overlap'));
});

test('clean fixture with valid repo path, trigger, guardrails, validation, and distinct descriptions passes strict mode', () => {
  const dir = createFixtureRepo([
    {
      name: 'racepulse-timing',
      description: 'Calibrate split calculators and monotonic clock ordering. Use when editing `src/lib/timing.ts` or split pipelines.',
      body: [
        '# RacePulse timing',
        'Inspect `src/lib/timing.ts` before changing finish placement rules.',
        '## Guardrails',
        'Never sort finish results with raw floating-point seconds.',
        '## Verify',
        'Run `node --test tests/timing-sequence.test.cjs` and confirm exit `0`.',
      ].join('\n'),
    },
    {
      name: 'racepulse-exports',
      description: 'Generate downloadable PDF certificates and CSV participant rosters. Use when exporting finisher packages.',
      body: [
        '# RacePulse exports',
        '## Caveats',
        'Do not embed user emails in public export headers.',
        '## Verify',
        'Run `npm run lint` and verify output files.',
      ].join('\n'),
    },
  ]);

  const report = validateSkillLibrary(dir, { strict: true });
  assert.equal(report.failures, 0, JSON.stringify(report.results));
  assert.equal(report.warnings, 0, JSON.stringify(report.results));
  assert.equal(report.exitCode, 0);
});

test('fails on unregistered skill category when categories[] taxonomy is defined', () => {
  const dir = createFixtureRepo([
    {
      name: 'racepulse-timing',
      description: 'Validate race timing state transitions accurately. Use when editing race timing calculators.',
      body: [
        '# RacePulse timing',
        'Inspect `src/lib/timing.ts` cleanly.',
        '## Guardrails',
        'Never mutate raw chip reads.',
        '## Verify',
        'Run `npm test` and confirm exit `0`.',
      ].join('\n'),
    },
  ]);

  const regPath = path.join(dir, '.agents', 'skills', 'skills-library.json');
  const lib = JSON.parse(fs.readFileSync(regPath, 'utf8'));
  lib.categories = [
    {
      id: 'quality-governance',
      label: 'Quality Governance',
      summary: 'Core filters.',
      researchAnchors: ['arXiv:2602.12430'],
      latestTechniques: ['Progressive disclosure'],
    },
  ];
  lib.skills[0].category = 'quality-governance';
  lib.skills[1].category = 'unregistered-bucket';
  fs.writeFileSync(regPath, JSON.stringify(lib, null, 2));

  const report = validateSkillLibrary(dir, { strict: true });
  assert.equal(report.exitCode, 1);
  assert.ok(
    report.results.some((r) => r.level === 'FAIL' && r.message.includes('unregistered-bucket')),
    JSON.stringify(report.results),
  );
});

test('fails on circular dependsOn cycle in skill dependency DAG', () => {
  const dir = createFixtureRepo([
    {
      name: 'racepulse-alpha',
      description: 'First cyclic module for testing dependency DAG cycle detection. Use when testing alpha.',
      body: '# Alpha\nNever skip checks.\n## Verify\nRun `npm test` (exit `0`).',
    },
    {
      name: 'racepulse-beta',
      description: 'Second cyclic module handling export checks for testing DAG cycles. Use when testing beta.',
      body: '# Beta\nAvoid skipping checks.\n## Verify\nRun `npm run lint` (exit `0`).',
    },
  ]);

  const regPath = path.join(dir, '.agents', 'skills', 'skills-library.json');
  const lib = JSON.parse(fs.readFileSync(regPath, 'utf8'));
  lib.skills[1].dependsOn = ['racepulse-beta'];
  lib.skills[2].dependsOn = ['racepulse-alpha'];
  fs.writeFileSync(regPath, JSON.stringify(lib, null, 2));

  const report = validateSkillLibrary(dir, { strict: true });
  assert.equal(report.exitCode, 1);
  assert.ok(
    report.results.some((r) => r.level === 'FAIL' && r.id === 'dependency-dag'),
    JSON.stringify(report.results),
  );
});
