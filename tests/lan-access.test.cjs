const {test}=require('node:test'),assert=require('node:assert/strict');
const {authorize,visible}=require('../functions/lan-policy');
const operator={uid:'operator',permissions:{'timing.scan':true,'timing.view':true},scope:'selected',allowedRaceIds:['race_a']};
test('LAN rejects anonymous writes and forged operator identity',()=>{
 assert.equal(authorize(null,'POST','/api/chip-reads',{}),false);
 assert.equal(authorize(operator,'POST','/api/chip-reads',{raceId:'race_a',recordedBy:'other'}),false);
 assert.equal(authorize(operator,'POST','/api/chip-reads',{raceId:'race_a',recordedBy:'operator'}),true);
 assert.equal(authorize(operator,'POST','/api/chip-reads',{raceId:'race_b',recordedBy:'operator'}),false);
});
test('LAN private reads are scoped and runner engraving access is owner-only',()=>{
 assert.equal(visible(operator,'chipReads',{raceId:'race_b'}),false);
 const runner={uid:'runner',permissions:{'personal.engraving':true}};
 assert.equal(visible(runner,'orders',{ownerUid:'runner'}),true);assert.equal(visible(runner,'orders',{ownerUid:'other'}),false);
 assert.equal(authorize(runner,'POST','/api/orders',{status:'completed',ownerUid:'runner'}),false);
});
test('LAN reset requires protected authority and corrections cannot change read identity',()=>{
 assert.equal(authorize(operator,'POST','/api/chip-reads/reset',{}),false);
 assert.equal(authorize({...operator,authority:true},'POST','/api/chip-reads/reset',{}),false);
 assert.equal(authorize({...operator,authority:true,scope:'all'},'POST','/api/chip-reads/reset',{}),true);
 assert.equal(authorize({...operator,authority:true},'DELETE','/api/chip-reads/other',{}, {raceId:'race_b'}),false);
 assert.equal(authorize(operator,'POST','/api/chip-reads',{raceId:'race_a',recordedBy:'operator',bibNumber:'new'},{raceId:'race_a',recordedBy:'operator',bibNumber:'old'}),false);
 assert.equal(authorize({...operator,permissions:{...operator.permissions,'engraving.status':true}},'POST','/api/orders',{id:'ord1',status:'invalid_status'},{id:'ord1',status:'queued'}),false);
});
test('LAN blocks trailing-slash reset bypasses and unexpected subroutes',()=>{
 assert.equal(authorize({...operator,permissions:{...operator.permissions,'engraving.create':true}},'POST','/api/orders/reset/',{status:'queued'}),false);
 assert.equal(authorize(operator,'POST','/api/chip-reads/reset/',{raceId:'race_a',recordedBy:'operator'}),false);
 assert.equal(authorize({...operator,authority:true,scope:'all'},'POST','/api/orders/reset/',{}),true);
 assert.equal(authorize(operator,'POST','/api/orders/unexpected',{status:'queued'}),false);
});
test('LAN blocks bridge metadata tampering on existing chipReads', () => {
 const existing = {
  id: 'r1',
  raceId: 'race_a',
  recordedBy: 'operator',
  bibNumber: '5-001',
  chipId: 'E200',
  checkpointId: 'finish',
  timestamp: '2026-10-26T00:10:00Z',
  source: 'rfid-bridge',
  bridgeEventId: 'evt_1',
  antenna: 1,
  readerSequence: 10,
  monotonicTicks: '1000',
  monotonicFrequency: '10000000',
  clockSource: 'bridge-receipt',
 };
 assert.equal(authorize(operator, 'POST', '/api/chip-reads', { ...existing }, existing), true);
 assert.equal(authorize(operator, 'POST', '/api/chip-reads', { ...existing, antenna: 2 }, existing), false);
 assert.equal(authorize(operator, 'POST', '/api/chip-reads', { ...existing, readerSequence: 11 }, existing), false);
 assert.equal(authorize(operator, 'POST', '/api/chip-reads', { ...existing, bridgeEventId: 'evt_2' }, existing), false);
 assert.equal(authorize(operator, 'POST', '/api/chip-reads', { ...existing, monotonicTicks: '9999' }, existing), false);
 assert.equal(authorize(operator, 'POST', '/api/chip-reads', { ...existing, clockSource: 'forged' }, existing), false);
});

test('LAN enforces default-deny and explicit read permissions for GET routes', () => {
 assert.equal(authorize(operator, 'GET', '/api/unknown', {}), false);
 assert.equal(authorize(operator, 'GET', '/api/orders', {}), false);
 assert.equal(authorize(operator, 'GET', '/api/chip-reads', {}), true);
 const runner = { uid: 'runner', permissions: { 'personal.engraving': true } };
 assert.equal(authorize(runner, 'GET', '/api/orders', {}), true);
 assert.equal(authorize(runner, 'GET', '/api/chip-reads', {}), false);
});

