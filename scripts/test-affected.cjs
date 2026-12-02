#!/usr/bin/env node
'use strict';

/*
 * Affected test selector and runner CLI for RacePulsePH.
 * Exit codes: 0 = success, 1 = test failure or unmapped gate failure, 2 = invalid usage or input.
 */

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const {
  normalizeRepoPath,
  buildImpactGraph,
  findImpactedTests,
  formatTestMap,
} = require('./test-impact-graph.cjs');

const GIT_REF_RE = /^[A-Za-z0-9._/~^-]+$/;

function printUsage() {
  process.stdout.write(
    [
      'Usage: node scripts/test-affected.cjs [options] [files...]',
      '',
      'Options:',
      '  --map                Print source-to-test impact lookup map',
      '  --file <path>        Filter --map output to one repository file',
      '  --files <csv>        Comma-separated list of changed file paths',
      '  --staged             Inspect staged git changes',
      '  --base <ref>         Inspect changes relative to <ref>...HEAD',
      '  --dry-run            Show impacted tests and commands without running them',
      '  --json               Output machine-readable JSON',
      '  --no-audit           Exclude repo-wide directory audit rules',
      '  --fail-on-unmapped   Exit 1 when changed source files have no impacted tests',
      '  -h, --help           Show this help text',
      '',
    ].join('\n'),
  );
}

function exitUsage(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

function parseCliArgs(argv) {
  const opts = {
    map: false,
    mapFile: null,
    files: [],
    staged: false,
    base: null,
    dryRun: false,
    json: false,
    includeAudit: true,
    failOnUnmapped: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--map') {
      opts.map = true;
    } else if (arg === '--staged') {
      opts.staged = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--no-audit') {
      opts.includeAudit = false;
    } else if (arg === '--fail-on-unmapped') {
      opts.failOnUnmapped = true;
    } else if (arg === '--file') {
      if (i + 1 >= argv.length) exitUsage('Missing value for --file');
      opts.mapFile = argv[++i];
    } else if (arg === '--files') {
      if (i + 1 >= argv.length) exitUsage('Missing value for --files');
      const items = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
      opts.files.push(...items);
    } else if (arg === '--base') {
      if (i + 1 >= argv.length) exitUsage('Missing value for --base');
      opts.base = argv[++i];
    } else if (arg.startsWith('-')) {
      exitUsage(`Unknown option: ${arg}`);
    } else {
      opts.files.push(arg);
    }
  }
  return opts;
}

function validateGitRef(ref) {
  if (typeof ref !== 'string' || !ref || ref.startsWith('-') || !GIT_REF_RE.test(ref)) {
    exitUsage(`Invalid git reference: ${ref}`);
  }
}

function runGit(rootDir, args) {
  const res = spawnSync('git', args, { cwd: rootDir, encoding: 'utf8', shell: false });
  if (res.status !== 0) {
    const errText = (res.stderr || res.stdout || 'git command failed').trim();
    exitUsage(`Git inspection failed: ${errText}`);
  }
  return res.stdout || '';
}

function unquoteGitPath(rawPath) {
  const trimmed = rawPath.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  return trimmed;
}

function parsePorcelainPaths(output) {
  const paths = [];
  for (const line of output.split(/\r?\n/)) {
    if (!line || line.length < 4) continue;
    let body = line.slice(3);
    const arrowIndex = body.indexOf(' -> ');
    if (arrowIndex !== -1) {
      body = body.slice(arrowIndex + 4);
    }
    const clean = unquoteGitPath(body);
    if (clean) paths.push(clean);
  }
  return paths;
}

function resolveChangedFiles(rootDir, opts) {
  if (opts.files.length > 0) {
    return opts.files;
  }
  if (opts.staged) {
    const out = runGit(rootDir, ['diff', '--cached', '--name-only', '--diff-filter=ACMR']);
    return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  }
  if (opts.base) {
    validateGitRef(opts.base);
    const out = runGit(rootDir, ['diff', '--name-only', '--diff-filter=ACMR', `${opts.base}...HEAD`]);
    return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  }
  const out = runGit(rootDir, ['status', '--porcelain', '-uall']);
  return parsePorcelainPaths(out);
}

