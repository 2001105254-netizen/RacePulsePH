'use strict';

const crypto = require('crypto');

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_GPS_ACCURACY_M = 65;
const MAX_MESH_HOPS = 6;
const MAX_BEACON_AGE_MS = 24 * 60 * 60 * 1000;
const BEACON_SIG_LEN = 22;

function normalizeBibKey(bib) {
  return String(bib || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]+/g, '-');
}

function canonicalBeaconString(beacon) {
  const latE6 = Math.round(Number(beacon.lat) * 1e6);
  const lonE6 = Math.round(Number(beacon.lon) * 1e6);
  const acc = Math.round(Number(beacon.accuracyM));
  const fixAtMs = Math.round(Number(beacon.fixAtMs));
  const onCourse = beacon.onCourse === false ? '0' : '1';
  const chainageM = Number.isFinite(beacon.chainageM) && beacon.chainageM >= 0
    ? String(Math.round(beacon.chainageM))
    : '';
  const lastCp = typeof beacon.lastCheckpointId === 'string' ? beacon.lastCheckpointId.trim() : '';
  const shareLive = beacon.shareLive === true ? '1' : '0';
  const originSource = beacon.originSource === 'watch-gps' ? 'watch-gps' : 'phone-gps';
  return [
    '1',
    String(beacon.raceId || '').trim(),
    String(beacon.publicationId || '').trim(),
    normalizeBibKey(beacon.bibNumber),
    String(latE6),
    String(lonE6),
    String(acc),
    String(fixAtMs),
    onCourse,
    chainageM,
    lastCp,
    shareLive,
    originSource,
  ].join('|');
}

function deriveRunnerBeaconKey(secret, raceId, bibNumber, uid) {
  const secretBuf = Buffer.isBuffer(secret) ? secret : Buffer.from(String(secret || ''), 'utf8');
  if (secretBuf.byteLength < 16) {
    throw new Error('Beacon signing secret must be at least 16 bytes.');
  }
  const msg = `rp-mesh-v1:${String(raceId).trim()}:${normalizeBibKey(bibNumber)}:${String(uid).trim()}`;
  return crypto.createHmac('sha256', secretBuf).update(msg, 'utf8').digest('base64url');
}

function signBeaconPayload(beacon, beaconKey) {
  if (typeof beaconKey !== 'string' || beaconKey.length < 16) {
    throw new Error('Invalid runner beaconKey.');
  }
  return crypto
    .createHmac('sha256', Buffer.from(beaconKey, 'utf8'))
    .update(canonicalBeaconString(beacon), 'utf8')
    .digest('base64url')
    .slice(0, BEACON_SIG_LEN);
}

function verifyBeaconSignature(beacon, beaconKey) {
  if (!beacon || typeof beacon !== 'object' || typeof beacon.sig !== 'string' || beacon.sig.length !== BEACON_SIG_LEN) {
    return false;
  }
  if (typeof beaconKey !== 'string' || beaconKey.length < 16) {
    return false;
  }
  const expected = signBeaconPayload(beacon, beaconKey);
  const actualBuf = Buffer.from(beacon.sig, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (actualBuf.byteLength !== expectedBuf.byteLength) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function validateBeaconShape(beacon, nowMs) {
  if (!beacon || typeof beacon !== 'object') return false;
  if (beacon.v !== 1) return false;
  if (typeof beacon.raceId !== 'string' || !VALID_ID_RE.test(beacon.raceId.trim())) return false;
  if (typeof beacon.publicationId !== 'string' || !VALID_ID_RE.test(beacon.publicationId.trim())) return false;
  if (typeof beacon.bibNumber !== 'string' || !beacon.bibNumber.trim() || beacon.bibNumber.trim().length > 32) return false;
  if (beacon.shareLive !== true) return false;
  const lat = Number(beacon.lat);
  const lon = Number(beacon.lon);
  const accuracyM = Number(beacon.accuracyM);
  const fixAtMs = Number(beacon.fixAtMs);
  const hopCount = beacon.hopCount === undefined ? 0 : Number(beacon.hopCount);
  if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180) return false;
  if (!Number.isFinite(accuracyM) || accuracyM <= 0 || accuracyM > MAX_GPS_ACCURACY_M) return false;
  if (!Number.isFinite(fixAtMs) || fixAtMs > nowMs + 5_000 || fixAtMs < nowMs - MAX_BEACON_AGE_MS) return false;
  if (!Number.isInteger(hopCount) || hopCount < 0 || hopCount > MAX_MESH_HOPS) return false;
  if (beacon.lastCheckpointId !== undefined && beacon.lastCheckpointId !== '' && (typeof beacon.lastCheckpointId !== 'string' || !VALID_ID_RE.test(beacon.lastCheckpointId))) return false;
  if (typeof beacon.sig !== 'string' || beacon.sig.length !== BEACON_SIG_LEN) return false;
  return true;
}

module.exports = {
  MAX_MESH_HOPS,
  MAX_BEACON_AGE_MS,
  BEACON_SIG_LEN,
  normalizeBibKey,
  canonicalBeaconString,
  deriveRunnerBeaconKey,
  signBeaconPayload,
  verifyBeaconSignature,
  validateBeaconShape,
};
