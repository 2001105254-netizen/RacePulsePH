function can(s, key) { return s?.permissions?.[key] === true; }
function scope(s, raceId) { return s?.scope === 'all' || (s?.allowedRaceIds || []).includes(raceId); }
function normalizeBibKey(bib) { return String(bib || '').trim().toUpperCase().replace(/[^A-Z0-9_-]+/g, '-'); }
function ownsBib(s, raceId, bibNumber) {
  if (!can(s, 'personal.results') || typeof raceId !== 'string' || typeof bibNumber !== 'string') return false;
  const target = normalizeBibKey(bibNumber);
  if (!target) return false;
  return (s.ownSplits || []).some(r => r.raceId === raceId && normalizeBibKey(r.bibNumber) === target);
}
function visible(s, type, record) {
  if (type === 'orders') return can(s, 'engraving.view') || (can(s, 'personal.engraving') && record.ownerUid === s.uid);
  if (type === 'livePositions') {
    if (record?.shareLive !== true) return false;
    return ((can(s, 'timing.view') || can(s, 'hub.view') || can(s, 'hub.manage')) && scope(s, record.raceId)) || ownsBib(s, record.raceId, record.bibNumber);
  }
  return (can(s, 'timing.view') && scope(s, record.raceId)) || (can(s, 'personal.results') && (s.ownSplits || []).some(r => r.raceId === record.raceId && r.bibNumber === record.bibNumber));
}
function authorize(s, method, route, body, existing) {
  if (!s?.uid || typeof route !== 'string') return false;
  const cleanRoute = route.replace(/\/+$/, '') || '/';
  const payload = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  if (cleanRoute === '/api/lan-session') return method === 'POST';
  if (cleanRoute === '/api/bridge/bind-race') {
    return method === 'POST' && can(s, 'timing.scan') && typeof payload.raceId === 'string' && scope(s, payload.raceId);
  }
  if (cleanRoute === '/api/bridge/race-summary') {
    return method === 'GET' && (can(s, 'timing.view') || can(s, 'timing.scan'));
  }
  if (cleanRoute === '/api/rfid-test-events/stream') {
    return method === 'GET' && can(s, 'timing.scan') && (!payload.raceId || scope(s, payload.raceId));
  }
  if (cleanRoute === '/api/wave-timing-settings') {
    if (method === 'GET') {
      return (can(s, 'timing.view') || can(s, 'timing.start')) && typeof payload.raceId === 'string' && scope(s, payload.raceId);
    }
    if (method === 'POST') {
      return typeof payload.raceId === 'string' && scope(s, payload.raceId) && (can(s, 'timing.start') || can(s, 'timing.correct') || can(s, 'race.categories'));
    }
    return false;
  }
  if (/^\/api\/test-runs\/[a-zA-Z0-9_-]{1,128}(?:\/(scans|waves|reset))?$/.test(cleanRoute)) {
    const isSubAction = /\/(scans|waves|reset)$/.test(cleanRoute);
    if (method === 'GET' && !isSubAction) {
      return can(s, 'timing.scan') && (!payload.raceId || (typeof payload.raceId === 'string' && scope(s, payload.raceId)));
    }
    if (method === 'POST' && isSubAction) {
      return can(s, 'timing.scan') && (!payload.raceId || (typeof payload.raceId === 'string' && scope(s, payload.raceId)));
    }
    return false;
  }
  if (cleanRoute === '/api/media/normalize') {
    return method === 'POST' && Boolean(s.uid);
  }
  if (cleanRoute === '/api/orders/reset' || cleanRoute === '/api/chip-reads/reset') {
    return method === 'POST' && s.authority === true && (cleanRoute.startsWith('/api/orders') || s.scope === 'all');
  }
  if (
    cleanRoute === '/api/rfid-events'
    || cleanRoute === '/api/rfid-events/stream'
  ) {
    return method === 'GET' && can(s, 'timing.scan') && typeof payload.raceId === 'string' && scope(s, payload.raceId);
  }
  if (
    cleanRoute === '/api/bridge/spool/summary'
    || cleanRoute === '/api/bridge/spool/events'
  ) {
    return (method === 'GET' || method === 'POST') && can(s, 'timing.scan') && typeof payload.raceId === 'string' && scope(s, payload.raceId);
  }
  if (cleanRoute === '/api/bridge/spool/ack') {
    return method === 'POST' && can(s, 'timing.scan') && typeof payload.raceId === 'string' && scope(s, payload.raceId);
  }
  if (cleanRoute === '/api/live-positions') {
    if (typeof payload.raceId !== 'string' || !payload.raceId.trim()) return false;
    if (method === 'GET') {
      return ((can(s, 'timing.view') || can(s, 'hub.view') || can(s, 'hub.manage')) && scope(s, payload.raceId))
        || (can(s, 'personal.results') && (s.ownSplits || []).some(r => r.raceId === payload.raceId));
    }
    if (method === 'POST') {
      if (payload.shareLive !== true || typeof payload.bibNumber !== 'string' || !payload.bibNumber.trim()) return false;
      return ownsBib(s, payload.raceId, payload.bibNumber) || (can(s, 'timing.scan') && scope(s, payload.raceId));
    }
    return false;
  }
  if (cleanRoute === '/api/live-positions/beacon-key') {
    if (method !== 'POST' || typeof payload.raceId !== 'string' || !payload.raceId.trim() || typeof payload.bibNumber !== 'string' || !payload.bibNumber.trim()) return false;
    return ownsBib(s, payload.raceId, payload.bibNumber);
  }
  if (cleanRoute === '/api/live-positions/relay') {
    if (method !== 'POST' || typeof payload.raceId !== 'string' || !payload.raceId.trim()) return false;
    return ((can(s, 'timing.scan') || can(s, 'timing.view') || can(s, 'hub.manage')) && scope(s, payload.raceId))
      || (can(s, 'personal.results') && (s.ownSplits || []).some(r => r.raceId === payload.raceId));
  }
  if (cleanRoute === '/api/wave-starts') {
    if (method === 'GET') {
      return typeof payload.raceId === 'string' && (
        ((can(s, 'timing.view') || can(s, 'timing.start')) && scope(s, payload.raceId))
        || (can(s, 'personal.results') && (s.ownSplits || []).some(r => r.raceId === payload.raceId))
      );
    }
    if (method === 'POST') {
      if (typeof payload.raceId !== 'string' || !scope(s, payload.raceId)) return false;
      if (payload.action === 'reset') return can(s, 'timing.reset');
      if (
        existing
        && typeof existing === 'object'
        && typeof payload.distance === 'string'
        && Object.prototype.hasOwnProperty.call(existing, payload.distance)
      ) {
        return can(s, 'timing.reset');
      }
      return can(s, 'timing.start');
    }
    return false;
  }
  if (method === 'GET') {
    if (cleanRoute === '/api/orders') return can(s, 'engraving.view') || can(s, 'personal.engraving');
    if (cleanRoute === '/api/chip-reads') return can(s, 'timing.view') || can(s, 'personal.results');
    return false;
  }
  if (cleanRoute === '/api/orders' || /^\/api\/orders\/[^/]+$/.test(cleanRoute)) {
    if (method === 'DELETE' && cleanRoute !== '/api/orders') return s.authority === true || (can(s, 'personal.engraving') && existing?.ownerUid === s.uid && existing?.status === 'queued');
    if (method !== 'POST' || cleanRoute !== '/api/orders') return false;
    if (!existing) return payload.status === 'queued' && (can(s, 'engraving.create') || (can(s, 'personal.engraving') && payload.ownerUid === s.uid));
    return can(s, 'engraving.status') && (!payload.status || ['queued', 'inprogress', 'ready', 'completed'].includes(payload.status)) && Object.keys(payload).every(key => ['status','updatedAt'].includes(key) || JSON.stringify(payload[key]) === JSON.stringify(existing[key]));
  }
  if (cleanRoute === '/api/chip-reads' || cleanRoute === '/api/chip-reads/batch' || /^\/api\/chip-reads\/[^/]+$/.test(cleanRoute)) {
    if (method === 'DELETE' && cleanRoute !== '/api/chip-reads' && cleanRoute !== '/api/chip-reads/batch') {
      const targetRaceId = existing ? existing.raceId : (typeof payload.raceId === 'string' ? payload.raceId : '');
      return Boolean(targetRaceId) && scope(s, targetRaceId) && (s.authority === true || can(s, 'timing.correct'));
    }
    return method === 'POST' && (cleanRoute === '/api/chip-reads' || cleanRoute === '/api/chip-reads/batch') && can(s, 'timing.scan') && payload.recordedBy === s.uid && typeof payload.raceId === 'string' && scope(s, payload.raceId) && (!existing || ['raceId','bibNumber','chipId','checkpointId','timestamp','source','recordedBy','bridgeEventId','antenna','readerSequence','monotonicTicks','monotonicFrequency','clockSource'].every(key => payload[key] === existing[key]));
  }
  return false;
}
module.exports = { can, scope, visible, authorize };
