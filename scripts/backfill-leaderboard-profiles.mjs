#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  buildPublicPrestigeFields,
  syncOfficialRaceLeaderboards,
} = require('../functions/leaderboard-service');

const dryRun = process.argv.includes('--dry-run');
const useCli = process.argv.includes('--cli');

function resolveFirebaseToolsPath() {
  if (process.env.FIREBASE_TOOLS_PATH && fs.existsSync(process.env.FIREBASE_TOOLS_PATH)) {
    return process.env.FIREBASE_TOOLS_PATH;
  }
  try {
    const npmRoot = execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['root', '-g'], {
      encoding: 'utf8',
    }).trim();
    const candidate = path.join(npmRoot, 'firebase-tools');
    if (fs.existsSync(candidate)) {
      process.env.FIREBASE_TOOLS_PATH = candidate;
      return candidate;
    }
  } catch {
    // Fall through to npx cache scan
  }
  const npxCacheRoot = path.join(
    process.env.LOCALAPPDATA || path.join(process.env.HOME || '', 'AppData', 'Local'),
    'npm-cache',
    '_npx',
  );
  if (fs.existsSync(npxCacheRoot)) {
    for (const dir of fs.readdirSync(npxCacheRoot)) {
      const candidate = path.join(npxCacheRoot, dir, 'node_modules', 'firebase-tools');
      if (fs.existsSync(path.join(candidate, 'lib', 'auth.js'))) {
        process.env.FIREBASE_TOOLS_PATH = candidate;
        return candidate;
      }
    }
  }
  throw new Error('Set FIREBASE_TOOLS_PATH to your firebase-tools directory.');
}

async function openDb() {
  if (useCli) {
    resolveFirebaseToolsPath();
    const { connect } = require('./firebase-management.cjs');
    return connect('racepulseph');
  }
  const { default: admin } = await import('firebase-admin');
  if (admin.apps.length === 0) {
    admin.initializeApp();
  }
  return admin.firestore();
}

async function main() {
  const db = await openDb();
  const nowIso = new Date().toISOString();

  if (dryRun) {
    const [usersSnap, livesSnap] = await Promise.all([
      db.collection('users').get(),
      db.collection('liveResults').get(),
    ]);
    console.log(
      JSON.stringify({
        dryRun: true,
        mode: useCli ? 'cli' : 'admin',
        usersCount: usersSnap.docs.length,
        liveResultsCount: livesSnap.docs.length,
      }),
    );
    return;
  }

  const syncSummary = await syncOfficialRaceLeaderboards(db, nowIso, { includeAllUsers: true });
  const [usersSnap, allLbSnap, publicSnapAll] = await Promise.all([
    db.collection('users').get(),
    db.collection('leaderboardProfiles').get(),
    db.collection('publicProfiles').get(),
  ]);

  const lbByUid = new Map();
  for (const snap of allLbSnap.docs) {
    const data = snap.data();
    if (data && (data.uid || snap.id)) {
      lbByUid.set(String(data.uid || snap.id), data);
    }
  }

  const publicByUid = new Map();
  for (const snap of publicSnapAll.docs) {
    const data = snap.data();
    if (data && (data.uid || snap.id)) {
      publicByUid.set(String(data.uid || snap.id), data);
    }
  }

  let processed = 0;
  let skipped = 0;

  for (const docSnap of usersSnap.docs) {
    const uid = docSnap.id;
    const userData = docSnap.data() || {};
    if (userData.accessRemoved === true) {
      skipped += 1;
      continue;
    }

    const leaderboardDoc = lbByUid.get(uid);
    if (leaderboardDoc) {
      const publicRef = db.doc(`publicProfiles/${uid}`);
      const existingPublic = publicByUid.get(uid) || null;
      const prestige = buildPublicPrestigeFields({
        userData,
        existingPublicData: existingPublic,
        progression: leaderboardDoc,
      });
      await publicRef.set({
        ...(existingPublic || {
          uid,
          displayName: leaderboardDoc.displayName,
          ...(leaderboardDoc.username ? { username: leaderboardDoc.username } : {}),
          ...(leaderboardDoc.photoURL ? { photoURL: leaderboardDoc.photoURL } : {}),
          primaryClubId: leaderboardDoc.primaryClubId ?? null,
          primaryClubName: leaderboardDoc.primaryClubName || '',
          primaryClubVerified: Boolean(leaderboardDoc.primaryClubVerified),
        }),
        ...prestige,
        updatedAt: nowIso,
      });
      processed += 1;
    }
  }

  const markyDocs = allLbSnap.docs
    .map((d) => d.data())
    .filter((d) => String(d?.displayName || '').toUpperCase().includes('MARKY LLANDRES'));

  console.log(
    JSON.stringify({
      dryRun: false,
      mode: useCli ? 'cli' : 'admin',
      officialSync: syncSummary,
      processedUsers: processed,
      skippedUsers: skipped,
      totalLeaderboardProfiles: allLbSnap.docs.length,
      markyProfiles: markyDocs.map((m) => ({
        uid: m.uid,
        displayName: m.displayName,
        best1kPaceSec: m.best1kPaceSec,
        best5kPaceSec: m.best5kPaceSec,
        best10kPaceSec: m.best10kPaceSec,
        best15kPaceSec: m.best15kPaceSec,
        best16kPaceSec: m.best16kPaceSec,
        totalDistanceM: m.totalDistanceM,
        verifiedRaceFinishes: m.verifiedRaceFinishes,
      })),
      completedAt: new Date().toISOString(),
    }),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
