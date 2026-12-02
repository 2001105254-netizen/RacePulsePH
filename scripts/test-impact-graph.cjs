'use strict';

/*
 * Static TypeScript/JavaScript AST import and file-reference graph for RacePulsePH.
 * Maps source changes to impacted unit tests and RBAC/emulator verification suites.
 */

const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const SCAN_ROOT_DIRS = ['src', 'functions', 'scripts', 'tests', 'skills', 'public'];
const TOP_LEVEL_FILES = [
  'server.ts',
  'vite.config.ts',
  'firebase.json',
  'firestore.rules',
  'storage.rules',
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  '.githooks/pre-commit',
];
const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  '.firebase',
  'coverage',
  'output',
  'release',
  '.git',
  'android',
  'rfid-bridge',
  'rfid-station',
  'scratch',
  '.scratch',
  'tmp',
]);

const CODE_FILE_RE = /\.(ts|tsx|js|jsx|cjs|mjs)$/;
const TEST_FILE_RE = /^tests\/.+\.test\.(cjs|ts|js|mjs)$/;
const SOURCE_OWNER_RE = /^(?:(?:src|functions|scripts)\/.+|server\.ts)$/;
const PATH_STRING_RE = /\/|\.(?:ts|tsx|js|jsx|cjs|mjs|json|rules|gpx)$/;
const FULL_SUITE_TRIGGER_RE = /^(?:package\.json|tsconfig\.json|tests\/fixtures\/.+)$/;
const RESOLVE_EXTS = ['.ts', '.tsx', '.js', '.jsx', '.cjs', '.mjs', '.json'];
const INDEX_FILES = ['/index.ts', '/index.tsx', '/index.js', '/index.cjs', '/index.mjs'];
const SWAP_JS_TO_TS = new Map([
  ['.js', ['.ts', '.tsx']],
  ['.mjs', ['.ts', '.tsx', '.mts']],
  ['.cjs', ['.cts', '.ts']],
]);

/**
 * Normalizes a repository-relative or absolute path into POSIX form and rejects root escapes.
 * @param {string} rootDir
 * @param {string} inputPath
 * @returns {string}
 */
