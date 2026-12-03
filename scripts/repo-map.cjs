#!/usr/bin/env node
'use strict';

/*
 * Extractive TypeScript/JavaScript AST symbol map for token-efficient reads (Paritok-4B).
 * Emits compact top-level symbols with exact L<start>-L<end> line spans so agents can
 * read exact slices instead of loading multi-thousand-line files.
 * Exit codes: 0 = success, 1 = invalid target, 2 = usage error.
 */

const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const SUPPORTED_EXT_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/i;
const IGNORE_DIRS = new Set(['node_modules', 'dist', 'android', '.git', 'output', 'release', 'tmp', 'my-app']);

function parseArgs(argv) {
  const opts = { json: false, all: false, top: 20, targets: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--all') opts.all = true;
    else if (arg === '--top' && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1) {
        process.stderr.write('Invalid value for --top\n');
        process.exit(2);
      }
      opts.top = n;
    } else if (arg === '-h' || arg === '--help') {
      process.stdout.write(
        'Usage: node scripts/repo-map.cjs [--json] [--all] [--top N] <file-or-dir...>\n',
      );
      process.exit(0);
    } else if (arg.startsWith('-')) {
      process.stderr.write(`Unknown option: ${arg}\n`);
      process.exit(2);
    } else {
      opts.targets.push(arg);
    }
  }
  return opts;
}

function collectFiles(rootDir, targets, allMode, topN) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (IGNORE_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (SUPPORTED_EXT_RE.test(entry.name)) out.push(full);
    }
  };

  if (allMode || targets.length === 0) {
    for (const base of ['src', 'functions', 'scripts']) {
      const abs = path.join(rootDir, base);
      if (fs.existsSync(abs)) walk(abs);
    }
    if (fs.existsSync(path.join(rootDir, 'server.ts'))) out.push(path.join(rootDir, 'server.ts'));
    return out
      .map((file) => ({ file, lines: fs.readFileSync(file, 'utf8').split(/\r?\n/).length }))
      .sort((a, b) => b.lines - a.lines)
      .slice(0, topN)
      .map((item) => item.file);
  }

  for (const t of targets) {
    const abs = path.resolve(rootDir, t);
    if (!fs.existsSync(abs)) {
      process.stderr.write(`Target not found: ${t}\n`);
      process.exit(1);
    }
    const stat = fs.statSync(abs);
    if (stat.isDirectory()) walk(abs);
    else out.push(abs);
  }
  return out;
}

function hasExportModifier(node) {
  const mods = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  return Boolean(mods && mods.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}

function scriptKindFor(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.tsx') return ts.ScriptKind.TSX;
  if (ext === '.jsx') return ts.ScriptKind.JSX;
  if (ext === '.js' || ext === '.cjs' || ext === '.mjs') return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function extractSymbols(rootDir, filePath) {
  const sourceText = fs.readFileSync(filePath, 'utf8');
  const sf = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(filePath),
  );
  const totalLines = sf.getLineAndCharacterOfPosition(sourceText.length).line + 1;
  const relPath = path.relative(rootDir, filePath).split(path.sep).join('/');
  const symbols = [];

  const pushSym = (kind, name, node, exported) => {
    const start = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    const end = sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
    symbols.push({ kind, name, exported, startLine: start, endLine: end });
  };

  for (const stmt of sf.statements) {
    const exported = hasExportModifier(stmt);
    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      pushSym('fn', stmt.name.text, stmt, exported);
    } else if (ts.isClassDeclaration(stmt) && stmt.name) {
      pushSym('class', stmt.name.text, stmt, exported);
    } else if (ts.isInterfaceDeclaration(stmt)) {
      pushSym('interface', stmt.name.text, stmt, exported);
    } else if (ts.isTypeAliasDeclaration(stmt)) {
      pushSym('type', stmt.name.text, stmt, exported);
    } else if (ts.isEnumDeclaration(stmt)) {
      pushSym('enum', stmt.name.text, stmt, exported);
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) continue;
        const name = decl.name.text;
        const init = decl.initializer;
        const isCallable =
          init &&
          (ts.isArrowFunction(init) ||
            ts.isFunctionExpression(init) ||
            (ts.isCallExpression(init) && /^(?:lazy|memo|forwardRef)$/.test(init.expression.getText(sf))));
        const start = sf.getLineAndCharacterOfPosition(stmt.getStart(sf)).line + 1;
        const end = sf.getLineAndCharacterOfPosition(stmt.getEnd()).line + 1;
        if (exported || isCallable || end - start >= 12) {
          symbols.push({
            kind: isCallable ? 'fn' : 'const',
            name,
            exported,
            startLine: start,
            endLine: end,
          });
        }
      }
    }
  }

  return { file: relPath, totalLines, symbols };
}

function main() {
  const rootDir = process.cwd();
  const opts = parseArgs(process.argv.slice(2));
  const files = collectFiles(rootDir, opts.targets, opts.all, opts.top);
  const mapped = files.map((file) => extractSymbols(rootDir, file));

  if (opts.json) {
    process.stdout.write(`${JSON.stringify(mapped, null, 2)}\n`);
    return;
  }

  for (const entry of mapped) {
    process.stdout.write(`${entry.file} (${entry.totalLines} lines)\n`);
    if (entry.symbols.length === 0) {
      process.stdout.write('  (no top-level symbols)\n');
      continue;
    }
    for (const sym of entry.symbols) {
      const vis = sym.exported ? 'export ' : '';
      process.stdout.write(`  L${sym.startLine}-L${sym.endLine}\t${vis}${sym.kind} ${sym.name}\n`);
    }
  }
}

if (require.main === module) {
  main();
}

module.exports = { extractSymbols, collectFiles };