function buildTestCommands(unitTests) {
  const cjsTests = unitTests.filter((t) => /\.(?:cjs|js|mjs)$/.test(t));
  const tsTests = unitTests.filter((t) => /\.ts$/.test(t));
  const commands = [];
  if (cjsTests.length > 0) {
    commands.push({ command: process.execPath, args: ['--test', ...cjsTests] });
  }
  if (tsTests.length > 0) {
    commands.push({ command: process.execPath, args: ['--import', 'tsx', '--test', ...tsTests] });
  }
  return commands;
}

function printHumanSummary(impact, totalUnitTests, elapsedMs, dryRun) {
  const selectedCount = impact.unitTests.length;
  if (dryRun) {
    process.stdout.write(
      `Dry run: ${selectedCount} of ${totalUnitTests} unit test files selected for ${impact.changedFiles.length} changed file(s).\n`,
    );
    for (const item of impact.unitTests) {
      process.stdout.write(`  - ${item.testFile} (score=${item.score.toFixed(2)}, ${item.reason}, via=${item.via})\n`);
    }
  } else {
    process.stdout.write(
      `Affected tests: ran ${selectedCount} of ${totalUnitTests} unit test files in ${elapsedMs}ms\n`,
    );
  }

  if (impact.unmappedFiles.length > 0) {
    process.stdout.write(`Unmapped source files: ${impact.unmappedFiles.join(', ')}\n`);
  }
  if (impact.rbacTests.length > 0) {
    const rbacList = impact.rbacTests.map((item) => item.testFile).join(', ');
    process.stdout.write(`Recommended RBAC/emulator gate: npm run verify:rbac (impacted: ${rbacList})\n`);
  }
  if (impact.fullSuiteRecommended) {
    process.stdout.write('Config/fixture change detected: run full npm test before merging.\n');
  }
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printUsage();
    return;
  }

  const rootDir = path.resolve(process.cwd());

  if (opts.map) {
    let mapFile = null;
    if (opts.mapFile) {
      try {
        mapFile = normalizeRepoPath(rootDir, opts.mapFile);
      } catch (err) {
        exitUsage(err.message);
      }
    }
    const graph = buildImpactGraph(rootDir);
    const result = formatTestMap(graph, {
      file: mapFile,
      includeAudit: opts.includeAudit,
    });
    if (opts.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(`${result.text}\n`);
    }
    return;
  }

  let normalizedFiles;
  try {
    const rawChangedFiles = resolveChangedFiles(rootDir, opts);
    normalizedFiles = rawChangedFiles.map((filePath) => normalizeRepoPath(rootDir, filePath));
  } catch (err) {
    exitUsage(err.message);
  }

  const graph = buildImpactGraph(rootDir);
  const impact = findImpactedTests(graph, normalizedFiles, {
    includeAudit: opts.includeAudit,
  });

  const selectedUnitFiles = impact.unitTests.map((item) => item.testFile);
  const commands = buildTestCommands(selectedUnitFiles);

  if (opts.dryRun) {
    if (opts.json) {
      process.stdout.write(
        `${JSON.stringify({ ...impact, totalUnitTests: graph.unitTests.size, commands }, null, 2)}\n`,
      );
    } else {
      printHumanSummary(impact, graph.unitTests.size, 0, true);
    }
    if (opts.failOnUnmapped && impact.unmappedFiles.length > 0) {
      process.exitCode = 1;
    }
    return;
  }

  const startedAt = Date.now();
  let testFailed = false;
  for (const step of commands) {
    const res = spawnSync(step.command, step.args, {
      cwd: rootDir,
      stdio: opts.json ? 'pipe' : 'inherit',
      encoding: 'utf8',
      shell: false,
    });
    if (res.status !== 0) {
      testFailed = true;
      break;
    }
  }
  const elapsedMs = Date.now() - startedAt;

  if (opts.json) {
    process.stdout.write(
      `${JSON.stringify(
        { ...impact, totalUnitTests: graph.unitTests.size, commands, elapsedMs, passed: !testFailed },
        null,
        2,
      )}\n`,
    );
  } else {
    printHumanSummary(impact, graph.unitTests.size, elapsedMs, false);
  }

  if (testFailed || (opts.failOnUnmapped && impact.unmappedFiles.length > 0)) {
    process.exitCode = 1;
  }
}

main();
