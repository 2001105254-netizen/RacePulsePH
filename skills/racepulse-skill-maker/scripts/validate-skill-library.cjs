#!/usr/bin/env node
'use strict';

/*
 * Read-only guard for the RacePulsePH skill library.
 * Exit codes: 0 = clean, 1 = a check failed (or warning with --strict), 2 = usage or registry load error.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const EM_DASH = '\u2014';
const RULE_ID = /^(R-(0[1-9]|[12]\d|3\d|40)|C-[1-5])$/;
const MAX_REPO_SKILL_LINES = 120;
const REPO_PATH_PREFIXES = [
  'src/',
  'functions/',
  'scripts/',
  'tests/',
  'public/',
  '.agents/',
  'skills/',
  'android/',
  'rfid-bridge/',
  'rfid-station/',
  'docs/',
];
const OVERLAP_STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'into',
  'when',
  'use',
  'uses',
  'using',
  'your',
  'across',
  'racepulseph',
  'racepulse',
  'skill',
  'skills',
  'all',
  'are',
  'not',
  'but',
  'can',
]);
const TRIGGER_PHRASE_RE = /\b(?:use\s+(?:when|for|before|after|to)|trigger\s+when|when\s+[a-z]+ing)\b/i;
const VALIDATION_STEP_RE = /\b(?:verif\w*|validat\w*|tests?|pass\/fail|exit\s*`?0`?|audit|evidence|npm\s+run|check\w*)\b/i;
const GOTCHA_GUARDRAIL_RE = /\b(?:never|do\s+not|don't|must\s+not|forbidden|avoid|gotcha\w*|pitfall\w*|anti-pattern\w*|guardrail\w*|caveat\w*)\b/i;

class ValidatorUsageError extends Error {}

function readText(file) {
  return fs.readFileSync(file, 'utf8');
}

function sha(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function listFiles(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out.sort();
}

function parseFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!match) return null;
  const data = {};
  const lines = match[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    let value = kv[2].trim();
    if (value === '|' || value === '|-' || value === '>' || value === '>-') {
      const fold = value.startsWith('>');
      const block = [];
      let indent = null;
      while (i + 1 < lines.length && (/^\s+/.test(lines[i + 1]) || lines[i + 1] === '')) {
        i += 1;
        const raw = lines[i];
        if (raw === '') {
          block.push('');
          continue;
        }
        if (indent === null) indent = /^(\s+)/.exec(raw)[1].length;
        block.push(raw.slice(indent));
      }
      while (block.length && block[block.length - 1] === '') block.pop();
      value = fold ? block.join(' ').trim() : block.join('\n');
    } else if (/^".*"$/.test(value)) {
      value = value.slice(1, -1);
    }
    data[kv[1]] = value;
  }
  return data;
}

function findMissingRepoPaths(root, markdownText) {
  const withoutFences = markdownText.replace(/```[\s\S]*?```/g, '');
  const codeSpans = withoutFences.match(/`([^`\r\n]+)`/g) || [];
  const missing = [];
  for (const raw of codeSpans) {
    const span = raw.slice(1, -1).trim();
    if (/[*?<>{}$]|^https?:|\s/.test(span)) continue;
    if (!REPO_PATH_PREFIXES.some((prefix) => span.startsWith(prefix))) continue;
    const clean = span.replace(/[#?:].*$/, '').replace(/\/$/, '');
    if (!fs.existsSync(path.join(root, clean))) {
      missing.push(clean);
    }
  }
  return Array.from(new Set(missing));
}

function tokenizeDescription(text) {
  const words = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((word) => word.length > 2 && !OVERLAP_STOP_WORDS.has(word));
  return new Set(words);
}

/**
 * Validates RacePulsePH skill registry, mirror parity, rule citations, repo path drift, and skill smells.
 * @param {string} [rootDir]
 * @param {{ strict?: boolean }} [options]
 * @returns {{ exitCode: number, failures: number, warnings: number, results: Array<{ level: string, id: string, message: string }> }}
 */
