'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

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

test('GPX Studio and Timing Console ship distinct valid PNG and multi-frame Windows ICO logos', () => {
  const root = path.resolve(__dirname, '..');
  const sha = (rel) => crypto.createHash('sha256').update(fs.readFileSync(path.join(root, rel))).digest('hex');
  const head = (rel, n) => fs.readFileSync(path.join(root, rel)).subarray(0, n);

  const corePng = 'public/assets/racepulse-mark-192.png';
  const gpxWebPng = 'public/assets/racepulse-gpx-mark-192.png';
  const timingWebPng = 'public/assets/racepulse-timing-mark-192.png';
  const gpxAppPng = 'gpx-studio/assets/icon.png';
  const gpxAppIco = 'gpx-studio/assets/icon.ico';
  const timingAppPng = 'rfid-station/assets/icon.png';
  const timingAppIco = 'rfid-station/assets/icon.ico';

  const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  for (const rel of [gpxWebPng, timingWebPng, gpxAppPng, timingAppPng]) {
    assert.deepEqual(head(rel, 8), pngMagic, `${rel} must be a valid PNG`);
  }

  for (const rel of [gpxAppIco, timingAppIco]) {
    const hdr = head(rel, 6);
    assert.equal(hdr.readUInt16LE(0), 0, `${rel} reserved header must be 0`);
    assert.equal(hdr.readUInt16LE(2), 1, `${rel} type header must be ICO (1)`);
    assert.ok(hdr.readUInt16LE(4) >= 5, `${rel} must pack multiple icon sizes`);
  }

  // Distinct brand marks across Core, GPX Studio, and Timing Console
  assert.notEqual(sha(gpxWebPng), sha(timingWebPng));
  assert.notEqual(sha(gpxWebPng), sha(corePng));
  assert.notEqual(sha(timingWebPng), sha(corePng));
  assert.notEqual(sha(gpxAppIco), sha(timingAppIco));

  // Verify desktop project wiring
  const csproj = fs.readFileSync(path.join(root, 'rfid-station/RacePulseTimingStation.csproj'), 'utf8');
  assert.match(csproj, /<ApplicationIcon>assets\\icon\.ico<\/ApplicationIcon>/);
  assert.match(csproj, /Include="assets\\icon\.png"/);
  const iss = fs.readFileSync(path.join(root, 'rfid-station/RacePulseTimingStation.iss'), 'utf8');
  assert.match(iss, /SetupIconFile=assets\\icon\.ico/);
});