test('LAN authorizes batch chip reads, wave starts, and lan-session with strict scope and actor checks', () => {
 assert.equal(authorize(operator, 'POST', '/api/lan-session', {}), true);
 assert.equal(authorize(null, 'POST', '/api/lan-session', {}), false);
 assert.equal(authorize(operator, 'POST', '/api/chip-reads/batch', { raceId: 'race_a', recordedBy: 'operator' }), true);
 assert.equal(authorize(operator, 'POST', '/api/chip-reads/batch', { raceId: 'race_b', recordedBy: 'operator' }), false);
 assert.equal(authorize(operator, 'POST', '/api/chip-reads/batch', { raceId: 'race_a', recordedBy: 'someone_else' }), false);

 const starter = { uid: 'starter', permissions: { 'timing.start': true, 'timing.view': true }, scope: 'selected', allowedRaceIds: ['race_a'] };
 assert.equal(authorize(starter, 'GET', '/api/wave-starts', { raceId: 'race_a' }), true);
 assert.equal(authorize(starter, 'GET', '/api/wave-starts', { raceId: 'race_b' }), false);
 assert.equal(authorize(starter, 'POST', '/api/wave-starts', { raceId: 'race_a', distance: '10K Solo' }, {}), true);
 assert.equal(authorize(starter, 'POST', '/api/wave-starts', { raceId: 'race_a', distance: '10K Solo' }, { '10K Solo': '2026-10-28T00:00:00.000Z' }), false);
 assert.equal(authorize(operator, 'POST', '/api/wave-starts', { raceId: 'race_a', distance: '10K Solo' }), false);
 assert.equal(authorize(starter, 'POST', '/api/wave-starts', { raceId: 'race_a', action: 'reset', distance: '10K Solo' }), false);
 assert.equal(authorize({ ...starter, permissions: { ...starter.permissions, 'timing.reset': true } }, 'POST', '/api/wave-starts', { raceId: 'race_a', action: 'reset', distance: '10K Solo' }), true);
 assert.equal(authorize({ ...starter, permissions: { ...starter.permissions, 'timing.reset': true } }, 'POST', '/api/wave-starts', { raceId: 'race_a', distance: '10K Solo' }, { '10K Solo': '2026-10-28T00:00:00.000Z' }), true);
});

test('LAN DELETE /api/chip-reads/:id allows idempotent absent-read cleanup in scope but keeps existing.raceId authoritative', () => {
 const corrector = { uid: 'corrector', permissions: { 'timing.correct': true, 'timing.scan': true, 'timing.view': true }, scope: 'selected', allowedRaceIds: ['race_a'] };
 assert.equal(authorize(corrector, 'DELETE', '/api/chip-reads/absent_1', { raceId: 'race_a' }, undefined), true);
 assert.equal(authorize({ ...operator, authority: true }, 'DELETE', '/api/chip-reads/absent_1', { raceId: 'race_a' }, undefined), true);
 assert.equal(authorize(corrector, 'DELETE', '/api/chip-reads/absent_1', {}, undefined), false);
 assert.equal(authorize(corrector, 'DELETE', '/api/chip-reads/absent_1', { raceId: 'race_b' }, undefined), false);
 assert.equal(authorize(operator, 'DELETE', '/api/chip-reads/absent_1', { raceId: 'race_a' }, undefined), false);
 assert.equal(authorize(corrector, 'DELETE', '/api/chip-reads/other_race_read', { raceId: 'race_a' }, { raceId: 'race_b' }), false);
});

test('LAN read-only bridge spool endpoints require GET/POST, timing.scan, and race scope', () => {
 const viewerOnly = { uid: 'viewer', permissions: { 'timing.view': true }, scope: 'selected', allowedRaceIds: ['race_a'] };
 for (const route of ['/api/bridge/spool/summary', '/api/bridge/spool/events']) {
  assert.equal(authorize(operator, 'GET', route, { raceId: 'race_a' }), true);
  assert.equal(authorize(operator, 'POST', route, { raceId: 'race_a' }), true);
  assert.equal(authorize(operator, 'GET', route, { raceId: 'race_b' }), false);
  assert.equal(authorize(operator, 'POST', route, { raceId: 'race_b' }), false);
  assert.equal(authorize(operator, 'GET', route, {}), false);
  assert.equal(authorize(operator, 'DELETE', route, { raceId: 'race_a' }), false);
  assert.equal(authorize(viewerOnly, 'GET', route, { raceId: 'race_a' }), false);
  assert.equal(authorize(viewerOnly, 'POST', route, { raceId: 'race_a' }), false);
  assert.equal(authorize(null, 'GET', route, { raceId: 'race_a' }), false);
 }
 assert.equal(authorize(operator, 'POST', '/api/bridge/spool/ack', { raceId: 'race_a' }), true);
 assert.equal(authorize(operator, 'POST', '/api/bridge/spool/ack', { raceId: 'race_b' }), false);
 assert.equal(authorize(operator, 'GET', '/api/bridge/spool/ack', { raceId: 'race_a' }), false);
 assert.equal(authorize(viewerOnly, 'POST', '/api/bridge/spool/ack', { raceId: 'race_a' }), false);
});

