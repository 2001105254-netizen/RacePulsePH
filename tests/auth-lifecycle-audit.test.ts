import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = path.resolve(import.meta.dirname, '..');

function walkFiles(dir: string, extFilter: (name: string) => boolean): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, extFilter));
    } else if (extFilter(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function countCallArgs(source: string, startIndex: number): number {
  let depth = 0;
  let args = 1;
  let inStr: string | null = null;
  let escaped = false;
  for (let i = startIndex; i < source.length; i += 1) {
    const ch = source[i];
    if (inStr) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inStr = ch;
      continue;
    }
    if (ch === '(' || ch === '{' || ch === '[') {
      depth += 1;
    } else if (ch === ')' || ch === '}' || ch === ']') {
      if (depth === 0 && ch === ')') break;
      depth -= 1;
    } else if (ch === ',' && depth === 0) {
      args += 1;
    }
  }
  return args;
}

test('App.tsx uses resolveNextProfileOnAuthTokenChange and avoids same-user profile reset on token refresh', () => {
  const appSource = fs.readFileSync(path.join(rootDir, 'src/App.tsx'), 'utf8');
  assert.match(appSource, /resolveNextProfileOnAuthTokenChange\(/);
  assert.equal(
    appSource.includes('setProfile((current) => (current?.uid === user.uid ? current : undefined))'),
    false,
    'onIdTokenChanged must not reset settled null profiles back to undefined on same-user token refresh',
  );
});

test('every Firestore onSnapshot subscription in src/ includes an error callback', () => {
  const srcFiles = walkFiles(path.join(rootDir, 'src'), (name) => /\.(ts|tsx)$/.test(name));
  const missing: string[] = [];
  for (const file of srcFiles) {
    const source = fs.readFileSync(file, 'utf8');
    let pos = 0;
    while ((pos = source.indexOf('onSnapshot(', pos)) !== -1) {
      const line = source.slice(0, pos).split(/\r?\n/).length;
      const args = countCallArgs(source, pos + 'onSnapshot('.length);
      if (args < 3) {
        missing.push(`${path.relative(rootDir, file)}:${line} (args=${args})`);
      }
      pos += 'onSnapshot('.length;
    }
  }
  assert.deepEqual(missing, [], `onSnapshot calls missing error callback: ${missing.join(', ')}`);
});

test('only src/firebase.ts calls signInWithPopup or reauthenticateWithPopup directly', () => {
  const srcFiles = walkFiles(path.join(rootDir, 'src'), (name) => /\.(ts|tsx)$/.test(name));
  const violations: string[] = [];
  for (const file of srcFiles) {
    const rel = path.relative(rootDir, file).replace(/\\/g, '/');
    if (rel === 'src/firebase.ts') continue;
    const source = fs.readFileSync(file, 'utf8');
    if (/\b(?:signInWithPopup|reauthenticateWithPopup)\b/.test(source)) {
      violations.push(rel);
    }
  }
  assert.deepEqual(violations, [], `Files calling raw Firebase Auth popup APIs outside src/firebase.ts: ${violations.join(', ')}`);
});

test('AccessProvider includes watchdog timeout, session dedupe, active unmount guard, sign-out escape hatch, and Fast Refresh module isolation', () => {
  const providerSource = fs.readFileSync(path.join(rootDir, 'src/lib/AccessProvider.tsx'), 'utf8');
  assert.match(providerSource, /window\.setTimeout\(/);
  assert.match(providerSource, /window\.clearTimeout\(/);
  assert.match(providerSource, /sessionRequested/);
  assert.match(providerSource, /let active\s*=\s*true/);
  assert.match(providerSource, /signOutUser/);
  // Keep AccessProvider isolated from AccessContext/hooks so Vite React Fast Refresh stays compatible.
  assert.doesNotMatch(providerSource, /export\s+(const|function)\s+(AccessContext|useAccess|authenticatedFetch|accessCommand)\b/);
  const accessSource = fs.readFileSync(path.join(rootDir, 'src/lib/access.ts'), 'utf8');
  assert.doesNotMatch(accessSource, /export\s+function\s+AccessProvider\b/);
});

test('AuthGate and AccountPrivacyModal use shared auth error mapping, submit lock, and draft cleanup', () => {
  const authGateSource = fs.readFileSync(path.join(rootDir, 'src/components/AuthGate.tsx'), 'utf8');
  assert.match(authGateSource, /mapProfileCreationError/);
  assert.match(authGateSource, /mapGoogleSignInError/);
  assert.match(authGateSource, /const handleGoogleSignIn[\s\S]{0,220}submitLockRef\.current/);
  assert.match(authGateSource, /clearSignupDraft\(userEmail\);\s*pendingCompleteProfileDraft = null;\s*void signOutUser\(\)/);

  const privacySource = fs.readFileSync(path.join(rootDir, 'src/components/AccountPrivacyModal.tsx'), 'utf8');
  assert.match(privacySource, /mapProfileCreationError/);
});

test('firebase.json and server.ts both serve Cross-Origin-Opener-Policy: same-origin-allow-popups', () => {
  const firebaseJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'firebase.json'), 'utf8'));
  const globalHeaders = firebaseJson.hosting?.headers?.find((entry: { source: string }) => entry.source === '**')?.headers ?? [];
  const coop = globalHeaders.find((h: { key: string; value: string }) => h.key === 'Cross-Origin-Opener-Policy');
  assert.equal(coop?.value, 'same-origin-allow-popups');

  const serverSource = fs.readFileSync(path.join(rootDir, 'server.ts'), 'utf8');
  assert.match(serverSource, /res\.setHeader\(["']Cross-Origin-Opener-Policy["'],\s*["']same-origin-allow-popups["']\)/);
});