function normalizeRepoPath(rootDir, inputPath) {
  if (typeof inputPath !== 'string') {
    throw new Error('Repository path must be a string.');
  }
  const trimmed = inputPath.trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new Error(`Invalid empty repository path: "${inputPath}"`);
  }
  const unixInput = trimmed.replaceAll('\\', '/');
  const resolved = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(rootDir, unixInput.replace(/^\.\//, ''));
  const rel = path.relative(path.resolve(rootDir), resolved);
  if (!rel || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Path escapes repository root: ${inputPath}`);
  }
  return rel.split(path.sep).join('/');
}

function walkDirectory(rootDir, relDir, out) {
  const absDir = path.join(rootDir, relDir);
  if (!fs.existsSync(absDir)) return;
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const relPath = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) {
      walkDirectory(rootDir, relPath, out);
    } else if (entry.isFile()) {
      out.push(relPath);
    }
  }
}

/**
 * Discovers analyzable repository files and key top-level config/rule files.
 * @param {string} rootDir
 * @returns {{ files: string[], knownFiles: Set<string> }}
 */
function discoverRepoFiles(rootDir) {
  const discovered = [];
  for (const dir of SCAN_ROOT_DIRS) {
    walkDirectory(rootDir, dir, discovered);
  }
  for (const relPath of TOP_LEVEL_FILES) {
    const absPath = path.join(rootDir, relPath);
    if (fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
      discovered.push(relPath);
    }
  }
  const files = Array.from(new Set(discovered)).sort();
  return { files, knownFiles: new Set(files) };
}

/**
 * Partitions test files into directly runnable unit tests (from package.json) and RBAC/emulator tests.
 * @param {string} rootDir
 * @param {Set<string>} knownFiles
 * @returns {{ unitTests: Set<string>, rbacTests: Set<string> }}
 */
function classifyRepoTests(rootDir, knownFiles) {
  const unitTests = new Set();
  const pkgPath = path.join(rootDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const scriptText = typeof pkg?.scripts?.test === 'string' ? pkg.scripts.test : '';
      const matches = scriptText.match(/tests\/[^\s&'"]+/g) || [];
      for (const match of matches) {
        if (knownFiles.has(match)) {
          unitTests.add(match);
        }
      }
    } catch {
      // Ignore malformed package.json during partial fixture setup.
    }
  }

  const rbacTests = new Set();
  for (const file of knownFiles) {
    if (TEST_FILE_RE.test(file) && !unitTests.has(file)) {
      rbacTests.add(file);
    }
  }
  return { unitTests, rbacTests };
}

function probeCandidatePaths(basePosix, knownFiles) {
  const cleanBase = basePosix.replace(/\/+$/, '');
  if (!cleanBase) return null;
  if (knownFiles.has(cleanBase)) return cleanBase;

  const ext = path.posix.extname(cleanBase);
  const swapExts = SWAP_JS_TO_TS.get(ext);
  if (swapExts) {
    const stem = cleanBase.slice(0, -ext.length);
    for (const candidateExt of swapExts) {
      if (knownFiles.has(stem + candidateExt)) return stem + candidateExt;
    }
  }

  for (const suffix of RESOLVE_EXTS) {
    if (knownFiles.has(cleanBase + suffix)) return cleanBase + suffix;
  }
  for (const indexSuffix of INDEX_FILES) {
    if (knownFiles.has(cleanBase + indexSuffix)) return cleanBase + indexSuffix;
  }
  return null;
}

/**
 * Resolves an ESM/CJS module specifier or repo-relative path against knownFiles.
 * @param {string} fromFile
 * @param {string} specifier
 * @param {Set<string>} knownFiles
 * @returns {string | null}
 */
function resolveModuleSpecifier(fromFile, specifier, knownFiles) {
  if (!specifier || typeof specifier !== 'string') return null;
  const trimmed = specifier.trim().replaceAll('\\', '/');
  if (!trimmed || trimmed.startsWith('node:') || /^[a-z]+:/i.test(trimmed)) return null;

  if (trimmed.startsWith('@/')) {
    const aliased = path.posix.normalize(trimmed.slice(2));
    return probeCandidatePaths(aliased, knownFiles);
  }

  if (trimmed.startsWith('./') || trimmed.startsWith('../')) {
    const fromDir = path.posix.dirname(fromFile);
    const joined = path.posix.normalize(path.posix.join(fromDir === '.' ? '' : fromDir, trimmed));
    if (joined.startsWith('..')) return null;
    return probeCandidatePaths(joined, knownFiles);
  }

  const cleanDirect = path.posix.normalize(trimmed.replace(/^\//, ''));
  if (cleanDirect.startsWith('..')) return null;
  return probeCandidatePaths(cleanDirect, knownFiles);
}

function scriptKindForFile(filePath) {
  const ext = path.posix.extname(filePath).toLowerCase();
  if (ext === '.tsx') return ts.ScriptKind.TSX;
  if (ext === '.ts') return ts.ScriptKind.TS;
  if (ext === '.jsx') return ts.ScriptKind.JSX;
  return ts.ScriptKind.JS;
}

function addRef(map, fromFile, target, kind) {
  if (!target || target === fromFile) return;
  const prev = map.get(target);
  if (prev === 'direct') return;
  if (!prev || kind === 'direct') {
    map.set(target, kind);
  }
}

function resolvePathJoinCall(fromFile, args, knownFiles) {
  const resolvedTargets = [];
  const stringSegments = [];
  let hasDirnameAnchor = false;

  for (const arg of args) {
    if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) {
      stringSegments.push(arg.text);
    } else if (ts.isIdentifier(arg) && arg.text === '__dirname') {
      hasDirnameAnchor = true;
    } else if (ts.isPropertyAccessExpression(arg) && arg.name.text === 'dirname') {
      hasDirnameAnchor = true;
    }
  }

  if (!stringSegments.length) return resolvedTargets;
  const joinedSegments = stringSegments.join('/').replaceAll('\\', '/');

  if (hasDirnameAnchor || joinedSegments.startsWith('./') || joinedSegments.startsWith('../')) {
    const fromDir = path.posix.dirname(fromFile);
    const relCandidate = path.posix.normalize(path.posix.join(fromDir === '.' ? '' : fromDir, joinedSegments));
    if (!relCandidate.startsWith('..')) {
      const hit = probeCandidatePaths(relCandidate, knownFiles);
      if (hit) resolvedTargets.push(hit);
    }
  }

  const rootCandidate = path.posix.normalize(joinedSegments.replace(/^\.\//, '').replace(/^\//, ''));
  if (!rootCandidate.startsWith('..')) {
    const hit = probeCandidatePaths(rootCandidate, knownFiles);
    if (hit) resolvedTargets.push(hit);
  }

  return resolvedTargets;
}

/**
 * Extracts static imports, re-exports, require(), dynamic imports, and file-path literals from JS/TS source.
 * @param {string} filePath
 * @param {string} sourceText
 * @param {Set<string>} knownFiles
 * @returns {Array<{ target: string, kind: 'direct' | 'file-ref' }>}
 */
function extractFileReferences(filePath, sourceText, knownFiles) {
  if (!CODE_FILE_RE.test(filePath)) return [];
  const refs = new Map();
  const sourceFile = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    false,
    scriptKindForFile(filePath),
  );

  function visit(node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      if (ts.isStringLiteral(node.moduleSpecifier) || ts.isNoSubstitutionTemplateLiteral(node.moduleSpecifier)) {
        const target = resolveModuleSpecifier(filePath, node.moduleSpecifier.text, knownFiles);
        addRef(refs, filePath, target, 'direct');
      }
    } else if (ts.isCallExpression(node)) {
      const expr = node.expression;
      const isRequireOrImport =
        (ts.isIdentifier(expr) && expr.text === 'require') ||
        expr.kind === ts.SyntaxKind.ImportKeyword;
      if (isRequireOrImport && node.arguments.length >= 1) {
        const firstArg = node.arguments[0];
        if (ts.isStringLiteral(firstArg) || ts.isNoSubstitutionTemplateLiteral(firstArg)) {
          const target = resolveModuleSpecifier(filePath, firstArg.text, knownFiles);
          addRef(refs, filePath, target, 'direct');
        }
      } else if (
        ts.isPropertyAccessExpression(expr) &&
        (expr.name.text === 'join' || expr.name.text === 'resolve') &&
        node.arguments.length >= 2
      ) {
        for (const target of resolvePathJoinCall(filePath, node.arguments, knownFiles)) {
          addRef(refs, filePath, target, 'file-ref');
        }
      }
    } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const text = node.text.trim().replaceAll('\\', '/');
      if (text === 'dist/server.cjs' && knownFiles.has('server.ts')) {
        addRef(refs, filePath, 'server.ts', 'file-ref');
      } else if (text.length > 0 && text.length < 240 && PATH_STRING_RE.test(text)) {
        const target = resolveModuleSpecifier(filePath, text, knownFiles);
        addRef(refs, filePath, target, 'file-ref');
      }
    }

    ts.forEachChild(node, visit);
  }

  ts.forEachChild(sourceFile, visit);
  return Array.from(refs.entries()).map(([target, kind]) => ({ target, kind }));
}

function addEdge(forward, reverse, fromFile, toFile, kind) {
  if (!forward.has(fromFile)) forward.set(fromFile, new Map());
  addRef(forward.get(fromFile), fromFile, toFile, kind);

  if (!reverse.has(toFile)) reverse.set(toFile, new Map());
  const prevRev = reverse.get(toFile).get(fromFile);
  if (prevRev !== 'direct' && (!prevRev || kind === 'direct')) {
    reverse.get(toFile).set(fromFile, kind);
  }
}

/**
 * Builds the static reverse-dependency and test-impact graph for a repository root.
 * @param {string} rootDir
 */
function buildImpactGraph(rootDir) {
  const resolvedRoot = path.resolve(rootDir);
  const { files, knownFiles } = discoverRepoFiles(resolvedRoot);
  const { unitTests, rbacTests } = classifyRepoTests(resolvedRoot, knownFiles);

  const forward = new Map();
  const reverse = new Map();

  for (const file of files) {
    if (!CODE_FILE_RE.test(file)) continue;
    const sourceText = fs.readFileSync(path.join(resolvedRoot, file), 'utf8');
    for (const edge of extractFileReferences(file, sourceText, knownFiles)) {
      addEdge(forward, reverse, file, edge.target, edge.kind);
    }
  }

  // Known generated artifacts and repository contract dependencies.
  const syntheticEdges = [
    ['firestore.rules', 'scripts/firestore-base.rules', 'file-ref'],
    ['firestore.rules', 'scripts/build-access-rules.cjs', 'file-ref'],
    ['firestore.rules', 'functions/access-policy.js', 'file-ref'],
    ['tests/release-version.test.cjs', 'package.json', 'file-ref'],
    ['tests/release-version.test.cjs', 'package-lock.json', 'file-ref'],
    ['tests/security-audit.test.cjs', '.githooks/pre-commit', 'file-ref'],
  ];
  for (const [consumer, dep, kind] of syntheticEdges) {
    if (knownFiles.has(consumer) && knownFiles.has(dep)) {
      addEdge(forward, reverse, consumer, dep, kind);
    }
  }

  const directoryAudits = [];
  if (unitTests.has('tests/auth-lifecycle-audit.test.ts')) {
    directoryAudits.push({
      testFile: 'tests/auth-lifecycle-audit.test.ts',
      reason: 'directory-audit:src',
      match: (file) => /^src\/.+\.(ts|tsx)$/.test(file),
    });
  }

  return {
    rootDir: resolvedRoot,
    files,
    knownFiles,
    unitTests,
    rbacTests,
    forward,
    reverse,
    directoryAudits,
  };
}

function scoreForHop(hops, edgeKind) {
  if (hops === 0) return 1;
  if (hops === 1) return edgeKind === 'direct' ? 0.95 : 0.85;
  return Math.max(0.45, Number((0.80 * Math.pow(0.85, hops - 2)).toFixed(2)));
}

function recordTestMatch(bucket, testFile, candidate) {
  const existing = bucket.get(testFile);
  if (
    !existing ||
    candidate.score > existing.score ||
    (candidate.score === existing.score && candidate.hops < existing.hops)
  ) {
    bucket.set(testFile, candidate);
  }
}

/**
 * Finds impacted unit tests, RBAC/emulator tests, and unmapped source files for a list of changes.
 * @param {ReturnType<typeof buildImpactGraph>} graph
 * @param {string[]} rawChangedFiles
 * @param {{ includeAudit?: boolean }} [options]
 */
function findImpactedTests(graph, rawChangedFiles, options = {}) {
  const includeAudit = options.includeAudit !== false;
  const changedFiles = Array.from(
    new Set(rawChangedFiles.map((filePath) => normalizeRepoPath(graph.rootDir, filePath))),
  ).sort();

  const unitMatches = new Map();
  const rbacMatches = new Map();
  const unmappedFiles = [];
  const onlyDirectoryAuditFiles = [];
  let fullSuiteRecommended = false;

  for (const changedFile of changedFiles) {
    if (FULL_SUITE_TRIGGER_RE.test(changedFile)) {
      fullSuiteRecommended = true;
    }

    let matchedWithoutAudit = false;
    const queue = [{ node: changedFile, hops: 0, score: 1 }];
    const bestSeen = new Map([[changedFile, { score: 1, hops: 0 }]]);

    if (graph.unitTests.has(changedFile)) {
      recordTestMatch(unitMatches, changedFile, {
        testFile: changedFile,
        score: 1,
        hops: 0,
        reason: 'self',
        via: changedFile,
      });
      matchedWithoutAudit = true;
    } else if (graph.rbacTests.has(changedFile)) {
      recordTestMatch(rbacMatches, changedFile, {
        testFile: changedFile,
        score: 1,
        hops: 0,
        reason: 'self',
        via: changedFile,
      });
      matchedWithoutAudit = true;
    }

    for (let head = 0; head < queue.length; head += 1) {
      const current = queue[head];
      const dependents = graph.reverse.get(current.node);
      if (!dependents) continue;

      for (const [depFile, edgeKind] of dependents.entries()) {
        const nextHops = current.hops + 1;
        const nextScore = scoreForHop(nextHops, edgeKind);
        const prev = bestSeen.get(depFile);
        if (prev && (prev.score > nextScore || (prev.score === nextScore && prev.hops <= nextHops))) {
          continue;
        }
        bestSeen.set(depFile, { score: nextScore, hops: nextHops });

        const reason = nextHops === 1 ? edgeKind : 'transitive';
        if (graph.unitTests.has(depFile)) {
          recordTestMatch(unitMatches, depFile, {
            testFile: depFile,
            score: nextScore,
            hops: nextHops,
            reason,
            via: changedFile,
          });
          matchedWithoutAudit = true;
        } else if (graph.rbacTests.has(depFile)) {
          recordTestMatch(rbacMatches, depFile, {
            testFile: depFile,
            score: nextScore,
            hops: nextHops,
            reason,
            via: changedFile,
          });
          matchedWithoutAudit = true;
        } else {
          queue.push({ node: depFile, hops: nextHops, score: nextScore });
        }
      }
    }

    let matchedByAudit = false;
    if (includeAudit) {
      for (const auditRule of graph.directoryAudits) {
        if (auditRule.match(changedFile)) {
          recordTestMatch(unitMatches, auditRule.testFile, {
            testFile: auditRule.testFile,
            score: 0.60,
            hops: 1,
            reason: auditRule.reason,
            via: changedFile,
          });
          matchedByAudit = true;
        }
      }
    }

    if (SOURCE_OWNER_RE.test(changedFile)) {
      if (!matchedWithoutAudit && !matchedByAudit) {
        unmappedFiles.push(changedFile);
      } else if (!matchedWithoutAudit && matchedByAudit) {
        onlyDirectoryAuditFiles.push(changedFile);
      }
    }
  }

  const sortMatches = (a, b) => b.score - a.score || a.testFile.localeCompare(b.testFile);
  return {
    changedFiles,
    unitTests: Array.from(unitMatches.values()).sort(sortMatches),
    rbacTests: Array.from(rbacMatches.values()).sort(sortMatches),
    unmappedFiles,
    onlyDirectoryAuditFiles,
    fullSuiteRecommended,
  };
}

/**
 * Formats a concise lookup map from repository source files to impacted tests.
 * @param {ReturnType<typeof buildImpactGraph>} graph
 * @param {{ file?: string, includeAudit?: boolean }} [options]
 */
function formatTestMap(graph, options = {}) {
  const includeAudit = Boolean(options.includeAudit);
  let targetFiles;
  if (options.file) {
    targetFiles = [normalizeRepoPath(graph.rootDir, options.file)];
  } else {
    targetFiles = graph.files.filter(
      (file) => SOURCE_OWNER_RE.test(file) || /^(?:firestore|storage)\.rules$/.test(file) || file === 'firebase.json',
    );
  }

  const entries = [];
  let mappedCount = 0;
  for (const file of targetFiles) {
    const impact = findImpactedTests(graph, [file], { includeAudit });
    const tests = [...impact.unitTests, ...impact.rbacTests];
    if (tests.length > 0) mappedCount += 1;
    entries.push({ file, tests });
  }

  const lines = entries.map((entry) => {
    if (!entry.tests.length) return `${entry.file} -> (unmapped)`;
    const labels = entry.tests.map((item) => `${item.testFile} (${item.score.toFixed(2)}, ${item.reason})`);
    return `${entry.file} -> ${labels.join(', ')}`;
  });

  return {
    stats: {
      totalFiles: entries.length,
      mappedFiles: mappedCount,
      unitTestFiles: graph.unitTests.size,
      rbacTestFiles: graph.rbacTests.size,
    },
    entries,
    text: lines.join('\n'),
  };
}

module.exports = {
  normalizeRepoPath,
  discoverRepoFiles,
  classifyRepoTests,
  resolveModuleSpecifier,
  extractFileReferences,
  buildImpactGraph,
  findImpactedTests,
  formatTestMap,
};