test('LAN authorizes wave-timing-settings, isolated test-runs, and media normalize endpoints', () => {
 assert.equal(authorize(operator, 'GET', '/api/wave-timing-settings', { raceId: 'race_a' }), true);
 assert.equal(authorize(operator, 'GET', '/api/wave-timing-settings', { raceId: 'race_b' }), false);
 assert.equal(authorize(operator, 'POST', '/api/wave-timing-settings', { raceId: 'race_a' }), false);
 assert.equal(authorize({ ...operator, permissions: { ...operator.permissions, 'timing.start': true } }, 'POST', '/api/wave-timing-settings', { raceId: 'race_a' }), true);

 assert.equal(authorize(operator, 'GET', '/api/test-runs/sess_1', { raceId: 'race_a' }), true);
 assert.equal(authorize(operator, 'POST', '/api/test-runs/sess_1/scans', { raceId: 'race_a' }), true);
 assert.equal(authorize(operator, 'POST', '/api/test-runs/sess_1/scans', { raceId: 'race_b' }), false);
 assert.equal(authorize({ uid: 'viewer', permissions: { 'timing.view': true }, scope: 'all' }, 'POST', '/api/test-runs/sess_1/scans', { raceId: 'race_a' }), false);

 assert.equal(authorize(operator, 'POST', '/api/media/normalize', {}), true);
 assert.equal(authorize(null, 'POST', '/api/media/normalize', {}), false);
});

test('LAN authorizes /api/live-positions with strict consent, verified bib ownership, and race scope', () => {
 const runnerWithBib = {
  uid: 'runner_1',
  permissions: { 'personal.results': true },
  scope: 'owned-assigned',
  allowedRaceIds: [],
  ownSplits: [{ raceId: 'race_a', bibNumber: '21-001' }],
 };
 assert.equal(authorize(null, 'GET', '/api/live-positions', { raceId: 'race_a' }), false);
 assert.equal(authorize(null, 'POST', '/api/live-positions', { raceId: 'race_a', bibNumber: '21-001', shareLive: true }), false);
 assert.equal(authorize(runnerWithBib, 'POST', '/api/live-positions', { raceId: 'race_a', bibNumber: '21-001', shareLive: true }), true);
 assert.equal(authorize(runnerWithBib, 'POST', '/api/live-positions', { raceId: 'race_a', bibNumber: '21-001', shareLive: false }), false);
 assert.equal(authorize(runnerWithBib, 'POST', '/api/live-positions', { raceId: 'race_a', bibNumber: '21-999', shareLive: true }), false);
 assert.equal(authorize(runnerWithBib, 'POST', '/api/live-positions', { raceId: 'race_b', bibNumber: '21-001', shareLive: true }), false);
 assert.equal(authorize(operator, 'GET', '/api/live-positions', { raceId: 'race_a' }), true);
 assert.equal(authorize(operator, 'GET', '/api/live-positions', { raceId: 'race_b' }), false);
 assert.equal(authorize(operator, 'GET', '/api/live-positions', {}), false);
 assert.equal(visible(operator, 'livePositions', { raceId: 'race_a', bibNumber: '21-001', shareLive: true }), true);
 assert.equal(visible(operator, 'livePositions', { raceId: 'race_a', bibNumber: '21-001', shareLive: false }), false);
 assert.equal(visible(operator, 'livePositions', { raceId: 'race_b', bibNumber: '21-001', shareLive: true }), false);
 assert.equal(visible(runnerWithBib, 'livePositions', { raceId: 'race_a', bibNumber: '21-001', shareLive: true }), true);
 assert.equal(visible(runnerWithBib, 'livePositions', { raceId: 'race_a', bibNumber: '21-999', shareLive: true }), false);

 // Mesh beacon key issuance requires verified runner bib ownership; peer relay allows authenticated carrier/staff
 assert.equal(authorize(runnerWithBib, 'POST', '/api/live-positions/beacon-key', { raceId: 'race_a', bibNumber: '21-001' }), true);
 assert.equal(authorize(runnerWithBib, 'POST', '/api/live-positions/beacon-key', { raceId: 'race_a', bibNumber: '21-999' }), false);
 assert.equal(authorize(null, 'POST', '/api/live-positions/beacon-key', { raceId: 'race_a', bibNumber: '21-001' }), false);
 assert.equal(authorize(runnerWithBib, 'POST', '/api/live-positions/relay', { raceId: 'race_a' }), true);
 assert.equal(authorize(operator, 'POST', '/api/live-positions/relay', { raceId: 'race_a' }), true);
 assert.equal(authorize(operator, 'POST', '/api/live-positions/relay', { raceId: 'race_b' }), false);
 assert.equal(authorize(null, 'POST', '/api/live-positions/relay', { raceId: 'race_a' }), false);
});