function validateSkillLibrary(rootDir = process.cwd(), options = {}) {
  const root = path.resolve(rootDir);
  const strict = Boolean(options.strict);

  const results = [];
  const record = (level, id, message) => results.push({ level, id, message });
  const pass = (id, message) => record('PASS', id, message);
  const fail = (id, message) => record('FAIL', id, message);
  const warn = (id, message) => record('WARN', id, message);

  const registryPath = path.join(root, '.agents', 'skills', 'skills-library.json');
  let lib;
  try {
    lib = JSON.parse(readText(registryPath));
  } catch (error) {
    throw new ValidatorUsageError(`Cannot load registry ${registryPath}: ${error.message}`);
  }

  const required = [
    'version',
    'canonicalRoot',
    'mirrorRoot',
    'namingConvention',
    'rulesSources',
    'coreRules',
    'projectGates',
    'skills',
    'backlog',
    'deferredTopics',
    'knownGaps',
  ];
  const missingTop = required.filter((key) => !(key in lib));
  if (missingTop.length) {
    throw new ValidatorUsageError(`Registry is missing fields: ${missingTop.join(', ')}`);
  }

  const canonical = path.join(root, lib.canonicalRoot);
  const prefix = lib.namingConvention.repoPrefix;
  const exceptions = new Set(lib.namingConvention.allowedRepoExceptions || []);
  const [descMin, descMax] = lib.namingConvention.descriptionLength;

  for (const source of lib.rulesSources) {
    if (fs.existsSync(path.join(root, source))) pass('rules-source', `${source} exists`);
    else fail('rules-source', `${source} is missing`);
  }

  // Core rules match the installed antislop skill.
  (function checkCore() {
    const coreDir = path.join(canonical, lib.coreRules.skill);
    const versionFile = path.join(coreDir, 'VERSION');
    const coreFile = path.join(coreDir, 'SKILL.md');
    if (!fs.existsSync(coreFile)) {
      fail('core-rules', `${lib.coreRules.skill}/SKILL.md is missing`);
      return;
    }
    if (fs.existsSync(versionFile)) {
      const installed = readText(versionFile).trim();
      if (installed === lib.coreRules.version) pass('core-version', `antislop ${installed}`);
      else fail('core-version', `registry says ${lib.coreRules.version}, installed is ${installed}`);
    } else {
      warn('core-version', 'antislop VERSION file not found');
    }

    const tierKeys = { 1: 'hardGate', 2: 'purposeGate', 3: 'qualityLocks' };
    const found = { hardGate: [], purposeGate: [], qualityLocks: [] };
    let tier = null;
    for (const line of readText(coreFile).split(/\r?\n/)) {
      const group = /^### Group (\d):/.exec(line);
      if (group) tier = tierKeys[group[1]] || null;
      const rule = /^#### (R-\d+)\b/.exec(line);
      if (rule && tier) found[tier].push(rule[1]);
    }
    for (const key of Object.keys(found)) {
      const actual = [...found[key]].sort().join(',');
      const expected = [...(lib.coreRules.tiers[key] || [])].sort().join(',');
      if (actual === expected) pass('core-tier', `${key}: ${found[key].length} rules match`);
      else fail('core-tier', `${key} differs. installed: ${actual || 'none'} registry: ${expected || 'none'}`);
    }
  })();

  for (const gate of lib.projectGates) {
    if (gate.rule && !RULE_ID.test(gate.rule)) fail('project-gate', `${gate.id} cites invalid rule ${gate.rule}`);
  }

  const registered = new Map(lib.skills.map((skill) => [skill.name, skill]));
  if (registered.size !== lib.skills.length) fail('registry', 'duplicate skill names');

  let registeredCategories = null;
  if ('categories' in lib) {
    if (!Array.isArray(lib.categories) || lib.categories.length === 0) {
      fail('category-taxonomy', 'categories must be a non-empty array');
    } else {
      registeredCategories = new Set();
      let catOk = true;
      for (const cat of lib.categories) {
        if (!cat || typeof cat.id !== 'string' || !cat.id.trim()) {
          fail('category-taxonomy', 'category entry is missing a valid id');
          catOk = false;
          continue;
        }
        if (registeredCategories.has(cat.id)) {
          fail('category-taxonomy', `duplicate category id "${cat.id}"`);
          catOk = false;
        }
        registeredCategories.add(cat.id);
        if (typeof cat.label !== 'string' || !cat.label.trim() || typeof cat.summary !== 'string' || !cat.summary.trim()) {
          fail('category-taxonomy', `category "${cat.id}" must have non-empty label and summary`);
          catOk = false;
        }
        if (!Array.isArray(cat.researchAnchors) || cat.researchAnchors.length === 0) {
          fail('category-taxonomy', `category "${cat.id}" must include at least one researchAnchors citation`);
          catOk = false;
        }
        if (!Array.isArray(cat.latestTechniques) || cat.latestTechniques.length === 0) {
          fail('category-taxonomy', `category "${cat.id}" must include at least one latestTechniques entry`);
          catOk = false;
        }
      }
      if (catOk) {
        pass('category-taxonomy', `${registeredCategories.size} canonical categories cover ${lib.skills.length} skills`);
      }
    }
  }
  const onDisk = fs
    .readdirSync(canonical, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(canonical, entry.name, 'SKILL.md')))
    .map((entry) => entry.name);
  for (const name of onDisk) {
    if (!registered.has(name)) fail('registry', `${name} exists on disk but is not in skills-library.json`);
  }
  for (const skill of lib.skills) {
    if (!onDisk.includes(skill.name)) fail('registry', `${skill.name} is registered but has no SKILL.md`);
  }

  const repoTokenSets = [];

  for (const skill of lib.skills) {
    const dir = path.join(canonical, skill.name);
    const skillFile = path.join(dir, 'SKILL.md');
    if (!fs.existsSync(skillFile)) continue;
    const id = `skill:${skill.name}`;
    const text = readText(skillFile);
    const front = parseFrontmatter(text);
    let ok = true;
    const bad = (message) => {
      ok = false;
      fail(id, message);
    };

    if (!front) bad('frontmatter missing');
    else {
      if (front.name !== skill.name) bad(`frontmatter name "${front.name}" differs from folder`);
      if (front.description !== skill.description) bad('registry description differs from frontmatter');
      if (skill.origin === 'repo' && (!front.description || front.description.length < descMin || front.description.length > descMax)) {
        bad(`description length must be ${descMin} to ${descMax}`);
      }
    }
    if (!['vendor', 'repo'].includes(skill.origin)) bad(`origin "${skill.origin}" must be vendor or repo`);
    if (!['active', 'deprecated'].includes(skill.status)) bad(`status "${skill.status}" must be active or deprecated`);
    if (registeredCategories && (!skill.category || !registeredCategories.has(skill.category))) {
      bad(`category "${skill.category || ''}" is not in categories[]`);
    }
    for (const dep of skill.dependsOn || []) if (!registered.has(dep)) bad(`dependsOn "${dep}" is not registered`);
    for (const rule of skill.rules || []) if (!RULE_ID.test(rule)) bad(`invalid rule id ${rule}`);
    for (const ref of skill.references || []) if (!fs.existsSync(path.join(dir, 'references', ref))) bad(`references/${ref} is missing`);
    for (const script of skill.scripts || []) if (!fs.existsSync(path.join(dir, script))) bad(`${script} is missing`);

    if (skill.origin === 'repo') {
      if (!skill.name.startsWith(prefix) && !exceptions.has(skill.name)) {
        bad(`name must start with ${prefix} or be listed in namingConvention.allowedRepoExceptions`);
      }
      if (text.split(/\r?\n/).length > MAX_REPO_SKILL_LINES) bad(`SKILL.md exceeds ${MAX_REPO_SKILL_LINES} lines`);

      for (const missingPath of findMissingRepoPaths(root, text)) {
        bad(`SKILL.md references missing repo path ${missingPath}`);
      }

      if (front && front.description && !TRIGGER_PHRASE_RE.test(front.description)) {
        warn(id, 'description lacks explicit trigger clause (e.g. "Use when ...") (CSD)');
      }

      let combinedText = text;
      const refDir = path.join(dir, 'references');
      if (fs.existsSync(refDir)) {
        for (const refFile of fs.readdirSync(refDir).filter((name) => name.endsWith('.md'))) {
          combinedText += `\n${readText(path.join(refDir, refFile))}`;
        }
      }
      if (!VALIDATION_STEP_RE.test(combinedText)) {
        warn(id, 'skill lacks an explicit verification or validation step (NVS)');
      }
      if (!GOTCHA_GUARDRAIL_RE.test(combinedText)) {
        warn(id, 'skill lacks explicit gotchas or guardrails (BG)');
      }
      if (front && front.description) {
        repoTokenSets.push({ name: skill.name, tokens: tokenizeDescription(front.description) });
      }

      const mdFiles = listFiles(dir).filter((file) => file.endsWith('.md'));
      for (const file of mdFiles) {
        const body = readText(path.join(dir, file));
        if (body.includes(EM_DASH)) bad(`${file} contains an em dash (R-02)`);
        const linkPattern = /\]\((?!https?:|mailto:|#)([^)\s#]+)(?:#[^)]*)?\)/g;
        let link;
        while ((link = linkPattern.exec(body))) {
          if (link[1].includes('[')) continue;
          const target = path.resolve(path.dirname(path.join(dir, file)), link[1]);
          if (!fs.existsSync(target)) bad(`${file} links to missing ${link[1]}`);
        }
        const cited = body.match(/\bR-\d{2}\b/g) || [];
        for (const rule of cited) if (!RULE_ID.test(rule)) bad(`${file} cites unknown rule ${rule}`);
      }

      if (!skill.mirror) bad('repo skill needs a mirror path');
      else {
        const mirrorDir = path.join(root, skill.mirror);
        if (!fs.existsSync(mirrorDir)) bad(`mirror ${skill.mirror} is missing`);
        else {
          const source = listFiles(dir);
          const copy = listFiles(mirrorDir);
          for (const file of source) {
            if (!copy.includes(file)) bad(`mirror lacks ${file}`);
            else if (sha(path.join(dir, file)) !== sha(path.join(mirrorDir, file))) bad(`mirror differs: ${file}`);
          }
          for (const file of copy) if (!source.includes(file)) bad(`mirror has extra ${file}`);
        }
      }
    } else if (skill.mirror) {
      warn(id, 'vendor skill should not be mirrored');
    }
    if (ok) pass(id, 'registered, frontmatter and files consistent');
  }

  for (let i = 0; i < repoTokenSets.length; i += 1) {
    for (let j = i + 1; j < repoTokenSets.length; j += 1) {
      const a = repoTokenSets[i];
      const b = repoTokenSets[j];
      let intersection = 0;
      for (const token of a.tokens) {
        if (b.tokens.has(token)) intersection += 1;
      }
      const union = a.tokens.size + b.tokens.size - intersection;
      const jaccard = union > 0 ? intersection / union : 0;
      if (jaccard >= 0.60) {
        warn('skill-overlap', `${a.name} and ${b.name} have high description overlap (${jaccard.toFixed(2)})`);
      }
    }
  }

  // Verify dependsOn forms a directed acyclic graph (DAG) with zero cycles.
  (function checkDependencyDag() {
    const state = new Map(); // 0/undefined = unvisited, 1 = visiting, 2 = visited
    const stack = [];
    let cycleFound = false;

    function visit(name) {
      if (cycleFound) return;
      const cur = state.get(name) || 0;
      if (cur === 2) return;
      if (cur === 1) {
        const startIdx = stack.indexOf(name);
        const cycle = stack.slice(startIdx).concat(name).join(' -> ');
        fail('dependency-dag', `circular dependsOn cycle detected: ${cycle}`);
        cycleFound = true;
        return;
      }
      state.set(name, 1);
      stack.push(name);
      const skill = registered.get(name);
      for (const dep of (skill && skill.dependsOn) || []) {
        if (registered.has(dep)) visit(dep);
      }
      stack.pop();
      state.set(name, 2);
    }

    for (const name of registered.keys()) {
      if ((state.get(name) || 0) === 0) visit(name);
    }
    if (!cycleFound) {
      pass('dependency-dag', `verified acyclic dependency graph across ${registered.size} skills`);
    }
  })();

  const backlogNames = new Set();
  for (const item of lib.backlog) {
    const id = `backlog:${item.name}`;
    if (backlogNames.has(item.name)) fail(id, 'duplicate backlog name');
    backlogNames.add(item.name);
    if (registered.has(item.name)) fail(id, 'already a registered skill, remove from backlog');
    else if (!item.name.startsWith(prefix)) fail(id, `name must start with ${prefix}`);
    else if (item.status !== 'planned') fail(id, 'status must be planned');
    else if (!Array.isArray(item.items) || !item.items.length || !Array.isArray(item.sources) || !item.sources.length) {
      fail(id, 'needs items and sources');
    } else {
      pass(id, `${item.items.length} items from ${item.sources.length} source(s)`);
    }
  }

  const failures = results.filter((entry) => entry.level === 'FAIL').length;
  const warnings = results.filter((entry) => entry.level === 'WARN').length;
  const exitCode = failures > 0 || (strict && warnings > 0) ? 1 : 0;
  return { exitCode, failures, warnings, results };
}

function main() {
  const argv = process.argv.slice(2);
  let root = process.cwd();
  let asJson = false;
  let strict = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--json') asJson = true;
    else if (argv[i] === '--strict') strict = true;
    else if (argv[i] === '--root' && argv[i + 1]) root = path.resolve(argv[++i]);
    else {
      process.stderr.write(`Unknown or incomplete argument: ${argv[i]}\nUsage: validate-skill-library.cjs [--root <repo>] [--json] [--strict]\n`);
      process.exit(2);
    }
  }

  let report;
  try {
    report = validateSkillLibrary(root, { strict });
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(2);
  }

  if (asJson) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    for (const entry of report.results) {
      process.stdout.write(`${entry.level.padEnd(4)} ${entry.id}: ${entry.message}\n`);
    }
    process.stdout.write(
      `\n${report.results.length} checks, ${report.failures} failed, ${report.warnings} warnings. Exit ${report.exitCode}.\n`,
    );
  }
  process.exit(report.exitCode);
}

if (require.main === module) {
  main();
}

module.exports = {
  validateSkillLibrary,
  parseFrontmatter,
};
