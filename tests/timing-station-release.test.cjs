'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  REQUIRED_STAGE_FILES,
  findMissingStageFiles,
  findForbiddenStageFiles,
  resolveIsccPath,
  formatSha256Line,
  formatChecksumsManifest,
} = require('../scripts/build-timing-station-release.cjs');

test('findMissingStageFiles passes when all required staging artifacts exist', () => {
  assert.deepEqual(findMissingStageFiles(REQUIRED_STAGE_FILES), []);
  assert.deepEqual(
    findMissingStageFiles(REQUIRED_STAGE_FILES.map((p) => p.replace(/\//g, '\\'))),
    []
  );
});

test('findMissingStageFiles reports missing required files', () => {
  const partial = REQUIRED_STAGE_FILES.filter((f) => f !== 'tools/RacePulseRfidBridge.exe');
  assert.deepEqual(findMissingStageFiles(partial), ['tools/RacePulseRfidBridge.exe']);
});

test('findForbiddenStageFiles rejects node_modules, secrets, runtime data, and dist server bundles', () => {
  const candidates = [
    'RacePulseTimingStation.exe',
    'app/node_modules/express/index.js',
    'app/dist/server.cjs',
    'app/dist/server.cjs.map',
    '.env.production',
    '.env.example',
    'signing/racepulseph-release.jks',
    'app/local_rfid_events.json',
    'app/.lan_lease.key',
  ];
  const findings = findForbiddenStageFiles(candidates);
  const rules = findings.map((f) => f.rule);
  assert.ok(rules.includes('node-modules'));
  assert.ok(rules.includes('dist-server-bundle'));
  assert.ok(rules.includes('env-file'));
  assert.ok(rules.includes('keystore-file'));
  assert.ok(rules.includes('local-rfid-events'));
  assert.ok(rules.includes('lan-lease-key'));
  assert.equal(findings.some((f) => f.file === '.env.example'), false);
});

test('resolveIsccPath checks ISCC_PATH, LOCALAPPDATA, Program Files, and where fallback in order', () => {
  const localAppPath = 'C:\\Users\\test\\AppData\\Local\\Programs\\Inno Setup 6\\ISCC.exe';
  assert.equal(
    resolveIsccPath(
      { LOCALAPPDATA: 'C:\\Users\\test\\AppData\\Local' },
      (p) => p === localAppPath,
      () => null
    ),
    localAppPath
  );

  assert.equal(
    resolveIsccPath(
      { ISCC_PATH: 'D:\\Tools\\ISCC.exe', LOCALAPPDATA: 'C:\\Users\\test\\AppData\\Local' },
      (p) => p === 'D:\\Tools\\ISCC.exe' || p === localAppPath,
      () => null
    ),
    'D:\\Tools\\ISCC.exe'
  );

  assert.equal(
    resolveIsccPath(
      {},
      (p) => p === 'E:\\Inno\\ISCC.exe',
      () => 'E:\\Inno\\ISCC.exe'
    ),
    'E:\\Inno\\ISCC.exe'
  );
});

test('formatSha256Line and formatChecksumsManifest format canonical checksum output', () => {
  const hash = 'ABCDEF0123456789';
  assert.equal(
    formatSha256Line(hash, 'RacePulseTimingStation-win-x64.zip'),
    'abcdef0123456789  RacePulseTimingStation-win-x64.zip\n'
  );
  assert.equal(
    formatChecksumsManifest([
      { filename: 'RacePulseTimingStation-win-x64.zip', hash: 'AAA' },
      { filename: 'RacePulseTimingStation-Setup.exe', hash: 'BBB' },
    ]),
    'aaa  RacePulseTimingStation-win-x64.zip\nbbb  RacePulseTimingStation-Setup.exe\n'
  );
});
