// Deterministic <=64-char record IDs safe for both server.ts and Firestore.
// Re-submitting the same bridgeEvent.id or checkpoint event always yields the exact same ID.

function fnv1aHex64(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + ((i & 0xff) << 8);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const part2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `${part1}${part2}`;
}

function sanitizeSegment(value: string, maxLen: number): string {
  const cleaned = value.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/^_+|_+$/g, '');
  return cleaned.slice(0, maxLen) || 'x';
}

export function buildChipReadId(input: {
  raceId: string;
  bibNumber: string;
  checkpointId: string;
  uniqueSuffix: string | number;
}): string {
  const suffixStr = String(input.uniqueSuffix ?? '').trim();
  const safeRace = sanitizeSegment(input.raceId, 20);
  const safeBib = sanitizeSegment(input.bibNumber, 12);
  const safeCp = sanitizeSegment(input.checkpointId, 16);
  const safeSuffix = sanitizeSegment(suffixStr, 32);

  const direct = `${safeRace}_${safeBib}_${safeCp}_${safeSuffix}`;
  if (
    direct.length <= 64 &&
    /^[a-zA-Z0-9_-]+$/.test(input.raceId) &&
    /^[a-zA-Z0-9_-]+$/.test(input.bibNumber) &&
    /^[a-zA-Z0-9_-]+$/.test(input.checkpointId) &&
    /^[a-zA-Z0-9_-]+$/.test(suffixStr)
  ) {
    return direct;
  }

  const canonical = `${input.raceId}|${input.bibNumber}|${input.checkpointId}|${suffixStr}`;
  const digestA = fnv1aHex64(canonical);
  const digestB = fnv1aHex64(`${canonical}#v2`);
  return `rd_${safeRace.slice(0, 12)}_${safeBib.slice(0, 8)}_${digestA}${digestB}`.slice(0, 64);
}
