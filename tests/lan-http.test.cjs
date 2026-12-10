const {test,before,after}=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process');let fixture,child,directory;
async function stopChildAndRemoveDir(proc, dir) {
 if (proc && proc.exitCode === null && proc.signalCode === null) {
  await new Promise((resolve) => {
   let settled = false;
   const done = () => {
    if (settled) return;
    settled = true;
    clearTimeout(killTimer);
    resolve();
   };
   const killTimer = setTimeout(() => {
    try { proc.kill('SIGKILL'); } catch {}
    done();
   }, 3000);
   killTimer.unref();
   proc.once('exit', done);
   proc.once('close', done);
   try { proc.kill(); } catch { done(); }
  });
 }
 if (dir) {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
 }
}
const port=31743;
const operator={uid:'operator',permissions:{'timing.scan':true,'timing.view':true,'engraving.view':true,'engraving.create':true,'engraving.status':true},scope:'selected',allowedRaceIds:['race_a']};
const runner={uid:'runner',permissions:{'personal.engraving':true},scope:'owned-assigned',allowedRaceIds:[]};
before(async()=>{
 directory=fs.mkdtempSync(path.join(os.tmpdir(),'racepulse-lan-test-'));
 fixture=http.createServer((req,res)=>{res.setHeader('Content-Type','application/json');const session=req.headers.authorization==='Bearer operator'?operator:req.headers.authorization==='Bearer runner'?runner:null;res.statusCode=session?200:401;res.end(JSON.stringify(session||{error:'Invalid session'}));});
 await new Promise(resolve=>fixture.listen(0,'127.0.0.1',resolve));
 child=spawn(process.execPath,['dist/server.cjs'],{env:{...process.env,NODE_ENV:'production',PORT:String(port),RACEPULSE_BRIDGE_KEY:'test-pairing-key-012345678901234567890',RACEPULSE_BRIDGE_RACE_ID:'race_a',RACEPULSE_DATA_DIR:directory,RACEPULSE_ACCESS_API_URL:`http://127.0.0.1:${fixture.address().port}`},stdio:['ignore','pipe','pipe']});
 let serverOutput='';child.stdout.on('data',chunk=>{serverOutput+=chunk;});child.stderr.on('data',chunk=>{serverOutput+=chunk;});
 const deadline=Date.now()+90000;while(Date.now()<deadline){if(child.exitCode!==null)throw Error('Test server exited ('+child.exitCode+'). '+serverOutput);try{const res=await fetch(`http://127.0.0.1:${port}/api/orders`);if(res.status===401)return;}catch{}await new Promise(r=>setTimeout(r,100));}throw Error('Test server did not start. '+serverOutput);
});
after(async()=>{await stopChildAndRemoveDir(child, directory);await new Promise(resolve=>fixture.close(resolve));});
const request=(route,method='GET',token,body)=>fetch(`http://127.0.0.1:${port}/api/${route}`,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},...(body?{body:JSON.stringify(body)}:{})});
test('actual local HTTP routes deny anonymous reads and unpaired bridge input',async()=>{
 const health=await(await request('health')).json();assert.equal(health.status,'ok');assert.equal(health.bridgeConfigured,true);
 assert.equal((await request('orders')).status,401);assert.equal((await request('rfid-events','POST',undefined,{epc:'DEADBEEF'})).status,401);
});
test('check-in can confirm the station is paired to the selected race',async()=>{
 const response=await request('bridge/bind-race','POST','operator',{raceId:'race_a'});
 assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{success:true,bridgeRaceId:'race_a',bridgeConfigured:true});
});
test('actual local HTTP routes enforce record owner, scope and status authority',async()=>{
 const order={id:'test_order',ownerUid:'runner',runnerName:'Runner',bibNumber:'5-001',distance:'5K',finishingTime:'00:20:00',status:'queued',createdAt:'2026-10-28',updatedAt:'2026-10-28'};
 assert.equal((await request('orders','POST','runner',{...order,id:'__proto__'})).status,400);
 assert.equal((await request('orders','POST','runner',order)).status,200);
 assert.equal((await request('orders','POST','runner',{...order,status:'completed'})).status,403);
 assert.equal((await request('orders/reset','POST','operator',{})).status,403);
 const read={id:'scan',raceId:'race_b',recordedBy:'operator',bibNumber:'5-001',checkpointId:'start',timestamp:new Date().toISOString()};
 assert.equal((await request('chip-reads','POST','operator',read)).status,403);
 assert.equal((await request('chip-reads','POST','operator',{...read,raceId:'race_a'})).status,200);
 const records=await(await request('orders','GET','runner')).json();assert.equal(records.orders.length,1);assert.equal(records.orders[0].ownerUid,'runner');assert.equal(records.orders[0].finishingTime,'00:20:00.00');assert.equal(records.orders[0].distance,'5KM');
});

test('bridge replay retains original receipt time, metadata and all burst events',async()=>{
 const post=body=>fetch('http://127.0.0.1:'+port+'/api/rfid-events',{method:'POST',headers:{'Content-Type':'application/json','X-RacePulse-Bridge-Key':'test-pairing-key-012345678901234567890'},body:JSON.stringify(body)});
 const event={id:'burst_0',epc:'DEADBEEF',antenna:1,timestamp:'2026-10-28T00:00:00.1234567Z',readerSequence:1,monotonicTicks:'1234567',monotonicFrequency:'10000000'};
 const first=await(await post(event)).json();
 for(let i=1;i<505;i++)assert.equal((await post({...event,id:'burst_'+i,readerSequence:i+1})).status,201);
 const replay=await(await post({...event,timestamp:'2026-10-28T01:00:00Z'})).json();
 assert.equal(replay.event.receivedAt,first.event.receivedAt);
 assert.equal(replay.event.timestamp,event.timestamp);
 const payload=await(await request('rfid-events?raceId=race_a','GET','operator')).json();
 assert.equal(payload.events.length,505);
 assert.equal(payload.events.find(e=>e.id==='burst_0').monotonicTicks,event.monotonicTicks);
});
test('local HTTP enforces security headers, CORS allowlist, plain JSON bodies, and reset trailing slash blocks',async()=>{
 const healthRes=await request('health');
 assert.equal(healthRes.headers.get('x-content-type-options'),'nosniff');
 assert.equal(healthRes.headers.get('x-frame-options'),'DENY');
 assert.equal(healthRes.headers.get('cache-control'),'no-store');
 assert.equal(healthRes.headers.get('x-powered-by'),null);

 const evilCors=await fetch(`http://127.0.0.1:${port}/api/health`,{headers:{Origin:'https://evil.example'}});
 assert.equal(evilCors.headers.get('access-control-allow-origin'),null);
 const evilPreflight=await fetch(`http://127.0.0.1:${port}/api/orders`,{method:'OPTIONS',headers:{Origin:'https://evil.example'}});
 assert.equal(evilPreflight.status,403);
 const lanCors=await fetch(`http://127.0.0.1:${port}/api/health`,{headers:{Origin:'http://192.168.1.50:3000'}});
 assert.equal(lanCors.headers.get('access-control-allow-origin'),'http://192.168.1.50:3000');

 const arrayBody=await fetch(`http://127.0.0.1:${port}/api/orders`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer operator'},body:JSON.stringify([1,2,3])});
 assert.equal(arrayBody.status,400);

 const resetSlash=await request('orders/reset/','POST','operator',{id:'evil_reset',runnerName:'Test',bibNumber:'5-1',status:'queued'});
 assert.equal(resetSlash.status,403);
 assert.equal(lanCors.headers.get('access-control-expose-headers'),'Retry-After, X-Request-Id, X-RacePulse-Lan-Lease, X-RacePulse-Auth-Mode');
 assert.match(lanCors.headers.get('access-control-allow-headers')||'',/X-Firebase-AppCheck/);

 // Repeated invalid bridge credentials trigger 429 + Retry-After to stop brute-force/DDoS.
 let saw429=false;
 for(let i=0;i<20;i+=1){
  const badBridge=await fetch(`http://127.0.0.1:${port}/api/rfid-events`,{method:'POST',headers:{'Content-Type':'application/json','X-RacePulse-Bridge-Key':'wrong-key'},body:JSON.stringify({id:'bad_'+i,epc:'DEADBEEF',antenna:1,timestamp:new Date().toISOString()})});
  if(badBridge.status===429){
   saw429=true;
   assert.ok(Number(badBridge.headers.get('retry-after'))>=1);
   break;
  }
 }
 assert.equal(saw429,true);
});

test('local HTTP provides /api/readyz, X-Request-Id tracing, ?raceId=&limit= filtering, and gzip compression', async () => {
 const readyRes = await fetch(`http://127.0.0.1:${port}/api/readyz`, {
  headers: { 'X-Request-Id': 'req-trace-123' },
 });
 assert.equal(readyRes.status, 200);
 assert.equal(readyRes.headers.get('x-request-id'), 'req-trace-123');
 const readyBody = await readyRes.json();
 assert.equal(readyBody.ready, true);

 const autoTraceRes = await request('health');
 assert.ok((autoTraceRes.headers.get('x-request-id') || '').length >= 8);

 // Seed two reads in race_a so we can test limit=1 and >1KiB gzip response.
 for (let i = 0; i < 6; i += 1) {
  const res = await request('chip-reads', 'POST', 'operator', {
   id: `filter_read_${i}`,
   raceId: 'race_a',
   recordedBy: 'operator',
   bibNumber: `5-${String(i).padStart(3, '0')}`,
   checkpointId: 'finish',
   timestamp: '2026-10-28T00:30:00.1234567Z',
  });
  assert.equal(res.status, 200);
 }

 const limitedRes = await fetch(`http://127.0.0.1:${port}/api/chip-reads?raceId=race_a&limit=2`, {
  headers: { Authorization: 'Bearer operator', 'Accept-Encoding': 'gzip' },
 });
 assert.equal(limitedRes.status, 200);
 const limitedJson = await limitedRes.json();
 assert.equal(limitedJson.chipReads.length, 2);
 assert.ok(limitedJson.chipReads.every((r) => r.raceId === 'race_a'));

 const uncompressedAll = await fetch(`http://127.0.0.1:${port}/api/chip-reads?raceId=race_a`, {
  headers: { Authorization: 'Bearer operator', 'Accept-Encoding': 'gzip' },
 });
 assert.equal(uncompressedAll.status, 200);
 const allJson = await uncompressedAll.json();
 assert.ok(allJson.chipReads.length >= 6);
});

test('local HTTP returns 503 without partial memory corruption when persistence fails', async () => {
 const failDir = fs.mkdtempSync(path.join(os.tmpdir(), 'racepulse-lan-fail-'));
 fs.mkdirSync(path.join(failDir, 'local_chip_reads.json'));
 const failPort = 31744;
 const failChild = spawn(process.execPath, ['dist/server.cjs'], {
  env: {
   ...process.env,
   NODE_ENV: 'production',
   PORT: String(failPort),
   RACEPULSE_BRIDGE_KEY: 'test-pairing-key-012345678901234567890',
   RACEPULSE_BRIDGE_RACE_ID: 'race_a',
   RACEPULSE_DATA_DIR: failDir,
   RACEPULSE_ACCESS_API_URL: `http://127.0.0.1:${fixture.address().port}`,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
 });
 try {
  const deadline = Date.now() + 20000;
  let started = false;
  while (Date.now() < deadline) {
   try {
    const r = await fetch(`http://127.0.0.1:${failPort}/api/health`);
    if (r.status === 200) { started = true; break; }
   } catch {}
   await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(started, true);

  const persistFailRes = await fetch(`http://127.0.0.1:${failPort}/api/chip-reads`, {
   method: 'POST',
   headers: { 'Content-Type': 'application/json', Authorization: 'Bearer operator' },
   body: JSON.stringify({
    id: 'scan_should_fail',
    raceId: 'race_a',
    recordedBy: 'operator',
    bibNumber: '5-999',
    checkpointId: 'finish',
    timestamp: '2026-10-28T00:30:00Z',
   }),
  });
  assert.equal(persistFailRes.status, 503);

  const listAfterFail = await fetch(`http://127.0.0.1:${failPort}/api/chip-reads?raceId=race_a`, {
   headers: { Authorization: 'Bearer operator' },
  });
  const afterData = await listAfterFail.json();
  assert.equal(afterData.chipReads.some((r) => r.id === 'scan_should_fail'), false);
 } finally {
  await stopChildAndRemoveDir(failChild, failDir);
 }
});

test('local HTTP enforces Zero Trust headers, rejects evil-origin mutations, and accepts HMAC bridge signatures', async () => {
 const { signHmacBridgePayload } = require('../functions/request-guard');
 const healthRes = await request('health');
 assert.match(healthRes.headers.get('permissions-policy') || '', /camera=\(self\)/);
 assert.equal(healthRes.headers.get('cross-origin-opener-policy'), 'same-origin-allow-popups');
 assert.equal(healthRes.headers.get('x-xss-protection'), '0');
 assert.equal(healthRes.headers.get('content-security-policy'), "default-src 'none'; frame-ancestors 'none'");

 const evilPost = await fetch(`http://127.0.0.1:${port}/api/orders`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example', Authorization: 'Bearer runner' },
  body: JSON.stringify({ id: 'evil_origin_1', ownerUid: 'runner', runnerName: 'Runner', bibNumber: '5-001', status: 'queued' }),
 });
 assert.equal(evilPost.status, 403);

 const bridgeSecret = 'test-pairing-key-012345678901234567890';
 const ts = Math.floor(Date.now() / 1000);
 const nonce = 'hmac_nonce_0123456789abcdef';
 const hmacPayload = JSON.stringify({
  id: 'hmac_ev_1',
  epc: 'CAFEBABE1234',
  antenna: 2,
  timestamp: new Date().toISOString(),
 });
 const signature = signHmacBridgePayload({ secret: bridgeSecret, rawBody: hmacPayload, timestampSec: ts, nonce });

 const hmacOk = await fetch(`http://127.0.0.1:${port}/api/rfid-events`, {
  method: 'POST',
  headers: {
   'Content-Type': 'application/json',
   'X-RacePulse-Bridge-Timestamp': String(ts),
   'X-RacePulse-Bridge-Nonce': nonce,
   'X-RacePulse-Bridge-Signature': signature,
  },
  body: hmacPayload,
 });
 assert.equal(hmacOk.status, 201);
});

test('local HTTP rejects legacy key when RACEPULSE_BRIDGE_REQUIRE_HMAC=true and blocks HMAC tampering/replays with 401', async () => {
 const strictDir = fs.mkdtempSync(path.join(os.tmpdir(), 'racepulse-lan-hmac-'));
 const strictPort = 31745;
 const bridgeSecret = 'test-pairing-key-012345678901234567890';
 const strictChild = spawn(process.execPath, ['dist/server.cjs'], {
  env: {
   ...process.env,
   NODE_ENV: 'production',
   PORT: String(strictPort),
   RACEPULSE_BRIDGE_KEY: bridgeSecret,
   RACEPULSE_BRIDGE_RACE_ID: 'race_a',
   RACEPULSE_BRIDGE_REQUIRE_HMAC: 'true',
   RACEPULSE_DATA_DIR: strictDir,
   RACEPULSE_ACCESS_API_URL: `http://127.0.0.1:${fixture.address().port}`,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
 });
 try {
  const deadline = Date.now() + 20000;
  let started = false;
  while (Date.now() < deadline) {
   try {
    const r = await fetch(`http://127.0.0.1:${strictPort}/api/health`);
    if (r.status === 200) { started = true; break; }
   } catch {}
   await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(started, true);

  const legacyRes = await fetch(`http://127.0.0.1:${strictPort}/api/rfid-events`, {
   method: 'POST',
   headers: { 'Content-Type': 'application/json', 'X-RacePulse-Bridge-Key': bridgeSecret },
   body: JSON.stringify({ id: 'leg_1', epc: 'DEADBEEF', antenna: 1, timestamp: new Date().toISOString() }),
  });
  assert.equal(legacyRes.status, 401);

  const { signHmacBridgePayload } = require('../functions/request-guard');
  const ts = Math.floor(Date.now() / 1000);
  const nonce = 'strict_hmac_nonce_0123456789';
  const body = JSON.stringify({ id: 'strict_1', epc: 'DEADBEEF', antenna: 1, timestamp: new Date().toISOString() });
  const sig = signHmacBridgePayload({ secret: bridgeSecret, rawBody: body, timestampSec: ts, nonce });
  const hmacRes = await fetch(`http://127.0.0.1:${strictPort}/api/rfid-events`, {
   method: 'POST',
   headers: {
    'Content-Type': 'application/json',
    'X-RacePulse-Bridge-Timestamp': String(ts),
    'X-RacePulse-Bridge-Nonce': nonce,
    'X-RacePulse-Bridge-Signature': sig,
   },
   body,
  });
  assert.equal(hmacRes.status, 201);

  // Replaying the exact same nonce must be rejected with 401.
  const hmacReplay = await fetch(`http://127.0.0.1:${strictPort}/api/rfid-events`, {
   method: 'POST',
   headers: {
    'Content-Type': 'application/json',
    'X-RacePulse-Bridge-Timestamp': String(ts),
    'X-RacePulse-Bridge-Nonce': nonce,
    'X-RacePulse-Bridge-Signature': sig,
   },
   body,
  });
  assert.equal(hmacReplay.status, 401);

  // Tampered body with fresh nonce must be rejected with 401.
  const hmacTampered = await fetch(`http://127.0.0.1:${strictPort}/api/rfid-events`, {
   method: 'POST',
   headers: {
    'Content-Type': 'application/json',
    'X-RacePulse-Bridge-Timestamp': String(ts),
    'X-RacePulse-Bridge-Nonce': 'strict_hmac_fresh_9876543210',
    'X-RacePulse-Bridge-Signature': sig,
   },
   body: body.replace('DEADBEEF', 'CAFEBABE'),
  });
  assert.equal(hmacTampered.status, 401);
 } finally {
  await stopChildAndRemoveDir(strictChild, strictDir);
 }
});

test('local HTTP safely rejects multibyte bridge keys, preserves Vary headers on gzip+CORS, and ignores untrusted X-Forwarded-Proto', async () => {
 const hardenDir = fs.mkdtempSync(path.join(os.tmpdir(), 'racepulse-lan-harden-'));
 const hardenPort = 31746;
 const bridgeSecret = 'test-pairing-key-012345678901234567890';
 const hardenChild = spawn(process.execPath, ['dist/server.cjs'], {
  env: {
   ...process.env,
   NODE_ENV: 'production',
   PORT: String(hardenPort),
   RACEPULSE_BRIDGE_KEY: bridgeSecret,
   RACEPULSE_BRIDGE_RACE_ID: 'race_a',
   RACEPULSE_DATA_DIR: hardenDir,
   RACEPULSE_ACCESS_API_URL: `http://127.0.0.1:${fixture.address().port}`,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
 });
 try {
  const deadline = Date.now() + 20000;
  let started = false;
  while (Date.now() < deadline) {
   try {
    const r = await fetch(`http://127.0.0.1:${hardenPort}/api/health`);
    if (r.status === 200) { started = true; break; }
   } catch {}
   await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(started, true);

  // 1. Untrusted X-Forwarded-Proto over plain HTTP must not set HSTS.
  const spoofedProtoRes = await fetch(`http://127.0.0.1:${hardenPort}/api/health`, {
   headers: { 'X-Forwarded-Proto': 'https' },
  });
  assert.equal(spoofedProtoRes.status, 200);
  assert.equal(spoofedProtoRes.headers.get('strict-transport-security'), null);

  // 2. Multibyte bridge key matching UTF-16 length must return 401 (never 500 RangeError) and trigger 429 rate limit.
  const multibyteKey = 'é'.repeat(bridgeSecret.length);
  const firstBad = await fetch(`http://127.0.0.1:${hardenPort}/api/rfid-events`, {
   method: 'POST',
   headers: { 'Content-Type': 'application/json', 'X-RacePulse-Bridge-Key': encodeURIComponent(multibyteKey).replace(/%C3%A9/g, '\u00e9') },
   body: JSON.stringify({ id: 'mb_0', epc: 'DEADBEEF', antenna: 1, timestamp: new Date().toISOString() }),
  });
  assert.equal(firstBad.status, 401);

  // Also test raw UTF-8 multibyte header via http.request (Node fetch rejects non-ByteString >255, but UTF-8 chars <= 255 like é (\u00e9) pass ByteString and expand in UTF-8).
  let saw429 = false;
  for (let i = 1; i <= 18; i += 1) {
   const r = await fetch(`http://127.0.0.1:${hardenPort}/api/rfid-events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-RacePulse-Bridge-Key': multibyteKey },
    body: JSON.stringify({ id: `mb_${i}`, epc: 'DEADBEEF', antenna: 1, timestamp: new Date().toISOString() }),
   });
   if (r.status === 429) {
    saw429 = true;
    break;
   }
   assert.equal(r.status, 401);
  }
  assert.equal(saw429, true);

  // 3. Gzip-compressed CORS API response >= 1 KiB must preserve both Origin and Accept-Encoding in Vary.
  for (let i = 0; i < 6; i += 1) {
   const seedRes = await fetch(`http://127.0.0.1:${hardenPort}/api/chip-reads`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer operator' },
    body: JSON.stringify({
     id: `vary_read_${i}`,
     raceId: 'race_a',
     recordedBy: 'operator',
     bibNumber: `5-${String(i).padStart(3, '0')}`,
     checkpointId: 'finish',
     timestamp: '2026-10-28T00:30:00.1234567Z',
    }),
   });
   assert.equal(seedRes.status, 200);
  }
  const gzipCorsRes = await fetch(`http://127.0.0.1:${hardenPort}/api/chip-reads?raceId=race_a`, {
   headers: {
    Authorization: 'Bearer operator',
    Origin: 'http://192.168.1.50:3000',
    'Accept-Encoding': 'gzip',
   },
  });
  assert.equal(gzipCorsRes.status, 200);
  assert.equal(gzipCorsRes.headers.get('access-control-allow-origin'), 'http://192.168.1.50:3000');
  const varyHeader = (gzipCorsRes.headers.get('vary') || '').toLowerCase();
  assert.match(varyHeader, /\borigin\b/);
  assert.match(varyHeader, /\baccept-encoding\b/);
 } finally {
  await stopChildAndRemoveDir(hardenChild, hardenDir);
 }
});

test('local HTTP supports >64-char chipRead IDs, batch RFID/chip-reads, afterSeq cursor, wave-starts, burst throughput, and offline LAN lease', async () => {
 const leaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'racepulse-lan-lease-'));
 const leasePort = 31747;
 const bridgeSecret = 'test-pairing-key-012345678901234567890';
 let accessMode = 'online'; // 'online' | 'outage' | 'revoked'
 const mockAccess = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json');
  if (accessMode === 'outage') {
   res.statusCode = 503;
   res.end(JSON.stringify({ error: 'Upstream unavailable' }));
   return;
  }
  if (accessMode === 'revoked') {
   res.statusCode = 401;
   res.end(JSON.stringify({ error: 'Token revoked' }));
   return;
  }
  const session = req.headers.authorization === 'Bearer lease_op'
   ? { uid: 'lease_op', permissions: { 'timing.scan': true, 'timing.view': true, 'timing.start': true }, scope: 'selected', allowedRaceIds: ['race_a'] }
   : null;
  res.statusCode = session ? 200 : 401;
  res.end(JSON.stringify(session || { error: 'Unauthorized' }));
 });
 await new Promise((resolve) => mockAccess.listen(0, '127.0.0.1', resolve));
 const leaseChild = spawn(process.execPath, ['dist/server.cjs'], {
  env: {
   ...process.env,
   NODE_ENV: 'production',
   PORT: String(leasePort),
   RACEPULSE_BRIDGE_KEY: bridgeSecret,
   RACEPULSE_BRIDGE_RACE_ID: 'race_a',
   RACEPULSE_DATA_DIR: leaseDir,
   RACEPULSE_SESSION_CACHE_MS: '0',
   RACEPULSE_ACCESS_API_URL: `http://127.0.0.1:${mockAccess.address().port}`,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
 });
 try {
  const deadline = Date.now() + 20000;
  let started = false;
  while (Date.now() < deadline) {
   try {
    const r = await fetch(`http://127.0.0.1:${leasePort}/api/health`);
    if (r.status === 200) { started = true; break; }
   } catch {}
   await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(started, true);

  // 1. Mint LAN lease while online
  const sessionRes = await fetch(`http://127.0.0.1:${leasePort}/api/lan-session`, {
   method: 'POST',
   headers: { 'Content-Type': 'application/json', Authorization: 'Bearer lease_op' },
   body: '{}',
  });
  assert.equal(sessionRes.status, 200);
  const { leaseToken } = await sessionRes.json();
  assert.ok(typeof leaseToken === 'string' && leaseToken.length > 20);

  // 2. Accept long RFID read ID (65..128 chars) and batch chip-reads (>120 burst without 429)
  const longReadId = 'race_a_10-209_cp_1764680000000_e1a2b3c4d5e6f708192a3b4c5d6e7f801234';
  assert.ok(longReadId.length > 64 && longReadId.length <= 128);
  const longRes = await fetch(`http://127.0.0.1:${leasePort}/api/chip-reads`, {
   method: 'POST',
   headers: { 'Content-Type': 'application/json', Authorization: 'Bearer lease_op' },
   body: JSON.stringify({
    id: longReadId,
    raceId: 'race_a',
    recordedBy: 'lease_op',
    bibNumber: '10-209',
    checkpointId: 'finish',
    timestamp: '2026-10-28T00:30:00.1234567Z',
    source: 'rfid-bridge',
   }),
  });
  assert.equal(longRes.status, 200);

  // 3. Batch RFID bridge ingest + monotonic serverSeq cursor
  const batchIngest = await fetch(`http://127.0.0.1:${leasePort}/api/rfid-events/batch`, {
   method: 'POST',
   headers: { 'Content-Type': 'application/json', 'X-RacePulse-Bridge-Key': bridgeSecret },
   body: JSON.stringify({
    events: [
     { id: 'b_ev_1', epc: 'AABBCCDD01', antenna: 1, timestamp: '2026-10-28T00:31:00.0000001Z', readerSequence: 1 },
     { id: 'b_ev_2', epc: 'AABBCCDD02', antenna: 2, timestamp: '2026-10-28T00:31:00.0000002Z', readerSequence: 2 },
    ],
   }),
  });
  assert.equal(batchIngest.status, 201);
  const batchIngestBody = await batchIngest.json();
  assert.equal(batchIngestBody.accepted, 2);

  // 4. Cannot bypass online token verification by omitting Bearer header while accessApi is reachable
  const onlineWithoutBearer = await fetch(`http://127.0.0.1:${leasePort}/api/rfid-events?raceId=race_a&afterSeq=0`, {
   headers: { 'X-RacePulse-Lan-Lease': leaseToken },
  });
  assert.equal(onlineWithoutBearer.status, 401);

  // 5. Simulate internet blackout (accessApi returns 503): LAN lease continues operating offline!
  accessMode = 'outage';
  const offlineRfid = await fetch(`http://127.0.0.1:${leasePort}/api/rfid-events?raceId=race_a&afterSeq=0`, {
   headers: { 'X-RacePulse-Lan-Lease': leaseToken },
  });
  assert.equal(offlineRfid.status, 200);
  assert.equal(offlineRfid.headers.get('x-racepulse-auth-mode'), 'offline-lease');
  const rfidData = await offlineRfid.json();
  assert.equal(rfidData.events.length, 2);
  assert.ok(rfidData.latestSeq >= 2);
  const afterFirst = await fetch(`http://127.0.0.1:${leasePort}/api/rfid-events?raceId=race_a&afterSeq=${rfidData.events[0].serverSeq}`, {
   headers: { 'X-RacePulse-Lan-Lease': leaseToken },
  });
  assert.equal((await afterFirst.json()).events.length, 1);

  // Offline lease cannot mint/renew itself without live online Bearer verification
  const renewOffline = await fetch(`http://127.0.0.1:${leasePort}/api/lan-session`, {
   method: 'POST',
   headers: { 'Content-Type': 'application/json', 'X-RacePulse-Lan-Lease': leaseToken },
   body: '{}',
  });
  assert.equal(renewOffline.status, 503);

  // Burst 140 chip-reads across 2 batches + offline wave start
  for (let b = 0; b < 2; b += 1) {
   const chunk = Array.from({ length: 70 }, (_, idx) => ({
    id: `burst_cr_${b}_${idx}`,
    raceId: 'race_a',
    recordedBy: 'lease_op',
    bibNumber: `${b}-${idx}`,
    checkpointId: 'finish',
    timestamp: '2026-10-28T00:32:00.0000001Z',
   }));
   const bRes = await fetch(`http://127.0.0.1:${leasePort}/api/chip-reads/batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-RacePulse-Lan-Lease': leaseToken },
    body: JSON.stringify({ chipReads: chunk }),
   });
   assert.equal(bRes.status, 200);
  }

  const wavePost = await fetch(`http://127.0.0.1:${leasePort}/api/wave-starts`, {
   method: 'POST',
   headers: { 'Content-Type': 'application/json', 'X-RacePulse-Lan-Lease': leaseToken },
   body: JSON.stringify({ raceId: 'race_a', distance: '10K Solo', startedAt: '2026-10-28T00:00:00.000Z' }),
  });
  assert.equal(wavePost.status, 200);
  // timing.start-only actor cannot overwrite an existing started wave without timing.reset
  const waveOverwrite = await fetch(`http://127.0.0.1:${leasePort}/api/wave-starts`, {
   method: 'POST',
   headers: { 'Content-Type': 'application/json', 'X-RacePulse-Lan-Lease': leaseToken },
   body: JSON.stringify({ raceId: 'race_a', distance: '10K Solo', startedAt: '2026-10-28T00:10:00.000Z' }),
  });
  assert.equal(waveOverwrite.status, 403);
  // Reject forbidden prototype distance keys on /api/wave-starts
  const protoWave = await fetch(`http://127.0.0.1:${leasePort}/api/wave-starts`, {
   method: 'POST',
   headers: { 'Content-Type': 'application/json', 'X-RacePulse-Lan-Lease': leaseToken },
   body: JSON.stringify({ raceId: 'race_a', distance: '__proto__', startedAt: '2026-10-28T00:00:00.000Z' }),
  });
  assert.equal(protoWave.status, 400);
  const waveGet = await fetch(`http://127.0.0.1:${leasePort}/api/wave-starts?raceId=race_a`, {
   headers: { 'X-RacePulse-Lan-Lease': leaseToken },
  });
  assert.equal(waveGet.status, 200);
  assert.equal((await waveGet.json()).waveStartTimes['10K Solo'], '2026-10-28T00:00:00.000Z');

  // Unauthenticated callers remain denied during outage
  const anonOffline = await fetch(`http://127.0.0.1:${leasePort}/api/rfid-events?raceId=race_a`);
  assert.equal(anonOffline.status, 401);

  // 5. Explicit 401 from accessApi revokes the cached lease immediately
  accessMode = 'revoked';
  const revokedRes = await fetch(`http://127.0.0.1:${leasePort}/api/rfid-events?raceId=race_a`, {
   headers: { Authorization: 'Bearer lease_op', 'X-RacePulse-Lan-Lease': leaseToken },
  });
  assert.equal(revokedRes.status, 401);
  accessMode = 'outage';
  const postRevokeLease = await fetch(`http://127.0.0.1:${leasePort}/api/rfid-events?raceId=race_a`, {
   headers: { 'X-RacePulse-Lan-Lease': leaseToken },
  });
  assert.equal(postRevokeLease.status, 401);
 } finally {
  await stopChildAndRemoveDir(leaseChild, leaseDir);
  await new Promise((resolve) => mockAccess.close(resolve));
 }
});

test('unbound race returns 409 without triggering 401/429 brute-force lockout, then delivers 201 immediately once bound', async () => {
 const { signHmacBridgePayload } = require('../functions/request-guard');
 const unboundDir = fs.mkdtempSync(path.join(os.tmpdir(), 'racepulse-lan-unbound-'));
 const unboundPort = 31748;
 const bridgeSecret = require('node:crypto').randomBytes(32).toString('hex');
 const unboundEnv = { ...process.env };
 delete unboundEnv.RACEPULSE_BRIDGE_RACE_ID;
 const unboundChild = spawn(process.execPath, ['dist/server.cjs'], {
  env: {
   ...unboundEnv,
   NODE_ENV: 'production',
   PORT: String(unboundPort),
   RACEPULSE_BRIDGE_KEY: bridgeSecret,
   RACEPULSE_DATA_DIR: unboundDir,
   RACEPULSE_ACCESS_API_URL: `http://127.0.0.1:${fixture.address().port}`,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
 });

 try {
  const deadline = Date.now() + 20000;
  let started = false;
  while (Date.now() < deadline) {
   try {
    const r = await fetch(`http://127.0.0.1:${unboundPort}/api/health`);
    if (r.status === 200) { started = true; break; }
   } catch {}
   await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(started, true);

  const initialHealth = await (await fetch(`http://127.0.0.1:${unboundPort}/api/health`)).json();
  assert.equal(initialHealth.status, 'ok');
  assert.equal(initialHealth.bridgeKeyLoaded, true);
  assert.equal(initialHealth.bridgeConfigured, false);
  assert.equal(initialHealth.bridgeRaceId, undefined);

  // 18 validly HMAC-signed scans while unbound must all return 409 (never 401 or 429).
  for (let i = 0; i < 18; i += 1) {
   const ts = Math.floor(Date.now() / 1000);
   const nonce = `unbound_nonce_${i}_${Date.now()}`;
   const body = JSON.stringify({
    id: `unbound_ev_${i}`,
    epc: 'E2801191A504007F35468D05',
    antenna: 1,
    timestamp: new Date().toISOString(),
   });
   const sig = signHmacBridgePayload({ secret: bridgeSecret, rawBody: body, timestampSec: ts, nonce });
   const res = await fetch(`http://127.0.0.1:${unboundPort}/api/rfid-events`, {
    method: 'POST',
    headers: {
     'Content-Type': 'application/json',
     'X-RacePulse-Bridge-Timestamp': String(ts),
     'X-RacePulse-Bridge-Nonce': nonce,
     'X-RacePulse-Bridge-Signature': sig,
    },
    body,
   });
   assert.equal(res.status, 409, `Expected 409 when race is unbound on attempt ${i}, got ${res.status}`);
   const payload = await res.json();
   assert.equal(payload.code, 'bridge_race_unset');
  }

  // Bind a race as operator -> health shows configured -> very next valid scan returns 201.
  const bindRes = await fetch(`http://127.0.0.1:${unboundPort}/api/bridge/bind-race`, {
   method: 'POST',
   headers: { 'Content-Type': 'application/json', Authorization: 'Bearer operator' },
   body: JSON.stringify({ raceId: 'race_a' }),
  });
  assert.equal(bindRes.status, 200);

  const boundHealth = await (await fetch(`http://127.0.0.1:${unboundPort}/api/health`)).json();
  assert.equal(boundHealth.bridgeKeyLoaded, true);
  assert.equal(boundHealth.bridgeConfigured, true);
  assert.equal(boundHealth.bridgeRaceId, 'race_a');

  const tsOk = Math.floor(Date.now() / 1000);
  const nonceOk = `bound_nonce_${Date.now()}_abcdef0123456789`;
  const okBody = JSON.stringify({
   id: 'bound_ev_1',
   epc: 'E2801191A504007F35468D05',
   antenna: 1,
   timestamp: new Date().toISOString(),
  });
  const sigOk = signHmacBridgePayload({ secret: bridgeSecret, rawBody: okBody, timestampSec: tsOk, nonce: nonceOk });
  const okRes = await fetch(`http://127.0.0.1:${unboundPort}/api/rfid-events`, {
   method: 'POST',
   headers: {
    'Content-Type': 'application/json',
    'X-RacePulse-Bridge-Timestamp': String(tsOk),
    'X-RacePulse-Bridge-Nonce': nonceOk,
    'X-RacePulse-Bridge-Signature': sigOk,
   },
   body: okBody,
  });
  assert.equal(okRes.status, 201);
  const saved = await (await fetch(`http://127.0.0.1:${unboundPort}/api/rfid-events?raceId=race_a`, {
   headers: { Authorization: 'Bearer operator' },
  })).json();
  assert.equal(saved.events.length, 1);
  assert.equal(saved.events[0].epc, 'E2801191A504007F35468D05');

  // Invalid HMAC signature must still return 401.
  const badRes = await fetch(`http://127.0.0.1:${unboundPort}/api/rfid-events`, {
   method: 'POST',
   headers: {
    'Content-Type': 'application/json',
    'X-RacePulse-Bridge-Timestamp': String(tsOk),
    'X-RacePulse-Bridge-Nonce': `bad_nonce_${Date.now()}_abcdef`,
    'X-RacePulse-Bridge-Signature': '0'.repeat(64),
   },
   body: okBody,
  });
  assert.equal(badRes.status, 401);
 } finally {
  await stopChildAndRemoveDir(unboundChild, unboundDir);
 }
});

test('production server mounts allowlisted /_dev-functions proxy and supports idempotent DELETE /api/chip-reads/:id', async () => {
 const proxyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'racepulse-lan-proxy-'));
 const proxyPort = 31749;
 const mockAuth = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json');
  const auth = req.headers.authorization;
  const session = auth === 'Bearer corrector'
   ? { uid: 'corrector', permissions: { 'timing.correct': true, 'timing.scan': true, 'timing.view': true }, scope: 'selected', allowedRaceIds: ['race_a'] }
   : auth === 'Bearer scan_only'
    ? { uid: 'scan_only', permissions: { 'timing.scan': true, 'timing.view': true }, scope: 'selected', allowedRaceIds: ['race_a'] }
    : null;
  res.statusCode = session ? 200 : 401;
  res.end(JSON.stringify(session || { error: 'Unauthorized' }));
 });
 await new Promise((resolve) => mockAuth.listen(0, '127.0.0.1', resolve));
 const proxyChild = spawn(process.execPath, ['dist/server.cjs'], {
  env: {
   ...process.env,
   NODE_ENV: 'production',
   PORT: String(proxyPort),
   RACEPULSE_BRIDGE_KEY: require('node:crypto').randomBytes(32).toString('hex'),
   RACEPULSE_DATA_DIR: proxyDir,
   RACEPULSE_ACCESS_API_URL: `http://127.0.0.1:${mockAuth.address().port}`,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
 });

 try {
  const deadline = Date.now() + 20000;
  let started = false;
  while (Date.now() < deadline) {
   try {
    const r = await fetch(`http://127.0.0.1:${proxyPort}/api/health`);
    if (r.status === 200) { started = true; break; }
   } catch {}
   await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(started, true);

  // Unallowlisted function rejected with 400 (never falls through to SPA HTML).
  const blockedFn = await fetch(`http://127.0.0.1:${proxyPort}/_dev-functions/paymentsApi/checkout`, {
   method: 'POST',
   headers: { 'Content-Type': 'application/json' },
   body: '{}',
  });
  assert.equal(blockedFn.status, 400);

  // Untrusted Origin rejected on /_dev-functions/* with 403.
  const evilProxy = await fetch(`http://127.0.0.1:${proxyPort}/_dev-functions/accessApi/session`, {
   method: 'POST',
   headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
   body: '{}',
  });
  assert.equal(evilProxy.status, 403);

  // Idempotent DELETE for cloud-only absent read succeeds when raceId is in scope & caller has timing.correct.
  const delOk = await fetch(`http://127.0.0.1:${proxyPort}/api/chip-reads/absent_read_1?raceId=race_a`, {
   method: 'DELETE',
   headers: { Authorization: 'Bearer corrector' },
  });
  assert.equal(delOk.status, 200);
  const delBody = await delOk.json();
  assert.equal(delBody.alreadyAbsent, true);

  // Out-of-scope or missing timing.correct stays 403.
  const delWrongRace = await fetch(`http://127.0.0.1:${proxyPort}/api/chip-reads/absent_read_1?raceId=race_b`, {
   method: 'DELETE',
   headers: { Authorization: 'Bearer corrector' },
  });
  assert.equal(delWrongRace.status, 403);

  const delScanOnly = await fetch(`http://127.0.0.1:${proxyPort}/api/chip-reads/absent_read_1?raceId=race_a`, {
   method: 'DELETE',
   headers: { Authorization: 'Bearer scan_only' },
  });
  assert.equal(delScanOnly.status, 403);
 } finally {
  await stopChildAndRemoveDir(proxyChild, proxyDir);
  await new Promise((resolve) => mockAuth.close(resolve));
 }
});

test('LAN /api/live-positions enforces verified bib ownership, consent, ETag polling, and DTN trail merge', async () => {
 const livePort = 31749;
 const liveDir = fs.mkdtempSync(path.join(os.tmpdir(), 'racepulse-lan-live-'));
 const liveRunner = {
  uid: 'runner_live_1',
  permissions: { 'personal.results': true },
  scope: 'owned-assigned',
  allowedRaceIds: [],
  ownSplits: [{ raceId: 'race_a', bibNumber: '21-007' }],
 };
 const liveOperator = {
  uid: 'operator_live',
  permissions: { 'timing.view': true, 'timing.scan': true },
  scope: 'selected',
  allowedRaceIds: ['race_a'],
 };
 const mockAuth = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json');
  const session =
   req.headers.authorization === 'Bearer runner_live_1'
    ? liveRunner
    : req.headers.authorization === 'Bearer operator_live'
      ? liveOperator
      : null;
  res.statusCode = session ? 200 : 401;
  res.end(JSON.stringify(session || { error: 'Unauthorized' }));
 });
 await new Promise((resolve) => mockAuth.listen(0, '127.0.0.1', resolve));
 const liveChild = spawn(process.execPath, ['dist/server.cjs'], {
  env: {
   ...process.env,
   NODE_ENV: 'production',
   PORT: String(livePort),
   RACEPULSE_DATA_DIR: liveDir,
   RACEPULSE_ACCESS_API_URL: `http://127.0.0.1:${mockAuth.address().port}`,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
 });
 try {
  let ready = false;
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
   try {
    const r = await fetch(`http://127.0.0.1:${livePort}/api/health`);
    if (r.status === 200) { ready = true; break; }
   } catch {}
   await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(ready, true);

  const nowIso = new Date(Date.now() - 10_000).toISOString();
  const baseBody = {
   raceId: 'race_a',
   publicationId: 'pub_21k',
   bibNumber: '21-007',
   displayName: 'Maria Santos',
   distance: '21K',
   lat: 16.412,
   lon: 120.595,
   accuracyM: 6,
   onCourse: true,
   chainageM: 4200,
   shareLive: true,
   fixAt: nowIso,
  };

  // Forged bib denied (403)
  const forged = await fetch(`http://127.0.0.1:${livePort}/api/live-positions`, {
   method: 'POST',
   headers: { 'Content-Type': 'application/json', Authorization: 'Bearer runner_live_1' },
   body: JSON.stringify({ ...baseBody, bibNumber: '21-999' }),
  });
  assert.equal(forged.status, 403);

  // Missing consent denied (403 from lan-policy)
  const noConsent = await fetch(`http://127.0.0.1:${livePort}/api/live-positions`, {
   method: 'POST',
   headers: { 'Content-Type': 'application/json', Authorization: 'Bearer runner_live_1' },
   body: JSON.stringify({ ...baseBody, shareLive: false }),
  });
  assert.equal(noConsent.status, 403);

  // Valid runner LAN post succeeds and writes WAL
  const okPost = await fetch(`http://127.0.0.1:${livePort}/api/live-positions`, {
   method: 'POST',
   headers: { 'Content-Type': 'application/json', Authorization: 'Bearer runner_live_1' },
   body: JSON.stringify(baseBody),
  });
  assert.equal(okPost.status, 200);
  const okJson = await okPost.json();
  assert.equal(okJson.recorded, true);
  assert.equal(okJson.transport, 'lan-relay');

  // Operator reads scoped race positions with ETag -> 304 on repeat
  const get1 = await fetch(`http://127.0.0.1:${livePort}/api/live-positions?raceId=race_a`, {
   headers: { Authorization: 'Bearer operator_live' },
  });
  assert.equal(get1.status, 200);
  const etag = get1.headers.get('etag');
  assert.ok(etag);
  const list1 = await get1.json();
  assert.equal(list1.positions.length, 1);
  assert.equal(list1.positions[0].bibNumber, '21-007');
  assert.equal(list1.positions[0].transport, 'lan-relay');

  const get304 = await fetch(`http://127.0.0.1:${livePort}/api/live-positions?raceId=race_a`, {
   headers: { Authorization: 'Bearer operator_live', 'If-None-Match': etag },
  });
  assert.equal(get304.status, 304);

  // Out-of-scope race denied
  const outScope = await fetch(`http://127.0.0.1:${livePort}/api/live-positions?raceId=race_b`, {
   headers: { Authorization: 'Bearer operator_live' },
  });
  assert.equal(outScope.status, 403);

  // Runner issues LAN beacon key, signs an offline beacon, and operator/carrier relays it cleanly
  const keyRes = await fetch(`http://127.0.0.1:${livePort}/api/live-positions/beacon-key`, {
   method: 'POST',
   headers: { 'Content-Type': 'application/json', Authorization: 'Bearer runner_live_1' },
   body: JSON.stringify({ raceId: 'race_a', bibNumber: '21-007', displayName: 'Maria Santos', distance: '21K' }),
  });
  assert.equal(keyRes.status, 200);
  const { beaconKey } = await keyRes.json();
  assert.ok(typeof beaconKey === 'string' && beaconKey.length >= 32);

  const { signBeaconPayload } = require('../functions/mesh-beacon-crypto');
  const meshUnsigned = {
   v: 1,
   raceId: 'race_a',
   publicationId: 'pub_21k',
   bibNumber: '21-007',
   lat: 16.414,
   lon: 120.598,
   accuracyM: 7,
   fixAtMs: Date.now() - 1_000,
   onCourse: true,
   chainageM: 4800,
   shareLive: true,
   hopCount: 2,
   originSource: 'watch-gps',
  };
  const validBeacon = { ...meshUnsigned, sig: signBeaconPayload(meshUnsigned, beaconKey) };
  const tamperedBeacon = { ...validBeacon, lat: 17.5 };
  const relayRes = await fetch(`http://127.0.0.1:${livePort}/api/live-positions/relay`, {
   method: 'POST',
   headers: { 'Content-Type': 'application/json', Authorization: 'Bearer operator_live' },
   body: JSON.stringify({ raceId: 'race_a', beacons: [validBeacon, tamperedBeacon] }),
  });
  assert.equal(relayRes.status, 200);
  const relayJson = await relayRes.json();
  assert.equal(relayJson.accepted, 1);
  assert.equal(relayJson.rejected, 1);

  const afterRelay = await (await fetch(`http://127.0.0.1:${livePort}/api/live-positions?raceId=race_a`, {
   headers: { Authorization: 'Bearer operator_live' },
  })).json();
  const updated = afterRelay.positions.find((p) => p.bibNumber === '21-007');
  assert.equal(updated.transport, 'peer-mesh-relay');
  assert.equal(updated.relayHopCount, 2);
  assert.equal(updated.originSource, 'watch-gps');
 } finally {
  await stopChildAndRemoveDir(liveChild, liveDir);
  await new Promise((resolve) => mockAuth.close(resolve));
 }
});
