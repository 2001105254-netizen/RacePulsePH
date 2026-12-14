const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const policy = require('../functions/access-policy');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, setDoc, getDoc, updateDoc, deleteDoc, deleteField, collection, query, where, orderBy, getDocs, runTransaction, writeBatch } = require('firebase/firestore');
let env;
before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-racepulse-rbac', firestore: { host: '127.0.0.1', port: 8080, rules: fs.readFileSync('firestore.rules','utf8') } });
  await env.withSecurityRulesDisabled(async ctx => {
    const db=ctx.firestore();
    for(const role of ['runner','organizer','admin','superadmin']) {
      const user={uid:role,role,approved:true,email:`${role}@example.com`,displayName:role,createdAt:'2026-01-01'};
      await setDoc(doc(db,'users',role),user);
      const state=policy.accessFor(user);state.permissions=Object.fromEntries(policy.keys.map(key=>[key,policy.can(user,state,key)]));
      await setDoc(doc(db,'userAccess',role),state);
    }
    await setDoc(doc(db,'users','pending'),{uid:'pending',role:'organizer',approved:false});
    for(const [id,createdBy] of [['race_a','organizer'],['race_b','other']])await setDoc(doc(db,'races',id),{id,createdBy,createdAt:'2026-01-01',name:id,date:'2026-12-01',registrationOpen:true,checkpoints:[],distances:[]});
    await setDoc(doc(db,'runners','runner_race_a'),{uid:'runner',raceId:'race_a',fullName:'Runner',bibNumber:'5-001',distance:'5K',gender:'male',age:25,createdAt:'2026-01-01'});
    await setDoc(doc(db,'orders','mine'),{ownerUid:'runner',runnerName:'Runner',bibNumber:'5-001',distance:'5K',finishingTime:'00:20:00',status:'queued',createdAt:'2026-01-01',updatedAt:'2026-01-01'});
    await setDoc(doc(db,'orders','other'),{ownerUid:'other',runnerName:'Other',bibNumber:'5-002',distance:'5K',finishingTime:'00:20:00',status:'queued',createdAt:'2026-01-01',updatedAt:'2026-01-01'});
  });
});
after(async()=>env?.cleanup());
const db=uid=>env.authenticatedContext(uid,{email:`${uid}@example.com`,email_verified:true}).firestore();
test('public event browsing remains available',async()=>assertSucceeds(getDoc(doc(env.unauthenticatedContext().firestore(),'races','race_a'))));
test('runner cannot promote self or forge an access record',async()=>{
 await assertFails(updateDoc(doc(db('runner'),'users','runner'),{role:'superadmin'}));
 await assertFails(setDoc(doc(db('runner'),'userAccess','runner'),{overrides:{'race.create':true}}));
 await assertFails(setDoc(doc(db('superadmin'),'accessHistory','forged'),{actorUid:'superadmin'}));
 await assertFails(updateDoc(doc(db('superadmin'),'users','runner'),{role:'admin'}));
});
test('organizer scope protects private roster and race updates',async()=>{
 await assertSucceeds(getDocs(query(collection(db('organizer'),'runners'),where('raceId','==','race_a'))));
 await assertFails(getDocs(query(collection(db('organizer'),'runners'),where('raceId','==','race_b'))));
 await assertSucceeds(updateDoc(doc(db('organizer'),'races','race_a'),{name:'Updated'}));
 await assertFails(updateDoc(doc(db('organizer'),'races','race_b'),{name:'Forbidden'}));
});
test('explicit admin denial and selected-race scope override broad role defaults',async()=>{
 const user={uid:'admin',role:'admin',approved:true},state={status:'active',scope:'selected',raceIds:['race_a'],overrides:{'race.edit':false}};
 await env.withSecurityRulesDisabled(ctx=>setDoc(doc(ctx.firestore(),'userAccess','admin'),{...state,permissions:Object.fromEntries(policy.keys.map(key=>[key,policy.can(user,state,key)]))}));
 await assertFails(updateDoc(doc(db('admin'),'races','race_a'),{name:'Denied'}));
 await assertFails(updateDoc(doc(db('admin'),'races','race_b'),{date:'2027-01-01'}));
 await assertSucceeds(updateDoc(doc(db('admin'),'races','race_a'),{registrationOpen:false}));
});
test('runner can track own engraving but cannot read global queue or change status',async()=>{
 await assertSucceeds(getDoc(doc(db('runner'),'orders','mine')));
 await assertFails(getDoc(doc(db('runner'),'orders','other')));
 await assertFails(getDocs(collection(db('runner'),'orders')));
 await assertFails(updateDoc(doc(db('runner'),'orders','mine'),{status:'completed'}));
});
test('runner cannot claim kits or assign a chip through a profile edit',async()=>{
 await assertFails(updateDoc(doc(db('runner'),'runners','runner_race_a'),{kitClaimedAt:'2026-10-28'}));
 await assertFails(updateDoc(doc(db('runner'),'runners','runner_race_a'),{chipId:'DEADBEEF'}));
});
test('normal multi-field race setup and roster operations remain functional',async()=>{
 await assertSucceeds(updateDoc(doc(db('organizer'),'races','race_a'),{name:'Race setup',date:'2026-12-02',checkpoints:[{id:'start',type:'start',label:'Start',order:0}],distances:[{id:'5K',label:'5K',km:5,price:0}],registrationOpen:true,posterImage:'https://example.com/poster.png',raceBibTemplateImage:'https://example.com/bib.png',manualPaymentEnabled:false}));
 await assertSucceeds(updateDoc(doc(db('organizer'),'runners','runner_race_a'),{chipId:'DEADBEEF'}));
 await assertSucceeds(updateDoc(doc(db('organizer'),'runners','runner_race_a'),{kitClaimedAt:'2026-10-28'}));
});
test('new verified runner can complete the profile and read its personal registration',async()=>{
 const fresh=env.authenticatedContext('new_runner',{email:'new@example.com',email_verified:true}).firestore();
 await assertSucceeds(setDoc(doc(fresh,'users','new_runner'),{uid:'new_runner',email:'new@example.com',displayName:'New runner',role:'runner',approved:true,createdAt:'2026-10-28'}));
 await env.withSecurityRulesDisabled(async ctx => { const user={uid:'new_runner',role:'runner',approved:true}; const access=policy.accessFor(user); access.permissions=Object.fromEntries(policy.keys.map(key=>[key,policy.can(user,access,key)])); await setDoc(doc(ctx.firestore(),'userAccess','new_runner'),access); });
 await assertSucceeds(setDoc(doc(fresh,'runners','new_runner_race_a'),{uid:'new_runner',raceId:'race_a',fullName:'New Runner',bibNumber:'5-003',distance:'5K',gender:'female',age:25,createdAt:'2026-10-28'}));
 await assertSucceeds(getDoc(doc(fresh,'runners','new_runner_race_a')));
 await assertFails(setDoc(doc(env.authenticatedContext('forged_admin',{email:'evil@example.com',email_verified:true}).firestore(),'users','forged_admin'),{uid:'forged_admin',email:'evil@example.com',displayName:'Evil',role:'admin',approved:true,createdAt:'2026-10-28'}));
});
test('pending organizer cannot operate races',async()=>assertFails(setDoc(doc(db('pending'),'races','pending_race'),{id:'pending_race',createdBy:'pending',createdAt:'2026-01-01',name:'Pending'})));
test('timing identity, scope and completed-race lock cannot be forged',async()=>{
 const read={raceId:'race_a',bibNumber:'5-001',checkpointId:'start',timestamp:'2026-10-28T00:00:00Z',source:'manual',recordedBy:'organizer',createdAt:'2026-10-28T00:00:00Z'};
 await assertSucceeds(setDoc(doc(db('organizer'),'chipReads','valid'),read));
 await assertFails(setDoc(doc(db('organizer'),'chipReads','forged'),{...read,recordedBy:'admin'}));
 await assertFails(setDoc(doc(db('organizer'),'chipReads','wrong_race'),{...read,raceId:'race_b'}));
 await env.withSecurityRulesDisabled(ctx=>updateDoc(doc(ctx.firestore(),'races','race_a'),{completedAt:'2026-10-28T01:00:00Z'}));
 await assertFails(setDoc(doc(db('organizer'),'chipReads','late'),read));
});
test('suspension blocks operational access even for Super Admin',async()=>{
 await env.withSecurityRulesDisabled(ctx=>setDoc(doc(ctx.firestore(),'userAccess','superadmin'),{status:'suspended',scope:'all',raceIds:[],overrides:{}}));
 await assertFails(deleteDoc(doc(db('superadmin'),'races','race_b')));
 await assertSucceeds(getDoc(doc(db('superadmin'),'users','superadmin')));
});
test('Super Admin remains global after a legacy selected-race scope',async()=>{
 const user={uid:'superadmin',role:'superadmin',approved:true},state={status:'active',scope:'selected',raceIds:['race_a'],overrides:{}};
 await env.withSecurityRulesDisabled(ctx=>setDoc(doc(ctx.firestore(),'userAccess','superadmin'),{...state,permissions:Object.fromEntries(policy.keys.map(key=>[key,policy.can(user,state,key)]))}));
 await assertSucceeds(updateDoc(doc(db('superadmin'),'races','race_b'),{name:'Super Admin update'}));
});

test('finish review window requires correction permission and a bounded numeric value', async()=>{
 await assertFails(updateDoc(doc(db('organizer'),'races','race_a'),{finishReviewWindowMs:10}));
 await assertSucceeds(updateDoc(doc(db('admin'),'races','race_a'),{finishReviewWindowMs:10}));
 await assertFails(updateDoc(doc(db('admin'),'races','race_a'),{finishReviewWindowMs:-1}));
 await assertFails(updateDoc(doc(db('admin'),'races','race_a'),{finishReviewWindowMs:60001}));
 await assertFails(updateDoc(doc(db('admin'),'races','race_a'),{finishReviewWindowMs:'10'}));
});

test('disqualifiedBibs requires timing permission, race scope, and a map', async()=>{
 await assertSucceeds(updateDoc(doc(db('organizer'),'races','race_a'),{disqualifiedBibs:{'5-001':'Missed checkpoint'}}));
 await assertSucceeds(updateDoc(doc(db('admin'),'races','race_a'),{disqualifiedBibs:{}}));
 await assertFails(updateDoc(doc(db('organizer'),'races','race_b'),{disqualifiedBibs:{'5-001':'Out of scope'}}));
 await assertFails(updateDoc(doc(db('runner'),'races','race_a'),{disqualifiedBibs:{'5-001':'Forbidden'}}));
 await assertFails(updateDoc(doc(db('admin'),'races','race_a'),{disqualifiedBibs:['5-001']}));
});

test('podiumIneligibleBibs requires timing permission, race scope, a bounded map, and cannot be forged on race create', async()=>{
 await assertSucceeds(updateDoc(doc(db('organizer'),'races','race_a'),{podiumIneligibleBibs:{'5-001':'Guest pacer'}}));
 await assertSucceeds(updateDoc(doc(db('admin'),'races','race_a'),{podiumIneligibleBibs:{}}));
 await assertFails(updateDoc(doc(db('organizer'),'races','race_b'),{podiumIneligibleBibs:{'5-001':'Out of scope'}}));
 await assertFails(updateDoc(doc(db('runner'),'races','race_a'),{podiumIneligibleBibs:{'5-001':'Forbidden'}}));
 await assertFails(updateDoc(doc(env.unauthenticatedContext().firestore(),'races','race_a'),{podiumIneligibleBibs:{'5-001':'Unauthenticated'}}));
 await assertFails(updateDoc(doc(db('admin'),'races','race_a'),{podiumIneligibleBibs:['5-001']}));
 await assertFails(updateDoc(doc(db('admin'),'races','race_a'),{podiumIneligibleBibs:'5-001'}));
 await assertFails(updateDoc(doc(db('admin'),'races','race_a'),{podiumIneligibleBibs:null}));
 const oversized=Object.fromEntries(Array.from({length:501},(_,i)=>[`5-${i+1}`,'Non-podium']));
 await assertFails(updateDoc(doc(db('admin'),'races','race_a'),{podiumIneligibleBibs:oversized}));

 await env.withSecurityRulesDisabled(async ctx=>{
  const root=ctx.firestore();
  const noTimingUser={uid:'org_no_timing',role:'organizer',approved:true,email:'org_no_timing@example.com',displayName:'Org No Timing',createdAt:'2026-01-01'};
  const noTimingState={status:'active',scope:'owned-assigned',raceIds:[],overrides:{'timing.scan':false,'timing.correct':false}};
  await setDoc(doc(root,'users','org_no_timing'),noTimingUser);
  await setDoc(doc(root,'userAccess','org_no_timing'),{...noTimingState,permissions:Object.fromEntries(policy.keys.map(key=>[key,policy.can(noTimingUser,noTimingState,key)]))});
  await setDoc(doc(root,'races','race_podium_perm'),{id:'race_podium_perm',createdBy:'org_no_timing',createdAt:'2026-01-01',name:'No Timing Race',date:'2026-12-01',registrationOpen:true,checkpoints:[],distances:[]});
 });
 await assertFails(updateDoc(doc(db('org_no_timing'),'races','race_podium_perm'),{podiumIneligibleBibs:{'5-001':'No timing permission'}}));

 await assertFails(setDoc(doc(db('organizer'),'races','race_forged_podium'),{id:'race_forged_podium',createdBy:'organizer',createdAt:'2026-01-01',name:'Forged Podium',date:'2026-12-01',podiumIneligibleBibs:{'5-001':'Forged'}}));
 await assertFails(setDoc(doc(db('organizer'),'races','race_forged_dq'),{id:'race_forged_dq',createdBy:'organizer',createdAt:'2026-01-01',name:'Forged DQ',date:'2026-12-01',disqualifiedBibs:{'5-001':'Forged'}}));
 await assertSucceeds(setDoc(doc(db('organizer'),'races','race_clean_podium_create'),{id:'race_clean_podium_create',createdBy:'organizer',createdAt:'2026-01-01',name:'Clean Race',date:'2026-12-01'}));
});

test('gearPenalties requires timing permission, race scope, and a map, and cannot be pre-populated on create', async()=>{
 await assertSucceeds(updateDoc(doc(db('organizer'),'races','race_a'),{gearPenalties:{'5-001':{penaltySeconds:1800,penaltyLabel:'Without Mandatory Gear',missingGearNote:'Headlamp',checkpointId:'cp_mid',flaggedAt:'2026-12-01T06:00:00Z'}}}));
 await assertSucceeds(updateDoc(doc(db('admin'),'races','race_a'),{gearPenalties:{}}));
 await assertFails(updateDoc(doc(db('organizer'),'races','race_b'),{gearPenalties:{'5-001':{penaltySeconds:1800,penaltyLabel:'Without Mandatory Gear'}}}));
 await assertFails(updateDoc(doc(db('runner'),'races','race_a'),{gearPenalties:{'5-001':{penaltySeconds:1800,penaltyLabel:'Without Mandatory Gear'}}}));
 await assertFails(updateDoc(doc(db('admin'),'races','race_a'),{gearPenalties:['5-001']}));
 await assertFails(setDoc(doc(db('organizer'),'races','race_pre_penalized'),{id:'race_pre_penalized',createdBy:'organizer',createdAt:'2026-01-01',name:'Pre-penalized',date:'2026-12-01',gearPenalties:{}}));
});

test('penaltyAffectsCutoff requires category or correction permission, race scope, and a boolean, and gear control chipReads succeed', async()=>{
 await assertSucceeds(updateDoc(doc(db('organizer'),'races','race_a'),{penaltyAffectsCutoff:true}));
 await assertSucceeds(updateDoc(doc(db('admin'),'races','race_a'),{penaltyAffectsCutoff:false}));
 await assertFails(updateDoc(doc(db('organizer'),'races','race_b'),{penaltyAffectsCutoff:true}));
 await assertFails(updateDoc(doc(db('runner'),'races','race_a'),{penaltyAffectsCutoff:true}));
 await assertFails(updateDoc(doc(db('admin'),'races','race_a'),{penaltyAffectsCutoff:'yes'}));
 await assertSucceeds(setDoc(doc(db('organizer'),'races','race_penalty_create'),{id:'race_penalty_create',createdBy:'organizer',createdAt:'2026-01-01',name:'Penalty Race',date:'2026-12-01',penaltyAffectsCutoff:true}));
 await assertFails(setDoc(doc(db('organizer'),'races','race_penalty_bad_toggle'),{id:'race_penalty_bad_toggle',createdBy:'organizer',createdAt:'2026-01-01',name:'Bad Toggle Race',date:'2026-12-01',penaltyAffectsCutoff:'yes'}));
 await assertSucceeds(setDoc(doc(db('organizer'),'chipReads','gear_flag_1'),{raceId:'race_penalty_create',bibNumber:'5-001',checkpointId:'__penalty_gear__',chipId:'Headlamp, Whistle',clockSource:'gear-penalty:1800',timestamp:'2026-12-01T06:00:00Z',source:'manual',recordedBy:'organizer',createdAt:'2026-12-01T06:00:00Z'}));
 await assertSucceeds(setDoc(doc(db('organizer'),'chipReads','gear_clear_1'),{raceId:'race_penalty_create',bibNumber:'5-001',checkpointId:'__penalty_gear_clear__',timestamp:'2026-12-01T06:05:00Z',source:'manual',recordedBy:'organizer',createdAt:'2026-12-01T06:05:00Z'}));
});

test('runnerHighlights and system/highlightsConfig enforce Highlights RBAC permissions', async()=>{
 const validHighlight={id:'hl_1',mode:'solo',runnerName:'Marco Reyes',bibNumber:'21-01',placement:'1st',distance:'21K',chipTime:'01:24:18',pace:'3:59 /km',raceName:'Manila Half',raceDate:'2026-11-10',photoUrl:'data:image/jpeg;base64,abc',borderPreset:'liquid-gold',cornerGeometry:'rounded',accentColor:'#f5b731',glowIntensity:75,surfaceFinish:'glossy',createdAt:'2026-11-10T00:00:00Z',updatedAt:'2026-11-10T00:00:00Z'};
 await assertSucceeds(setDoc(doc(db('admin'),'runnerHighlights','hl_1'),validHighlight));
 await assertSucceeds(setDoc(doc(db('admin'),'runnerHighlights','hl_group'),{
  ...validHighlight,
  id:'hl_group',
  mode:'group',
  teamName:'Sugakod Relay',
  groupPhotoLayout:'collage',
  groupMembers:[{name:'Ana',bibNumber:'101',photoUrl:'data:image/jpeg;base64,a'},{name:'Ben',bibNumber:'102',photoUrl:'data:image/jpeg;base64,b'}],
 }));
 await assertFails(setDoc(doc(db('admin'),'runnerHighlights','hl_bad_group'),{
  ...validHighlight,
  id:'hl_bad_group',
  mode:'group',
  groupPhotoLayout:'invalid',
 }));
 await assertSucceeds(getDoc(doc(env.unauthenticatedContext().firestore(),'runnerHighlights','hl_1')));
 await assertFails(setDoc(doc(db('organizer'),'runnerHighlights','hl_org'),{...validHighlight,id:'hl_org'}));
 await assertFails(setDoc(doc(db('runner'),'runnerHighlights','hl_run'),{...validHighlight,id:'hl_run'}));

 // Admin without highlights.playlist can update marquee physics/settings, but not smart playlist rules
 await assertSucceeds(setDoc(doc(db('admin'),'system','highlightsConfig'),{speedPxPerSec:52,hoverBehavior:'slow',direction:'left',layoutMode:'card',cardGapPx:20,edgeFadePx:48},{merge:true}));
 await assertFails(setDoc(doc(db('admin'),'system','highlightsConfig'),{pinPodiumFirst:false},{merge:true}));
 await assertSucceeds(setDoc(doc(db('superadmin'),'system','highlightsConfig'),{pinPodiumFirst:false,filterRaceId:'latest',hideExpired:true},{merge:true}));

 // Legacy Admin userAccess omitting highlights.* keys still resolves Admin preset defaults
 await env.withSecurityRulesDisabled(async ctx=>{
  const root=ctx.firestore();
  await setDoc(doc(root,'userAccess','admin'),{status:'active',scope:'all',raceIds:[],overrides:{},permissions:{'race.view':true}});
  await setDoc(doc(root,'users','admin_no_access'),{uid:'admin_no_access',role:'admin',approved:true,email:'legacy@example.com',displayName:'Legacy Admin',createdAt:'2026-01-01'});
 });
 await assertSucceeds(setDoc(doc(db('admin'),'runnerHighlights','hl_legacy'),{...validHighlight,id:'hl_legacy',photoUrl:'data:image/jpeg;base64,'+'a'.repeat(550000)}));
 await assertSucceeds(setDoc(doc(db('admin'),'system','highlightsConfig'),{speedPxPerSec:64},{merge:true}));
 await assertFails(setDoc(doc(db('admin'),'system','highlightsConfig'),{pinPodiumFirst:true},{merge:true}));
 await assertSucceeds(setDoc(doc(db('admin_no_access'),'runnerHighlights','hl_no_acc'),{...validHighlight,id:'hl_no_acc'}));

 // Explicit overrides deny highlights.manage even when permissions omits highlights.*
 await env.withSecurityRulesDisabled(ctx=>setDoc(doc(ctx.firestore(),'userAccess','admin'),{status:'active',scope:'all',raceIds:[],overrides:{'highlights.manage':false},permissions:{'race.view':true}}));
 await assertFails(setDoc(doc(db('admin'),'runnerHighlights','hl_denied'),{...validHighlight,id:'hl_denied'}));
 await env.withSecurityRulesDisabled(ctx=>setDoc(doc(ctx.firestore(),'userAccess','admin'),{status:'active',scope:'all',raceIds:[],overrides:{'highlights.view':false},permissions:{'race.view':true}}));
 await assertFails(setDoc(doc(db('admin'),'runnerHighlights','hl_view_denied'),{...validHighlight,id:'hl_view_denied'}));
 await assertFails(setDoc(doc(db('superadmin'),'runnerHighlights','hl_xss_photo'),{...validHighlight,id:'hl_xss_photo',photoUrl:'data:image/svg+xml;base64,PHN2Zz4='}));
});

test('production-scale 74-key userAccess and maximal highlight/order writes stay under Firestore expression limit', async () => {
 const fullAdminUser = {
  uid: 'admin_full_74',
  role: 'admin',
  approved: true,
  email: 'admin74@example.com',
  displayName: 'Full Preset Admin',
  createdAt: '2026-01-01',
 };
 const fullAdminState = policy.accessFor(fullAdminUser);
 fullAdminState.permissions = Object.fromEntries(policy.keys.map((key) => [key, policy.can(fullAdminUser, fullAdminState, key)]));
 await env.withSecurityRulesDisabled(async (ctx) => {
  const root = ctx.firestore();
  await setDoc(doc(root, 'users', 'admin_full_74'), fullAdminUser);
  await setDoc(doc(root, 'userAccess', 'admin_full_74'), fullAdminState);
 });

 const fullAdminDb = env.authenticatedContext('admin_full_74', { email: 'admin74@example.com', email_verified: true }).firestore();
 const fullMarkyHighlight = {
  id: 'hl_marky_full',
  mode: 'solo',
  runnerName: 'MARKY LLANDRES',
  bibNumber: '18-196',
  placement: '1st',
  distance: '18K Solo',
  chipTime: '01:35:32',
  gunTime: '03:56:03',
  pace: '5:18 /km',
  splitPace: '05:31:35',
  raceId: 'race_1792419020054',
  raceName: 'DABEST SUMILAO TRAIL RUN 2026',
  raceDate: '2026-10-25',
  raceCode: 'DAB-SUM-TRA-2026',
  runClub: 'Loud & Clear',
  photoUrl: 'https://firebasestorage.googleapis.com/v0/b/racepulseph.firebasestorage.app/o/highlight-assets%2Fadmin_full_74%2Fhl_marky_full%2Fprimary.jpg?alt=media&token=1234',
  borderPreset: 'sonic-wave',
  cornerGeometry: 'tactical',
  accentColor: '#ff3b30',
  secondaryAccentColor: '#fb7185',
  glowIntensity: 100,
  surfaceFinish: 'carbon-weave',
  cardEffect: 'sheen-sweep',
  headerStyle: 'crown-bezel',
  borderWidthPx: 4,
  scrimStrength: 95,
  badgeStamp: 'CHAMPION',
  achievements: ['CHAMPION', '2X RACE CHAMPION', '2X PODIUM', '2 EVENTS COMPLETED', 'MULTI-DISTANCE'],
  participatedEvents: [
   { raceId: 'race_1792419020054', raceName: 'DABEST SUMILAO TRAIL RUN 2026', raceDate: '2026-10-25', distance: '18K Solo', placement: '1st', chipTime: '01:35:32', pace: '5:18 /km', bibNumber: '18-196', rank: 1 },
   { raceId: 'race_1789483559427', raceName: 'PERSEVERE RUN 2026', raceDate: '2026-09-19', distance: '10K Solo', placement: '1st', chipTime: '00:39:59', pace: '4:00 /km', bibNumber: '10-142', rank: 1 },
  ],
  pinned: false,
  expiresAt: '2027-12-31',
  createdBy: 'admin_full_74',
  createdAt: '2026-12-03T09:04:56.000Z',
  updatedAt: '2026-12-03T09:04:56.000Z',
 };
 await assertSucceeds(setDoc(doc(fullAdminDb, 'runnerHighlights', 'hl_marky_full'), fullMarkyHighlight));
 await assertSucceeds(setDoc(doc(fullAdminDb, 'runnerHighlights', 'hl_marky_full'), { ...fullMarkyHighlight, pinned: true }));
 await assertSucceeds(setDoc(doc(fullAdminDb, 'runnerHighlights', 'hl_duo_full'), {
  ...fullMarkyHighlight,
  id: 'hl_duo_full',
  mode: 'duo',
  partnerName: 'Partner Two',
  partnerBibNumber: '18-197',
  partnerPhotoUrl: 'data:image/jpeg;base64,abc123==',
  soloSplitTime: '01:35:32',
  partnerSplitTime: '01:38:00',
  combinedAvgPace: '5:22 /km',
 }));
 await assertSucceeds(setDoc(doc(fullAdminDb, 'runnerHighlights', 'hl_group_full'), {
  ...fullMarkyHighlight,
  id: 'hl_group_full',
  mode: 'group',
  teamName: 'Bukidnon Express',
  groupPhotoLayout: 'collage',
  groupMembers: Array.from({ length: 6 }, (_, i) => ({ name: `Member ${i + 1}`, bibNumber: `10-${i + 1}`, photoUrl: 'data:image/jpeg;base64,abc' })),
 }));
 await assertSucceeds(setDoc(doc(fullAdminDb, 'orders', 'ord_full_74'), {
  id: 'ord_full_74',
  runnerName: 'Marky Llandres',
  bibNumber: '18-196',
  distance: '18K Solo',
  finishingTime: '01:35:32',
  rank: '1st Overall',
  customInscription: '2026 Champion',
  status: 'queued',
  ownerUid: 'runner',
  createdAt: '2026-12-03T09:00:00Z',
  updatedAt: '2026-12-03T09:00:00Z',
 }));
});
test('friendDirectory prevents hijacking another UID handle and runner rules block paid self-registration bypass',async()=>{
 await env.withSecurityRulesDisabled(async ctx=>{
  const root=ctx.firestore();
  await setDoc(doc(root,'users','alice'),{uid:'alice',role:'runner',approved:false,email:'alice@example.com',displayName:'Alice',createdAt:'2026-01-01'});
  await setDoc(doc(root,'usernameIndex','alice'),{username:'alice',uid:'alice',email:'alice@example.com',createdAt:'2026-01-01'});
  await setDoc(doc(root,'friendDirectory','alice'),{uid:'alice',username:'alice',displayName:'Alice'});
  await setDoc(doc(root,'races','paid_race'),{id:'paid_race',name:'Paid Run',createdBy:'organizer',status:'published',distances:[{label:'10K',km:10,price:500}]});
 });
 await assertFails(setDoc(doc(env.authenticatedContext('runner',{email_verified:true}).firestore(),'friendDirectory','alice'),{uid:'runner',username:'alice',displayName:'Hijacked'}));
 await assertFails(setDoc(doc(env.authenticatedContext('runner',{email_verified:true}).firestore(),'runners','runner_paid_race'),{uid:'runner',raceId:'paid_race',distance:'10K',bibNumber:'10-001',paymentStatus:'paid',registeredAt:'2026-01-01'}));
 await assertFails(setDoc(doc(env.authenticatedContext('runner',{email_verified:true}).firestore(),'bibCounters','paid_race_10K'),{raceId:'paid_race',count:250}));
});

test('routePresets, immutable versions, and publishedRaceRoutes enforce owner scope and public/private isolation', async () => {
 await assertSucceeds(setDoc(doc(db('organizer'), 'routePresets', 'preset_1'), { id: 'preset_1', ownerUid: 'organizer', title: 'Course 1', archived: false }));
 await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'routePresets', 'preset_1')));
 await assertFails(getDoc(doc(db('runner'), 'routePresets', 'preset_1')));
 await assertSucceeds(setDoc(doc(db('organizer'), 'routePresets', 'preset_1', 'versions', 'v1'), { id: 'v1', presetId: 'preset_1', versionNumber: 1 }));
 await assertFails(updateDoc(doc(db('organizer'), 'routePresets', 'preset_1', 'versions', 'v1'), { versionNumber: 2 }));
 await assertSucceeds(setDoc(doc(db('organizer'), 'publishedRaceRoutes', 'pub_1'), { id: 'pub_1', status: 'published', raceId: 'race_a' }));
 await assertSucceeds(getDoc(doc(env.unauthenticatedContext().firestore(), 'publishedRaceRoutes', 'pub_1')));
});

test('superadmin bootstrap and system/meta claims allow owner repeatedly and reject non-owners', async () => {
  const ownerUid = 'kiahzeh_uid';
  const ownerEmail = 'kiahzeh@gmail.com';
  const ownerDb = env.authenticatedContext(ownerUid, { email: ownerEmail, email_verified: true }).firestore();
  const runnerDb = db('runner');

  await assertFails(setDoc(doc(runnerDb, 'system', 'meta'), { superAdminClaimed: true }));
  await assertFails(setDoc(doc(runnerDb, 'users', 'fake_admin'), {
    uid: 'fake_admin',
    email: 'fake@example.com',
    displayName: 'Fake Admin',
    role: 'superadmin',
    approved: true,
    createdAt: '2026-01-01',
  }));

  await assertSucceeds(setDoc(doc(ownerDb, 'system', 'meta'), { superAdminClaimed: true }, { merge: true }));
  await assertSucceeds(setDoc(doc(ownerDb, 'system', 'meta'), { superAdminClaimed: true }, { merge: true }));

  await assertSucceeds(setDoc(doc(ownerDb, 'users', ownerUid), {
    uid: ownerUid,
    email: ownerEmail,
    displayName: 'Platform Owner',
    role: 'superadmin',
    approved: true,
    createdAt: '2026-01-01',
  }));
});

test('bibClaimLocks is strictly backend-only and usernameIndex blocks unauthenticated/cross-user reads while allowing uniqueness checks', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const root = ctx.firestore();
    await setDoc(doc(root, 'bibClaimLocks', 'race_a_5-001'), { uid: 'runner', raceId: 'race_a', bibNumber: '5-001' });
    await setDoc(doc(root, 'usernameIndex', 'runner_handle'), { username: 'runner_handle', uid: 'runner', email: 'runner@example.com', createdAt: '2026-01-01' });
  });

  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'bibClaimLocks', 'race_a_5-001')));
  await assertFails(getDoc(doc(db('superadmin'), 'bibClaimLocks', 'race_a_5-001')));
  await assertFails(setDoc(doc(db('superadmin'), 'bibClaimLocks', 'race_a_5-999'), { uid: 'runner', raceId: 'race_a', bibNumber: '5-999' }));

  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'usernameIndex', 'alice')));
  await assertFails(getDocs(collection(db('superadmin'), 'usernameIndex')));
  await assertSucceeds(getDoc(doc(db('runner'), 'usernameIndex', 'available_handle_99')));
  await assertSucceeds(getDoc(doc(db('runner'), 'usernameIndex', 'runner_handle')));
  await assertFails(getDoc(doc(db('runner'), 'usernameIndex', 'alice')));
  await assertSucceeds(getDoc(doc(db('superadmin'), 'usernameIndex', 'alice')));
});

test('publishedRaceRoutes, raceRouteCatalog, routeJobs, and routeAudit enforce race scope and server-only activity writes', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const root = ctx.firestore();
    await setDoc(doc(root, 'publishedRaceRoutes', 'pub_private_a'), { id: 'pub_private_a', status: 'withdrawn', raceId: 'race_a' });
    await setDoc(doc(root, 'publishedRaceRoutes', 'pub_private_b'), { id: 'pub_private_b', status: 'superseded', raceId: 'race_b' });
    await setDoc(doc(root, 'raceRouteCatalog', 'race_b_10k'), { id: 'race_b_10k', status: 'published', raceId: 'race_b' });
    await setDoc(doc(root, 'routeJobs', 'job_a'), { id: 'job_a', raceId: 'race_a', ownerUid: 'organizer', status: 'queued' });
    await setDoc(doc(root, 'routeJobs', 'job_b'), { id: 'job_b', raceId: 'race_b', ownerUid: 'other', status: 'queued' });
    await setDoc(doc(root, 'routeAudit', 'audit_a'), { id: 'audit_a', raceId: 'race_a', actorUid: 'organizer', action: 'publish' });
    await setDoc(doc(root, 'routeAudit', 'audit_preset'), { id: 'audit_preset', presetId: 'preset_1', actorUid: 'other', action: 'edit' });
    await setDoc(doc(root, 'routeAudit', 'audit_b'), { id: 'audit_b', raceId: 'race_b', actorUid: 'other', action: 'publish' });
  });

  await assertFails(setDoc(doc(db('organizer'), 'publishedRaceRoutes', 'pub_wrong'), { id: 'pub_wrong', status: 'published', raceId: 'race_b' }));
  await assertFails(updateDoc(doc(db('organizer'), 'publishedRaceRoutes', 'pub_1'), { raceId: 'race_b' }));
  await assertSucceeds(setDoc(doc(db('organizer'), 'raceRouteCatalog', 'race_a_5k'), { id: 'race_a_5k', status: 'published', raceId: 'race_a' }));
  await assertFails(setDoc(doc(db('organizer'), 'raceRouteCatalog', 'race_b_5k'), { id: 'race_b_5k', status: 'published', raceId: 'race_b' }));
  await assertFails(updateDoc(doc(db('organizer'), 'raceRouteCatalog', 'race_b_10k'), { raceId: 'race_a' }));

  await assertSucceeds(getDoc(doc(db('organizer'), 'publishedRaceRoutes', 'pub_private_a')));
  await assertFails(getDoc(doc(db('organizer'), 'publishedRaceRoutes', 'pub_private_b')));
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'publishedRaceRoutes', 'pub_private_a')));

  await assertSucceeds(getDoc(doc(db('organizer'), 'routeJobs', 'job_a')));
  await assertFails(getDoc(doc(db('organizer'), 'routeJobs', 'job_b')));
  await assertSucceeds(getDoc(doc(db('organizer'), 'routeAudit', 'audit_a')));
  await assertSucceeds(getDoc(doc(db('organizer'), 'routeAudit', 'audit_preset')));
  await assertFails(getDoc(doc(db('organizer'), 'routeAudit', 'audit_b')));
  await assertSucceeds(getDoc(doc(db('superadmin'), 'routeAudit', 'audit_b')));
  await assertFails(getDoc(doc(db('runner'), 'routeAudit', 'audit_a')));

  await assertFails(setDoc(doc(db('organizer'), 'routeJobs', 'job_client'), { id: 'job_client', raceId: 'race_a', ownerUid: 'organizer' }));
  await assertFails(setDoc(doc(db('superadmin'), 'routeJobs', 'job_sa'), { id: 'job_sa', raceId: 'race_a', ownerUid: 'superadmin' }));
  await assertFails(setDoc(doc(db('organizer'), 'routeAudit', 'audit_client'), { id: 'audit_client', raceId: 'race_a', actorUid: 'organizer' }));
  await assertFails(setDoc(doc(db('superadmin'), 'routeAudit', 'audit_sa'), { id: 'audit_sa', raceId: 'race_a', actorUid: 'superadmin' }));
});

test('runner self-updates lock demographics after timing start or kit/chip assignment while allowing emergency/shirt edits', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const root = ctx.firestore();
    await setDoc(doc(root, 'races', 'race_lock_test'), {
      id: 'race_lock_test',
      createdBy: 'organizer',
      createdAt: '2026-01-01',
      name: 'Lock Test',
      date: '2026-12-01',
      registrationOpen: true,
      checkpoints: [],
      distances: [{ id: '5K', label: '5K', km: 5, price: 0 }, { id: '10K', label: '10K', km: 10, price: 0 }],
    });
    await setDoc(doc(root, 'runners', 'runner_race_lock_test'), {
      uid: 'runner',
      raceId: 'race_lock_test',
      fullName: 'Runner Initial',
      bibNumber: '5-001',
      distance: '5K',
      gender: 'male',
      age: 25,
      createdAt: '2026-01-01',
    });
  });

  await assertSucceeds(updateDoc(doc(db('runner'), 'runners', 'runner_race_lock_test'), { fullName: 'Runner Pre-Race', age: 26 }));

  await env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), 'races', 'race_lock_test'), { gunStartTime: '2026-12-01T05:00:00Z' }));
  await assertFails(updateDoc(doc(db('runner'), 'runners', 'runner_race_lock_test'), { fullName: 'Runner Cheating' }));
  await assertFails(updateDoc(doc(db('runner'), 'runners', 'runner_race_lock_test'), { gender: 'female' }));
  await assertFails(updateDoc(doc(db('runner'), 'runners', 'runner_race_lock_test'), { distance: '10K' }));
  await assertSucceeds(updateDoc(doc(db('runner'), 'runners', 'runner_race_lock_test'), {
    emergencyContactName: 'Jane Doe',
    emergencyContactPhone: '09171234567',
    shirtSize: 'M',
  }));
  await assertSucceeds(updateDoc(doc(db('organizer'), 'runners', 'runner_race_lock_test'), { fullName: 'Organizer Corrected' }));

  await env.withSecurityRulesDisabled(async (ctx) => {
    const root = ctx.firestore();
    await updateDoc(doc(root, 'races', 'race_lock_test'), { gunStartTime: '' });
    await updateDoc(doc(root, 'runners', 'runner_race_lock_test'), { kitClaimedAt: '2026-11-30T10:00:00Z' });
  });
  await assertFails(updateDoc(doc(db('runner'), 'runners', 'runner_race_lock_test'), { age: 29 }));
  await assertSucceeds(updateDoc(doc(db('runner'), 'runners', 'runner_race_lock_test'), { shirtSize: 'L' }));
});

test('bibCounters restricts runner self-registration to atomic +1 with runner doc while preserving staff bulk limits', async () => {
  const runnerOneDb = env.authenticatedContext('reg_u1', { email: 'reg1@example.com', email_verified: true }).firestore();
  const runnerTwoDb = env.authenticatedContext('reg_u2', { email: 'reg2@example.com', email_verified: true }).firestore();

  await env.withSecurityRulesDisabled(async (ctx) => {
    const root = ctx.firestore();
    for (const uid of ['reg_u1', 'reg_u2']) {
      await setDoc(doc(root, 'users', uid), { uid, role: 'runner', approved: true, email: `${uid}@example.com`, displayName: uid, createdAt: '2026-01-01' });
    }
    await setDoc(doc(root, 'races', 'race_bib_tx'), {
      id: 'race_bib_tx',
      createdBy: 'organizer',
      createdAt: '2026-01-01',
      name: 'Bib TX Race',
      date: '2026-12-01',
      registrationOpen: true,
      checkpoints: [],
      distances: [{ id: '5K', label: '5K', km: 5, price: 0 }],
    });
  });

  await assertFails(setDoc(doc(runnerOneDb, 'bibCounters', 'race_bib_tx_5K_solo'), { raceId: 'race_bib_tx', count: 1 }));
  await assertFails(runTransaction(runnerOneDb, async (tx) => {
    tx.set(doc(runnerOneDb, 'bibCounters', 'race_bib_tx_5K_solo'), { raceId: 'race_bib_tx', count: 2 });
    tx.set(doc(runnerOneDb, 'runners', 'reg_u1_race_bib_tx'), {
      uid: 'reg_u1', raceId: 'race_bib_tx', fullName: 'Reg One', bibNumber: '5-002', distance: '5K', gender: 'male', age: 25, createdAt: '2026-01-01',
    });
  }));

  await assertSucceeds(runTransaction(runnerOneDb, async (tx) => {
    tx.set(doc(runnerOneDb, 'bibCounters', 'race_bib_tx_5K_solo'), { raceId: 'race_bib_tx', count: 1 });
    tx.set(doc(runnerOneDb, 'runners', 'reg_u1_race_bib_tx'), {
      uid: 'reg_u1', raceId: 'race_bib_tx', fullName: 'Reg One', bibNumber: '5-001', distance: '5K', gender: 'male', age: 25, createdAt: '2026-01-01',
    });
  }));

  await assertFails(setDoc(doc(runnerOneDb, 'bibCounters', 'race_bib_tx_5K_solo'), { raceId: 'race_bib_tx', count: 2 }));

  await assertSucceeds(runTransaction(runnerTwoDb, async (tx) => {
    tx.set(doc(runnerTwoDb, 'bibCounters', 'race_bib_tx_5K_solo'), { raceId: 'race_bib_tx', count: 2 });
    tx.set(doc(runnerTwoDb, 'runners', 'reg_u2_race_bib_tx'), {
      uid: 'reg_u2', raceId: 'race_bib_tx', fullName: 'Reg Two', bibNumber: '5-002', distance: '5K', gender: 'female', age: 27, createdAt: '2026-01-01',
    });
  }));

  await assertSucceeds(setDoc(doc(db('organizer'), 'bibCounters', 'race_bib_tx_10K_solo'), { raceId: 'race_bib_tx', count: 500 }));
  await assertSucceeds(updateDoc(doc(db('organizer'), 'bibCounters', 'race_bib_tx_10K_solo'), { count: 1000 }));
});

test('chipReads, user profile URLs, large distance lists, and engraving orders enforce strict schema and bounds', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const root = ctx.firestore();
    await setDoc(doc(root, 'races', 'race_open_chip'), {
      id: 'race_open_chip',
      createdBy: 'organizer',
      createdAt: '2026-01-01',
      name: 'Open Chip Race',
      date: '2026-12-01',
      registrationOpen: true,
      manualPaymentEnabled: true,
      checkpoints: [],
      distances: Array.from({ length: 20 }, (_, idx) => ({
        id: `d${idx + 1}`,
        label: `${idx + 1}K`,
        km: idx + 1,
        price: idx === 19 ? 1500 : 0,
      })),
    });
  });

  const validChip = {
    id: 'read_1',
    raceId: 'race_open_chip',
    bibNumber: '5-001',
    chipId: 'E200001234',
    checkpointId: 'start',
    timestamp: '2026-12-01T05:00:00Z',
    source: 'rfid-bridge',
    recordedBy: 'organizer',
    createdAt: '2026-12-01T05:00:00Z',
    bridgeEventId: 'evt_1',
    antenna: 4,
    readerSequence: 12,
    monotonicTicks: '123456',
    monotonicFrequency: '10000000',
    clockSource: 'bridge-receipt',
  };
  await assertSucceeds(setDoc(doc(db('organizer'), 'chipReads', 'read_1'), validChip));
  await assertFails(setDoc(doc(db('organizer'), 'chipReads', 'read_extra'), { ...validChip, id: 'read_extra', extraField: 'nope' }));
  await assertFails(setDoc(doc(db('organizer'), 'chipReads', 'read_bad_ant'), { ...validChip, id: 'read_bad_ant', antenna: 9 }));

  await assertSucceeds(updateDoc(doc(db('runner'), 'users', 'runner'), {
    photoURL: 'data:image/jpeg;base64,abc123==',
    coverURL: 'https://storage.googleapis.com/bucket/cover.jpg',
    socialLink: 'https://strava.com/athletes/1',
  }));
  await assertFails(updateDoc(doc(db('runner'), 'users', 'runner'), { photoURL: 'javascript:alert(1)' }));
  await assertFails(updateDoc(doc(db('runner'), 'users', 'runner'), { coverURL: 'data:image/svg+xml;base64,PHN2Zz4=' }));
  await assertFails(updateDoc(doc(db('runner'), 'users', 'runner'), { socialLink: 'javascript:alert(1)' }));
  await assertFails(updateDoc(doc(db('runner'), 'users', 'runner'), { socialLink: 'https://example.com/<script>' }));

  const u15Db = env.authenticatedContext('dist_u15', { email: 'dist15@example.com', email_verified: true }).firestore();
  const u15PaidDb = env.authenticatedContext('dist_u15_paid', { email: 'dist15p@example.com', email_verified: true }).firestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const root = ctx.firestore();
    await setDoc(doc(root, 'users', 'dist_u15'), { uid: 'dist_u15', role: 'runner', approved: true, email: 'dist15@example.com', displayName: 'U15', createdAt: '2026-01-01' });
    await setDoc(doc(root, 'users', 'dist_u15_paid'), { uid: 'dist_u15_paid', role: 'runner', approved: true, email: 'dist15p@example.com', displayName: 'U15P', createdAt: '2026-01-01' });
  });

  await assertFails(setDoc(doc(u15Db, 'runners', 'dist_u15_race_open_chip'), {
    uid: 'dist_u15', raceId: 'race_open_chip', fullName: 'Unknown Dist', bibNumber: '99-001', distance: 'FAKE_FREE', gender: 'male', age: 25, createdAt: '2026-01-01',
  }));
  await assertFails(setDoc(doc(u15Db, 'runners', 'dist_u15_race_open_chip'), {
    uid: 'dist_u15', raceId: 'race_open_chip', fullName: 'Paid Bypass', bibNumber: '20-001', distance: '20K', gender: 'male', age: 25, createdAt: '2026-01-01',
  }));
  await assertSucceeds(setDoc(doc(u15Db, 'runners', 'dist_u15_race_open_chip'), {
    uid: 'dist_u15', raceId: 'race_open_chip', fullName: 'Free Index 18', bibNumber: '19-001', distance: '19K', gender: 'male', age: 25, createdAt: '2026-01-01',
  }));
  await assertFails(setDoc(doc(u15PaidDb, 'runners', 'dist_u15_paid_race_open_chip'), {
    uid: 'dist_u15_paid', raceId: 'race_open_chip', fullName: 'Underpay', bibNumber: '20-002', distance: '20K', gender: 'female', age: 25, createdAt: '2026-01-01',
    paymentStatus: 'pending', paymentMethod: 'manual', paymentAmount: 100, paymentReference: 'REF-1234',
  }));
  await assertSucceeds(setDoc(doc(u15PaidDb, 'runners', 'dist_u15_paid_race_open_chip'), {
    uid: 'dist_u15_paid', raceId: 'race_open_chip', fullName: 'Full Pay', bibNumber: '20-002', distance: '20K', gender: 'female', age: 25, createdAt: '2026-01-01',
    paymentStatus: 'pending', paymentMethod: 'manual', paymentAmount: 1500, paymentReference: 'REF-1234',
  }));

  await assertSucceeds(setDoc(doc(db('runner'), 'orders', 'ORD1'), {
    id: 'ORD1', ownerUid: 'runner', runnerName: 'Runner', bibNumber: '5-001', distance: '5K', finishingTime: '00:20:00.1234567', status: 'queued', createdAt: '2026-01-01', updatedAt: '2026-01-01',
  }));
  await assertFails(setDoc(doc(db('runner'), 'orders', 'ORD2'), {
    id: 'ORD2', ownerUid: 'runner', runnerName: 'Runner', bibNumber: '5-001', distance: '5K', finishingTime: '00:20:00', status: 'queued', createdAt: '2026-01-01', updatedAt: '2026-01-01', extraHack: true,
  }));
  await assertFails(setDoc(doc(db('runner'), 'orders', 'ORD3'), {
    id: 'ORD3', ownerUid: 'runner', runnerName: 'Runner', bibNumber: '5-001', distance: '5K', finishingTime: '0'.repeat(33), status: 'queued', createdAt: '2026-01-01', updatedAt: '2026-01-01',
  }));
});

test('users/{uid} enforces safe bounds for Milestone 1-5 profile fields and organizer cannot access badges/clubs permissions', async () => {
  await assertSucceeds(updateDoc(doc(db('runner'), 'users', 'runner'), {
    weightKg: 68,
    heightCm: 172,
    onboardingSteps: ['welcome'],
    primaryClubId: '',
    allowMessageRequests: true,
  }));
  await assertSucceeds(updateDoc(doc(db('runner'), 'users', 'runner'), {
    weightKg: null,
    heightCm: null,
    onboardingSteps: null,
    primaryClubId: 'club_manila_01',
    allowMessageRequests: false,
  }));

  await assertFails(updateDoc(doc(db('runner'), 'users', 'runner'), { weightKg: 0 }));
  await assertFails(updateDoc(doc(db('runner'), 'users', 'runner'), { weightKg: -5 }));
  await assertFails(updateDoc(doc(db('runner'), 'users', 'runner'), { weightKg: 24.9 }));
  await assertFails(updateDoc(doc(db('runner'), 'users', 'runner'), { weightKg: 250.1 }));
  await assertFails(updateDoc(doc(db('runner'), 'users', 'runner'), { weightKg: 251 }));
  await assertFails(updateDoc(doc(db('runner'), 'users', 'runner'), { weightKg: Number.NaN }));
  await assertFails(updateDoc(doc(db('runner'), 'users', 'runner'), { weightKg: '68' }));
  await assertFails(updateDoc(doc(db('runner'), 'users', 'runner'), { heightCm: 79 }));
  await assertFails(updateDoc(doc(db('runner'), 'users', 'runner'), { heightCm: 251 }));
  await assertFails(updateDoc(doc(db('runner'), 'users', 'runner'), { heightCm: Number.NaN }));
  await assertFails(updateDoc(doc(db('runner'), 'users', 'runner'), { onboardingSteps: Array(11).fill('welcome') }));
  await assertFails(updateDoc(doc(db('runner'), 'users', 'runner'), { onboardingSteps: ['a'.repeat(41)] }));
  await assertFails(updateDoc(doc(db('runner'), 'users', 'runner'), { onboardingSteps: [123] }));
  await assertFails(updateDoc(doc(db('runner'), 'users', 'runner'), { onboardingSteps: ['bad space'] }));
  await assertFails(updateDoc(doc(db('runner'), 'users', 'runner'), { primaryClubId: '../bad' }));
  await assertFails(updateDoc(doc(db('runner'), 'users', 'runner'), { primaryClubId: 'a'.repeat(65) }));
  await assertFails(updateDoc(doc(db('runner'), 'users', 'runner'), { allowMessageRequests: 'yes' }));
  await assertFails(updateDoc(doc(db('runner'), 'users', 'runner'), { extraField: 'polluted' }));

  const authGateFresh = env.authenticatedContext('auth_gate_runner', { email: 'authgate@example.com', email_verified: true }).firestore();
  await assertSucceeds(runTransaction(authGateFresh, async (tx) => {
    tx.set(doc(authGateFresh, 'users', 'auth_gate_runner'), {
      uid: 'auth_gate_runner',
      email: 'authgate@example.com',
      displayName: 'Auth Gate Runner',
      username: 'auth_gate_runner',
      role: 'runner',
      approved: true,
      createdAt: '2026-11-24T00:00:00Z',
      over13Confirmed: true,
      termsAcceptedAt: '2026-11-24T00:00:00Z',
      marketingOptIn: false,
    });
    tx.set(doc(authGateFresh, 'usernameIndex', 'auth_gate_runner'), {
      username: 'auth_gate_runner',
      uid: 'auth_gate_runner',
      email: 'authgate@example.com',
      createdAt: '2026-11-24T00:00:00Z',
    });
  }));
  await assertSucceeds(updateDoc(doc(authGateFresh, 'users', 'auth_gate_runner'), {
    displayName: 'Auth Gate Runner Updated',
    nickname: 'AG',
    photoURL: 'data:image/jpeg;base64,abc123==',
    coverURL: 'https://storage.googleapis.com/bucket/cover.jpg',
    coverPreset: 'crimson-track',
    bio: 'Manila road & trail runner.',
    location: 'Quezon City, PH',
    runClub: 'Legacy Run Club',
    favoriteDistance: '21K',
    socialLink: 'https://strava.com/athletes/99',
    emergencyContactName: 'Juan Dela Cruz',
    emergencyContactPhone: '09171234567',
    shirtSize: 'M',
    medicalNotes: 'None',
    marketingOptIn: true,
    marketingUpdatedAt: '2026-11-24T01:00:00Z',
    weightKg: 68.5,
    heightCm: 172.5,
    onboardingSteps: ['welcome', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 's10'],
    primaryClubId: 'club_manila_01',
    allowMessageRequests: true,
  }));

  const rogueFresh = env.authenticatedContext('rogue_runner', { email: 'rogue@example.com', email_verified: true }).firestore();
  await assertFails(setDoc(doc(rogueFresh, 'users', 'rogue_runner'), {
    uid: 'rogue_runner',
    email: 'rogue@example.com',
    displayName: 'Rogue',
    role: 'runner',
    approved: true,
    createdAt: '2026-10-28',
    weightKg: 0,
  }));
  await assertFails(setDoc(doc(rogueFresh, 'users', 'rogue_runner'), {
    uid: 'rogue_runner',
    email: 'rogue@example.com',
    displayName: 'Rogue',
    role: 'runner',
    approved: true,
    createdAt: '2026-10-28',
    extraField: 'polluted',
  }));

  const organizerAccess = await getDoc(doc(db('organizer'), 'userAccess', 'organizer'));
  assert.equal(organizerAccess.exists(), true);
  assert.equal(organizerAccess.data().permissions['badges.manage'], false);
  assert.equal(organizerAccess.data().permissions['clubs.manage'], false);
  assert.equal(policy.can({ uid: 'organizer', role: 'organizer', approved: true }, organizerAccess.data(), 'badges.manage'), false);
  assert.equal(policy.can({ uid: 'organizer', role: 'organizer', approved: true }, organizerAccess.data(), 'clubs.manage'), false);
});

test('compiled firestore.rules helpers enforce organizer exclusions and badge/club view dependencies', async () => {
  const baseRules = fs.readFileSync('firestore.rules', 'utf8');
  const probeRules = baseRules.replace(
    /\r?\n\s*\}\s*\}\s*$/,
    '\n    match /_rbacProbe/{action} {\n      allow read: if permission(action);\n    }\n  }\n}\n',
  );
  assert.notEqual(probeRules, baseRules);

  const probeEnv = await initializeTestEnvironment({
    projectId: 'demo-racepulse-rbac-probe',
    firestore: { host: '127.0.0.1', port: 8080, rules: probeRules },
  });
  try {
    await probeEnv.withSecurityRulesDisabled(async (ctx) => {
      const root = ctx.firestore();
      await setDoc(doc(root, 'users', 'org_legacy'), { uid: 'org_legacy', role: 'organizer', approved: true, email: 'org_legacy@example.com', displayName: 'Org Legacy', createdAt: '2026-01-01' });
      await setDoc(doc(root, 'userAccess', 'org_legacy'), { status: 'active', scope: 'owned-assigned', raceIds: [], overrides: {}, permissions: { 'race.view': true } });

      await setDoc(doc(root, 'users', 'org_dep_bypass'), { uid: 'org_dep_bypass', role: 'organizer', approved: true, email: 'org_dep@example.com', displayName: 'Org Dep', createdAt: '2026-01-01' });
      await setDoc(doc(root, 'userAccess', 'org_dep_bypass'), {
        status: 'active',
        scope: 'owned-assigned',
        raceIds: [],
        overrides: { 'badges.manage': true, 'badges.grant': true, 'clubs.manage': true },
        permissions: { 'race.view': true },
      });

      await setDoc(doc(root, 'users', 'org_badges_ok'), { uid: 'org_badges_ok', role: 'organizer', approved: true, email: 'org_ok@example.com', displayName: 'Org Ok', createdAt: '2026-01-01' });
      await setDoc(doc(root, 'userAccess', 'org_badges_ok'), {
        status: 'active',
        scope: 'owned-assigned',
        raceIds: [],
        overrides: { 'badges.view': true, 'badges.manage': true },
        permissions: { 'race.view': true },
      });

      await setDoc(doc(root, 'users', 'admin_legacy'), { uid: 'admin_legacy', role: 'admin', approved: true, email: 'admin_legacy@example.com', displayName: 'Admin Legacy', createdAt: '2026-01-01' });
      await setDoc(doc(root, 'userAccess', 'admin_legacy'), { status: 'active', scope: 'all', raceIds: [], overrides: {}, permissions: { 'race.view': true } });

      await setDoc(doc(root, 'users', 'admin_view_off'), { uid: 'admin_view_off', role: 'admin', approved: true, email: 'admin_off@example.com', displayName: 'Admin Off', createdAt: '2026-01-01' });
      await setDoc(doc(root, 'userAccess', 'admin_view_off'), {
        status: 'active',
        scope: 'all',
        raceIds: [],
        overrides: { 'badges.view': false, 'clubs.view': false, 'personal.social': false },
        permissions: { 'race.view': true },
      });
    });

    const probeDb = (uid) => probeEnv.authenticatedContext(uid, { email: `${uid}@example.com`, email_verified: true }).firestore();

    for (const blocked of ['badges.view', 'badges.manage', 'badges.grant', 'clubs.view', 'clubs.manage', 'moderation.manage']) {
      await assertFails(getDoc(doc(probeDb('org_legacy'), '_rbacProbe', blocked)));
    }
    for (const personalKey of ['personal.record', 'personal.social', 'personal.clubs', 'personal.inbox']) {
      await assertSucceeds(getDoc(doc(probeDb('org_legacy'), '_rbacProbe', personalKey)));
    }

    await assertFails(getDoc(doc(probeDb('org_dep_bypass'), '_rbacProbe', 'badges.manage')));
    await assertFails(getDoc(doc(probeDb('org_dep_bypass'), '_rbacProbe', 'badges.grant')));
    await assertFails(getDoc(doc(probeDb('org_dep_bypass'), '_rbacProbe', 'clubs.manage')));

    await assertSucceeds(getDoc(doc(probeDb('org_badges_ok'), '_rbacProbe', 'badges.manage')));

    for (const adminAllowed of ['badges.view', 'badges.manage', 'badges.grant', 'clubs.view', 'clubs.manage', 'moderation.manage', 'personal.record', 'personal.social', 'personal.clubs', 'personal.inbox']) {
      await assertSucceeds(getDoc(doc(probeDb('admin_legacy'), '_rbacProbe', adminAllowed)));
    }

    await assertFails(getDoc(doc(probeDb('admin_view_off'), '_rbacProbe', 'badges.manage')));
    await assertFails(getDoc(doc(probeDb('admin_view_off'), '_rbacProbe', 'badges.grant')));
    await assertFails(getDoc(doc(probeDb('admin_view_off'), '_rbacProbe', 'clubs.manage')));
    await assertFails(getDoc(doc(probeDb('admin_view_off'), '_rbacProbe', 'personal.social')));
    await assertSucceeds(getDoc(doc(probeDb('admin_view_off'), '_rbacProbe', 'personal.record')));
  } finally {
    await probeEnv.cleanup();
  }
});

test('recordedRuns and communityIdempotency enforce owner, friend, public, superadmin, and server-only write gates', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const root = ctx.firestore();
    for (const uid of ['run_owner', 'run_friend', 'run_stranger']) {
      await setDoc(doc(root, 'users', uid), {
        uid,
        role: 'runner',
        approved: true,
        email: `${uid}@example.com`,
        displayName: uid,
        createdAt: '2026-11-24',
      });
    }
    await setDoc(doc(root, 'friendships', 'run_owner_run_friend'), {
      fromUid: 'run_owner',
      toUid: 'run_friend',
      members: ['run_owner', 'run_friend'],
      createdAt: '2026-11-24',
    });
    const baseRun = {
      uid: 'run_owner',
      mode: 'free',
      title: 'Morning 5K',
      startedAt: '2026-11-24T06:00:00Z',
      finishedAt: '2026-11-24T06:25:00Z',
      elapsedTimeMs: 1500000,
      movingTimeMs: 1500000,
      distanceM: 5000,
      verificationStatus: 'verified',
      verificationFlags: [],
      createdAt: '2026-11-24T06:25:00Z',
    };
    await setDoc(doc(root, 'recordedRuns', 'run_private'), { ...baseRun, runId: 'run_private', privacy: 'private' });
    await setDoc(doc(root, 'recordedRuns', 'run_friends'), { ...baseRun, runId: 'run_friends', privacy: 'friends' });
    await setDoc(doc(root, 'recordedRuns', 'run_public'), { ...baseRun, runId: 'run_public', privacy: 'public' });
    await setDoc(doc(root, 'communityIdempotency', 'run_owner_req1'), {
      digest: 'abc',
      response: { ok: true },
      createdAt: '2026-11-24T06:25:00Z',
    });
  });

  const anonDb = env.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(anonDb, 'recordedRuns', 'run_public')));
  await assertFails(getDoc(doc(anonDb, 'recordedRuns', 'run_friends')));
  await assertFails(getDoc(doc(anonDb, 'recordedRuns', 'run_private')));
  await assertFails(getDoc(doc(anonDb, 'communityIdempotency', 'run_owner_req1')));

  // Owner can read all own runs (including query) but cannot create/update/delete via client SDK
  await assertSucceeds(getDoc(doc(db('run_owner'), 'recordedRuns', 'run_private')));
  await assertSucceeds(getDoc(doc(db('run_owner'), 'recordedRuns', 'run_friends')));
  await assertSucceeds(getDoc(doc(db('run_owner'), 'recordedRuns', 'run_public')));
  await assertSucceeds(getDocs(query(collection(db('run_owner'), 'recordedRuns'), where('uid', '==', 'run_owner'))));
  await assertFails(setDoc(doc(db('run_owner'), 'recordedRuns', 'run_forged'), { runId: 'run_forged', uid: 'run_owner', privacy: 'public' }));
  await assertFails(updateDoc(doc(db('run_owner'), 'recordedRuns', 'run_private'), { title: 'Tampered' }));
  await assertFails(deleteDoc(doc(db('run_owner'), 'recordedRuns', 'run_private')));

  // Superadmin can read all runs, still cannot write via client SDK
  await assertSucceeds(getDoc(doc(db('superadmin'), 'recordedRuns', 'run_private')));
  await assertSucceeds(getDoc(doc(db('superadmin'), 'recordedRuns', 'run_friends')));
  await assertSucceeds(getDoc(doc(db('superadmin'), 'recordedRuns', 'run_public')));
  await assertFails(setDoc(doc(db('superadmin'), 'recordedRuns', 'run_sa_forged'), { runId: 'run_sa_forged', uid: 'superadmin', privacy: 'public' }));
  await assertFails(updateDoc(doc(db('superadmin'), 'recordedRuns', 'run_private'), { verificationStatus: 'verified' }));
  await assertFails(deleteDoc(doc(db('superadmin'), 'recordedRuns', 'run_private')));

  // Friend can read public & friends runs via isFriendOf, not private
  await assertSucceeds(getDoc(doc(db('run_friend'), 'recordedRuns', 'run_public')));
  await assertSucceeds(getDoc(doc(db('run_friend'), 'recordedRuns', 'run_friends')));
  await assertFails(getDoc(doc(db('run_friend'), 'recordedRuns', 'run_private')));

  // Non-friend signed-in user can read public, not friends or private
  await assertSucceeds(getDoc(doc(db('run_stranger'), 'recordedRuns', 'run_public')));
  await assertFails(getDoc(doc(db('run_stranger'), 'recordedRuns', 'run_friends')));
  await assertFails(getDoc(doc(db('run_stranger'), 'recordedRuns', 'run_private')));

  // communityIdempotency is completely locked from client reads and writes
  await assertFails(getDoc(doc(db('run_owner'), 'communityIdempotency', 'run_owner_req1')));
  await assertFails(getDoc(doc(db('superadmin'), 'communityIdempotency', 'run_owner_req1')));
  await assertFails(setDoc(doc(db('run_owner'), 'communityIdempotency', 'run_owner_req2'), { digest: 'x' }));
  await assertFails(setDoc(doc(db('superadmin'), 'communityIdempotency', 'run_owner_req2'), { digest: 'x' }));
});

test('badges, userBadges, xpEvents, and athleteProgression enforce RBAC read scopes and server-only writes', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const root = ctx.firestore();
    const makeAccess = (user, overrides = {}, extra = {}) => {
      const state = policy.accessFor(user, { overrides, ...extra });
      state.permissions = Object.fromEntries(policy.keys.map((key) => [key, policy.can(user, state, key)]));
      return state;
    };

    const fixtures = [
      { uid: 'badge_owner', role: 'runner', approved: true },
      { uid: 'badge_owner_removed', role: 'runner', approved: true },
      { uid: 'badge_friend_fwd', role: 'runner', approved: true },
      { uid: 'badge_friend_rev', role: 'runner', approved: true },
      { uid: 'badge_stranger', role: 'runner', approved: true },
      { uid: 'badge_org_default', role: 'organizer', approved: true },
      { uid: 'badge_org_granted', role: 'organizer', approved: true, overrides: { 'badges.view': true } },
      { uid: 'badge_org_pending_granted', role: 'organizer', approved: false, overrides: { 'badges.view': true } },
      { uid: 'badge_admin_default', role: 'admin', approved: true },
      { uid: 'badge_admin_revoked', role: 'admin', approved: true, overrides: { 'badges.view': false } },
      { uid: 'badge_admin_suspended', role: 'admin', approved: true, extra: { status: 'suspended' } },
      { uid: 'badge_sa_active', role: 'superadmin', approved: true },
      { uid: 'badge_sa_suspended', role: 'superadmin', approved: true, extra: { status: 'suspended' } },
      { uid: 'badge_sa_removed', role: 'superadmin', approved: true },
    ];

    for (const entry of fixtures) {
      const user = {
        uid: entry.uid,
        role: entry.role,
        approved: entry.approved,
        email: `${entry.uid}@example.com`,
        displayName: entry.uid,
        createdAt: '2026-11-25',
      };
      await setDoc(doc(root, 'users', entry.uid), user);
      await setDoc(doc(root, 'userAccess', entry.uid), makeAccess(user, entry.overrides, entry.extra));
    }

    // Legacy admin omitting badges.view in permissions and admin with no userAccess document
    await setDoc(doc(root, 'users', 'badge_admin_legacy'), {
      uid: 'badge_admin_legacy',
      role: 'admin',
      approved: true,
      email: 'badge_admin_legacy@example.com',
      displayName: 'Legacy Admin',
      createdAt: '2026-11-25',
    });
    await setDoc(doc(root, 'userAccess', 'badge_admin_legacy'), {
      status: 'active',
      scope: 'all',
      raceIds: [],
      overrides: {},
      permissions: { 'race.view': true },
    });
    await setDoc(doc(root, 'users', 'badge_admin_no_access'), {
      uid: 'badge_admin_no_access',
      role: 'admin',
      approved: true,
      email: 'badge_admin_no_access@example.com',
      displayName: 'No Access Doc Admin',
      createdAt: '2026-11-25',
    });

    // Removed account tombstones
    await setDoc(doc(root, 'removedAccounts', 'badge_owner_removed'), {
      uid: 'badge_owner_removed',
      removedAt: '2026-11-25T00:00:00Z',
    });
    await setDoc(doc(root, 'removedAccounts', 'badge_sa_removed'), {
      uid: 'badge_sa_removed',
      removedAt: '2026-11-25T00:00:00Z',
    });

    // Friendships in both directions
    await setDoc(doc(root, 'friendships', 'badge_friend_fwd_badge_owner'), {
      fromUid: 'badge_friend_fwd',
      toUid: 'badge_owner',
      members: ['badge_friend_fwd', 'badge_owner'],
      createdAt: '2026-11-25',
    });
    await setDoc(doc(root, 'friendships', 'badge_owner_badge_friend_rev'), {
      fromUid: 'badge_owner',
      toUid: 'badge_friend_rev',
      members: ['badge_owner', 'badge_friend_rev'],
      createdAt: '2026-11-25',
    });

    // Badge Studio & XP Progression documents
    await setDoc(doc(root, 'badges', 'welcome_pacer'), {
      badgeId: 'welcome_pacer',
      name: 'First Stride',
      description: 'Welcome to RacePulsePH.',
      tier: 'common',
      category: 'onboarding',
      artworkType: 'emblem',
      emblemId: 'sunrise-burst',
      artworkUrl: '',
      borderStyle: 'solid-ring',
      primaryColor: '#DC2626',
      secondaryColor: '#F59E0B',
      animationEffect: 'none',
      xpReward: 100,
      rule: { type: 'welcome' },
      hiddenUntilEarned: false,
      status: 'active',
      sortOrder: 10,
      createdAt: '2026-11-25T00:00:00Z',
      createdBy: 'badge_sa_active',
      updatedAt: '2026-11-25T00:00:00Z',
      updatedBy: 'badge_sa_active',
    });

    await setDoc(doc(root, 'userBadges', 'badge_owner_welcome_pacer'), {
      id: 'badge_owner_welcome_pacer',
      uid: 'badge_owner',
      badgeId: 'welcome_pacer',
      badgeName: 'First Stride',
      tier: 'common',
      xpAwarded: 100,
      awardedAt: '2026-11-25T00:00:00Z',
      awardedBy: 'system',
      source: 'auto',
      seenAt: null,
    });
    await setDoc(doc(root, 'userBadges', 'badge_owner_removed_welcome_pacer'), {
      id: 'badge_owner_removed_welcome_pacer',
      uid: 'badge_owner_removed',
      badgeId: 'welcome_pacer',
      badgeName: 'First Stride',
      tier: 'common',
      xpAwarded: 100,
      awardedAt: '2026-11-25T00:00:00Z',
      awardedBy: 'system',
      source: 'auto',
      seenAt: null,
    });

    await setDoc(doc(root, 'xpEvents', 'xp_owner_1'), {
      id: 'xp_owner_1',
      uid: 'badge_owner',
      sourceType: 'badge_unlock',
      sourceId: 'welcome_pacer',
      amount: 100,
      description: 'Unlocked First Stride',
      createdAt: '2026-11-25T00:00:00Z',
    });
    await setDoc(doc(root, 'xpEvents', 'xp_removed_1'), {
      id: 'xp_removed_1',
      uid: 'badge_owner_removed',
      sourceType: 'badge_unlock',
      sourceId: 'welcome_pacer',
      amount: 100,
      description: 'Unlocked First Stride',
      createdAt: '2026-11-25T00:00:00Z',
    });

    await setDoc(doc(root, 'athleteProgression', 'badge_owner'), {
      uid: 'badge_owner',
      totalXp: 100,
      level: 2,
      currentLevelXp: 100,
      nextLevelXp: 300,
      rankTitle: 'Pacer',
      badgesEarnedCount: 1,
      runStreakWeeks: 1,
      runStreakGraceRemaining: 0,
      updatedAt: '2026-11-25T00:00:00Z',
    });
    await setDoc(doc(root, 'athleteProgression', 'badge_owner_removed'), {
      uid: 'badge_owner_removed',
      totalXp: 100,
      level: 2,
      currentLevelXp: 100,
      nextLevelXp: 300,
      rankTitle: 'Pacer',
      badgesEarnedCount: 1,
      runStreakWeeks: 1,
      runStreakGraceRemaining: 0,
      updatedAt: '2026-11-25T00:00:00Z',
    });
  });

  const anonDb = env.unauthenticatedContext().firestore();
  const unverifiedNoDocDb = env.authenticatedContext('unverified_no_doc', { email: 'unv@example.com', email_verified: false }).firestore();
  const unverifiedFriendRevDb = env.authenticatedContext('badge_friend_rev', { email: 'badge_friend_rev@example.com', email_verified: false }).firestore();

  // 1. badges/{badgeId}: active signed-in users can get/list; unauthenticated, unverified-without-doc, and removed denied; writes denied for all
  await assertFails(getDoc(doc(anonDb, 'badges', 'welcome_pacer')));
  await assertFails(getDocs(collection(anonDb, 'badges')));
  await assertFails(getDoc(doc(unverifiedNoDocDb, 'badges', 'welcome_pacer')));
  await assertFails(getDocs(collection(unverifiedNoDocDb, 'badges')));
  await assertFails(getDoc(doc(db('badge_owner_removed'), 'badges', 'welcome_pacer')));
  await assertFails(getDocs(collection(db('badge_owner_removed'), 'badges')));
  await assertFails(getDoc(doc(db('badge_sa_removed'), 'badges', 'welcome_pacer')));

  for (const uid of ['badge_owner', 'badge_stranger', 'badge_org_default', 'badge_admin_default', 'badge_sa_active']) {
    await assertSucceeds(getDoc(doc(db(uid), 'badges', 'welcome_pacer')));
    await assertSucceeds(getDocs(collection(db(uid), 'badges')));
    await assertSucceeds(getDocs(query(collection(db(uid), 'badges'), where('status', '==', 'active'))));
    await assertSucceeds(getDocs(query(collection(db(uid), 'badges'), orderBy('sortOrder', 'asc'))));
  }
  for (const uid of ['badge_owner', 'badge_org_default', 'badge_admin_default', 'badge_sa_active']) {
    await assertFails(setDoc(doc(db(uid), 'badges', 'forged_badge'), { badgeId: 'forged_badge', name: 'Forged' }));
    await assertFails(updateDoc(doc(db(uid), 'badges', 'welcome_pacer'), { xpReward: 999999 }));
    await assertFails(deleteDoc(doc(db(uid), 'badges', 'welcome_pacer')));
  }

  // 2. userBadges/{docId}: owner, friend, admin (badges.view), superadmin can read; non-friend, default organizer, unauth, removed denied; writes denied
  await assertFails(getDoc(doc(anonDb, 'userBadges', 'badge_owner_welcome_pacer')));
  await assertFails(getDocs(collection(anonDb, 'userBadges')));
  await assertFails(getDoc(doc(unverifiedNoDocDb, 'userBadges', 'badge_owner_welcome_pacer')));
  await assertFails(getDoc(doc(db('badge_owner_removed'), 'userBadges', 'badge_owner_removed_welcome_pacer')));
  await assertFails(getDoc(doc(db('badge_sa_removed'), 'userBadges', 'badge_owner_welcome_pacer')));
  await assertFails(getDoc(doc(db('badge_stranger'), 'userBadges', 'badge_owner_welcome_pacer')));
  await assertFails(getDoc(doc(db('runner'), 'userBadges', 'badge_owner_welcome_pacer')));
  await assertFails(getDocs(query(collection(db('badge_stranger'), 'userBadges'), where('uid', '==', 'badge_owner'))));
  await assertFails(getDoc(doc(db('badge_org_default'), 'userBadges', 'badge_owner_welcome_pacer')));
  await assertFails(getDoc(doc(db('organizer'), 'userBadges', 'badge_owner_welcome_pacer')));
  await assertFails(getDocs(collection(db('badge_org_default'), 'userBadges')));
  await assertFails(getDoc(doc(db('badge_org_pending_granted'), 'userBadges', 'badge_owner_welcome_pacer')));
  await assertFails(getDoc(doc(db('badge_admin_revoked'), 'userBadges', 'badge_owner_welcome_pacer')));
  await assertFails(getDocs(collection(db('badge_admin_revoked'), 'userBadges')));
  await assertFails(getDoc(doc(db('badge_admin_suspended'), 'userBadges', 'badge_owner_welcome_pacer')));
  await assertFails(getDoc(doc(db('badge_sa_suspended'), 'userBadges', 'badge_owner_welcome_pacer')));
  await assertFails(getDocs(collection(db('badge_owner'), 'userBadges')));
  await assertFails(getDocs(collection(db('badge_friend_fwd'), 'userBadges')));

  await assertSucceeds(getDoc(doc(db('badge_owner'), 'userBadges', 'badge_owner_welcome_pacer')));
  await assertSucceeds(getDocs(query(collection(db('badge_owner'), 'userBadges'), where('uid', '==', 'badge_owner'))));
  await assertSucceeds(getDoc(doc(db('badge_friend_fwd'), 'userBadges', 'badge_owner_welcome_pacer')));
  await assertSucceeds(getDoc(doc(db('badge_friend_rev'), 'userBadges', 'badge_owner_welcome_pacer')));
  await assertSucceeds(getDoc(doc(unverifiedFriendRevDb, 'userBadges', 'badge_owner_welcome_pacer')));
  await assertSucceeds(getDocs(query(collection(db('badge_friend_fwd'), 'userBadges'), where('uid', '==', 'badge_owner'))));
  await assertSucceeds(getDocs(query(collection(db('badge_friend_rev'), 'userBadges'), where('uid', '==', 'badge_owner'))));
  await assertSucceeds(getDoc(doc(db('badge_org_granted'), 'userBadges', 'badge_owner_welcome_pacer')));
  for (const adminUid of ['badge_admin_default', 'badge_admin_legacy', 'badge_admin_no_access', 'badge_sa_active']) {
    await assertSucceeds(getDoc(doc(db(adminUid), 'userBadges', 'badge_owner_welcome_pacer')));
    await assertSucceeds(getDocs(collection(db(adminUid), 'userBadges')));
    await assertSucceeds(getDocs(query(collection(db(adminUid), 'userBadges'), where('uid', '==', 'badge_owner'))));
  }
  for (const uid of ['badge_owner', 'badge_friend_fwd', 'badge_admin_default', 'badge_sa_active']) {
    await assertFails(setDoc(doc(db(uid), 'userBadges', 'badge_owner_forged'), { id: 'badge_owner_forged', uid: 'badge_owner', badgeId: 'welcome_pacer' }));
    await assertFails(updateDoc(doc(db(uid), 'userBadges', 'badge_owner_welcome_pacer'), { seenAt: '2026-11-25T01:00:00Z' }));
    await assertFails(deleteDoc(doc(db(uid), 'userBadges', 'badge_owner_welcome_pacer')));
  }

  // 3. xpEvents/{eventId}: ONLY owner or isSuperAdmin() can read; friends, organizers, admins, strangers, removed denied; writes denied
  await assertFails(getDoc(doc(anonDb, 'xpEvents', 'xp_owner_1')));
  await assertFails(getDocs(collection(anonDb, 'xpEvents')));
  await assertFails(getDoc(doc(unverifiedNoDocDb, 'xpEvents', 'xp_owner_1')));
  await assertFails(getDoc(doc(db('badge_owner_removed'), 'xpEvents', 'xp_removed_1')));
  await assertFails(getDoc(doc(db('badge_sa_removed'), 'xpEvents', 'xp_owner_1')));
  await assertFails(getDoc(doc(db('badge_sa_suspended'), 'xpEvents', 'xp_owner_1')));
  await assertFails(getDoc(doc(db('badge_friend_fwd'), 'xpEvents', 'xp_owner_1')));
  await assertFails(getDoc(doc(db('badge_friend_rev'), 'xpEvents', 'xp_owner_1')));
  await assertFails(getDocs(query(collection(db('badge_friend_fwd'), 'xpEvents'), where('uid', '==', 'badge_owner'))));
  await assertFails(getDoc(doc(db('badge_stranger'), 'xpEvents', 'xp_owner_1')));
  await assertFails(getDoc(doc(db('runner'), 'xpEvents', 'xp_owner_1')));
  await assertFails(getDoc(doc(db('badge_org_default'), 'xpEvents', 'xp_owner_1')));
  await assertFails(getDoc(doc(db('organizer'), 'xpEvents', 'xp_owner_1')));
  await assertFails(getDoc(doc(db('badge_org_granted'), 'xpEvents', 'xp_owner_1')));
  await assertFails(getDoc(doc(db('badge_admin_default'), 'xpEvents', 'xp_owner_1')));
  await assertFails(getDocs(collection(db('badge_admin_default'), 'xpEvents')));
  await assertFails(getDocs(query(collection(db('badge_admin_default'), 'xpEvents'), where('uid', '==', 'badge_owner'))));
  await assertFails(getDocs(collection(db('badge_owner'), 'xpEvents')));

  await assertSucceeds(getDoc(doc(db('badge_owner'), 'xpEvents', 'xp_owner_1')));
  await assertSucceeds(getDocs(query(collection(db('badge_owner'), 'xpEvents'), where('uid', '==', 'badge_owner'))));
  await assertSucceeds(getDoc(doc(db('badge_sa_active'), 'xpEvents', 'xp_owner_1')));
  await assertSucceeds(getDocs(collection(db('badge_sa_active'), 'xpEvents')));

  for (const uid of ['badge_owner', 'badge_admin_default', 'badge_sa_active']) {
    await assertFails(setDoc(doc(db(uid), 'xpEvents', 'xp_forged'), { id: 'xp_forged', uid: 'badge_owner', amount: 50000 }));
    await assertFails(updateDoc(doc(db(uid), 'xpEvents', 'xp_owner_1'), { amount: 99999 }));
    await assertFails(deleteDoc(doc(db(uid), 'xpEvents', 'xp_owner_1')));
  }

  // 4. athleteProgression/{uid}: owner, friend, admin (badges.view), superadmin can read; non-friend, default organizer, unauth, removed denied; writes denied
  await assertFails(getDoc(doc(anonDb, 'athleteProgression', 'badge_owner')));
  await assertFails(getDocs(collection(anonDb, 'athleteProgression')));
  await assertFails(getDoc(doc(unverifiedNoDocDb, 'athleteProgression', 'badge_owner')));
  await assertFails(getDoc(doc(db('badge_owner_removed'), 'athleteProgression', 'badge_owner_removed')));
  await assertFails(getDoc(doc(db('badge_sa_removed'), 'athleteProgression', 'badge_owner')));
  await assertFails(getDoc(doc(db('badge_stranger'), 'athleteProgression', 'badge_owner')));
  await assertFails(getDoc(doc(db('runner'), 'athleteProgression', 'badge_owner')));
  await assertFails(getDocs(collection(db('badge_stranger'), 'athleteProgression')));
  await assertFails(getDoc(doc(db('badge_org_default'), 'athleteProgression', 'badge_owner')));
  await assertFails(getDoc(doc(db('organizer'), 'athleteProgression', 'badge_owner')));
  await assertFails(getDocs(collection(db('badge_org_default'), 'athleteProgression')));
  await assertFails(getDoc(doc(db('badge_org_pending_granted'), 'athleteProgression', 'badge_owner')));
  await assertFails(getDoc(doc(db('badge_admin_revoked'), 'athleteProgression', 'badge_owner')));
  await assertFails(getDocs(collection(db('badge_admin_revoked'), 'athleteProgression')));
  await assertFails(getDoc(doc(db('badge_admin_suspended'), 'athleteProgression', 'badge_owner')));
  await assertFails(getDoc(doc(db('badge_sa_suspended'), 'athleteProgression', 'badge_owner')));
  await assertFails(getDocs(collection(db('badge_owner'), 'athleteProgression')));
  await assertFails(getDocs(collection(db('badge_friend_fwd'), 'athleteProgression')));

  await assertSucceeds(getDoc(doc(db('badge_owner'), 'athleteProgression', 'badge_owner')));
  await assertSucceeds(getDoc(doc(db('badge_stranger'), 'athleteProgression', 'badge_stranger')));
  await assertSucceeds(getDoc(doc(db('badge_friend_fwd'), 'athleteProgression', 'badge_owner')));
  await assertSucceeds(getDoc(doc(db('badge_friend_rev'), 'athleteProgression', 'badge_owner')));
  await assertSucceeds(getDoc(doc(unverifiedFriendRevDb, 'athleteProgression', 'badge_owner')));
  await assertSucceeds(getDoc(doc(db('badge_org_granted'), 'athleteProgression', 'badge_owner')));
  for (const adminUid of ['badge_admin_default', 'badge_admin_legacy', 'badge_admin_no_access', 'badge_sa_active']) {
    await assertSucceeds(getDoc(doc(db(adminUid), 'athleteProgression', 'badge_owner')));
    await assertSucceeds(getDocs(collection(db(adminUid), 'athleteProgression')));
  }
  for (const uid of ['badge_owner', 'badge_friend_fwd', 'badge_admin_default', 'badge_sa_active']) {
    await assertFails(setDoc(doc(db(uid), 'athleteProgression', 'badge_owner'), { uid: 'badge_owner', totalXp: 999999, level: 99 }));
    await assertFails(updateDoc(doc(db(uid), 'athleteProgression', 'badge_owner'), { totalXp: 999999 }));
    await assertFails(deleteDoc(doc(db(uid), 'athleteProgression', 'badge_owner')));
  }
});

test('Milestone 4 clubs, social, inbox, moderation, and notifications enforce least-privilege reads and deny all client writes', async () => {
  const longDmA = 'm4_long_uid_aaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const longDmB = 'm4_long_uid_bbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  const longDmConvId = `dm_${longDmA}_${longDmB}`;

  await env.withSecurityRulesDisabled(async (ctx) => {
    const root = ctx.firestore();
    const makeAccess = (user, overrides = {}, extra = {}) => {
      const state = policy.accessFor(user, { overrides, ...extra });
      state.permissions = Object.fromEntries(policy.keys.map((key) => [key, policy.can(user, state, key)]));
      return state;
    };

    const fixtures = [
      { uid: 'm4_author', role: 'runner', approved: true },
      { uid: 'm4_friend', role: 'runner', approved: true },
      { uid: 'm4_close_friend', role: 'runner', approved: true },
      { uid: 'm4_commenter', role: 'runner', approved: true },
      { uid: 'm4_stranger', role: 'runner', approved: true },
      { uid: 'm4_blocked_out', role: 'runner', approved: true },
      { uid: 'm4_blocked_in', role: 'runner', approved: true },
      { uid: 'm4_captain', role: 'runner', approved: true },
      { uid: 'm4_club_member', role: 'runner', approved: true },
      { uid: 'm4_club_pending', role: 'runner', approved: true },
      { uid: 'm4_removed_user', role: 'runner', approved: true },
      { uid: 'm4_org_default', role: 'organizer', approved: true },
      { uid: 'm4_org_clubs', role: 'organizer', approved: true, overrides: { 'clubs.view': true } },
      { uid: 'm4_org_mod', role: 'organizer', approved: true, overrides: { 'moderation.manage': true } },
      { uid: 'm4_org_unapproved_granted', role: 'organizer', approved: false, overrides: { 'clubs.view': true, 'moderation.manage': true } },
      { uid: 'm4_admin_default', role: 'admin', approved: true },
      { uid: 'm4_admin_revoked', role: 'admin', approved: true, overrides: { 'clubs.view': false, 'moderation.manage': false } },
      { uid: 'm4_admin_suspended', role: 'admin', approved: true, extra: { status: 'suspended' } },
      { uid: 'm4_sa_active', role: 'superadmin', approved: true },
      { uid: 'm4_sa_suspended', role: 'superadmin', approved: true, extra: { status: 'suspended' } },
      { uid: 'm4_sa_removed', role: 'superadmin', approved: true },
      { uid: longDmA, role: 'runner', approved: true },
      { uid: longDmB, role: 'runner', approved: true },
    ];

    for (const entry of fixtures) {
      const user = {
        uid: entry.uid,
        role: entry.role,
        approved: entry.approved,
        email: `${entry.uid}@example.com`,
        displayName: entry.uid,
        createdAt: '2026-11-25',
      };
      await setDoc(doc(root, 'users', entry.uid), user);
      await setDoc(doc(root, 'userAccess', entry.uid), makeAccess(user, entry.overrides, entry.extra));
    }

    // Legacy admin omitting M4 permission keys in permissions map, and admin with no userAccess doc
    await setDoc(doc(root, 'users', 'm4_admin_legacy'), {
      uid: 'm4_admin_legacy',
      role: 'admin',
      approved: true,
      email: 'm4_admin_legacy@example.com',
      displayName: 'Legacy Admin',
      createdAt: '2026-11-25',
    });
    await setDoc(doc(root, 'userAccess', 'm4_admin_legacy'), {
      status: 'active',
      scope: 'all',
      raceIds: [],
      overrides: {},
      permissions: { 'race.view': true },
    });
    await setDoc(doc(root, 'users', 'm4_admin_no_access'), {
      uid: 'm4_admin_no_access',
      role: 'admin',
      approved: true,
      email: 'm4_admin_no_access@example.com',
      displayName: 'No Access Doc Admin',
      createdAt: '2026-11-25',
    });

    // Removed accounts
    for (const removedUid of ['m4_removed_user', 'm4_sa_removed']) {
      await setDoc(doc(root, 'removedAccounts', removedUid), { uid: removedUid, removedAt: '2026-11-25T00:00:00Z' });
    }

    // Friendships (forward + reverse directions) & close friends & blocks
    await setDoc(doc(root, 'friendships', 'm4_author_m4_friend'), {
      fromUid: 'm4_author',
      toUid: 'm4_friend',
      members: ['m4_author', 'm4_friend'],
      createdAt: '2026-11-25',
    });
    await setDoc(doc(root, 'friendships', 'm4_author_m4_close_friend'), {
      fromUid: 'm4_author',
      toUid: 'm4_close_friend',
      members: ['m4_author', 'm4_close_friend'],
      createdAt: '2026-11-25',
    });
    await setDoc(doc(root, 'friendships', 'm4_commenter_m4_author'), {
      fromUid: 'm4_commenter',
      toUid: 'm4_author',
      members: ['m4_commenter', 'm4_author'],
      createdAt: '2026-11-25',
    });

    await setDoc(doc(root, 'closeFriendEdges', 'm4_author_m4_close_friend'), {
      id: 'm4_author_m4_close_friend',
      ownerUid: 'm4_author',
      targetUid: 'm4_close_friend',
      createdAt: '2026-11-25T00:00:00Z',
    });
    // Orphan close-friend edge (no friendship!) must NOT grant close_friends access
    await setDoc(doc(root, 'closeFriendEdges', 'm4_author_m4_stranger'), {
      id: 'm4_author_m4_stranger',
      ownerUid: 'm4_author',
      targetUid: 'm4_stranger',
      createdAt: '2026-11-25T00:00:00Z',
    });

    // Bidirectional blocks (author blocks + commenter blocks)
    await setDoc(doc(root, 'userBlocks', 'm4_author_m4_blocked_out'), {
      id: 'm4_author_m4_blocked_out',
      blockerUid: 'm4_author',
      blockedUid: 'm4_blocked_out',
      createdAt: '2026-11-25T00:00:00Z',
    });
    await setDoc(doc(root, 'userBlocks', 'm4_blocked_in_m4_author'), {
      id: 'm4_blocked_in_m4_author',
      blockerUid: 'm4_blocked_in',
      blockedUid: 'm4_author',
      createdAt: '2026-11-25T00:00:00Z',
    });
    await setDoc(doc(root, 'userBlocks', 'm4_commenter_m4_friend'), {
      id: 'm4_commenter_m4_friend',
      blockerUid: 'm4_commenter',
      blockedUid: 'm4_friend',
      createdAt: '2026-11-25T00:00:00Z',
    });

    // 1. publicProfiles
    await setDoc(doc(root, 'publicProfiles', 'm4_author'), {
      uid: 'm4_author',
      displayName: 'M4 Author',
      username: 'm4author',
      primaryClubId: 'club_open',
      primaryClubName: 'Open Run Club',
      updatedAt: '2026-11-25T00:00:00Z',
    });

    // 1b. leaderboardProfiles (backend-only projection)
    await setDoc(doc(root, 'leaderboardProfiles', 'm4_author'), {
      uid: 'm4_author',
      displayName: 'M4 Author',
      username: 'm4author',
      primaryClubId: 'club_open',
      primaryClubName: 'Open Run Club',
      islandGroups: ['luzon'],
      division: 'open',
      leaderboardOptIn: true,
      level: 5,
      totalXp: 1200,
      rankTitle: 'Strider',
      badgesCount: 3,
      pinnedBadges: [],
      best1kPaceSec: 250,
      best5kPaceSec: 280,
      best10kPaceSec: 300,
      best21kPaceSec: 320,
      best42kPaceSec: null,
      monthKey: '2026-11',
      monthBest1kPaceSec: 250,
      monthBest5kPaceSec: 280,
      monthBest10kPaceSec: 300,
      monthBest21kPaceSec: 320,
      monthBest42kPaceSec: null,
      monthXp: 400,
      updatedAt: '2026-11-25T00:00:00Z',
    });

    // 2. clubs + 3. clubMembers + 4. clubRequests + 5-7. meetups/announcements/spotlights
    await setDoc(doc(root, 'clubs', 'club_open'), {
      clubId: 'club_open',
      name: 'Open Run Club',
      status: 'active',
      joinPolicy: 'open',
      captainUids: ['m4_captain'],
      memberCount: 2,
    });
    await setDoc(doc(root, 'clubs', 'club_invite'), {
      clubId: 'club_invite',
      name: 'Invite Only Club',
      status: 'active',
      joinPolicy: 'invite_only',
      captainUids: ['m4_captain'],
      memberCount: 2,
    });
    await setDoc(doc(root, 'clubs', 'club_archived'), {
      clubId: 'club_archived',
      name: 'Archived Club',
      status: 'archived',
      joinPolicy: 'open',
      captainUids: ['m4_captain'],
      memberCount: 1,
    });
    await setDoc(doc(root, 'clubs', 'club_other'), {
      clubId: 'club_other',
      name: 'Other Club',
      status: 'active',
      joinPolicy: 'approval',
      captainUids: ['m4_author'],
      memberCount: 1,
    });
    await setDoc(doc(root, 'clubs', 'club_open_empty'), {
      clubId: 'club_open_empty',
      name: 'Open Club No Spotlight',
      status: 'active',
      joinPolicy: 'open',
      captainUids: ['m4_captain'],
      memberCount: 1,
    });
    await setDoc(doc(root, 'clubs', 'club_invite_empty'), {
      clubId: 'club_invite_empty',
      name: 'Invite Club No Spotlight',
      status: 'active',
      joinPolicy: 'invite_only',
      captainUids: ['m4_captain'],
      memberCount: 1,
    });

    await setDoc(doc(root, 'clubMembers', 'club_other_m4_club_pending'), {
      id: 'club_other_m4_club_pending',
      clubId: 'club_other',
      uid: 'm4_club_pending',
      role: 'member',
      status: 'pending',
      displayName: 'Pending Other',
      joinedAt: '2026-11-25T00:00:00Z',
    });

    await setDoc(doc(root, 'clubMembers', 'club_open_m4_captain'), {
      id: 'club_open_m4_captain',
      clubId: 'club_open',
      uid: 'm4_captain',
      role: 'captain',
      status: 'active',
      displayName: 'Captain',
      joinedAt: '2026-11-25T00:00:00Z',
    });
    await setDoc(doc(root, 'clubMembers', 'club_open_m4_club_member'), {
      id: 'club_open_m4_club_member',
      clubId: 'club_open',
      uid: 'm4_club_member',
      role: 'member',
      status: 'active',
      displayName: 'Member',
      joinedAt: '2026-11-25T00:00:00Z',
    });
    await setDoc(doc(root, 'clubMembers', 'club_open_m4_club_pending'), {
      id: 'club_open_m4_club_pending',
      clubId: 'club_open',
      uid: 'm4_club_pending',
      role: 'member',
      status: 'pending',
      displayName: 'Pending',
      joinedAt: '2026-11-25T00:00:00Z',
    });
    await setDoc(doc(root, 'clubMembers', 'club_invite_m4_club_member'), {
      id: 'club_invite_m4_club_member',
      clubId: 'club_invite',
      uid: 'm4_club_member',
      role: 'member',
      status: 'active',
      displayName: 'Member',
      joinedAt: '2026-11-25T00:00:00Z',
    });
    await setDoc(doc(root, 'clubMembers', 'club_invite_m4_club_pending'), {
      id: 'club_invite_m4_club_pending',
      clubId: 'club_invite',
      uid: 'm4_club_pending',
      role: 'member',
      status: 'pending',
      displayName: 'Pending Invite',
      joinedAt: '2026-11-25T00:00:00Z',
    });

    await setDoc(doc(root, 'clubRequests', 'creq_1'), {
      requestId: 'creq_1',
      requesterUid: 'm4_stranger',
      clubName: 'Makati Pacers',
      status: 'pending',
      createdAt: '2026-11-25T00:00:00Z',
    });

    for (const cid of ['club_open', 'club_invite', 'club_archived']) {
      await setDoc(doc(root, 'clubMeetups', `meetup_${cid}`), {
        meetupId: `meetup_${cid}`,
        clubId: cid,
        title: `Meetup ${cid}`,
        status: 'scheduled',
        startAtIso: '2026-12-01T05:30:00Z',
      });
      await setDoc(doc(root, 'clubAnnouncements', `ann_${cid}`), {
        announcementId: `ann_${cid}`,
        clubId: cid,
        title: `Notice ${cid}`,
        pinned: true,
        createdAt: '2026-11-25T00:00:00Z',
      });
      await setDoc(doc(root, 'clubSpotlights', cid), {
        clubId: cid,
        targetUid: 'm4_club_member',
        headline: `Star ${cid}`,
        featuredAt: '2026-11-25T00:00:00Z',
      });
    }

    // 8. socialPosts + 9. routeSnaps
    await setDoc(doc(root, 'socialPosts', 'post_public'), {
      postId: 'post_public',
      uid: 'm4_author',
      visibility: 'public',
      text: 'Morning tempo!',
      deletedAt: null,
      hiddenByModeration: false,
      createdAt: '2026-11-25T01:00:00Z',
    });
    await setDoc(doc(root, 'socialPosts', 'post_friends'), {
      postId: 'post_friends',
      uid: 'm4_author',
      visibility: 'friends',
      text: 'Friends pace run',
      deletedAt: null,
      hiddenByModeration: false,
      createdAt: '2026-11-25T02:00:00Z',
    });
    await setDoc(doc(root, 'socialPosts', 'post_cf'), {
      postId: 'post_cf',
      uid: 'm4_author',
      visibility: 'close_friends',
      text: 'Close circle secret route',
      deletedAt: null,
      hiddenByModeration: false,
      createdAt: '2026-11-25T03:00:00Z',
    });
    await setDoc(doc(root, 'socialPosts', 'post_hidden'), {
      postId: 'post_hidden',
      uid: 'm4_author',
      visibility: 'public',
      text: 'Flagged post',
      deletedAt: null,
      hiddenByModeration: true,
      createdAt: '2026-11-25T04:00:00Z',
    });
    await setDoc(doc(root, 'socialPosts', 'post_deleted'), {
      postId: 'post_deleted',
      uid: 'm4_author',
      visibility: 'public',
      text: 'Deleted post',
      deletedAt: '2026-11-25T05:00:00Z',
      hiddenByModeration: false,
      createdAt: '2026-11-25T05:00:00Z',
    });

    await setDoc(doc(root, 'routeSnaps', 'post_public'), {
      snapId: 'post_public',
      postId: 'post_public',
      uid: 'm4_author',
      visibility: 'public',
      deletedAt: null,
      hiddenByModeration: false,
      createdAt: '2026-11-25T01:00:00Z',
    });
    await setDoc(doc(root, 'routeSnaps', 'post_cf'), {
      snapId: 'post_cf',
      postId: 'post_cf',
      uid: 'm4_author',
      visibility: 'close_friends',
      deletedAt: null,
      hiddenByModeration: false,
      createdAt: '2026-11-25T03:00:00Z',
    });
    await setDoc(doc(root, 'routeSnaps', 'post_hidden'), {
      snapId: 'post_hidden',
      postId: 'post_hidden',
      uid: 'm4_author',
      visibility: 'public',
      deletedAt: null,
      hiddenByModeration: true,
      createdAt: '2026-11-25T04:00:00Z',
    });

    // 10. socialComments (including cross-author comment on close_friends post + multi-author comments on public post)
    await setDoc(doc(root, 'socialComments', 'cmt_pub_commenter'), {
      commentId: 'cmt_pub_commenter',
      postId: 'post_public',
      uid: 'm4_commenter',
      text: 'Nice pace!',
      deletedAt: null,
      hiddenByModeration: false,
      createdAt: '2026-11-25T01:10:00Z',
    });
    await setDoc(doc(root, 'socialComments', 'cmt_pub_friend'), {
      commentId: 'cmt_pub_friend',
      postId: 'post_public',
      uid: 'm4_friend',
      text: 'Strong finish!',
      deletedAt: null,
      hiddenByModeration: false,
      createdAt: '2026-11-25T01:15:00Z',
    });
    await setDoc(doc(root, 'socialComments', 'cmt_cf_commenter'), {
      commentId: 'cmt_cf_commenter',
      postId: 'post_cf',
      uid: 'm4_commenter',
      text: 'See you at 5am!',
      deletedAt: null,
      hiddenByModeration: false,
      createdAt: '2026-11-25T03:10:00Z',
    });
    await setDoc(doc(root, 'socialComments', 'cmt_hidden'), {
      commentId: 'cmt_hidden',
      postId: 'post_public',
      uid: 'm4_commenter',
      text: 'Hidden comment',
      deletedAt: null,
      hiddenByModeration: true,
      createdAt: '2026-11-25T01:20:00Z',
    });
    await setDoc(doc(root, 'socialComments', 'cmt_deleted'), {
      commentId: 'cmt_deleted',
      postId: 'post_public',
      uid: 'm4_commenter',
      text: 'Deleted comment',
      deletedAt: '2026-11-25T01:25:00Z',
      hiddenByModeration: false,
      createdAt: '2026-11-25T01:25:00Z',
    });
    await setDoc(doc(root, 'socialComments', 'cmt_orphan'), {
      commentId: 'cmt_orphan',
      postId: 'post_missing',
      uid: 'm4_commenter',
      text: 'Orphaned comment',
      deletedAt: null,
      hiddenByModeration: false,
      createdAt: '2026-11-25T01:30:00Z',
    });

    // 11. socialKudos
    await setDoc(doc(root, 'socialKudos', 'post_public_m4_friend'), {
      id: 'post_public_m4_friend',
      postId: 'post_public',
      uid: 'm4_friend',
      recipientUid: 'm4_author',
      createdAt: '2026-11-25T01:05:00Z',
    });

    // 14. contentReports
    await setDoc(doc(root, 'contentReports', 'rep_1'), {
      reportId: 'rep_1',
      reporterUid: 'm4_friend',
      targetType: 'post',
      targetId: 'post_public',
      targetUid: 'm4_author',
      reason: 'spam',
      status: 'open',
      createdAt: '2026-11-25T01:40:00Z',
    });

    // 15. conversations + 16. messages + 17. friendStreaks
    await setDoc(doc(root, 'conversations', 'dm_m4_author_m4_friend'), {
      conversationId: 'dm_m4_author_m4_friend',
      type: 'dm',
      members: ['m4_author', 'm4_friend'],
      status: 'active',
      updatedAt: '2026-11-25T02:00:00Z',
    });
    await setDoc(doc(root, 'conversations', longDmConvId), {
      conversationId: longDmConvId,
      type: 'dm',
      members: [longDmA, longDmB],
      status: 'active',
      updatedAt: '2026-11-25T02:00:00Z',
    });
    await setDoc(doc(root, 'conversations', 'club_club_open'), {
      conversationId: 'club_club_open',
      type: 'club',
      clubId: 'club_open',
      members: [],
      status: 'active',
      updatedAt: '2026-11-25T02:00:00Z',
    });

    await setDoc(doc(root, 'conversations', 'dm_m4_author_m4_friend', 'messages', 'msg_1'), {
      messageId: 'msg_1',
      conversationId: 'dm_m4_author_m4_friend',
      senderUid: 'm4_author',
      text: 'Morning!',
      deletedAt: null,
      hiddenByModeration: false,
      createdAt: '2026-11-25T02:00:00Z',
    });
    await setDoc(doc(root, 'conversations', 'dm_m4_author_m4_friend', 'messages', 'msg_2_del'), {
      messageId: 'msg_2_del',
      conversationId: 'dm_m4_author_m4_friend',
      senderUid: 'm4_friend',
      text: 'Removed msg',
      deletedAt: '2026-11-25T02:05:00Z',
      hiddenByModeration: true,
      createdAt: '2026-11-25T02:05:00Z',
    });
    await setDoc(doc(root, 'conversations', longDmConvId, 'messages', 'msg_long'), {
      messageId: 'msg_long',
      conversationId: longDmConvId,
      senderUid: longDmA,
      text: 'Long conv ID message',
      deletedAt: null,
      hiddenByModeration: false,
      createdAt: '2026-11-25T02:00:00Z',
    });
    await setDoc(doc(root, 'conversations', 'club_club_open', 'messages', 'msg_club_1'), {
      messageId: 'msg_club_1',
      conversationId: 'club_club_open',
      senderUid: 'm4_club_member',
      text: 'Long run Sunday!',
      deletedAt: null,
      hiddenByModeration: false,
      createdAt: '2026-11-25T02:00:00Z',
    });
    await setDoc(doc(root, 'conversations', 'dm_missing_conv', 'messages', 'msg_orphan'), {
      messageId: 'msg_orphan',
      conversationId: 'dm_missing_conv',
      senderUid: 'm4_author',
      text: 'Orphan',
      deletedAt: null,
      hiddenByModeration: false,
      createdAt: '2026-11-25T02:00:00Z',
    });

    await setDoc(doc(root, 'friendStreaks', 'dm_m4_author_m4_friend'), {
      id: 'dm_m4_author_m4_friend',
      members: ['m4_author', 'm4_friend'],
      streakDays: 4,
      updatedAt: '2026-11-25T02:00:00Z',
    });

    // 18. activityNotifications
    await setDoc(doc(root, 'activityNotifications', 'noti_1'), {
      id: 'noti_1',
      uid: 'm4_author',
      kind: 'kudos',
      actorUid: 'm4_friend',
      targetId: 'post_public',
      summary: 'Friend gave kudos.',
      read: false,
      createdAt: '2026-11-25T02:00:00Z',
    });

    // 19. userPushTokens
    await setDoc(doc(root, 'userPushTokens', 'm4_author_tok1'), {
      id: 'm4_author_tok1',
      uid: 'm4_author',
      token: 'fcm_secret_token_123456',
      platform: 'android',
      updatedAt: '2026-11-25T02:00:00Z',
    });
  });

  const anonDb = env.unauthenticatedContext().firestore();
  const unverifiedNoDocDb = env.authenticatedContext('m4_unverified_no_doc', { email: 'unv@example.com', email_verified: false }).firestore();
  const unverifiedCloseFriendDb = env.authenticatedContext('m4_close_friend', { email: 'm4_close_friend@example.com', email_verified: false }).firestore();

  // Baseline auth & removed account barriers across M4 collections
  for (const [colName, docId] of [
    ['publicProfiles', 'm4_author'],
    ['leaderboardProfiles', 'm4_author'],
    ['clubs', 'club_open'],
    ['clubMembers', 'club_open_m4_club_member'],
    ['clubRequests', 'creq_1'],
    ['clubMeetups', 'meetup_club_open'],
    ['clubAnnouncements', 'ann_club_open'],
    ['clubSpotlights', 'club_open'],
    ['socialPosts', 'post_public'],
    ['routeSnaps', 'post_public'],
    ['socialComments', 'cmt_pub_commenter'],
    ['socialKudos', 'post_public_m4_friend'],
    ['closeFriendEdges', 'm4_author_m4_close_friend'],
    ['userBlocks', 'm4_author_m4_blocked_out'],
    ['contentReports', 'rep_1'],
    ['conversations', 'dm_m4_author_m4_friend'],
    ['friendStreaks', 'dm_m4_author_m4_friend'],
    ['activityNotifications', 'noti_1'],
    ['userPushTokens', 'm4_author_tok1'],
  ]) {
    await assertFails(getDoc(doc(anonDb, colName, docId)));
    await assertFails(getDoc(doc(unverifiedNoDocDb, colName, docId)));
    await assertFails(getDoc(doc(db('m4_removed_user'), colName, docId)));
    await assertFails(getDoc(doc(db('m4_sa_removed'), colName, docId)));
  }
  await assertFails(getDoc(doc(anonDb, 'conversations', 'dm_m4_author_m4_friend', 'messages', 'msg_1')));
  await assertFails(getDoc(doc(db('m4_removed_user'), 'conversations', 'dm_m4_author_m4_friend', 'messages', 'msg_1')));
  await assertFails(getDoc(doc(db('m4_sa_removed'), 'conversations', 'dm_m4_author_m4_friend', 'messages', 'msg_1')));

  // 1. publicProfiles
  await assertSucceeds(getDoc(doc(db('m4_stranger'), 'publicProfiles', 'm4_author')));
  await assertSucceeds(getDocs(collection(db('m4_stranger'), 'publicProfiles')));

  // 1b. leaderboardProfiles (backend-only; denied to anonymous, owner, signed-in users, and superadmins)
  await assertFails(getDocs(collection(anonDb, 'leaderboardProfiles')));
  await assertFails(setDoc(doc(anonDb, 'leaderboardProfiles', 'm4_anon'), { uid: 'm4_anon', totalXp: 99999 }));
  for (const readerUid of ['m4_author', 'm4_stranger', 'm4_org_mod', 'm4_admin_default', 'm4_sa_active']) {
    await assertFails(getDoc(doc(db(readerUid), 'leaderboardProfiles', 'm4_author')));
    await assertFails(getDocs(collection(db(readerUid), 'leaderboardProfiles')));
  }

  // 2. clubs
  await assertSucceeds(getDoc(doc(db('m4_stranger'), 'clubs', 'club_open')));
  await assertSucceeds(getDocs(query(collection(db('m4_stranger'), 'clubs'), where('status', '==', 'active'), orderBy('memberCount', 'desc'))));
  await assertFails(getDoc(doc(db('m4_stranger'), 'clubs', 'club_archived')));
  await assertFails(getDoc(doc(db('m4_org_default'), 'clubs', 'club_archived')));
  await assertFails(getDoc(doc(db('m4_org_unapproved_granted'), 'clubs', 'club_archived')));
  await assertFails(getDoc(doc(db('m4_admin_revoked'), 'clubs', 'club_archived')));
  await assertFails(getDoc(doc(db('m4_admin_suspended'), 'clubs', 'club_archived')));
  await assertFails(getDoc(doc(db('m4_sa_suspended'), 'clubs', 'club_archived')));
  for (const uid of ['m4_org_clubs', 'm4_admin_default', 'm4_admin_legacy', 'm4_admin_no_access', 'm4_sa_active']) {
    await assertSucceeds(getDoc(doc(db(uid), 'clubs', 'club_archived')));
    await assertSucceeds(getDocs(collection(db(uid), 'clubs')));
  }

  // 3. clubMembers (self pending/active, active directory, pending restricted to captain/clubs.view/superadmin)
  await assertSucceeds(getDoc(doc(db('m4_club_pending'), 'clubMembers', 'club_open_m4_club_pending')));
  await assertSucceeds(getDocs(query(collection(db('m4_club_pending'), 'clubMembers'), where('uid', '==', 'm4_club_pending'))));
  await assertSucceeds(getDocs(query(collection(db('m4_stranger'), 'clubMembers'), where('clubId', '==', 'club_open'), where('status', '==', 'active'), orderBy('joinedAt', 'desc'))));
  await assertSucceeds(getDoc(doc(db('m4_stranger'), 'clubMembers', 'club_open_m4_club_member')));
  await assertFails(getDoc(doc(db('m4_stranger'), 'clubMembers', 'club_open_m4_club_pending')));
  await assertFails(getDoc(doc(db('m4_club_member'), 'clubMembers', 'club_open_m4_club_pending')));
  await assertFails(getDoc(doc(db('m4_org_default'), 'clubMembers', 'club_open_m4_club_pending')));
  await assertFails(getDoc(doc(db('m4_admin_revoked'), 'clubMembers', 'club_open_m4_club_pending')));
  await assertFails(getDoc(doc(db('m4_captain'), 'clubMembers', 'club_other_m4_club_pending')));
  await assertSucceeds(getDoc(doc(db('m4_captain'), 'clubMembers', 'club_open_m4_club_pending')));
  await assertSucceeds(getDoc(doc(db('m4_org_clubs'), 'clubMembers', 'club_open_m4_club_pending')));
  await assertSucceeds(getDoc(doc(db('m4_admin_default'), 'clubMembers', 'club_open_m4_club_pending')));
  await assertSucceeds(getDoc(doc(db('m4_admin_no_access'), 'clubMembers', 'club_open_m4_club_pending')));
  await assertSucceeds(getDoc(doc(db('m4_sa_active'), 'clubMembers', 'club_open_m4_club_pending')));

  // 4. clubRequests
  await assertSucceeds(getDoc(doc(db('m4_stranger'), 'clubRequests', 'creq_1')));
  await assertSucceeds(getDocs(query(collection(db('m4_stranger'), 'clubRequests'), where('requesterUid', '==', 'm4_stranger'), where('status', '==', 'pending'))));
  await assertFails(getDoc(doc(db('m4_author'), 'clubRequests', 'creq_1')));
  await assertFails(getDoc(doc(db('m4_captain'), 'clubRequests', 'creq_1')));
  await assertFails(getDoc(doc(db('m4_org_default'), 'clubRequests', 'creq_1')));
  await assertFails(getDoc(doc(db('m4_admin_revoked'), 'clubRequests', 'creq_1')));
  await assertFails(getDoc(doc(db('m4_admin_suspended'), 'clubRequests', 'creq_1')));
  await assertSucceeds(getDoc(doc(db('m4_org_clubs'), 'clubRequests', 'creq_1')));
  await assertSucceeds(getDocs(query(collection(db('m4_admin_default'), 'clubRequests'), where('status', '==', 'pending'), orderBy('createdAt', 'desc'))));
  await assertSucceeds(getDoc(doc(db('m4_sa_active'), 'clubRequests', 'creq_1')));

  // 5-7. clubMeetups, clubAnnouncements, clubSpotlights
  for (const [colName, openId, inviteId, archivedId] of [
    ['clubMeetups', 'meetup_club_open', 'meetup_club_invite', 'meetup_club_archived'],
    ['clubAnnouncements', 'ann_club_open', 'ann_club_invite', 'ann_club_archived'],
    ['clubSpotlights', 'club_open', 'club_invite', 'club_archived'],
  ]) {
    await assertSucceeds(getDoc(doc(db('m4_stranger'), colName, openId)));
    await assertSucceeds(getDocs(query(collection(db('m4_stranger'), colName), where('clubId', '==', 'club_open'))));
    await assertFails(getDoc(doc(db('m4_stranger'), colName, inviteId)));
    await assertFails(getDoc(doc(db('m4_club_pending'), colName, inviteId)));
    await assertSucceeds(getDoc(doc(db('m4_club_member'), colName, inviteId)));
    await assertFails(getDoc(doc(db('m4_stranger'), colName, archivedId)));
    await assertFails(getDoc(doc(db('m4_admin_revoked'), colName, archivedId)));
    await assertSucceeds(getDoc(doc(db('m4_org_clubs'), colName, archivedId)));
    await assertSucceeds(getDoc(doc(db('m4_admin_default'), colName, archivedId)));
    await assertSucceeds(getDoc(doc(db('m4_sa_active'), colName, archivedId)));
  }
  // Missing clubSpotlights doc returns cleanly on open club but rejects invite-only club
  await assertSucceeds(getDoc(doc(db('m4_stranger'), 'clubSpotlights', 'club_open_empty')));
  await assertFails(getDoc(doc(db('m4_stranger'), 'clubSpotlights', 'club_invite_empty')));

  // 8-9. socialPosts & routeSnaps
  await assertSucceeds(getDocs(query(collection(db('m4_author'), 'socialPosts'), where('uid', '==', 'm4_author'), orderBy('createdAt', 'desc'))));
  for (const colName of ['socialPosts', 'routeSnaps']) {
    await assertSucceeds(getDoc(doc(db('m4_author'), colName, 'post_public')));
    await assertSucceeds(getDoc(doc(db('m4_author'), colName, 'post_cf')));
    await assertSucceeds(getDoc(doc(db('m4_author'), colName, 'post_hidden')));

    await assertSucceeds(getDoc(doc(db('m4_stranger'), colName, 'post_public')));
    await assertFails(getDoc(doc(db('m4_stranger'), colName, 'post_cf'))); // orphan closeFriendEdge without friendship must fail
    await assertFails(getDoc(doc(db('m4_stranger'), colName, 'post_hidden')));

    await assertSucceeds(getDoc(doc(db('m4_friend'), colName, 'post_public')));
    await assertFails(getDoc(doc(db('m4_friend'), colName, 'post_cf')));

    await assertSucceeds(getDoc(doc(db('m4_close_friend'), colName, 'post_cf')));

    // Bidirectional blocks hide even public posts
    await assertFails(getDoc(doc(db('m4_blocked_out'), colName, 'post_public')));
    await assertFails(getDoc(doc(db('m4_blocked_in'), colName, 'post_public')));

    // Moderation & SuperAdmin visibility
    await assertFails(getDoc(doc(db('m4_admin_revoked'), colName, 'post_hidden')));
    await assertFails(getDoc(doc(db('m4_admin_suspended'), colName, 'post_hidden')));
    await assertFails(getDoc(doc(db('m4_sa_suspended'), colName, 'post_hidden')));
    await assertFails(getDoc(doc(db('m4_org_unapproved_granted'), colName, 'post_hidden')));
    await assertSucceeds(getDoc(doc(db('m4_org_mod'), colName, 'post_hidden')));
    await assertSucceeds(getDoc(doc(db('m4_admin_default'), colName, 'post_cf')));
    await assertSucceeds(getDoc(doc(db('m4_admin_legacy'), colName, 'post_hidden')));
    await assertSucceeds(getDoc(doc(db('m4_sa_active'), colName, 'post_hidden')));
  }
  await assertSucceeds(getDoc(doc(db('m4_friend'), 'socialPosts', 'post_friends')));
  await assertFails(getDoc(doc(db('m4_stranger'), 'socialPosts', 'post_friends')));
  await assertFails(getDoc(doc(db('m4_friend'), 'socialPosts', 'post_deleted')));
  await assertSucceeds(getDoc(doc(db('m4_author'), 'socialPosts', 'post_deleted')));
  await assertSucceeds(getDoc(doc(db('m4_sa_active'), 'socialPosts', 'post_deleted')));

  // 10. socialComments (including 3-party close_friends comment & block isolation & list queries)
  await assertSucceeds(getDoc(doc(db('m4_commenter'), 'socialComments', 'cmt_hidden')));
  await assertSucceeds(getDocs(query(collection(db('m4_commenter'), 'socialComments'), where('uid', '==', 'm4_commenter'))));
  await assertSucceeds(getDoc(doc(db('m4_stranger'), 'socialComments', 'cmt_pub_commenter')));
  await assertSucceeds(getDoc(doc(db('m4_author'), 'socialComments', 'cmt_cf_commenter')));
  await assertSucceeds(getDoc(doc(db('m4_close_friend'), 'socialComments', 'cmt_cf_commenter')));
  await assertSucceeds(getDoc(doc(unverifiedCloseFriendDb, 'socialComments', 'cmt_cf_commenter')));
  await assertFails(getDoc(doc(db('m4_friend'), 'socialComments', 'cmt_cf_commenter')));
  await assertFails(getDoc(doc(db('m4_friend'), 'socialComments', 'cmt_pub_commenter'))); // blocked by commenter m4_commenter
  await assertFails(getDoc(doc(db('m4_stranger'), 'socialComments', 'cmt_cf_commenter')));
  await assertFails(getDoc(doc(db('m4_stranger'), 'socialComments', 'cmt_hidden')));
  await assertFails(getDoc(doc(db('m4_stranger'), 'socialComments', 'cmt_deleted')));
  await assertFails(getDoc(doc(db('m4_stranger'), 'socialComments', 'cmt_orphan')));
  await assertFails(getDoc(doc(db('m4_blocked_out'), 'socialComments', 'cmt_pub_commenter')));
  await assertFails(getDoc(doc(db('m4_blocked_in'), 'socialComments', 'cmt_pub_commenter')));
  await assertFails(getDoc(doc(db('m4_admin_revoked'), 'socialComments', 'cmt_hidden')));
  await assertFails(getDoc(doc(db('m4_sa_suspended'), 'socialComments', 'cmt_hidden')));
  await assertSucceeds(getDoc(doc(db('m4_org_mod'), 'socialComments', 'cmt_hidden')));
  await assertSucceeds(getDoc(doc(db('m4_admin_default'), 'socialComments', 'cmt_hidden')));
  await assertSucceeds(getDoc(doc(db('m4_admin_default'), 'socialComments', 'cmt_cf_commenter')));
  await assertSucceeds(getDoc(doc(db('m4_admin_no_access'), 'socialComments', 'cmt_hidden')));
  await assertSucceeds(getDoc(doc(db('m4_sa_active'), 'socialComments', 'cmt_deleted')));
  await assertSucceeds(getDocs(query(collection(db('m4_sa_active'), 'socialComments'), where('postId', '==', 'post_public'), orderBy('createdAt', 'asc'))));

  // 11. socialKudos
  await assertSucceeds(getDoc(doc(db('m4_friend'), 'socialKudos', 'post_public_m4_friend')));
  await assertSucceeds(getDoc(doc(db('m4_author'), 'socialKudos', 'post_public_m4_friend')));
  await assertSucceeds(getDocs(query(collection(db('m4_author'), 'socialKudos'), where('recipientUid', '==', 'm4_author'))));
  await assertFails(getDoc(doc(db('m4_stranger'), 'socialKudos', 'post_public_m4_friend')));
  await assertFails(getDoc(doc(db('m4_admin_revoked'), 'socialKudos', 'post_public_m4_friend')));
  await assertSucceeds(getDoc(doc(db('m4_org_mod'), 'socialKudos', 'post_public_m4_friend')));
  await assertSucceeds(getDoc(doc(db('m4_sa_active'), 'socialKudos', 'post_public_m4_friend')));

  // 12. closeFriendEdges (owner + active superadmin ONLY; targetUid & non-SA admins denied!)
  await assertSucceeds(getDoc(doc(db('m4_author'), 'closeFriendEdges', 'm4_author_m4_close_friend')));
  await assertSucceeds(getDocs(query(collection(db('m4_author'), 'closeFriendEdges'), where('ownerUid', '==', 'm4_author'))));
  await assertFails(getDoc(doc(db('m4_close_friend'), 'closeFriendEdges', 'm4_author_m4_close_friend')));
  await assertFails(getDoc(doc(db('m4_stranger'), 'closeFriendEdges', 'm4_author_m4_close_friend')));
  await assertFails(getDoc(doc(db('m4_org_default'), 'closeFriendEdges', 'm4_author_m4_close_friend')));
  await assertFails(getDoc(doc(db('m4_admin_default'), 'closeFriendEdges', 'm4_author_m4_close_friend')));
  await assertFails(getDoc(doc(db('m4_org_mod'), 'closeFriendEdges', 'm4_author_m4_close_friend')));
  await assertFails(getDoc(doc(db('m4_sa_suspended'), 'closeFriendEdges', 'm4_author_m4_close_friend')));
  await assertSucceeds(getDoc(doc(db('m4_sa_active'), 'closeFriendEdges', 'm4_author_m4_close_friend')));

  // 13. userBlocks (blocker + moderation.manage + active superadmin ONLY; blockedUid denied!)
  await assertSucceeds(getDoc(doc(db('m4_author'), 'userBlocks', 'm4_author_m4_blocked_out')));
  await assertSucceeds(getDocs(query(collection(db('m4_author'), 'userBlocks'), where('blockerUid', '==', 'm4_author'))));
  await assertFails(getDoc(doc(db('m4_blocked_out'), 'userBlocks', 'm4_author_m4_blocked_out')));
  await assertFails(getDoc(doc(db('m4_stranger'), 'userBlocks', 'm4_author_m4_blocked_out')));
  await assertFails(getDoc(doc(db('m4_admin_revoked'), 'userBlocks', 'm4_author_m4_blocked_out')));
  await assertFails(getDoc(doc(db('m4_sa_suspended'), 'userBlocks', 'm4_author_m4_blocked_out')));
  await assertSucceeds(getDoc(doc(db('m4_org_mod'), 'userBlocks', 'm4_author_m4_blocked_out')));
  await assertSucceeds(getDoc(doc(db('m4_sa_active'), 'userBlocks', 'm4_author_m4_blocked_out')));

  // 14. contentReports (reporter + moderation.manage + active superadmin ONLY; targetUid denied!)
  await assertSucceeds(getDoc(doc(db('m4_friend'), 'contentReports', 'rep_1')));
  await assertSucceeds(getDocs(query(collection(db('m4_friend'), 'contentReports'), where('reporterUid', '==', 'm4_friend'))));
  await assertFails(getDoc(doc(db('m4_author'), 'contentReports', 'rep_1')));
  await assertFails(getDoc(doc(db('m4_stranger'), 'contentReports', 'rep_1')));
  await assertFails(getDoc(doc(db('m4_admin_revoked'), 'contentReports', 'rep_1')));
  await assertSucceeds(getDoc(doc(db('m4_org_mod'), 'contentReports', 'rep_1')));
  await assertSucceeds(getDocs(query(collection(db('m4_admin_default'), 'contentReports'), where('status', '==', 'open'), orderBy('createdAt', 'desc'))));
  await assertSucceeds(getDoc(doc(db('m4_sa_active'), 'contentReports', 'rep_1')));

  // 15. conversations + 16. messages
  await assertSucceeds(getDoc(doc(db('m4_author'), 'conversations', 'dm_m4_author_m4_friend')));
  await assertSucceeds(getDocs(query(collection(db('m4_author'), 'conversations'), where('members', 'array-contains', 'm4_author'), orderBy('updatedAt', 'desc'))));
  await assertFails(getDoc(doc(db('m4_stranger'), 'conversations', 'dm_m4_author_m4_friend')));
  await assertSucceeds(getDoc(doc(db('m4_club_member'), 'conversations', 'club_club_open')));
  await assertFails(getDoc(doc(db('m4_club_pending'), 'conversations', 'club_club_open')));
  await assertFails(getDoc(doc(db('m4_stranger'), 'conversations', 'club_club_open')));
  await assertSucceeds(getDoc(doc(db('m4_org_mod'), 'conversations', 'dm_m4_author_m4_friend')));
  await assertSucceeds(getDoc(doc(db('m4_sa_active'), 'conversations', 'club_club_open')));

  await assertSucceeds(getDoc(doc(db('m4_author'), 'conversations', 'dm_m4_author_m4_friend', 'messages', 'msg_1')));
  await assertSucceeds(getDocs(collection(db('m4_friend'), 'conversations', 'dm_m4_author_m4_friend', 'messages')));
  await assertSucceeds(getDoc(doc(db(longDmA), 'conversations', longDmConvId, 'messages', 'msg_long')));
  await assertFails(getDoc(doc(db('m4_stranger'), 'conversations', 'dm_m4_author_m4_friend', 'messages', 'msg_1')));
  await assertFails(getDocs(collection(db('m4_stranger'), 'conversations', 'dm_m4_author_m4_friend', 'messages')));
  await assertSucceeds(getDoc(doc(db('m4_club_member'), 'conversations', 'club_club_open', 'messages', 'msg_club_1')));
  await assertSucceeds(getDocs(collection(db('m4_club_member'), 'conversations', 'club_club_open', 'messages')));
  await assertFails(getDoc(doc(db('m4_club_pending'), 'conversations', 'club_club_open', 'messages', 'msg_club_1')));
  await assertFails(getDoc(doc(db('m4_stranger'), 'conversations', 'club_club_open', 'messages', 'msg_club_1')));
  await assertFails(getDoc(doc(db('m4_author'), 'conversations', 'dm_missing_conv', 'messages', 'msg_orphan')));
  await assertFails(getDoc(doc(db('m4_admin_revoked'), 'conversations', 'dm_m4_author_m4_friend', 'messages', 'msg_1')));
  await assertSucceeds(getDoc(doc(db('m4_org_mod'), 'conversations', 'dm_m4_author_m4_friend', 'messages', 'msg_2_del')));
  await assertSucceeds(getDoc(doc(db('m4_sa_active'), 'conversations', 'club_club_open', 'messages', 'msg_club_1')));

  // 17. friendStreaks (members + active superadmin ONLY)
  await assertSucceeds(getDoc(doc(db('m4_author'), 'friendStreaks', 'dm_m4_author_m4_friend')));
  await assertSucceeds(getDocs(query(collection(db('m4_friend'), 'friendStreaks'), where('members', 'array-contains', 'm4_friend'))));
  await assertFails(getDoc(doc(db('m4_stranger'), 'friendStreaks', 'dm_m4_author_m4_friend')));
  await assertFails(getDoc(doc(db('m4_org_default'), 'friendStreaks', 'dm_m4_author_m4_friend')));
  await assertFails(getDoc(doc(db('m4_admin_default'), 'friendStreaks', 'dm_m4_author_m4_friend')));
  await assertFails(getDoc(doc(db('m4_sa_suspended'), 'friendStreaks', 'dm_m4_author_m4_friend')));
  await assertSucceeds(getDoc(doc(db('m4_sa_active'), 'friendStreaks', 'dm_m4_author_m4_friend')));

  // 18. activityNotifications (recipient + active superadmin ONLY)
  await assertSucceeds(getDoc(doc(db('m4_author'), 'activityNotifications', 'noti_1')));
  await assertSucceeds(getDocs(query(collection(db('m4_author'), 'activityNotifications'), where('uid', '==', 'm4_author'), orderBy('createdAt', 'desc'))));
  await assertFails(getDoc(doc(db('m4_friend'), 'activityNotifications', 'noti_1')));
  await assertFails(getDoc(doc(db('m4_org_default'), 'activityNotifications', 'noti_1')));
  await assertFails(getDoc(doc(db('m4_admin_default'), 'activityNotifications', 'noti_1')));
  await assertFails(getDoc(doc(db('m4_sa_suspended'), 'activityNotifications', 'noti_1')));
  await assertSucceeds(getDoc(doc(db('m4_sa_active'), 'activityNotifications', 'noti_1')));

  // 19. userPushTokens (owner + active superadmin ONLY)
  await assertSucceeds(getDoc(doc(db('m4_author'), 'userPushTokens', 'm4_author_tok1')));
  await assertSucceeds(getDocs(query(collection(db('m4_author'), 'userPushTokens'), where('uid', '==', 'm4_author'))));
  await assertFails(getDoc(doc(db('m4_stranger'), 'userPushTokens', 'm4_author_tok1')));
  await assertFails(getDoc(doc(db('m4_org_default'), 'userPushTokens', 'm4_author_tok1')));
  await assertFails(getDoc(doc(db('m4_admin_default'), 'userPushTokens', 'm4_author_tok1')));
  await assertFails(getDoc(doc(db('m4_sa_suspended'), 'userPushTokens', 'm4_author_tok1')));
  await assertSucceeds(getDoc(doc(db('m4_sa_active'), 'userPushTokens', 'm4_author_tok1')));

  // Client writes MUST be denied across ALL M4 collections/subcollections (even for owner & active Super Admin)
  const writePayloads = [
    ['publicProfiles', 'm4_author', { uid: 'm4_author', displayName: 'Tampered' }],
    ['leaderboardProfiles', 'm4_author', { uid: 'm4_author', totalXp: 999999, best5kPaceSec: 120 }],
    ['clubs', 'club_forged', { clubId: 'club_forged', name: 'Forged', status: 'active' }],
    ['clubMembers', 'club_open_m4_stranger', { clubId: 'club_open', uid: 'm4_stranger', status: 'active' }],
    ['clubRequests', 'creq_forged', { requestId: 'creq_forged', requesterUid: 'm4_stranger', status: 'approved' }],
    ['clubMeetups', 'meetup_forged', { meetupId: 'meetup_forged', clubId: 'club_open', title: 'Forged' }],
    ['clubAnnouncements', 'ann_forged', { announcementId: 'ann_forged', clubId: 'club_open', title: 'Forged' }],
    ['clubSpotlights', 'club_open', { clubId: 'club_open', targetUid: 'm4_stranger', headline: 'Forged' }],
    ['socialPosts', 'post_forged', { postId: 'post_forged', uid: 'm4_author', visibility: 'public', text: 'Forged' }],
    ['routeSnaps', 'snap_forged', { snapId: 'snap_forged', uid: 'm4_author', visibility: 'public' }],
    ['socialComments', 'cmt_forged', { commentId: 'cmt_forged', postId: 'post_public', uid: 'm4_author', text: 'Forged' }],
    ['socialKudos', 'post_public_m4_author', { id: 'post_public_m4_author', postId: 'post_public', uid: 'm4_author' }],
    ['closeFriendEdges', 'm4_author_m4_stranger_forged', { ownerUid: 'm4_author', targetUid: 'm4_stranger' }],
    ['userBlocks', 'm4_author_m4_stranger_forged', { blockerUid: 'm4_author', blockedUid: 'm4_stranger' }],
    ['contentReports', 'rep_forged', { reportId: 'rep_forged', reporterUid: 'm4_author', status: 'dismissed' }],
    ['conversations', 'dm_m4_author_m4_stranger', { conversationId: 'dm_m4_author_m4_stranger', type: 'dm', members: ['m4_author', 'm4_stranger'] }],
    ['friendStreaks', 'dm_m4_author_m4_friend', { id: 'dm_m4_author_m4_friend', members: ['m4_author', 'm4_friend'], streakDays: 999 }],
    ['activityNotifications', 'noti_forged', { id: 'noti_forged', uid: 'm4_author', read: true }],
    ['userPushTokens', 'm4_author_tok_forged', { id: 'm4_author_tok_forged', uid: 'm4_author', token: 'forged' }],
  ];
  for (const writerUid of ['m4_author', 'm4_captain', 'm4_admin_default', 'm4_sa_active']) {
    for (const [colName, docId, payload] of writePayloads) {
      await assertFails(setDoc(doc(db(writerUid), colName, docId), payload));
    }
    await assertFails(updateDoc(doc(db(writerUid), 'leaderboardProfiles', 'm4_author'), { totalXp: 999999 }));
    await assertFails(deleteDoc(doc(db(writerUid), 'leaderboardProfiles', 'm4_author')));
    await assertFails(updateDoc(doc(db(writerUid), 'clubs', 'club_open'), { name: 'Hijacked' }));
    await assertFails(deleteDoc(doc(db(writerUid), 'socialPosts', 'post_public')));
    await assertFails(updateDoc(doc(db(writerUid), 'activityNotifications', 'noti_1'), { read: true }));
    await assertFails(setDoc(doc(db(writerUid), 'conversations', 'dm_m4_author_m4_friend', 'messages', 'msg_forged'), { messageId: 'msg_forged', senderUid: writerUid, text: 'Forged' }));
    await assertFails(updateDoc(doc(db(writerUid), 'conversations', 'dm_m4_author_m4_friend', 'messages', 'msg_1'), { text: 'Edited' }));
    await assertFails(deleteDoc(doc(db(writerUid), 'conversations', 'dm_m4_author_m4_friend', 'messages', 'msg_1')));
  }
});

test('activePresence is completely locked from clients and systemTelemetry is active Super Admin read-only', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const root = ctx.firestore();
    const saUser = { uid: 'superadmin', role: 'superadmin', approved: true };
    const saAccess = policy.accessFor(saUser);
    saAccess.permissions = Object.fromEntries(policy.keys.map((key) => [key, policy.can(saUser, saAccess, key)]));
    await setDoc(doc(root, 'userAccess', 'superadmin'), saAccess);

    await setDoc(doc(root, 'users', 'm5_sa_suspended'), {
      uid: 'm5_sa_suspended',
      role: 'superadmin',
      approved: true,
      email: 'm5_sa_suspended@example.com',
      displayName: 'Suspended SA',
      createdAt: '2026-11-25',
    });
    await setDoc(doc(root, 'userAccess', 'm5_sa_suspended'), {
      status: 'suspended',
      scope: 'all',
      raceIds: [],
      overrides: {},
      permissions: {},
    });

    await setDoc(doc(root, 'users', 'm5_sa_removed'), {
      uid: 'm5_sa_removed',
      role: 'superadmin',
      approved: true,
      email: 'm5_sa_removed@example.com',
      displayName: 'Removed SA',
      createdAt: '2026-11-25',
    });
    await setDoc(doc(root, 'userAccess', 'm5_sa_removed'), saAccess);
    await setDoc(doc(root, 'removedAccounts', 'm5_sa_removed'), {
      uid: 'm5_sa_removed',
      removedAt: '2026-11-25T00:00:00Z',
    });

    await setDoc(doc(root, 'activePresence', 'sess_hash_1'), {
      sessionHash: 'sess_hash_1',
      surface: 'runner',
      lastSeenAt: '2026-11-25T04:00:00Z',
      expiresAt: '2026-11-25T04:05:00Z',
    });
    await setDoc(doc(root, 'systemTelemetry', 'storageSummary'), {
      docId: 'storageSummary',
      totalFiles: 42,
      totalBytes: 1024000,
      updatedAt: '2026-11-25T04:00:00Z',
    });
    await setDoc(doc(root, 'systemTelemetry', 'day_2026-11-25_s0'), {
      docId: 'day_2026-11-25_s0',
      dateKey: '2026-11-25',
      uniqueSessions: 12,
    });
  });

  const anonDb = env.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(anonDb, 'activePresence', 'sess_hash_1')));
  await assertFails(getDocs(collection(anonDb, 'activePresence')));
  await assertFails(setDoc(doc(anonDb, 'activePresence', 'sess_anon'), { sessionHash: 'sess_anon' }));
  await assertFails(getDoc(doc(anonDb, 'systemTelemetry', 'storageSummary')));
  await assertFails(getDocs(collection(anonDb, 'systemTelemetry')));
  await assertFails(setDoc(doc(anonDb, 'systemTelemetry', 'forged'), { totalFiles: 0 }));

  // runner, organizer, and admin are denied both read and write on activePresence and systemTelemetry
  for (const role of ['runner', 'organizer', 'admin']) {
    const roleDb = db(role);
    await assertFails(getDoc(doc(roleDb, 'activePresence', 'sess_hash_1')));
    await assertFails(getDocs(collection(roleDb, 'activePresence')));
    await assertFails(setDoc(doc(roleDb, 'activePresence', `sess_${role}`), { sessionHash: `sess_${role}` }));
    await assertFails(updateDoc(doc(roleDb, 'activePresence', 'sess_hash_1'), { surface: 'tampered' }));
    await assertFails(deleteDoc(doc(roleDb, 'activePresence', 'sess_hash_1')));

    await assertFails(getDoc(doc(roleDb, 'systemTelemetry', 'storageSummary')));
    await assertFails(getDocs(collection(roleDb, 'systemTelemetry')));
    await assertFails(setDoc(doc(roleDb, 'systemTelemetry', `forged_${role}`), { totalFiles: 99 }));
    await assertFails(updateDoc(doc(roleDb, 'systemTelemetry', 'storageSummary'), { totalFiles: 99 }));
    await assertFails(deleteDoc(doc(roleDb, 'systemTelemetry', 'storageSummary')));
  }

  // superadmin is denied read and write on activePresence
  await assertFails(getDoc(doc(db('superadmin'), 'activePresence', 'sess_hash_1')));
  await assertFails(getDocs(collection(db('superadmin'), 'activePresence')));
  await assertFails(setDoc(doc(db('superadmin'), 'activePresence', 'sess_sa'), { sessionHash: 'sess_sa' }));
  await assertFails(updateDoc(doc(db('superadmin'), 'activePresence', 'sess_hash_1'), { surface: 'tampered' }));
  await assertFails(deleteDoc(doc(db('superadmin'), 'activePresence', 'sess_hash_1')));

  // Active superadmin can read systemTelemetry, and is denied write on systemTelemetry
  await assertSucceeds(getDoc(doc(db('superadmin'), 'systemTelemetry', 'storageSummary')));
  await assertSucceeds(getDoc(doc(db('superadmin'), 'systemTelemetry', 'day_2026-11-25_s0')));
  await assertSucceeds(getDocs(collection(db('superadmin'), 'systemTelemetry')));
  await assertFails(setDoc(doc(db('superadmin'), 'systemTelemetry', 'forged_sa'), { totalFiles: 0 }));
  await assertFails(updateDoc(doc(db('superadmin'), 'systemTelemetry', 'storageSummary'), { totalFiles: 0 }));
  await assertFails(deleteDoc(doc(db('superadmin'), 'systemTelemetry', 'storageSummary')));

  // Suspended or removed Super Admin is denied read and write on systemTelemetry
  await assertFails(getDoc(doc(db('m5_sa_suspended'), 'systemTelemetry', 'storageSummary')));
  await assertFails(getDocs(collection(db('m5_sa_suspended'), 'systemTelemetry')));
  await assertFails(setDoc(doc(db('m5_sa_suspended'), 'systemTelemetry', 'forged_susp'), { totalFiles: 0 }));
  await assertFails(getDoc(doc(db('m5_sa_removed'), 'systemTelemetry', 'storageSummary')));
  await assertFails(getDocs(collection(db('m5_sa_removed'), 'systemTelemetry')));
});

test('users/{uid} and runners/{regId} support optional split name fields with bounds, timing locks, and backward compatibility', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const root = ctx.firestore();
    await setDoc(doc(root, 'races', 'race_split_open'), {
      id: 'race_split_open',
      createdBy: 'organizer',
      createdAt: '2026-01-01',
      name: 'Split Name Open Race',
      date: '2026-12-01',
      registrationOpen: true,
      checkpoints: [],
      distances: [{ id: '5K', label: '5K', km: 5, price: 0 }],
    });
    await setDoc(doc(root, 'races', 'race_split_locked'), {
      id: 'race_split_locked',
      createdBy: 'organizer',
      createdAt: '2026-01-01',
      name: 'Split Name Locked Race',
      date: '2026-12-01',
      registrationOpen: true,
      gunStartTime: '2026-12-01T05:00:00Z',
      checkpoints: [],
      distances: [{ id: '5K', label: '5K', km: 5, price: 0 }],
    });
    await setDoc(doc(root, 'users', 'legacy_split_user'), {
      uid: 'legacy_split_user',
      role: 'runner',
      approved: true,
      email: 'legacy_split@example.com',
      displayName: 'Legacy Runner',
      createdAt: '2026-01-01',
    });
    await setDoc(doc(root, 'runners', 'legacy_split_user_race_split_open'), {
      uid: 'legacy_split_user',
      raceId: 'race_split_open',
      fullName: 'Legacy Runner',
      bibNumber: '5-100',
      distance: '5K',
      gender: 'male',
      age: 30,
      createdAt: '2026-01-01',
    });
  });

  // Backward compatibility: existing user and runner docs without split name fields remain valid on update
  const legacyDb = env.authenticatedContext('legacy_split_user', { email: 'legacy_split@example.com', email_verified: true }).firestore();
  await assertSucceeds(updateDoc(doc(legacyDb, 'users', 'legacy_split_user'), {
    displayName: 'Legacy Runner Updated',
    nickname: 'Leg',
  }));
  await assertSucceeds(updateDoc(doc(legacyDb, 'runners', 'legacy_split_user_race_split_open'), {
    fullName: 'Legacy Runner Updated',
    shirtSize: 'M',
  }));

  // Creating users/{uid} without split name fields remains valid
  const noSplitDb = env.authenticatedContext('no_split_user', { email: 'nosplit@example.com', email_verified: true }).firestore();
  await assertSucceeds(setDoc(doc(noSplitDb, 'users', 'no_split_user'), {
    uid: 'no_split_user',
    email: 'nosplit@example.com',
    displayName: 'No Split User',
    role: 'runner',
    approved: true,
    createdAt: '2026-11-27',
  }));

  // Creating and updating users/{uid} with valid split name fields succeeds
  const splitDb = env.authenticatedContext('split_user', { email: 'split@example.com', email_verified: true }).firestore();
  await assertSucceeds(setDoc(doc(splitDb, 'users', 'split_user'), {
    uid: 'split_user',
    email: 'split@example.com',
    displayName: 'Juan A. Dela Cruz',
    firstName: 'Juan',
    middleInitial: 'A.',
    lastName: 'Dela Cruz',
    role: 'runner',
    approved: true,
    createdAt: '2026-11-27',
  }));
  await assertSucceeds(updateDoc(doc(splitDb, 'users', 'split_user'), {
    firstName: 'Maria',
    middleInitial: 'MA.',
    lastName: 'Santos',
  }));
  await assertSucceeds(updateDoc(doc(splitDb, 'users', 'split_user'), {
    middleInitial: '',
  }));

  // Oversized or non-string split name fields on users/{uid} create and update fail
  const badCreateDb = env.authenticatedContext('split_bad_user', { email: 'splitbad@example.com', email_verified: true }).firestore();
  await assertFails(setDoc(doc(badCreateDb, 'users', 'split_bad_user'), {
    uid: 'split_bad_user',
    email: 'splitbad@example.com',
    displayName: 'Bad First',
    firstName: 'A'.repeat(51),
    role: 'runner',
    approved: true,
    createdAt: '2026-11-27',
  }));
  await assertFails(setDoc(doc(badCreateDb, 'users', 'split_bad_user'), {
    uid: 'split_bad_user',
    email: 'splitbad@example.com',
    displayName: 'Bad MI',
    middleInitial: 'ABCDE',
    role: 'runner',
    approved: true,
    createdAt: '2026-11-27',
  }));
  await assertFails(setDoc(doc(badCreateDb, 'users', 'split_bad_user'), {
    uid: 'split_bad_user',
    email: 'splitbad@example.com',
    displayName: 'Bad Last',
    lastName: 'Z'.repeat(51),
    role: 'runner',
    approved: true,
    createdAt: '2026-11-27',
  }));
  await assertFails(updateDoc(doc(splitDb, 'users', 'split_user'), { firstName: 'A'.repeat(51) }));
  await assertFails(updateDoc(doc(splitDb, 'users', 'split_user'), { middleInitial: '12345' }));
  await assertFails(updateDoc(doc(splitDb, 'users', 'split_user'), { lastName: 'Z'.repeat(51) }));
  await assertFails(updateDoc(doc(splitDb, 'users', 'split_user'), { firstName: 123 }));

  // Creating and updating runners/{regId} with split name fields succeeds
  await assertSucceeds(setDoc(doc(splitDb, 'runners', 'split_user_race_split_open'), {
    uid: 'split_user',
    raceId: 'race_split_open',
    fullName: 'Maria MA. Santos',
    firstName: 'Maria',
    middleInitial: 'MA.',
    lastName: 'Santos',
    bibNumber: '5-201',
    distance: '5K',
    gender: 'female',
    age: 28,
    createdAt: '2026-11-27',
  }));
  await assertSucceeds(updateDoc(doc(splitDb, 'runners', 'split_user_race_split_open'), {
    firstName: 'Ana',
    middleInitial: '',
    lastName: 'Reyes',
  }));
  await assertFails(updateDoc(doc(splitDb, 'runners', 'split_user_race_split_open'), { firstName: 'A'.repeat(51) }));
  await assertFails(updateDoc(doc(splitDb, 'runners', 'split_user_race_split_open'), { middleInitial: 'ABCDE' }));
  await assertFails(updateDoc(doc(splitDb, 'runners', 'split_user_race_split_open'), { lastName: 'Z'.repeat(51) }));

  // Timing-locked registration denies runner edits to firstName/middleInitial/lastName, while organizer with roster.edit can update them
  await assertSucceeds(setDoc(doc(splitDb, 'runners', 'split_user_race_split_locked'), {
    uid: 'split_user',
    raceId: 'race_split_locked',
    fullName: 'Maria Santos',
    firstName: 'Maria',
    middleInitial: 'M.',
    lastName: 'Santos',
    bibNumber: '5-202',
    distance: '5K',
    gender: 'female',
    age: 28,
    createdAt: '2026-11-27',
  }));
  await assertFails(updateDoc(doc(splitDb, 'runners', 'split_user_race_split_locked'), { firstName: 'Edited' }));
  await assertFails(updateDoc(doc(splitDb, 'runners', 'split_user_race_split_locked'), { middleInitial: 'X.' }));
  await assertFails(updateDoc(doc(splitDb, 'runners', 'split_user_race_split_locked'), { lastName: 'Edited' }));
  await assertSucceeds(updateDoc(doc(db('organizer'), 'runners', 'split_user_race_split_locked'), {
    firstName: 'Maria Luisa',
    middleInitial: 'C.',
    lastName: 'Santos-Cruz',
  }));
});

test('staggered multi-wave gun starts allow timing.start without timing.reset while blocking resets/overwrites', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const root = ctx.firestore();
    const user = { uid: 'wave_starter', role: 'organizer', approved: true, email: 'wave_starter@example.com', displayName: 'Wave Starter', createdAt: '2026-01-01' };
    await setDoc(doc(root, 'users', 'wave_starter'), user);
    const state = { status: 'active', scope: 'owned-assigned', raceIds: [], overrides: { 'timing.start': true, 'timing.reset': false } };
    await setDoc(doc(root, 'userAccess', 'wave_starter'), {
      ...state,
      permissions: Object.fromEntries(policy.keys.map((key) => [key, policy.can(user, state, key)])),
    });
    await setDoc(doc(root, 'races', 'race_multi_wave'), {
      id: 'race_multi_wave',
      createdBy: 'wave_starter',
      createdAt: '2026-01-01',
      name: 'Multi Wave Race',
      date: '2026-12-01',
      registrationOpen: true,
      checkpoints: [],
      distances: [{ id: '21K', label: '21K', km: 21, price: 0 }, { id: '10K', label: '10K', km: 10, price: 0 }, { id: '5K', label: '5K', km: 5, price: 0 }],
    });
  });

  const starterDb = db('wave_starter');
  const wave1Start = '2026-12-01T05:00:00Z';
  const wave2Start = '2026-12-01T05:15:00Z';
  const wave3Start = '2026-12-01T05:30:00Z';

  // Wave 1 sets initial gunStartTime and first wave entry
  await assertSucceeds(updateDoc(doc(starterDb, 'races', 'race_multi_wave'), {
    gunStartTime: wave1Start,
    waveStartTimes: { '21K': wave1Start },
  }));

  // Wave 2 adds a new wave key without modifying gunStartTime (including unchanged gunStartTime in payload)
  await assertSucceeds(updateDoc(doc(starterDb, 'races', 'race_multi_wave'), {
    gunStartTime: wave1Start,
    waveStartTimes: { '21K': wave1Start, '10K': wave2Start },
  }));

  // Wave 3 adds another wave key with only waveStartTimes in payload
  await assertSucceeds(updateDoc(doc(starterDb, 'races', 'race_multi_wave'), {
    waveStartTimes: { '21K': wave1Start, '10K': wave2Start, '5K': wave3Start },
  }));

  // Without timing.reset, operator cannot change gunStartTime or overwrite/delete an existing wave
  await assertFails(updateDoc(doc(starterDb, 'races', 'race_multi_wave'), {
    gunStartTime: wave2Start,
  }));
  await assertFails(updateDoc(doc(starterDb, 'races', 'race_multi_wave'), {
    waveStartTimes: { '21K': wave2Start, '10K': wave2Start, '5K': wave3Start },
  }));
  await assertFails(updateDoc(doc(starterDb, 'races', 'race_multi_wave'), {
    waveStartTimes: { '21K': wave1Start, '10K': wave2Start },
  }));

  // Operator with timing.reset can reset or overwrite gunStartTime and waveStartTimes
  await assertSucceeds(updateDoc(doc(db('superadmin'), 'races', 'race_multi_wave'), {
    gunStartTime: wave2Start,
    waveStartTimes: { '21K': wave2Start },
  }));
});

test('full 28-field runnerHighlights payload succeeds for admin with full 74-key userAccess permissions map', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const root = ctx.firestore();
    const user = {
      uid: 'admin_full_hl',
      role: 'admin',
      approved: true,
      email: 'admin_full_hl@example.com',
      displayName: 'Full Admin',
      createdAt: '2026-01-01',
    };
    await setDoc(doc(root, 'users', 'admin_full_hl'), user);
    const state = policy.accessFor(user);
    state.permissions = Object.fromEntries(policy.keys.map((key) => [key, policy.can(user, state, key)]));
    await setDoc(doc(root, 'userAccess', 'admin_full_hl'), state);
  });

  const full28FieldPayload = {
    id: 'hl_mx7bhwdd',
    mode: 'solo',
    runnerName: 'Marky Llandres',
    bibNumber: '21-088',
    placement: '1st Overall',
    distance: '21K',
    chipTime: '01:18:42',
    pace: '3:44 /km',
    raceName: 'Manila Bay Half Marathon',
    raceDate: '2026-12-03',
    photoUrl: 'data:image/jpeg;base64,' + 'a'.repeat(50000),
    borderPreset: 'liquid-gold',
    cornerGeometry: 'rounded',
    accentColor: '#f5b731',
    glowIntensity: 85,
    surfaceFinish: 'glossy',
    createdAt: '2026-12-03T09:00:00Z',
    updatedAt: '2026-12-03T09:00:00Z',
    secondaryAccentColor: '#ff3b30',
    cardEffect: 'sheen-sweep',
    headerStyle: 'crown-bezel',
    borderWidthPx: 4,
    scrimStrength: 70,
    gunTime: '01:18:50',
    splitPace: '3:41 /km',
    runClub: 'RacePulse Track Club',
    raceId: 'race_a',
    createdBy: 'admin_full_hl',
  };

  const fullAdminDb = db('admin_full_hl');
  await assertSucceeds(setDoc(doc(fullAdminDb, 'runnerHighlights', 'hl_mx7bhwdd'), full28FieldPayload));
  await assertSucceeds(updateDoc(doc(fullAdminDb, 'runnerHighlights', 'hl_mx7bhwdd'), {
    pinned: true,
    raceCode: 'MBHM26',
    badgeStamp: 'PODIUM',
    updatedAt: '2026-12-03T09:05:00Z',
  }));
  await assertFails(setDoc(doc(db('runner'), 'runnerHighlights', 'hl_mx7bhwdd_runner'), {
    ...full28FieldPayload,
    id: 'hl_mx7bhwdd_runner',
  }));
});

test('frameTemplates enforces runner visibility query, race.artwork create/update validation, and superadmin delete', async () => {
  const artworkAdminDb = db('admin');
  const artworkOrganizerDb = db('organizer');
  const runnerDb = db('runner');
  const anonDb = env.unauthenticatedContext().firestore();

  const baseFrame = {
    id: 'frame_runner_live',
    name: 'Manila Finisher Frame',
    imageUrl: 'https://firebasestorage.googleapis.com/v0/b/racepulseph.appspot.com/o/frame-assets%2Fadmin%2Fframe_runner_live.png?alt=media',
    storagePath: 'frame-assets/admin/frame_runner_live.png',
    width: 1080,
    height: 1080,
    window: { x: 0.1, y: 0.15, w: 0.8, h: 0.7 },
    raceId: 'race_a',
    visibility: 'runners',
    archived: false,
    knockout: null,
    createdBy: 'admin',
    createdAt: '2026-12-05T12:00:00.000Z',
    updatedAt: '2026-12-05T12:00:00.000Z',
  };

  // Valid creates: with window + raceId, and with null window + null raceId + .webp
  await assertSucceeds(setDoc(doc(artworkAdminDb, 'frameTemplates', 'frame_runner_live'), baseFrame));
  await assertSucceeds(setDoc(doc(artworkAdminDb, 'frameTemplates', 'frame_staff_draft'), {
    ...baseFrame,
    id: 'frame_staff_draft',
    storagePath: 'frame-assets/admin/frame_staff_draft.webp',
    window: null,
    raceId: null,
    visibility: 'staff',
  }));

  // Unauthorized or invalid creates fail
  await assertFails(setDoc(doc(runnerDb, 'frameTemplates', 'frame_runner_bad'), {
    ...baseFrame,
    id: 'frame_runner_bad',
    createdBy: 'runner',
    storagePath: 'frame-assets/runner/frame_runner_bad.png',
  }));
  await assertFails(setDoc(doc(db('pending'), 'frameTemplates', 'frame_pending_bad'), {
    ...baseFrame,
    id: 'frame_pending_bad',
    createdBy: 'pending',
    storagePath: 'frame-assets/pending/frame_pending_bad.png',
  }));
  await assertFails(setDoc(doc(artworkAdminDb, 'frameTemplates', 'frame_spoof_uid'), {
    ...baseFrame,
    id: 'frame_spoof_uid',
    createdBy: 'organizer',
  }));
  await assertFails(setDoc(doc(artworkAdminDb, 'frameTemplates', 'frame_id_mismatch'), baseFrame));
  await assertFails(setDoc(doc(artworkAdminDb, 'frameTemplates', 'frame_extra_field'), {
    ...baseFrame,
    id: 'frame_extra_field',
    builtIn: false,
  }));
  await assertFails(setDoc(doc(artworkAdminDb, 'frameTemplates', 'frame_bad_url'), {
    ...baseFrame,
    id: 'frame_bad_url',
    imageUrl: 'https://evil.example.com/frame.png',
  }));
  await assertFails(setDoc(doc(artworkAdminDb, 'frameTemplates', 'frame_bad_path_uid'), {
    ...baseFrame,
    id: 'frame_bad_path_uid',
    storagePath: 'frame-assets/organizer/frame_bad_path_uid.png',
  }));
  await assertFails(setDoc(doc(artworkAdminDb, 'frameTemplates', 'frame_bad_path_ext'), {
    ...baseFrame,
    id: 'frame_bad_path_ext',
    storagePath: 'frame-assets/admin/frame_bad_path_ext.jpg',
  }));
  await assertFails(setDoc(doc(artworkAdminDb, 'frameTemplates', 'frame_bad_dims'), {
    ...baseFrame,
    id: 'frame_bad_dims',
    width: 9000,
  }));
  await assertFails(setDoc(doc(artworkAdminDb, 'frameTemplates', 'frame_bad_window'), {
    ...baseFrame,
    id: 'frame_bad_window',
    window: { x: -0.1, y: 0.1, w: 0.8, h: 0.7 },
  }));
  await assertFails(setDoc(doc(artworkAdminDb, 'frameTemplates', 'frame_bad_knockout'), {
    ...baseFrame,
    id: 'frame_bad_knockout',
    knockout: { threshold: 40, feather: 24 },
  }));
  await assertFails(setDoc(doc(artworkAdminDb, 'frameTemplates', 'frame_bad_archived'), {
    ...baseFrame,
    id: 'frame_bad_archived',
    archived: true,
  }));
  await assertFails(setDoc(doc(artworkAdminDb, 'frameTemplates', 'frame_bad_name'), {
    ...baseFrame,
    id: 'frame_bad_name',
    name: 'x'.repeat(81),
  }));

  // Runner & anon query matches read rule cleanly; unfiltered/staff reads fail
  const runnerQuerySnap = await assertSucceeds(getDocs(query(
    collection(runnerDb, 'frameTemplates'),
    where('visibility', '==', 'runners'),
    where('archived', '==', false),
  )));
  assert.equal(runnerQuerySnap.docs.length, 1);
  assert.equal(runnerQuerySnap.docs[0].id, 'frame_runner_live');

  await assertSucceeds(getDocs(query(
    collection(anonDb, 'frameTemplates'),
    where('visibility', '==', 'runners'),
    where('archived', '==', false),
  )));
  await assertFails(getDocs(collection(runnerDb, 'frameTemplates')));
  await assertFails(getDocs(query(collection(runnerDb, 'frameTemplates'), where('visibility', '==', 'runners'))));
  await assertFails(getDoc(doc(runnerDb, 'frameTemplates', 'frame_staff_draft')));

  // Staff with race.artwork can list all templates
  const staffSnap = await assertSucceeds(getDocs(collection(artworkAdminDb, 'frameTemplates')));
  assert.equal(staffSnap.docs.length, 2);

  // Another staff member with race.artwork can update allowed metadata fields only
  await assertSucceeds(updateDoc(doc(artworkOrganizerDb, 'frameTemplates', 'frame_runner_live'), {
    name: 'Updated Finisher Frame',
    visibility: 'runners',
    raceId: null,
    archived: true,
    updatedAt: '2026-12-05T13:00:00.000Z',
  }));
  await assertFails(getDoc(doc(runnerDb, 'frameTemplates', 'frame_runner_live')));

  // Immutable field changes and invalid updates fail
  await assertFails(updateDoc(doc(artworkAdminDb, 'frameTemplates', 'frame_runner_live'), {
    createdBy: 'organizer',
    updatedAt: '2026-12-05T13:05:00.000Z',
  }));
  await assertFails(updateDoc(doc(artworkAdminDb, 'frameTemplates', 'frame_runner_live'), {
    storagePath: 'frame-assets/admin/other.png',
    updatedAt: '2026-12-05T13:05:00.000Z',
  }));
  await assertFails(updateDoc(doc(artworkAdminDb, 'frameTemplates', 'frame_runner_live'), {
    name: '',
    updatedAt: '2026-12-05T13:05:00.000Z',
  }));
  await assertFails(updateDoc(doc(runnerDb, 'frameTemplates', 'frame_runner_live'), {
    archived: false,
    updatedAt: '2026-12-05T13:05:00.000Z',
  }));

  // Only active Super Admin can delete
  await assertFails(deleteDoc(doc(runnerDb, 'frameTemplates', 'frame_staff_draft')));
  await assertFails(deleteDoc(doc(artworkOrganizerDb, 'frameTemplates', 'frame_staff_draft')));
  await assertFails(deleteDoc(doc(artworkAdminDb, 'frameTemplates', 'frame_staff_draft')));
  await assertSucceeds(deleteDoc(doc(db('superadmin'), 'frameTemplates', 'frame_staff_draft')));
  await assertSucceeds(deleteDoc(doc(db('superadmin'), 'frameTemplates', 'frame_runner_live')));

  // Built-in frame metadata override: staff with race.artwork can assign built-in frame to a specific race or hide it
  const builtInOverride = {
    id: 'builtin_asturias_trail_quest',
    name: 'Asturias Trail Quest',
    imageUrl: '/frames/asturias-trail-quest.jpg',
    storagePath: null,
    width: 1024,
    height: 1024,
    window: null,
    raceId: 'race_asturias',
    visibility: 'runners',
    archived: false,
    knockout: { threshold: 40, feather: 24 },
    createdBy: 'admin',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-12-09T10:00:00.000Z',
  };
  await assertSucceeds(setDoc(doc(artworkAdminDb, 'frameTemplates', 'builtin_asturias_trail_quest'), builtInOverride));
  await assertSucceeds(updateDoc(doc(artworkOrganizerDb, 'frameTemplates', 'builtin_asturias_trail_quest'), {
    raceId: 'race_kibalabag',
    visibility: 'staff',
    archived: false,
    updatedAt: '2026-12-09T10:05:00.000Z',
  }));
  // Runners can read built-in override doc directly to honor race assignment and staff-only hiding
  await assertSucceeds(getDoc(doc(runnerDb, 'frameTemplates', 'builtin_asturias_trail_quest')));
  // Invalid built-in URL or runner write must fail
  await assertFails(setDoc(doc(artworkAdminDb, 'frameTemplates', 'builtin_bad_url'), {
    ...builtInOverride,
    id: 'builtin_bad_url',
    imageUrl: 'https://evil.example.com/bad.jpg',
  }));
  await assertFails(updateDoc(doc(runnerDb, 'frameTemplates', 'builtin_asturias_trail_quest'), {
    raceId: null,
    updatedAt: '2026-12-09T10:06:00.000Z',
  }));
  await assertSucceeds(deleteDoc(doc(db('superadmin'), 'frameTemplates', 'builtin_asturias_trail_quest')));
  // Non-existent built-in doc get succeeds for runners & staff (before first override is saved); non-existent custom doc fails for runners
  await assertSucceeds(getDoc(doc(runnerDb, 'frameTemplates', 'builtin_asturias_trail_quest')));
  await assertSucceeds(getDoc(doc(artworkAdminDb, 'frameTemplates', 'builtin_asturias_trail_quest')));
  await assertFails(getDoc(doc(runnerDb, 'frameTemplates', 'nonexistent_custom_frame')));
});

test('timing.start without timing.reset can set gunStartTime when absent, null, or empty string after reset, but cannot overwrite active gunStartTime', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const root = ctx.firestore();
    const user = {
      uid: 'wave_restarter',
      role: 'organizer',
      approved: true,
      email: 'wave_restarter@example.com',
      displayName: 'Wave Restarter',
      createdAt: '2026-01-01',
    };
    await setDoc(doc(root, 'users', 'wave_restarter'), user);
    const state = { status: 'active', scope: 'owned-assigned', raceIds: [], overrides: { 'timing.start': true, 'timing.reset': false } };
    await setDoc(doc(root, 'userAccess', 'wave_restarter'), {
      ...state,
      permissions: Object.fromEntries(policy.keys.map((key) => [key, policy.can(user, state, key)])),
    });
    await setDoc(doc(root, 'races', 'race_restart_after_reset'), {
      id: 'race_restart_after_reset',
      createdBy: 'wave_restarter',
      createdAt: '2026-01-01',
      name: 'Restart After Reset Race',
      date: '2026-12-01',
      registrationOpen: true,
      checkpoints: [],
      distances: [{ id: '10K', label: '10K', km: 10, price: 0 }, { id: '5K', label: '5K', km: 5, price: 0 }],
    });
  });

  const starterDb = db('wave_restarter');
  const start1 = '2026-12-01T05:00:00Z';
  const start2 = '2026-12-01T05:10:00Z';
  const start3 = '2026-12-01T05:20:00Z';

  // Absent gunStartTime: timing.start can set initial gunStartTime and waveStartTimes
  await assertSucceeds(updateDoc(doc(starterDb, 'races', 'race_restart_after_reset'), {
    gunStartTime: start1,
    waveStartTimes: { '10K': start1 },
  }));

  // Active non-empty gunStartTime: timing.start without timing.reset cannot overwrite or clear it
  await assertFails(updateDoc(doc(starterDb, 'races', 'race_restart_after_reset'), {
    gunStartTime: start2,
  }));
  await assertFails(updateDoc(doc(starterDb, 'races', 'race_restart_after_reset'), {
    gunStartTime: '',
  }));

  // Operator with timing.reset resets the last wave, leaving gunStartTime: '' and waveStartTimes: {}
  await assertSucceeds(updateDoc(doc(db('superadmin'), 'races', 'race_restart_after_reset'), {
    gunStartTime: '',
    waveStartTimes: {},
  }));

  // Empty-string gunStartTime after wave reset: timing.start can fire Gun Start again
  await assertSucceeds(updateDoc(doc(starterDb, 'races', 'race_restart_after_reset'), {
    gunStartTime: start2,
    waveStartTimes: { '10K': start2 },
  }));

  // Once restarted with non-empty gunStartTime, timing.start still cannot overwrite or clear it
  await assertFails(updateDoc(doc(starterDb, 'races', 'race_restart_after_reset'), {
    gunStartTime: start3,
  }));
  await assertFails(updateDoc(doc(starterDb, 'races', 'race_restart_after_reset'), {
    gunStartTime: '',
    waveStartTimes: {},
  }));

  // Explicit null gunStartTime: timing.start can also set gunStartTime again, then cannot overwrite it
  await assertSucceeds(updateDoc(doc(db('superadmin'), 'races', 'race_restart_after_reset'), {
    gunStartTime: null,
    waveStartTimes: {},
  }));
  await assertSucceeds(updateDoc(doc(starterDb, 'races', 'race_restart_after_reset'), {
    gunStartTime: start3,
    waveStartTimes: { '5K': start3 },
  }));
  await assertFails(updateDoc(doc(starterDb, 'races', 'race_restart_after_reset'), {
    gunStartTime: start1,
  }));
});

test('liveResults allows live publishes, atomic finish batch, and explicit completed republish while blocking stale live writes and unauthorized actors', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const root = ctx.firestore();
    const setupAccount = async (uid, role, overrides = {}, scope = role === 'admin' || role === 'superadmin' ? 'all' : 'owned-assigned', raceIds = []) => {
      const user = {
        uid,
        role,
        approved: true,
        email: `${uid}@example.com`,
        displayName: uid,
        createdAt: '2026-01-01',
      };
      await setDoc(doc(root, 'users', uid), user);
      const state = { status: 'active', scope, raceIds, overrides };
      await setDoc(doc(root, 'userAccess', uid), {
        ...state,
        permissions: Object.fromEntries(policy.keys.map((key) => [key, policy.can(user, state, key)])),
      });
    };

    await setupAccount('org_repub', 'organizer');
    await setupAccount('org_roster_only', 'organizer', { 'timing.finish': false, 'timing.correct': false, 'roster.edit': true, 'results.publish': true });
    await setupAccount('org_publish_only', 'organizer', { 'timing.finish': false, 'timing.correct': false, 'roster.edit': false, 'results.publish': true });
    await setupAccount('org_no_publish', 'organizer', { 'results.publish': false, 'timing.finish': false, 'roster.edit': true });
    await setupAccount('admin_repub', 'admin');

    await setDoc(doc(root, 'races', 'race_repub_live'), {
      id: 'race_repub_live',
      createdBy: 'org_repub',
      organizerIds: ['org_roster_only', 'org_publish_only', 'org_no_publish'],
      createdAt: '2026-01-01',
      name: 'Republish Test Race',
      date: '2026-12-07',
      registrationOpen: true,
      checkpoints: [],
      distances: [{ id: '10K', label: '10K', km: 10, price: 0 }],
    });

    await setDoc(doc(root, 'races', 'race_repub_other'), {
      id: 'race_repub_other',
      createdBy: 'other_owner',
      createdAt: '2026-01-01',
      name: 'Other Organizer Completed Race',
      date: '2026-12-07',
      registrationOpen: false,
      completedAt: '2026-12-07T02:00:00Z',
      checkpoints: [],
      distances: [],
    });
  });

  const basePayload = (raceId, overrides = {}) => ({
    raceId,
    raceName: 'Republish Test Race',
    updatedAt: '2026-12-07T01:00:00Z',
    status: 'live',
    totalRegistered: 10,
    totalStarted: 9,
    totalFinished: 4,
    leaders: [{ bibNumber: '10-001', fullName: 'Juan Dela Cruz', distance: '10K', rank: 1, finishTime: '00:38:10' }],
    officialResults: [{ bibNumber: '10-001', fullName: 'Juan Dela Cruz', distance: '10K', rank: 1, finishTime: '00:38:10' }],
    publicStats: { headcount: 10 },
    ...overrides,
  });

  const orgDb = db('org_repub');
  const rosterOnlyDb = db('org_roster_only');
  const publishOnlyDb = db('org_publish_only');
  const noPublishDb = db('org_no_publish');
  const adminDb = db('admin_repub');
  const superDb = db('superadmin');

  // 1) Live-race writes remain allowed for authorized in-scope organizers (including publish-only).
  await assertSucceeds(setDoc(doc(orgDb, 'liveResults', 'race_repub_live'), basePayload('race_repub_live', { status: 'upcoming' })));
  await assertSucceeds(setDoc(doc(publishOnlyDb, 'liveResults', 'race_repub_live'), basePayload('race_repub_live', { status: 'live', updatedAt: '2026-12-07T01:05:00Z' })));

  // 2) Atomic finish-race completion batch rejects status:'live' and succeeds with status:'completed' + matching completedAt.
  const badFinishAt = '2026-12-07T02:00:00Z';
  const badBatch = writeBatch(orgDb);
  badBatch.update(doc(orgDb, 'races', 'race_repub_live'), { completedAt: badFinishAt, registrationOpen: false });
  badBatch.set(doc(orgDb, 'liveResults', 'race_repub_live'), basePayload('race_repub_live', { status: 'live', updatedAt: badFinishAt }));
  await assertFails(badBatch.commit());

  const completedAt = '2026-12-07T02:00:00Z';
  const finishBatch = writeBatch(orgDb);
  finishBatch.update(doc(orgDb, 'races', 'race_repub_live'), { completedAt, registrationOpen: false });
  finishBatch.set(doc(orgDb, 'liveResults', 'race_repub_live'), basePayload('race_repub_live', { status: 'completed', updatedAt: completedAt }));
  await assertSucceeds(finishBatch.commit());

  // 3) Already-completed race: authorized organizer/admin/superadmin CAN explicitly republish with status:'completed'.
  await assertSucceeds(setDoc(
    doc(orgDb, 'liveResults', 'race_repub_live'),
    basePayload('race_repub_live', {
      status: 'completed',
      updatedAt: '2026-12-07T02:15:00Z',
      officialResults: [{ bibNumber: '10-001', fullName: 'Named Free Slot', distance: '10K', rank: 1, finishTime: '00:38:10' }],
      dnfResults: [{ bibNumber: '10-009', fullName: 'DNF Runner', distance: '10K', status: 'dnf', reason: 'Did Not Finish' }],
    }),
  ));
  await assertSucceeds(setDoc(
    doc(rosterOnlyDb, 'liveResults', 'race_repub_live'),
    basePayload('race_repub_live', { status: 'completed', updatedAt: '2026-12-07T02:20:00Z' }),
  ));
  await assertSucceeds(setDoc(
    doc(adminDb, 'liveResults', 'race_repub_live'),
    basePayload('race_repub_live', { status: 'completed', updatedAt: '2026-12-07T02:25:00Z' }),
  ));
  await assertSucceeds(setDoc(
    doc(superDb, 'liveResults', 'race_repub_live'),
    basePayload('race_repub_live', { status: 'completed', updatedAt: '2026-12-07T02:30:00Z' }),
  ));

  // 4) Stale pre-completion writes on an already-completed race remain strictly DENIED.
  await assertFails(setDoc(doc(orgDb, 'liveResults', 'race_repub_live'), basePayload('race_repub_live', { status: 'live', updatedAt: '2026-12-07T02:35:00Z' })));
  await assertFails(setDoc(doc(adminDb, 'liveResults', 'race_repub_live'), basePayload('race_repub_live', { status: 'live', updatedAt: '2026-12-07T02:36:00Z' })));
  await assertFails(setDoc(doc(orgDb, 'liveResults', 'race_repub_live'), basePayload('race_repub_live', { status: 'upcoming', updatedAt: '2026-12-07T02:37:00Z' })));
  await assertFails(setDoc(doc(orgDb, 'liveResults', 'race_repub_live'), basePayload('race_repub_live', { status: 'live', updatedAt: completedAt })));
  await assertFails(setDoc(doc(orgDb, 'liveResults', 'race_repub_live'), { raceId: 'race_repub_live', updatedAt: '2026-12-07T02:38:00Z' }));

  // 5) Missing post-completion permission, missing results.publish, out-of-scope organizer, runner, and unauthenticated writes are DENIED.
  await assertFails(setDoc(doc(publishOnlyDb, 'liveResults', 'race_repub_live'), basePayload('race_repub_live', { status: 'completed', updatedAt: '2026-12-07T02:40:00Z' })));
  await assertFails(setDoc(doc(noPublishDb, 'liveResults', 'race_repub_live'), basePayload('race_repub_live', { status: 'completed', updatedAt: '2026-12-07T02:41:00Z' })));
  await assertFails(setDoc(doc(orgDb, 'liveResults', 'race_repub_other'), basePayload('race_repub_other', { status: 'completed', updatedAt: '2026-12-07T02:42:00Z' })));
  await assertFails(setDoc(doc(db('runner'), 'liveResults', 'race_repub_live'), basePayload('race_repub_live', { status: 'completed', updatedAt: '2026-12-07T02:43:00Z' })));
  await assertFails(setDoc(doc(env.unauthenticatedContext().firestore(), 'liveResults', 'race_repub_live'), basePayload('race_repub_live', { status: 'completed', updatedAt: '2026-12-07T02:44:00Z' })));

  // 6) Schema/bounds enforcement: mismatched raceId, invalid updatedAt, negative counts, and extra fields are DENIED; public read succeeds.
  await assertFails(setDoc(doc(orgDb, 'liveResults', 'race_repub_live'), basePayload('race_repub_other', { status: 'completed', updatedAt: '2026-12-07T02:45:00Z' })));
  await assertFails(setDoc(doc(orgDb, 'liveResults', 'race_repub_live'), basePayload('race_repub_live', { status: 'completed', updatedAt: '' })));
  await assertFails(setDoc(doc(orgDb, 'liveResults', 'race_repub_live'), basePayload('race_repub_live', { status: 'completed', updatedAt: 'x'.repeat(65) })));
  await assertFails(setDoc(doc(orgDb, 'liveResults', 'race_repub_live'), basePayload('race_repub_live', { status: 'completed', totalFinished: -1 })));
  await assertFails(setDoc(doc(orgDb, 'liveResults', 'race_repub_live'), basePayload('race_repub_live', { status: 'completed', extraPollutedField: 'bad' })));
  await assertSucceeds(getDoc(doc(env.unauthenticatedContext().firestore(), 'liveResults', 'race_repub_live')));
});

test('waveTimingSettings enforces timing.start/timing.correct/race.categories permissions, race scope, map type, and 32-entry cap on create and update', async () => {
  const mkEntries = (count) => Object.fromEntries(
    Array.from({ length: count }, (_, i) => [
      `${i + 1}K`,
      {
        autoArmStartRfid: true,
        autoArmLeadSeconds: 5,
        lateStartWindowMinutes: 15,
        autoArmFinishAfterLateWindow: true,
      },
    ]),
  );

  await env.withSecurityRulesDisabled(async (ctx) => {
    const root = ctx.firestore();
    const users = [
      { uid: 'wave_start_only', role: 'organizer', approved: true, scope: 'selected', raceIds: ['race_wave_a'], overrides: { 'timing.start': true, 'timing.correct': false, 'race.categories': false, 'race.edit': false } },
      { uid: 'wave_correct_only', role: 'admin', approved: true, scope: 'selected', raceIds: ['race_wave_a'], overrides: { 'timing.start': false, 'timing.correct': true, 'race.categories': false, 'race.edit': false } },
      { uid: 'wave_categories_only', role: 'organizer', approved: true, scope: 'selected', raceIds: ['race_wave_a'], overrides: { 'timing.start': false, 'timing.correct': false, 'race.categories': true, 'race.edit': false } },
      { uid: 'wave_scan_edit_only', role: 'organizer', approved: true, scope: 'selected', raceIds: ['race_wave_a'], overrides: { 'timing.start': false, 'timing.correct': false, 'race.categories': false, 'timing.scan': true, 'race.edit': true } },
    ];
    for (const u of users) {
      const userDoc = { uid: u.uid, role: u.role, approved: u.approved, email: `${u.uid}@example.com`, displayName: u.uid, createdAt: '2026-01-01' };
      await setDoc(doc(root, 'users', u.uid), userDoc);
      const state = { status: 'active', scope: u.scope, raceIds: u.raceIds, overrides: u.overrides };
      await setDoc(doc(root, 'userAccess', u.uid), {
        ...state,
        permissions: Object.fromEntries(policy.keys.map((key) => [key, policy.can(userDoc, state, key)])),
      });
    }
    await setDoc(doc(root, 'races', 'race_wave_a'), {
      id: 'race_wave_a',
      createdBy: 'organizer',
      createdAt: '2026-01-01',
      name: 'Wave Timing Race A',
      date: '2026-12-07',
      registrationOpen: true,
      checkpoints: [],
      distances: [{ id: '5K', label: '5K', km: 5, price: 0 }, { id: '10K', label: '10K', km: 10, price: 0 }],
    });
    await setDoc(doc(root, 'races', 'race_wave_other'), {
      id: 'race_wave_other',
      createdBy: 'other',
      createdAt: '2026-01-01',
      name: 'Wave Timing Race Other',
      date: '2026-12-07',
      registrationOpen: true,
      checkpoints: [],
      distances: [],
    });
  });

  const sampleSettings = {
    '5K': { autoArmStartRfid: true, autoArmLeadSeconds: 5, lateStartWindowMinutes: 15, autoArmFinishAfterLateWindow: true },
    '10K': { autoArmStartRfid: true, autoArmLeadSeconds: 10, lateStartWindowMinutes: 20, autoArmFinishAfterLateWindow: false },
  };

  // Authorized updates via each allowed permission independently + exact 32-entry boundary + deleteField.
  await assertSucceeds(updateDoc(doc(db('wave_start_only'), 'races', 'race_wave_a'), { waveTimingSettings: sampleSettings }));
  await assertSucceeds(updateDoc(doc(db('wave_correct_only'), 'races', 'race_wave_a'), { waveTimingSettings: mkEntries(32) }));
  await assertSucceeds(updateDoc(doc(db('wave_categories_only'), 'races', 'race_wave_a'), { waveTimingSettings: {} }));
  await assertSucceeds(updateDoc(doc(db('wave_start_only'), 'races', 'race_wave_a'), { waveTimingSettings: deleteField() }));
  // Compound RaceSetupPanel + TimingConsole saves with 74-key userAccess stay under Firestore expression limit.
  await assertSucceeds(updateDoc(doc(db('organizer'), 'races', 'race_wave_a'), {
    name: 'Wave Timing Race A Updated',
    date: '2026-12-08',
    checkpoints: [{ id: 'start', type: 'start', label: 'Start', order: 0 }],
    distances: [{ id: '5K', label: '5K', km: 5, price: 0 }, { id: '10K', label: '10K', km: 10, price: 0 }],
    registrationOpen: true,
    penaltyAffectsCutoff: true,
    waveTimingSettings: sampleSettings,
  }));
  await assertSucceeds(updateDoc(doc(db('wave_start_only'), 'races', 'race_wave_a'), {
    waveStartTimes: { '5K': '2026-12-08T05:00:00Z' },
    waveTimingSettings: sampleSettings,
  }));

  const alteredSettings = {
    ...sampleSettings,
    '21K': { autoArmStartRfid: false, autoArmLeadSeconds: 15, lateStartWindowMinutes: 30, autoArmFinishAfterLateWindow: false },
  };

  // Denied updates: missing required permissions, out-of-scope organizer, runner, unauthenticated.
  await assertFails(updateDoc(doc(db('wave_scan_edit_only'), 'races', 'race_wave_a'), { waveTimingSettings: alteredSettings }));
  await assertFails(updateDoc(doc(db('wave_start_only'), 'races', 'race_wave_other'), { waveTimingSettings: alteredSettings }));
  await assertFails(updateDoc(doc(db('organizer'), 'races', 'race_wave_other'), { waveTimingSettings: alteredSettings }));
  await assertFails(updateDoc(doc(db('runner'), 'races', 'race_wave_a'), { waveTimingSettings: alteredSettings }));
  await assertFails(updateDoc(doc(env.unauthenticatedContext().firestore(), 'races', 'race_wave_a'), { waveTimingSettings: alteredSettings }));

  // Denied invalid types and oversized map (> 32 entries) on update.
  await assertFails(updateDoc(doc(db('wave_start_only'), 'races', 'race_wave_a'), { waveTimingSettings: ['5K'] }));
  await assertFails(updateDoc(doc(db('wave_start_only'), 'races', 'race_wave_a'), { waveTimingSettings: null }));
  await assertFails(updateDoc(doc(db('wave_start_only'), 'races', 'race_wave_a'), { waveTimingSettings: mkEntries(33) }));

  // Create parity: valid map (<= 32) succeeds; non-map, null, and > 32 entries fail.
  await assertSucceeds(setDoc(doc(db('organizer'), 'races', 'race_wave_create_ok'), {
    id: 'race_wave_create_ok',
    createdBy: 'organizer',
    createdAt: '2026-01-01',
    name: 'Wave Create Valid',
    date: '2026-12-07',
    waveTimingSettings: mkEntries(32),
  }));
  await assertFails(setDoc(doc(db('organizer'), 'races', 'race_wave_create_list'), {
    id: 'race_wave_create_list',
    createdBy: 'organizer',
    createdAt: '2026-01-01',
    name: 'Wave Create List',
    date: '2026-12-07',
    waveTimingSettings: ['5K'],
  }));
  await assertFails(setDoc(doc(db('organizer'), 'races', 'race_wave_create_null'), {
    id: 'race_wave_create_null',
    createdBy: 'organizer',
    createdAt: '2026-01-01',
    name: 'Wave Create Null',
    date: '2026-12-07',
    waveTimingSettings: null,
  }));
  await assertFails(setDoc(doc(db('organizer'), 'races', 'race_wave_create_over'), {
    id: 'race_wave_create_over',
    createdBy: 'organizer',
    createdAt: '2026-01-01',
    name: 'Wave Create Oversized',
    date: '2026-12-07',
    waveTimingSettings: mkEntries(33),
  }));
});

test('runners/{regId} with isFreeSlot: true rejects blank, whitespace, and placeholder names while allowing real names on create and update', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const root = ctx.firestore();
    await setDoc(doc(root, 'races', 'race_freeslot'), {
      id: 'race_freeslot',
      createdBy: 'organizer',
      createdAt: '2026-01-01',
      name: 'Free Slot Naming Race',
      date: '2026-12-07',
      registrationOpen: true,
      checkpoints: [],
      distances: [{ id: '5K', label: '5K', km: 5, price: 0 }],
    });
  });

  const orgDb = db('organizer');
  const baseFreeSlot = (uid, fullName, bibNumber) => ({
    uid,
    raceId: 'race_freeslot',
    fullName,
    bibNumber,
    distance: '5K',
    gender: 'male',
    age: 28,
    isFreeSlot: true,
    createdAt: '2026-12-07T00:00:00Z',
  });

  // Reject blank, whitespace-only, single-char, and generic placeholder names on create.
  for (const [suffix, badName] of [
    ['blank', ''],
    ['ws', '   '],
    ['short', 'A'],
    ['solo_ph', 'FREE SOLO SLOT'],
    ['slot_num', 'Free Slot #101'],
    ['slots_ph', 'free slots'],
    ['bib_hash', 'BIB #101'],
    ['bib_plain', 'Bib 15-155'],
  ]) {
    const uid = `free_bad_${suffix}`;
    await assertFails(setDoc(doc(orgDb, 'runners', `${uid}_race_freeslot`), baseFreeSlot(uid, badName, `5-${suffix}`)));
  }

  // Real runner name succeeds on create and update.
  const validUid = 'free_valid_1';
  const validRef = doc(orgDb, 'runners', `${validUid}_race_freeslot`);
  await assertSucceeds(setDoc(validRef, baseFreeSlot(validUid, 'Juan Dela Cruz', '5-901')));
  await assertSucceeds(updateDoc(validRef, { fullName: 'Maria Clara Santos' }));

  // Update back to a placeholder or whitespace name is rejected.
  await assertFails(updateDoc(validRef, { fullName: '   ' }));
  await assertFails(updateDoc(validRef, { fullName: 'FREE SOLO SLOT' }));
  await assertFails(updateDoc(validRef, { fullName: 'BIB #101' }));

  // Non-free-slot registrations continue to work normally without triggering placeholder rejection.
  await assertSucceeds(setDoc(doc(orgDb, 'runners', 'non_free_1_race_freeslot'), {
    uid: 'non_free_1',
    raceId: 'race_freeslot',
    fullName: 'Biboy Cruz',
    bibNumber: '5-902',
    distance: '5K',
    gender: 'male',
    age: 30,
    isFreeSlot: false,
    createdAt: '2026-12-07T00:00:00Z',
  }));
});

test('testRuns/{sessionId} requires timing.scan, race scope, and testMode == true while rejecting testMode: false and out-of-scope access', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const root = ctx.firestore();
    const users = [
      { uid: 'tr_scanner', role: 'organizer', approved: true, scope: 'selected', raceIds: ['race_tr_a'], overrides: { 'timing.scan': true, 'timing.view': false } },
      { uid: 'tr_viewer_only', role: 'organizer', approved: true, scope: 'selected', raceIds: ['race_tr_a'], overrides: { 'timing.scan': false, 'timing.view': true } },
    ];
    for (const u of users) {
      const userDoc = { uid: u.uid, role: u.role, approved: u.approved, email: `${u.uid}@example.com`, displayName: u.uid, createdAt: '2026-01-01' };
      await setDoc(doc(root, 'users', u.uid), userDoc);
      const state = { status: 'active', scope: u.scope, raceIds: u.raceIds, overrides: u.overrides };
      await setDoc(doc(root, 'userAccess', u.uid), {
        ...state,
        permissions: Object.fromEntries(policy.keys.map((key) => [key, policy.can(userDoc, state, key)])),
      });
    }
    await setDoc(doc(root, 'races', 'race_tr_a'), {
      id: 'race_tr_a',
      createdBy: 'organizer',
      createdAt: '2026-01-01',
      name: 'Test Run Race A',
      date: '2026-12-07',
      completedAt: '2026-12-07T10:00:00Z',
      checkpoints: [],
      distances: [],
    });
    await setDoc(doc(root, 'races', 'race_tr_b'), {
      id: 'race_tr_b',
      createdBy: 'other',
      createdAt: '2026-01-01',
      name: 'Test Run Race B',
      date: '2026-12-07',
      checkpoints: [],
      distances: [],
    });
  });

  const scannerDb = db('tr_scanner');
  const viewerDb = db('tr_viewer_only');
  const runnerDb = db('runner');
  const anonDb = env.unauthenticatedContext().firestore();
  const orgDb = db('organizer');

  const validSession = {
    sessionId: 'sandbox_1',
    raceId: 'race_tr_a',
    testMode: true,
    chipReads: [{ bibNumber: '5-001', checkpointId: 'finish', timestamp: '2026-12-07T06:00:00Z' }],
    updatedAt: '2026-12-07T06:00:00Z',
  };

  // In-scope caller with timing.scan can create, read, update, and delete when testMode == true.
  await assertSucceeds(setDoc(doc(scannerDb, 'testRuns', 'sandbox_1'), validSession));
  await assertSucceeds(getDoc(doc(scannerDb, 'testRuns', 'sandbox_1')));
  await assertSucceeds(getDocs(query(collection(scannerDb, 'testRuns'), where('raceId', '==', 'race_tr_a'))));
  await assertSucceeds(updateDoc(doc(scannerDb, 'testRuns', 'sandbox_1'), { updatedAt: '2026-12-07T06:05:00Z' }));

  // Reject testMode: false, missing testMode, non-bool testMode, invalid sessionId, and raceId mutation on update.
  await assertFails(setDoc(doc(scannerDb, 'testRuns', 'sandbox_false'), { ...validSession, sessionId: 'sandbox_false', testMode: false }));
  await assertFails(setDoc(doc(scannerDb, 'testRuns', 'sandbox_missing'), { raceId: 'race_tr_a', updatedAt: '2026-12-07T06:00:00Z' }));
  await assertFails(setDoc(doc(scannerDb, 'testRuns', 'sandbox_str'), { ...validSession, sessionId: 'sandbox_str', testMode: 'true' }));
  await assertFails(setDoc(doc(scannerDb, 'testRuns', 'bad.session.id'), validSession));
  await assertFails(updateDoc(doc(scannerDb, 'testRuns', 'sandbox_1'), { testMode: false }));
  await assertFails(updateDoc(doc(scannerDb, 'testRuns', 'sandbox_1'), { raceId: 'race_tr_b' }));

  // Reject missing timing.scan permission, out-of-scope races, runners, and unauthenticated callers.
  await assertFails(setDoc(doc(viewerDb, 'testRuns', 'sandbox_no_perm'), validSession));
  await assertFails(getDoc(doc(viewerDb, 'testRuns', 'sandbox_1')));
  await assertFails(getDocs(query(collection(viewerDb, 'testRuns'), where('raceId', '==', 'race_tr_a'))));
  await assertFails(updateDoc(doc(viewerDb, 'testRuns', 'sandbox_1'), { updatedAt: '2026-12-07T06:10:00Z' }));
  await assertFails(deleteDoc(doc(viewerDb, 'testRuns', 'sandbox_1')));

  await assertFails(setDoc(doc(scannerDb, 'testRuns', 'sandbox_oob'), { ...validSession, raceId: 'race_tr_b' }));
  await assertFails(getDocs(query(collection(scannerDb, 'testRuns'), where('raceId', '==', 'race_tr_b'))));
  await assertFails(setDoc(doc(orgDb, 'testRuns', 'sandbox_oob_org'), { ...validSession, raceId: 'race_tr_b' }));
  await assertFails(setDoc(doc(runnerDb, 'testRuns', 'sandbox_runner'), validSession));
  await assertFails(getDoc(doc(runnerDb, 'testRuns', 'sandbox_1')));
  await assertFails(setDoc(doc(anonDb, 'testRuns', 'sandbox_anon'), validSession));
  await assertFails(getDoc(doc(anonDb, 'testRuns', 'sandbox_1')));

  // Cleanup delete succeeds for authorized in-scope scanner.
  await assertSucceeds(deleteDoc(doc(scannerDb, 'testRuns', 'sandbox_1')));
});

test('races/{raceId} validates boolean types and race.edit permission for isMysteryRace and isTestRace', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const root = ctx.firestore();
    const noEditUser = { uid: 'org_no_edit', role: 'organizer', approved: true };
    const noEditState = { status: 'active', scope: 'owned-assigned', raceIds: [], overrides: { 'race.edit': false } };
    await setDoc(doc(root, 'users', noEditUser.uid), {
      ...noEditUser,
      email: 'org_no_edit@example.com',
      displayName: 'Org No Edit',
      createdAt: '2026-01-01',
    });
    await setDoc(doc(root, 'userAccess', noEditUser.uid), {
      ...noEditState,
      permissions: Object.fromEntries(policy.keys.map((key) => [key, policy.can(noEditUser, noEditState, key)])),
    });
  });

  const orgDb = db('organizer');
  const noEditDb = db('org_no_edit');
  const runnerDb = db('runner');

  // Create succeeds with valid booleans for isMysteryRace, isTestRace, and valid testRunnerUid when isTestRace is true.
  await assertSucceeds(setDoc(doc(orgDb, 'races', 'race_mode_valid'), {
    id: 'race_mode_valid',
    createdBy: 'organizer',
    createdAt: '2026-12-08T00:00:00Z',
    name: 'Mystery Test Race',
    date: '2026-12-20',
    registrationOpen: true,
    isMysteryRace: true,
    isTestRace: true,
    testRunnerUid: 'superadmin',
    checkpoints: [],
    distances: [{ id: '5K', label: '5K', km: 5, price: 0 }],
  }));

  // Create rejects testRunnerUid when isTestRace is false/missing or when testRunnerUid is invalid.
  await assertFails(setDoc(doc(orgDb, 'races', 'race_mode_bad_test_runner_live'), {
    id: 'race_mode_bad_test_runner_live',
    createdBy: 'organizer',
    createdAt: '2026-12-08T00:00:00Z',
    name: 'Bad Test Runner On Live',
    date: '2026-12-20',
    isTestRace: false,
    testRunnerUid: 'superadmin',
  }));
  await assertFails(setDoc(doc(orgDb, 'races', 'race_mode_bad_test_runner_type'), {
    id: 'race_mode_bad_test_runner_type',
    createdBy: 'organizer',
    createdAt: '2026-12-08T00:00:00Z',
    name: 'Bad Test Runner Type',
    date: '2026-12-20',
    isTestRace: true,
    testRunnerUid: 123,
  }));
  await assertFails(setDoc(doc(orgDb, 'races', 'race_mode_bad_test_runner_chars'), {
    id: 'race_mode_bad_test_runner_chars',
    createdBy: 'organizer',
    createdAt: '2026-12-08T00:00:00Z',
    name: 'Bad Test Runner Chars',
    date: '2026-12-20',
    isTestRace: true,
    testRunnerUid: 'bad/uid',
  }));

  // Create rejects non-boolean values for isMysteryRace / isTestRace.
  await assertFails(setDoc(doc(orgDb, 'races', 'race_mode_bad_mystery_str'), {
    id: 'race_mode_bad_mystery_str',
    createdBy: 'organizer',
    createdAt: '2026-12-08T00:00:00Z',
    name: 'Bad Mystery',
    date: '2026-12-20',
    isMysteryRace: 'true',
  }));
  await assertFails(setDoc(doc(orgDb, 'races', 'race_mode_bad_mystery_null'), {
    id: 'race_mode_bad_mystery_null',
    createdBy: 'organizer',
    createdAt: '2026-12-08T00:00:00Z',
    name: 'Bad Mystery Null',
    date: '2026-12-20',
    isMysteryRace: null,
  }));
  await assertFails(setDoc(doc(orgDb, 'races', 'race_mode_bad_test_num'), {
    id: 'race_mode_bad_test_num',
    createdBy: 'organizer',
    createdAt: '2026-12-08T00:00:00Z',
    name: 'Bad Test',
    date: '2026-12-20',
    isTestRace: 1,
  }));

  // Update succeeds with race.edit and valid booleans/testRunnerUid; clears testRunnerUid when disabling isTestRace.
  await assertFails(updateDoc(doc(orgDb, 'races', 'race_mode_valid'), { isTestRace: false }));
  await assertSucceeds(updateDoc(doc(orgDb, 'races', 'race_mode_valid'), { isMysteryRace: false, isTestRace: false, testRunnerUid: deleteField() }));
  await assertSucceeds(updateDoc(doc(orgDb, 'races', 'race_mode_valid'), { isMysteryRace: true, isTestRace: true, testRunnerUid: 'runner' }));
  await assertFails(updateDoc(doc(orgDb, 'races', 'race_mode_valid'), { testRunnerUid: '' }));
  await assertFails(updateDoc(doc(orgDb, 'races', 'race_mode_valid'), { isMysteryRace: 'yes' }));
  await assertFails(updateDoc(doc(orgDb, 'races', 'race_mode_valid'), { isTestRace: 'no' }));
  await assertFails(updateDoc(doc(orgDb, 'races', 'race_mode_valid'), { isTestRace: null }));

  // Update without race.edit (override or runner or out-of-scope) is rejected.
  await assertSucceeds(setDoc(doc(noEditDb, 'races', 'race_no_edit_owned'), {
    id: 'race_no_edit_owned',
    createdBy: 'org_no_edit',
    createdAt: '2026-12-08T00:00:00Z',
    name: 'No Edit Owned',
    date: '2026-12-20',
    isMysteryRace: false,
    isTestRace: false,
  }));
  await assertFails(updateDoc(doc(noEditDb, 'races', 'race_no_edit_owned'), { isMysteryRace: true }));
  await assertFails(updateDoc(doc(noEditDb, 'races', 'race_no_edit_owned'), { isTestRace: true }));
  await assertFails(updateDoc(doc(noEditDb, 'races', 'race_no_edit_owned'), { isTestRace: true, testRunnerUid: 'superadmin' }));
  await assertFails(updateDoc(doc(runnerDb, 'races', 'race_mode_valid'), { isMysteryRace: false }));
  await assertFails(updateDoc(doc(orgDb, 'races', 'race_b'), { isTestRace: true }));
});

test('runners/{regId} blocks self-registration on Mystery Races and Test Races and allows race creator test-runner seeding only on own Test Race', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const root = ctx.firestore();
    const users = [
      { uid: 'creator_only', role: 'organizer', approved: true, overrides: { 'roster.add': false, 'roster.import': false, 'roster.slots': false, 'personal.register': false } },
      { uid: 'other_org', role: 'organizer', approved: true, overrides: {} },
      { uid: 'assigned_test_runner', role: 'runner', approved: true, overrides: {} },
      { uid: 'test_admin', role: 'admin', approved: true, overrides: {} },
    ];
    for (const u of users) {
      const userDoc = { uid: u.uid, role: u.role, approved: u.approved, email: `${u.uid}@example.com`, displayName: u.uid, createdAt: '2026-01-01' };
      await setDoc(doc(root, 'users', u.uid), userDoc);
      const state = u.role === 'admin'
        ? { status: 'active', scope: 'all', raceIds: [], overrides: u.overrides }
        : { status: 'active', scope: u.role === 'runner' ? 'owned-assigned' : 'owned-assigned', raceIds: [], overrides: u.overrides };
      await setDoc(doc(root, 'userAccess', u.uid), {
        ...state,
        permissions: Object.fromEntries(policy.keys.map((key) => [key, policy.can(userDoc, state, key)])),
      });
    }

    await setDoc(doc(root, 'races', 'race_mystery_open'), {
      id: 'race_mystery_open',
      createdBy: 'creator_only',
      createdAt: '2026-01-01',
      name: 'Mystery Event',
      date: '2026-12-20',
      registrationOpen: true,
      isMysteryRace: true,
      isTestRace: false,
      checkpoints: [],
      distances: [{ id: '5K', label: '5K', km: 5, price: 0 }],
    });

    await setDoc(doc(root, 'races', 'race_test_only'), {
      id: 'race_test_only',
      createdBy: 'creator_only',
      createdAt: '2026-01-01',
      name: 'Sandbox Test Event',
      date: '2026-12-20',
      registrationOpen: true,
      isMysteryRace: false,
      isTestRace: true,
      checkpoints: [],
      distances: [{ id: '5K', label: '5K', km: 5, price: 0 }],
    });

    await setDoc(doc(root, 'races', 'race_test_assigned'), {
      id: 'race_test_assigned',
      createdBy: 'creator_only',
      createdAt: '2026-01-01',
      name: 'Assigned Test Run',
      date: '2026-12-20',
      registrationOpen: true,
      isMysteryRace: false,
      isTestRace: true,
      testRunnerUid: 'assigned_test_runner',
      checkpoints: [],
      distances: [{ id: '5K', label: '5K', km: 5, price: 0 }],
    });

    await setDoc(doc(root, 'races', 'race_normal_creator'), {
      id: 'race_normal_creator',
      createdBy: 'creator_only',
      createdAt: '2026-01-01',
      name: 'Normal Creator Event',
      date: '2026-12-20',
      registrationOpen: true,
      isMysteryRace: false,
      isTestRace: false,
      checkpoints: [],
      distances: [{ id: '5K', label: '5K', km: 5, price: 0 }],
    });
  });

  const runnerDb = db('runner');
  const creatorDb = db('creator_only');
  const otherOrgDb = db('other_org');
  const orgDb = db('organizer');

  // 1. Regular runner is blocked from self-registering on a Mystery Race (direct and transactional).
  await assertFails(setDoc(doc(runnerDb, 'runners', 'runner_race_mystery_open'), {
    uid: 'runner',
    raceId: 'race_mystery_open',
    fullName: 'Runner One',
    bibNumber: '5-001',
    distance: '5K',
    gender: 'male',
    age: 26,
    createdAt: '2026-12-08T00:00:00Z',
  }));
  await assertFails(runTransaction(runnerDb, async (tx) => {
    tx.set(doc(runnerDb, 'bibCounters', 'race_mystery_open_5K_solo'), { raceId: 'race_mystery_open', count: 1 });
    tx.set(doc(runnerDb, 'runners', 'runner_race_mystery_open'), {
      uid: 'runner',
      raceId: 'race_mystery_open',
      fullName: 'Runner One',
      bibNumber: '5-001',
      distance: '5K',
      gender: 'male',
      age: 26,
      createdAt: '2026-12-08T00:00:00Z',
    });
  }));

  // 2. Regular runner is blocked from self-registering on a Test Race (even with isTestRunner: true).
  await assertFails(setDoc(doc(runnerDb, 'runners', 'runner_race_test_only'), {
    uid: 'runner',
    raceId: 'race_test_only',
    fullName: 'Runner One',
    bibNumber: '5-001',
    distance: '5K',
    gender: 'male',
    age: 26,
    createdAt: '2026-12-08T00:00:00Z',
  }));
  await assertFails(setDoc(doc(runnerDb, 'runners', 'runner_race_test_only'), {
    uid: 'runner',
    raceId: 'race_test_only',
    fullName: 'Forged Test Runner',
    bibNumber: '5-001',
    distance: '5K',
    gender: 'male',
    age: 26,
    isTestRunner: true,
    createdAt: '2026-12-08T00:00:00Z',
  }));

  // 3. Non-boolean isTestRunner is rejected by isValidRunnerProfile.
  await assertFails(setDoc(doc(runnerDb, 'runners', 'runner_race_normal_creator'), {
    uid: 'runner',
    raceId: 'race_normal_creator',
    fullName: 'Runner One',
    bibNumber: '5-001',
    distance: '5K',
    gender: 'male',
    age: 26,
    isTestRunner: 'yes',
    createdAt: '2026-12-08T00:00:00Z',
  }));

  // 4. Non-creator organizer cannot seed isTestRunner: true on another creator's Test Race.
  await assertFails(setDoc(doc(otherOrgDb, 'runners', 'other_org_race_test_only'), {
    uid: 'other_org',
    raceId: 'race_test_only',
    fullName: 'Other Org (Test Runner)',
    bibNumber: '5-001',
    distance: '5K',
    gender: 'male',
    age: 25,
    isTestRunner: true,
    createdAt: '2026-12-08T00:00:00Z',
  }));

  // 5. Creator with race.create (even without roster.add / personal.register) cannot seed on non-Test Race or attach payment metadata.
  await assertFails(setDoc(doc(creatorDb, 'runners', 'creator_only_race_normal_creator'), {
    uid: 'creator_only',
    raceId: 'race_normal_creator',
    fullName: 'Creator (Test Runner)',
    bibNumber: '5-001',
    distance: '5K',
    gender: 'male',
    age: 25,
    isTestRunner: true,
    createdAt: '2026-12-08T00:00:00Z',
  }));
  await assertFails(setDoc(doc(creatorDb, 'runners', 'creator_only_race_test_only'), {
    uid: 'creator_only',
    raceId: 'race_test_only',
    fullName: 'Creator (Test Runner)',
    bibNumber: '5-001',
    distance: '5K',
    gender: 'male',
    age: 25,
    isTestRunner: true,
    paymentStatus: 'paid',
    paymentMethod: 'manual',
    paymentAmount: 0,
    paymentId: 'pay_forged_1234',
    paymentPaidAt: '2026-12-08T00:00:00Z',
    createdAt: '2026-12-08T00:00:00Z',
  }));

  // 6. Race creator with race.create can read bibCounters and transactionally seed 1 isTestRunner: true registration on their Test Race.
  await assertSucceeds(getDoc(doc(creatorDb, 'bibCounters', 'race_test_only_5K_solo')));
  await assertSucceeds(runTransaction(creatorDb, async (tx) => {
    tx.set(doc(creatorDb, 'bibCounters', 'race_test_only_5K_solo'), { raceId: 'race_test_only', count: 1 });
    tx.set(doc(creatorDb, 'runners', 'creator_only_race_test_only'), {
      uid: 'creator_only',
      raceId: 'race_test_only',
      fullName: 'Creator Only (Test Runner)',
      bibNumber: '5-001',
      distance: '5K',
      gender: 'male',
      age: 25,
      isTestRunner: true,
      createdAt: '2026-12-08T00:00:00Z',
    });
  }));

  // 7. Standard organizer creating their own Test Race can also seed 1 isTestRunner: true registration transactionally.
  await assertSucceeds(setDoc(doc(orgDb, 'races', 'race_org_test_seed'), {
    id: 'race_org_test_seed',
    createdBy: 'organizer',
    createdAt: '2026-12-08T00:00:00Z',
    name: 'Organizer Test Seed',
    date: '2026-12-20',
    registrationOpen: true,
    isTestRace: true,
    checkpoints: [],
    distances: [{ id: '5K', label: '5K', km: 5, price: 0 }],
  }));
  await assertSucceeds(runTransaction(orgDb, async (tx) => {
    tx.set(doc(orgDb, 'bibCounters', 'race_org_test_seed_5K_solo'), { raceId: 'race_org_test_seed', count: 1 });
    tx.set(doc(orgDb, 'runners', 'organizer_race_org_test_seed'), {
      uid: 'organizer',
      raceId: 'race_org_test_seed',
      fullName: 'Organizer (Test Runner)',
      bibNumber: '5-001',
      distance: '5K',
      gender: 'male',
      age: 25,
      isTestRunner: true,
      createdAt: '2026-12-08T00:00:00Z',
    });
  }));

  // 8. Assigned test runner (regular runner) can self-register on their assigned Test Run; unassigned runner is blocked; admin can register on Test Run.
  const assignedRunnerDb = db('assigned_test_runner');
  const testAdminDb = db('test_admin');
  await assertFails(setDoc(doc(runnerDb, 'runners', 'runner_race_test_assigned'), {
    uid: 'runner',
    raceId: 'race_test_assigned',
    fullName: 'Unassigned Runner',
    bibNumber: '5-001',
    distance: '5K',
    gender: 'male',
    age: 26,
    createdAt: '2026-12-08T00:00:00Z',
  }));
  await assertSucceeds(setDoc(doc(assignedRunnerDb, 'runners', 'assigned_test_runner_race_test_assigned'), {
    uid: 'assigned_test_runner',
    raceId: 'race_test_assigned',
    fullName: 'Assigned Test Runner',
    bibNumber: '5-002',
    distance: '5K',
    gender: 'male',
    age: 26,
    createdAt: '2026-12-08T00:00:00Z',
  }));
  await assertSucceeds(setDoc(doc(testAdminDb, 'runners', 'test_admin_race_test_only'), {
    uid: 'test_admin',
    raceId: 'race_test_only',
    fullName: 'Admin Tester',
    bibNumber: '5-003',
    distance: '5K',
    gender: 'male',
    age: 28,
    createdAt: '2026-12-08T00:00:00Z',
  }));

  // 9. Creator with race.create can transactionally seed the assigned testRunnerUid, and cannot seed a different unassigned UID.
  await env.withSecurityRulesDisabled(async (ctx) => {
    await deleteDoc(doc(ctx.firestore(), 'runners', 'assigned_test_runner_race_test_assigned'));
  });
  await assertFails(runTransaction(creatorDb, async (tx) => {
    tx.set(doc(creatorDb, 'bibCounters', 'race_test_assigned_5K_solo'), { raceId: 'race_test_assigned', count: 1 });
    tx.set(doc(creatorDb, 'runners', 'runner_race_test_assigned'), {
      uid: 'runner',
      raceId: 'race_test_assigned',
      fullName: 'Wrong Runner (Test Runner)',
      bibNumber: '5-001',
      distance: '5K',
      gender: 'male',
      age: 25,
      isTestRunner: true,
      createdAt: '2026-12-08T00:00:00Z',
    });
  }));
  await assertSucceeds(runTransaction(creatorDb, async (tx) => {
    tx.set(doc(creatorDb, 'bibCounters', 'race_test_assigned_5K_solo'), { raceId: 'race_test_assigned', count: 1 });
    tx.set(doc(creatorDb, 'runners', 'assigned_test_runner_race_test_assigned'), {
      uid: 'assigned_test_runner',
      raceId: 'race_test_assigned',
      fullName: 'Assigned (Test Runner)',
      bibNumber: '5-001',
      distance: '5K',
      gender: 'male',
      age: 25,
      isTestRunner: true,
      createdAt: '2026-12-08T00:00:00Z',
    });
  }));
});

test('Test Run deletion allows creator organizer, in-scope admin, and superadmin to clean up sandbox docs while keeping live races superadmin-only', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const root = ctx.firestore();
    const users = [
      { uid: 'del_org_creator', role: 'organizer', approved: true, scope: 'owned-assigned', overrides: {} },
      { uid: 'del_org_collab', role: 'organizer', approved: true, scope: 'owned-assigned', overrides: {} },
      { uid: 'del_org_no_edit', role: 'organizer', approved: true, scope: 'owned-assigned', overrides: { 'race.edit': false } },
      { uid: 'del_admin', role: 'admin', approved: true, scope: 'all', overrides: {} },
      { uid: 'del_runner', role: 'runner', approved: true, scope: 'owned-assigned', overrides: {} },
    ];
    for (const u of users) {
      const userDoc = { uid: u.uid, role: u.role, approved: u.approved, email: `${u.uid}@example.com`, displayName: u.uid, createdAt: '2026-01-01' };
      await setDoc(doc(root, 'users', u.uid), userDoc);
      const state = { status: 'active', scope: u.scope, raceIds: [], overrides: u.overrides };
      await setDoc(doc(root, 'userAccess', u.uid), {
        ...state,
        permissions: Object.fromEntries(policy.keys.map((key) => [key, policy.can(userDoc, state, key)])),
      });
    }

    // 1) Live race owned by del_org_creator (must remain Super Admin only for deletion)
    await setDoc(doc(root, 'races', 'race_live_protected'), {
      id: 'race_live_protected',
      createdBy: 'del_org_creator',
      organizerIds: ['del_org_collab'],
      createdAt: '2026-12-08T00:00:00Z',
      name: 'Live Protected Race',
      date: '2026-12-25',
      isTestRace: false,
    });
    await setDoc(doc(root, 'liveResults', 'race_live_protected'), {
      raceId: 'race_live_protected',
      updatedAt: '2026-12-08T00:00:00Z',
    });

    // 2) Test Run owned by del_org_creator (with seeded runner + chip, chipRead, liveResults, coupon, routeBinding, bibCounter)
    await setDoc(doc(root, 'races', 'race_test_org_del'), {
      id: 'race_test_org_del',
      createdBy: 'del_org_creator',
      organizerIds: ['del_org_collab'],
      createdAt: '2026-12-08T00:00:00Z',
      name: 'Organizer Test Run',
      date: '2026-12-25',
      isTestRace: true,
      testRunnerUid: 'del_runner',
    });
    await setDoc(doc(root, 'runners', 'del_runner_race_test_org_del'), {
      uid: 'del_runner',
      raceId: 'race_test_org_del',
      fullName: 'Del Runner (Test Runner)',
      bibNumber: '5-001',
      distance: '5K',
      gender: 'male',
      age: 25,
      chipId: 'EPC_TEST_1',
      isTestRunner: true,
      createdAt: '2026-12-08T00:00:00Z',
    });
    await setDoc(doc(root, 'chipReads', 'read_test_org_1'), {
      id: 'read_test_org_1',
      raceId: 'race_test_org_del',
      bibNumber: '5-001',
      checkpointId: 'cp_start',
      timestamp: '2026-12-08T01:00:00Z',
      source: 'manual',
      recordedBy: 'del_org_creator',
      createdAt: '2026-12-08T01:00:00Z',
    });
    await setDoc(doc(root, 'liveResults', 'race_test_org_del'), {
      raceId: 'race_test_org_del',
      updatedAt: '2026-12-08T01:00:00Z',
    });
    await setDoc(doc(root, 'races', 'race_test_org_del', 'coupons', 'cpn_test_1'), {
      id: 'cpn_test_1',
      raceId: 'race_test_org_del',
      distanceId: 'd5k',
      distanceLabel: '5K',
      code: 'TEST100',
      discountCentavos: 10000,
      discountAmount: 100,
      active: true,
      maxUses: 10,
      usedCount: 0,
      createdAt: '2026-12-08T00:00:00Z',
      updatedAt: '2026-12-08T00:00:00Z',
    });
    await setDoc(doc(root, 'races', 'race_test_org_del', 'routeBindings', 'd5k'), {
      raceId: 'race_test_org_del',
      distanceId: 'd5k',
    });
    await setDoc(doc(root, 'bibCounters', 'race_test_org_del_5K_solo'), {
      raceId: 'race_test_org_del',
      count: 1,
    });

    // 3) Test Run owned by del_org_no_edit (denied race.edit) — admin can still delete, no-edit creator cannot
    await setDoc(doc(root, 'races', 'race_test_admin_del'), {
      id: 'race_test_admin_del',
      createdBy: 'del_org_no_edit',
      createdAt: '2026-12-08T00:00:00Z',
      name: 'Admin Deletable Test Run',
      date: '2026-12-25',
      isTestRace: true,
      testRunnerUid: 'del_runner',
    });
    await setDoc(doc(root, 'liveResults', 'race_test_admin_del'), {
      raceId: 'race_test_admin_del',
      updatedAt: '2026-12-08T01:00:00Z',
    });
  });

  const creatorDb = db('del_org_creator');
  const collabDb = db('del_org_collab');
  const noEditDb = db('del_org_no_edit');
  const adminDb = db('del_admin');
  const runnerDb = db('del_runner');

  // Live races remain strictly Super Admin only for delete (even for creator or admin).
  await assertFails(deleteDoc(doc(creatorDb, 'races', 'race_live_protected')));
  await assertFails(deleteDoc(doc(adminDb, 'races', 'race_live_protected')));
  await assertFails(deleteDoc(doc(adminDb, 'liveResults', 'race_live_protected')));

  // Collaborator, assigned test runner, and creator without race.edit cannot delete a Test Run.
  await assertFails(deleteDoc(doc(collabDb, 'races', 'race_test_org_del')));
  await assertFails(deleteDoc(doc(runnerDb, 'races', 'race_test_org_del')));
  await assertFails(deleteDoc(doc(noEditDb, 'races', 'race_test_admin_del')));

  // Creator organizer CAN clean up all sandbox artifacts while race exists, then delete the Test Run.
  await assertSucceeds(deleteDoc(doc(creatorDb, 'runners', 'del_runner_race_test_org_del')));
  await assertSucceeds(deleteDoc(doc(creatorDb, 'chipReads', 'read_test_org_1')));
  await assertSucceeds(deleteDoc(doc(creatorDb, 'races', 'race_test_org_del', 'coupons', 'cpn_test_1')));
  await assertSucceeds(deleteDoc(doc(creatorDb, 'races', 'race_test_org_del', 'routeBindings', 'd5k')));
  await assertSucceeds(deleteDoc(doc(creatorDb, 'bibCounters', 'race_test_org_del_5K_solo')));
  await assertSucceeds(deleteDoc(doc(creatorDb, 'liveResults', 'race_test_org_del')));
  await assertSucceeds(deleteDoc(doc(creatorDb, 'races', 'race_test_org_del')));

  // In-scope Admin with race.edit CAN clean up liveResults and delete another organizer's Test Run.
  await assertSucceeds(deleteDoc(doc(adminDb, 'liveResults', 'race_test_admin_del')));
  await assertSucceeds(deleteDoc(doc(adminDb, 'races', 'race_test_admin_del')));
});

test('races/{raceId}/coupons/{couponId} enforces payment RBAC, race scope, strict schema, and immutable usage counters', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const root = ctx.firestore();
    const extraUsers = [
      { uid: 'coupon_rev_only', role: 'organizer', approved: true, scope: 'selected', raceIds: ['race_coupon_a'], overrides: { 'revenue.view': true, 'payment.configure': false, 'payment.confirm': false } },
      { uid: 'coupon_confirm_only', role: 'organizer', approved: true, scope: 'selected', raceIds: ['race_coupon_a'], overrides: { 'payment.confirm': true, 'payment.configure': false, 'revenue.view': false } },
      { uid: 'coupon_no_pay', role: 'organizer', approved: true, scope: 'selected', raceIds: ['race_coupon_a'], overrides: { 'payment.configure': false, 'payment.confirm': false, 'revenue.view': false } },
      { uid: 'coupon_admin_sel', role: 'admin', approved: true, scope: 'selected', raceIds: ['race_coupon_a'], overrides: {} },
    ];
    for (const u of extraUsers) {
      const userDoc = { uid: u.uid, role: u.role, approved: u.approved, email: `${u.uid}@example.com`, displayName: u.uid, createdAt: '2026-01-01' };
      await setDoc(doc(root, 'users', u.uid), userDoc);
      const state = { status: 'active', scope: u.scope, raceIds: u.raceIds, overrides: u.overrides };
      await setDoc(doc(root, 'userAccess', u.uid), {
        ...state,
        permissions: Object.fromEntries(policy.keys.map((key) => [key, policy.can(userDoc, state, key)])),
      });
    }

    await setDoc(doc(root, 'races', 'race_coupon_a'), {
      id: 'race_coupon_a',
      createdBy: 'organizer',
      createdAt: '2026-01-01',
      name: 'Coupon Race A',
      date: '2026-12-20',
      registrationOpen: true,
      manualPaymentEnabled: true,
      checkpoints: [],
      distances: [
        { id: 'dist_5k', label: '5K', km: 5, price: 0 },
        { id: 'dist_21k', label: '21K', km: 21, price: 1500, hasCoupons: true },
      ],
    });
    await setDoc(doc(root, 'races', 'race_coupon_b'), {
      id: 'race_coupon_b',
      createdBy: 'other',
      createdAt: '2026-01-01',
      name: 'Coupon Race B',
      date: '2026-12-20',
      registrationOpen: true,
      manualPaymentEnabled: true,
      checkpoints: [],
      distances: [{ id: 'dist_21k', label: '21K', km: 21, price: 1500, hasCoupons: true }],
    });
    await setDoc(doc(root, 'races', 'race_coupon_b', 'coupons', '21K__SECRET_B'), {
      id: '21K__SECRET_B',
      raceId: 'race_coupon_b',
      distanceId: 'dist_21k',
      distanceLabel: '21K',
      code: 'SECRET_B',
      discountCentavos: 20000,
      discountAmount: 200,
      active: true,
      maxUses: 50,
      usedCount: 0,
      expiresAt: '2026-12-31',
      createdAt: '2026-12-08T00:00:00Z',
      updatedAt: '2026-12-08T00:00:00Z',
    });
  });

  const anonDb = env.unauthenticatedContext().firestore();
  const runnerDb = db('runner');
  const orgDb = db('organizer');
  const pendingDb = db('pending');
  const revOnlyDb = db('coupon_rev_only');
  const confirmOnlyDb = db('coupon_confirm_only');
  const noPayDb = db('coupon_no_pay');
  const adminSelDb = db('coupon_admin_sel');
  const superAdminDb = db('superadmin');

  const validCoupon = {
    id: '21K__EARLY300',
    raceId: 'race_coupon_a',
    distanceId: 'dist_21k',
    distanceLabel: '21K',
    code: 'EARLY300',
    discountCentavos: 30000,
    discountAmount: 300,
    active: true,
    maxUses: 100,
    usedCount: 0,
    expiresAt: '2026-12-31',
    createdAt: '2026-12-08T00:00:00Z',
    updatedAt: '2026-12-08T00:00:00Z',
  };

  // 1. Authorized scoped organizer with payment.configure can create, read, list, update, and delete.
  const couponRefOrg = doc(orgDb, 'races', 'race_coupon_a', 'coupons', '21K__EARLY300');
  await assertSucceeds(setDoc(couponRefOrg, validCoupon));
  await assertSucceeds(getDoc(couponRefOrg));
  await assertSucceeds(getDocs(collection(orgDb, 'races', 'race_coupon_a', 'coupons')));

  // Scoped admin can create coupon with null maxUses and omitted expiresAt.
  await assertSucceeds(setDoc(doc(adminSelDb, 'races', 'race_coupon_a', 'coupons', '21K__UNLIM-1'), {
    id: '21K__UNLIM-1',
    raceId: 'race_coupon_a',
    distanceId: 'dist_21k',
    distanceLabel: '21K',
    code: 'UNLIM-1',
    discountCentavos: 150000,
    discountAmount: 1500,
    active: true,
    maxUses: null,
    usedCount: 0,
    createdAt: '2026-12-08T00:00:00Z',
    updatedAt: '2026-12-08T00:00:00Z',
  }));

  // 2. Unauthenticated, runner, pending organizer, no-payment organizer, and out-of-scope organizer/admin CANNOT read or write.
  await assertFails(getDoc(doc(anonDb, 'races', 'race_coupon_a', 'coupons', '21K__EARLY300')));
  await assertFails(getDocs(collection(anonDb, 'races', 'race_coupon_a', 'coupons')));
  await assertFails(setDoc(doc(anonDb, 'races', 'race_coupon_a', 'coupons', '21K__ANON1'), { ...validCoupon, id: '21K__ANON1', code: 'ANON1' }));

  await assertFails(getDoc(doc(runnerDb, 'races', 'race_coupon_a', 'coupons', '21K__EARLY300')));
  await assertFails(getDocs(collection(runnerDb, 'races', 'race_coupon_a', 'coupons')));
  await assertFails(setDoc(doc(runnerDb, 'races', 'race_coupon_a', 'coupons', '21K__RUN1'), { ...validCoupon, id: '21K__RUN1', code: 'RUN1' }));
  await assertFails(updateDoc(doc(runnerDb, 'races', 'race_coupon_a', 'coupons', '21K__EARLY300'), { active: false }));
  await assertFails(deleteDoc(doc(runnerDb, 'races', 'race_coupon_a', 'coupons', '21K__EARLY300')));

  await assertFails(getDoc(doc(pendingDb, 'races', 'race_coupon_a', 'coupons', '21K__EARLY300')));
  await assertFails(getDoc(doc(noPayDb, 'races', 'race_coupon_a', 'coupons', '21K__EARLY300')));
  await assertFails(getDocs(collection(noPayDb, 'races', 'race_coupon_a', 'coupons')));
  await assertFails(setDoc(doc(noPayDb, 'races', 'race_coupon_a', 'coupons', '21K__NOPAY'), { ...validCoupon, id: '21K__NOPAY', code: 'NOPAY' }));

  // Out-of-scope race_coupon_b denied for organizer and selected-race admin.
  await assertFails(getDoc(doc(orgDb, 'races', 'race_coupon_b', 'coupons', '21K__SECRET_B')));
  await assertFails(getDocs(collection(orgDb, 'races', 'race_coupon_b', 'coupons')));
  await assertFails(setDoc(doc(orgDb, 'races', 'race_coupon_b', 'coupons', '21K__OOB1'), { ...validCoupon, id: '21K__OOB1', raceId: 'race_coupon_b', code: 'OOB1' }));
  await assertFails(updateDoc(doc(orgDb, 'races', 'race_coupon_b', 'coupons', '21K__SECRET_B'), { active: false }));
  await assertFails(deleteDoc(doc(orgDb, 'races', 'race_coupon_b', 'coupons', '21K__SECRET_B')));
  await assertFails(getDoc(doc(adminSelDb, 'races', 'race_coupon_b', 'coupons', '21K__SECRET_B')));
  await assertFails(setDoc(doc(adminSelDb, 'races', 'race_coupon_b', 'coupons', '21K__OOB2'), { ...validCoupon, id: '21K__OOB2', raceId: 'race_coupon_b', code: 'OOB2' }));

  // 3. Read-only payment roles (revenue.view / payment.confirm without payment.configure) CAN read/list, CANNOT write/delete.
  await assertSucceeds(getDoc(doc(revOnlyDb, 'races', 'race_coupon_a', 'coupons', '21K__EARLY300')));
  await assertSucceeds(getDocs(collection(revOnlyDb, 'races', 'race_coupon_a', 'coupons')));
  await assertFails(setDoc(doc(revOnlyDb, 'races', 'race_coupon_a', 'coupons', '21K__REV1'), { ...validCoupon, id: '21K__REV1', code: 'REV1' }));
  await assertFails(updateDoc(doc(revOnlyDb, 'races', 'race_coupon_a', 'coupons', '21K__EARLY300'), { active: false }));
  await assertFails(deleteDoc(doc(revOnlyDb, 'races', 'race_coupon_a', 'coupons', '21K__EARLY300')));

  await assertSucceeds(getDoc(doc(confirmOnlyDb, 'races', 'race_coupon_a', 'coupons', '21K__EARLY300')));
  await assertFails(updateDoc(doc(confirmOnlyDb, 'races', 'race_coupon_a', 'coupons', '21K__EARLY300'), { active: false }));

  // 4. Schema & orphan validation rejections on create.
  await assertFails(setDoc(doc(orgDb, 'races', 'race_coupon_a', 'coupons', '21K__USED1'), { ...validCoupon, id: '21K__USED1', code: 'USED1', usedCount: 1 }));
  await assertFails(setDoc(doc(orgDb, 'races', 'race_coupon_a', 'coupons', '21K__ZERO'), { ...validCoupon, id: '21K__ZERO', code: 'ZERO', discountCentavos: 0, discountAmount: 0 }));
  await assertFails(setDoc(doc(orgDb, 'races', 'race_coupon_a', 'coupons', '21K__NEG'), { ...validCoupon, id: '21K__NEG', code: 'NEG', discountCentavos: -100, discountAmount: -1 }));
  await assertFails(setDoc(doc(orgDb, 'races', 'race_coupon_a', 'coupons', '21K__FLOAT'), { ...validCoupon, id: '21K__FLOAT', code: 'FLOAT', discountCentavos: 100.5, discountAmount: 1.005 }));
  await assertFails(setDoc(doc(orgDb, 'races', 'race_coupon_a', 'coupons', '21K__HUGE'), { ...validCoupon, id: '21K__HUGE', code: 'HUGE', discountCentavos: 100000001, discountAmount: 1000001 }));
  await assertFails(setDoc(doc(orgDb, 'races', 'race_coupon_a', 'coupons', '21K__LOW'), { ...validCoupon, id: '21K__LOW', code: 'lower' }));
  await assertFails(setDoc(doc(orgDb, 'races', 'race_coupon_a', 'coupons', '21K__SP'), { ...validCoupon, id: '21K__SP', code: 'BAD CODE' }));
  await assertFails(setDoc(doc(orgDb, 'races', 'race_coupon_a', 'coupons', '21K__SH'), { ...validCoupon, id: '21K__SH', code: 'AB' }));
  await assertFails(setDoc(doc(orgDb, 'races', 'race_coupon_a', 'coupons', '21K__MISMATCH'), { ...validCoupon, id: '21K__OTHER', code: 'MISMATCH' }));
  await assertFails(setDoc(doc(orgDb, 'races', 'race_coupon_a', 'coupons', '21K__WRONG_RACE'), { ...validCoupon, id: '21K__WRONG_RACE', raceId: 'race_coupon_b', code: 'WRONG_RACE' }));
  await assertFails(setDoc(doc(orgDb, 'races', 'race_coupon_a', 'coupons', '21K__BADMAX'), { ...validCoupon, id: '21K__BADMAX', code: 'BADMAX', maxUses: 0 }));
  await assertFails(setDoc(doc(orgDb, 'races', 'race_coupon_a', 'coupons', '21K__BADEXP'), { ...validCoupon, id: '21K__BADEXP', code: 'BADEXP', expiresAt: '2026-12-31T00:00:00Z' }));
  await assertFails(setDoc(doc(orgDb, 'races', 'race_coupon_a', 'coupons', '21K__EXTRA'), { ...validCoupon, id: '21K__EXTRA', code: 'EXTRA', injectedField: 'nope' }));
  await assertFails(setDoc(doc(superAdminDb, 'races', 'nonexistent_race_999', 'coupons', '21K__ORPHAN'), { ...validCoupon, id: '21K__ORPHAN', raceId: 'nonexistent_race_999', code: 'ORPHAN' }));

  // 5. Simulate backend incrementing usedCount to 3, then test valid updates and immutable field locks.
  await env.withSecurityRulesDisabled((ctx) =>
    updateDoc(doc(ctx.firestore(), 'races', 'race_coupon_a', 'coupons', '21K__EARLY300'), { usedCount: 3 }),
  );
  await assertSucceeds(updateDoc(couponRefOrg, {
    distanceId: 'dist_21k_v2',
    discountCentavos: 25000,
    discountAmount: 250,
    active: false,
    maxUses: 200,
    expiresAt: null,
    updatedAt: '2026-12-08T01:00:00Z',
  }));
  await assertFails(updateDoc(couponRefOrg, { usedCount: 0 }));
  await assertFails(updateDoc(couponRefOrg, { usedCount: 4 }));
  await assertFails(updateDoc(couponRefOrg, { code: 'RENAMED' }));
  await assertFails(updateDoc(couponRefOrg, { distanceLabel: '10K' }));
  await assertFails(updateDoc(couponRefOrg, { createdAt: '2026-12-09T00:00:00Z' }));
  await assertFails(updateDoc(couponRefOrg, { id: '21K__HIJACK' }));
  await assertFails(updateDoc(couponRefOrg, { raceId: 'race_coupon_b' }));
  await assertFails(updateDoc(couponRefOrg, { discountCentavos: 0, discountAmount: 0 }));
  await assertFails(updateDoc(couponRefOrg, { extraBypass: true }));

  // 6. Authorized organizer can delete coupon.
  await assertSucceeds(deleteDoc(couponRefOrg));
  await assertSucceeds(deleteDoc(doc(adminSelDb, 'races', 'race_coupon_a', 'coupons', '21K__UNLIM-1')));
});

test('runners/{regId} blocks client coupon forgery, supports backend coupon registrations, and preserves coupon audit fields on manual confirmation', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const root = ctx.firestore();
    for (const uid of ['cpn_runner_1', 'cpn_runner_2', 'cpn_runner_3']) {
      const userDoc = { uid, role: 'runner', approved: true, email: `${uid}@example.com`, displayName: uid, createdAt: '2026-01-01' };
      await setDoc(doc(root, 'users', uid), userDoc);
      const state = policy.accessFor(userDoc);
      await setDoc(doc(root, 'userAccess', uid), {
        ...state,
        permissions: Object.fromEntries(policy.keys.map((key) => [key, policy.can(userDoc, state, key)])),
      });
    }

    // Backend-created discounted pending manual registration (written by paymentsApi via Admin SDK).
    await setDoc(doc(root, 'runners', 'cpn_runner_2_race_coupon_a'), {
      uid: 'cpn_runner_2',
      raceId: 'race_coupon_a',
      fullName: 'Discounted Manual Runner',
      bibNumber: '21-010',
      distance: '21K',
      gender: 'female',
      age: 29,
      shirtSize: 'S',
      emergencyContactPhone: '09170001111',
      paymentStatus: 'pending',
      paymentMethod: 'manual',
      paymentAmount: 1200,
      amountCentavos: 120000,
      originalAmount: 1500,
      originalAmountCentavos: 150000,
      discountAmount: 300,
      discountCentavos: 30000,
      couponCode: 'EARLY300',
      paymentReference: 'GCASH-887766',
      createdAt: '2026-12-08T00:00:00Z',
    });

    // Backend-created 100%-off comp registration (paymentMethod: 'coupon', paymentStatus: 'paid').
    await setDoc(doc(root, 'runners', 'cpn_runner_3_race_coupon_a'), {
      uid: 'cpn_runner_3',
      raceId: 'race_coupon_a',
      fullName: 'Comp Coupon Runner',
      bibNumber: '21-011',
      distance: '21K',
      gender: 'male',
      age: 31,
      shirtSize: 'M',
      emergencyContactPhone: '09172223333',
      paymentStatus: 'paid',
      paymentId: 'coupon_1733600000_abcdef',
      paymentMethod: 'coupon',
      paymentAmount: 0,
      amountCentavos: 0,
      originalAmount: 1500,
      originalAmountCentavos: 150000,
      discountAmount: 1500,
      discountCentavos: 150000,
      couponCode: 'FREE21K',
      paymentPaidAt: '2026-12-08T00:05:00Z',
      createdAt: '2026-12-08T00:05:00Z',
    });
  });

  const r1Db = db('cpn_runner_1');
  const r2Db = db('cpn_runner_2');
  const r3Db = db('cpn_runner_3');
  const orgDb = db('organizer');
  const revOnlyDb = db('coupon_rev_only');
  const confirmOnlyDb = db('coupon_confirm_only');

  const baseReg = {
    uid: 'cpn_runner_1',
    raceId: 'race_coupon_a',
    fullName: 'Runner One',
    bibNumber: '21-001',
    distance: '21K',
    gender: 'male',
    age: 26,
    createdAt: '2026-12-08T00:00:00Z',
  };

  // 1. Runner CANNOT forge coupon fields, discounted paymentAmount, or comp paymentMethod via direct create.
  await assertFails(setDoc(doc(r1Db, 'runners', 'cpn_runner_1_race_coupon_a'), {
    ...baseReg,
    paymentStatus: 'pending',
    paymentMethod: 'manual',
    paymentAmount: 1200,
    paymentReference: 'REF-1234',
  }));
  await assertFails(setDoc(doc(r1Db, 'runners', 'cpn_runner_1_race_coupon_a'), {
    ...baseReg,
    paymentStatus: 'pending',
    paymentMethod: 'manual',
    paymentAmount: 1200,
    amountCentavos: 120000,
    originalAmount: 1500,
    originalAmountCentavos: 150000,
    discountAmount: 300,
    discountCentavos: 30000,
    couponCode: 'EARLY300',
    paymentReference: 'REF-1234',
  }));
  // Even at full price (1500), direct client create cannot attach forged coupon audit metadata.
  await assertFails(setDoc(doc(r1Db, 'runners', 'cpn_runner_1_race_coupon_a'), {
    ...baseReg,
    paymentStatus: 'pending',
    paymentMethod: 'manual',
    paymentAmount: 1500,
    couponCode: 'EARLY300',
    paymentReference: 'REF-1234',
  }));
  await assertFails(setDoc(doc(r1Db, 'runners', 'cpn_runner_1_race_coupon_a'), {
    ...baseReg,
    paymentStatus: 'pending',
    paymentMethod: 'manual',
    paymentAmount: 1500,
    amountCentavos: 150000,
    paymentReference: 'REF-1234',
  }));
  // Direct comp creation is forbidden from browser.
  await assertFails(setDoc(doc(r1Db, 'runners', 'cpn_runner_1_race_coupon_a'), {
    ...baseReg,
    paymentStatus: 'paid',
    paymentId: 'coupon_forged_123456',
    paymentMethod: 'coupon',
    paymentAmount: 0,
    couponCode: 'FREE21K',
    paymentPaidAt: '2026-12-08T00:00:00Z',
  }));
  // Direct free-distance create cannot smuggle couponCode.
  await assertFails(setDoc(doc(r1Db, 'runners', 'cpn_runner_1_race_coupon_a'), {
    ...baseReg,
    distance: '5K',
    couponCode: 'EARLY300',
  }));
  // Direct full-price manual reservation without coupon fields continues working.
  await assertSucceeds(setDoc(doc(r1Db, 'runners', 'cpn_runner_1_race_coupon_a'), {
    ...baseReg,
    paymentStatus: 'pending',
    paymentMethod: 'manual',
    paymentAmount: 1500,
    paymentReference: 'REF-FULL-1500',
  }));
  // Runner cannot inject couponCode or discountAmount via update either.
  await assertFails(updateDoc(doc(r1Db, 'runners', 'cpn_runner_1_race_coupon_a'), { couponCode: 'EARLY300' }));
  await assertFails(updateDoc(doc(r1Db, 'runners', 'cpn_runner_1_race_coupon_a'), { paymentAmount: 1200, discountAmount: 300 }));

  // 2. Runner CAN update shirtSize & emergencyContactPhone on backend-created discounted manual AND comp coupon registrations,
  //    but CANNOT alter coupon/payment fields or switch distance.
  const pendingManualRef = doc(r2Db, 'runners', 'cpn_runner_2_race_coupon_a');
  await assertSucceeds(updateDoc(pendingManualRef, { shirtSize: 'M', emergencyContactPhone: '09179998888' }));
  await assertFails(updateDoc(pendingManualRef, { couponCode: 'TAMPERED' }));
  await assertFails(updateDoc(pendingManualRef, { discountAmount: 1500 }));
  await assertFails(updateDoc(pendingManualRef, { discountCentavos: 150000 }));
  await assertFails(updateDoc(pendingManualRef, { amountCentavos: 0 }));
  await assertFails(updateDoc(pendingManualRef, { couponCode: deleteField() }));
  await assertFails(updateDoc(pendingManualRef, { distance: '5K' }));

  const compRunnerRef = doc(r3Db, 'runners', 'cpn_runner_3_race_coupon_a');
  await assertSucceeds(updateDoc(compRunnerRef, { shirtSize: 'XL', emergencyContactPhone: '09174445555' }));
  await assertFails(updateDoc(compRunnerRef, { couponCode: 'TAMPERED' }));
  await assertFails(updateDoc(compRunnerRef, { discountAmount: 0 }));
  await assertFails(updateDoc(compRunnerRef, { originalAmount: 0 }));
  await assertFails(updateDoc(compRunnerRef, { distance: '5K' }));

  // 3. Scoped organizer / payment.confirm CANNOT tamper with coupon audit fields or paymentAmount during confirmation,
  //    and unauthorized callers cannot confirm.
  const confirmPayload = {
    paymentStatus: 'paid',
    paymentMethod: 'manual',
    paymentId: 'manual_race_coupon_a_cpn_runner_2',
    paymentPaidAt: '2026-12-08T02:00:00Z',
  };
  await assertFails(updateDoc(doc(r2Db, 'runners', 'cpn_runner_2_race_coupon_a'), confirmPayload));
  await assertFails(updateDoc(doc(revOnlyDb, 'runners', 'cpn_runner_2_race_coupon_a'), confirmPayload));
  await assertFails(updateDoc(doc(orgDb, 'runners', 'cpn_runner_2_race_coupon_a'), { ...confirmPayload, couponCode: 'OTHER999' }));
  await assertFails(updateDoc(doc(orgDb, 'runners', 'cpn_runner_2_race_coupon_a'), { ...confirmPayload, couponCode: deleteField() }));
  await assertFails(updateDoc(doc(orgDb, 'runners', 'cpn_runner_2_race_coupon_a'), { ...confirmPayload, discountAmount: 0, discountCentavos: 0 }));
  await assertFails(updateDoc(doc(orgDb, 'runners', 'cpn_runner_2_race_coupon_a'), { ...confirmPayload, originalAmount: 1200, originalAmountCentavos: 120000 }));
  await assertFails(updateDoc(doc(orgDb, 'runners', 'cpn_runner_2_race_coupon_a'), { ...confirmPayload, paymentAmount: 1500, amountCentavos: 150000 }));
  await assertFails(updateDoc(doc(orgDb, 'runners', 'cpn_runner_2_race_coupon_a'), { ...confirmPayload, paymentReference: 'FORGED-REF' }));
  await assertFails(updateDoc(doc(orgDb, 'runners', 'cpn_runner_2_race_coupon_a'), { ...confirmPayload, fullName: 'Hijacked Name' }));

  // 4. Scoped caller with payment.confirm CAN confirm the pending discounted manual registration intact.
  await assertSucceeds(updateDoc(doc(confirmOnlyDb, 'runners', 'cpn_runner_2_race_coupon_a'), confirmPayload));
  // Runner can still update shirtSize after manual confirmation, organizer can perform multi-field roster ops without touching payment fields, and re-confirmation is blocked.
  await assertSucceeds(updateDoc(pendingManualRef, { shirtSize: 'L' }));
  await assertSucceeds(updateDoc(doc(orgDb, 'runners', 'cpn_runner_2_race_coupon_a'), {
    fullName: 'Discounted Manual Runner Verified',
    bibNumber: '21-012',
    chipId: 'E200COUPON01',
    kitClaimedAt: '2026-12-08T03:00:00Z',
  }));
  await assertFails(updateDoc(doc(orgDb, 'runners', 'cpn_runner_2_race_coupon_a'), {
    ...confirmPayload,
    paymentId: 'manual_reconfirm_attempt_2',
  }));
});

test('races/{raceId} validates registrationRedirectEnabled/Url, race.registration permission, and blocks self-registration', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const root = ctx.firestore();
    for (const staleId of [
      'race_redirect_valid',
      'race_redirect_off',
      'race_redirect_missing_url',
      'race_redirect_bad_scheme',
      'race_redirect_bad_data',
      'race_redirect_no_scheme',
      'race_redirect_too_long',
      'race_redirect_bad_bool',
      'race_redirect_no_perm',
      'race_paid_collab_redirect',
      'race_redirect_manual_paid',
    ]) {
      await deleteDoc(doc(root, 'races', staleId));
    }
    for (const staleRunnerId of [
      'runner_race_redirect_valid',
      'runner_race_redirect_off',
      'runner_race_redirect_manual_paid',
    ]) {
      await deleteDoc(doc(root, 'runners', staleRunnerId));
    }
    const regOnlyUser = { uid: 'org_reg_only', role: 'organizer', approved: true };
    const regOnlyState = { status: 'active', scope: 'owned-assigned', raceIds: [], overrides: { 'payment.configure': false } };
    await setDoc(doc(root, 'users', regOnlyUser.uid), {
      ...regOnlyUser,
      email: 'org_reg_only@example.com',
      displayName: 'Org Reg Only',
      createdAt: '2026-01-01',
    });
    await setDoc(doc(root, 'userAccess', regOnlyUser.uid), {
      ...regOnlyState,
      permissions: Object.fromEntries(policy.keys.map((key) => [key, policy.can(regOnlyUser, regOnlyState, key)])),
    });

    const noRegUser = { uid: 'org_no_reg', role: 'organizer', approved: true };
    const noRegState = { status: 'active', scope: 'owned-assigned', raceIds: [], overrides: { 'race.registration': false } };
    await setDoc(doc(root, 'users', noRegUser.uid), {
      ...noRegUser,
      email: 'org_no_reg@example.com',
      displayName: 'Org No Reg',
      createdAt: '2026-01-01',
    });
    await setDoc(doc(root, 'userAccess', noRegUser.uid), {
      ...noRegState,
      permissions: Object.fromEntries(policy.keys.map((key) => [key, policy.can(noRegUser, noRegState, key)])),
    });

    await setDoc(doc(root, 'races', 'race_paid_collab_redirect'), {
      id: 'race_paid_collab_redirect',
      createdBy: 'organizer',
      organizerIds: ['org_reg_only', 'org_no_reg'],
      createdAt: '2026-12-08T00:00:00Z',
      name: 'Paid Collab Redirect Race',
      date: '2026-12-20',
      registrationOpen: true,
      onlinePaymentEnabled: true,
      checkpoints: [],
      distances: [{ id: '10K', label: '10K', km: 10, price: 850 }],
    });

    await setDoc(doc(root, 'races', 'race_redirect_manual_paid'), {
      id: 'race_redirect_manual_paid',
      createdBy: 'organizer',
      createdAt: '2026-12-08T00:00:00Z',
      name: 'Redirected Manual Paid Race',
      date: '2026-12-20',
      registrationOpen: true,
      registrationRedirectEnabled: true,
      registrationRedirectUrl: 'https://partner.example.ph/manual-paid',
      onlinePaymentEnabled: false,
      manualPaymentEnabled: true,
      manualPaymentInstructions: 'GCash',
      checkpoints: [],
      distances: [{ id: '10K', label: '10K', km: 10, price: 850 }],
    });
  });

  const orgDb = db('organizer');
  const regOnlyDb = db('org_reg_only');
  const noRegDb = db('org_no_reg');
  const runnerDb = db('runner');

  // Create succeeds with enabled + valid https URL, and with disabled + empty URL.
  await assertSucceeds(setDoc(doc(orgDb, 'races', 'race_redirect_valid'), {
    id: 'race_redirect_valid',
    createdBy: 'organizer',
    createdAt: '2026-12-09T00:00:00Z',
    name: 'External Redirect Race',
    date: '2026-12-20',
    registrationOpen: true,
    registrationRedirectEnabled: true,
    registrationRedirectUrl: 'https://partner.example.ph/register/manila',
    checkpoints: [],
    distances: [{ id: '5K', label: '5K', km: 5, price: 0 }],
  }));
  await assertSucceeds(setDoc(doc(orgDb, 'races', 'race_redirect_off'), {
    id: 'race_redirect_off',
    createdBy: 'organizer',
    createdAt: '2026-12-09T00:00:00Z',
    name: 'Redirect Off Race',
    date: '2026-12-20',
    registrationOpen: true,
    registrationRedirectEnabled: false,
    registrationRedirectUrl: '',
    checkpoints: [],
    distances: [{ id: '5K', label: '5K', km: 5, price: 0 }],
  }));

  // Create rejects enabled without URL, unsafe URL scheme, or non-bool flag.
  await assertFails(setDoc(doc(orgDb, 'races', 'race_redirect_missing_url'), {
    id: 'race_redirect_missing_url',
    createdBy: 'organizer',
    createdAt: '2026-12-09T00:00:00Z',
    name: 'Missing URL',
    date: '2026-12-20',
    registrationRedirectEnabled: true,
    registrationRedirectUrl: '',
  }));
  await assertFails(setDoc(doc(orgDb, 'races', 'race_redirect_bad_scheme'), {
    id: 'race_redirect_bad_scheme',
    createdBy: 'organizer',
    createdAt: '2026-12-09T00:00:00Z',
    name: 'Bad Scheme',
    date: '2026-12-20',
    registrationRedirectEnabled: true,
    registrationRedirectUrl: 'javascript:alert(1)',
  }));
  await assertFails(setDoc(doc(orgDb, 'races', 'race_redirect_bad_data'), {
    id: 'race_redirect_bad_data',
    createdBy: 'organizer',
    createdAt: '2026-12-09T00:00:00Z',
    name: 'Bad Data Scheme',
    date: '2026-12-20',
    registrationRedirectEnabled: true,
    registrationRedirectUrl: 'data:text/html,<script>alert(1)</script>',
  }));
  await assertFails(setDoc(doc(orgDb, 'races', 'race_redirect_no_scheme'), {
    id: 'race_redirect_no_scheme',
    createdBy: 'organizer',
    createdAt: '2026-12-09T00:00:00Z',
    name: 'Missing Scheme',
    date: '2026-12-20',
    registrationRedirectEnabled: true,
    registrationRedirectUrl: 'example.com/no-scheme',
  }));
  await assertFails(setDoc(doc(orgDb, 'races', 'race_redirect_too_long'), {
    id: 'race_redirect_too_long',
    createdBy: 'organizer',
    createdAt: '2026-12-09T00:00:00Z',
    name: 'Overlong URL',
    date: '2026-12-20',
    registrationRedirectEnabled: true,
    registrationRedirectUrl: `https://partner.example.ph/${'a'.repeat(2030)}`,
  }));
  await assertFails(setDoc(doc(orgDb, 'races', 'race_redirect_bad_bool'), {
    id: 'race_redirect_bad_bool',
    createdBy: 'organizer',
    createdAt: '2026-12-09T00:00:00Z',
    name: 'Bad Bool',
    date: '2026-12-20',
    registrationRedirectEnabled: 'yes',
    registrationRedirectUrl: 'https://partner.example.ph/register',
  }));
  // Create without race.registration permission cannot enable redirection.
  await assertFails(setDoc(doc(noRegDb, 'races', 'race_redirect_no_perm'), {
    id: 'race_redirect_no_perm',
    createdBy: 'org_no_reg',
    createdAt: '2026-12-09T00:00:00Z',
    name: 'No Reg Perm',
    date: '2026-12-20',
    registrationRedirectEnabled: true,
    registrationRedirectUrl: 'https://partner.example.ph/register',
  }));

  // Collaborator with race.registration (and without payment.configure) can toggle redirect on an existing paid race.
  await assertSucceeds(updateDoc(doc(regOnlyDb, 'races', 'race_paid_collab_redirect'), {
    registrationRedirectEnabled: true,
    registrationRedirectUrl: 'https://partner.example.ph/paid-race',
  }));
  // Disabling preserves URL cleanly via deleteField() or false.
  await assertSucceeds(updateDoc(doc(regOnlyDb, 'races', 'race_paid_collab_redirect'), {
    registrationRedirectEnabled: deleteField(),
  }));
  // Re-enabling without changing URL works because saved URL is still valid; clearing URL while enabled fails.
  await assertSucceeds(updateDoc(doc(regOnlyDb, 'races', 'race_paid_collab_redirect'), {
    registrationRedirectEnabled: true,
  }));
  await assertFails(updateDoc(doc(regOnlyDb, 'races', 'race_paid_collab_redirect'), {
    registrationRedirectUrl: '',
  }));
  await assertFails(updateDoc(doc(regOnlyDb, 'races', 'race_paid_collab_redirect'), {
    registrationRedirectUrl: 'javascript:alert(1)',
  }));

  // Collaborator without race.registration cannot change redirect fields.
  await assertFails(updateDoc(doc(noRegDb, 'races', 'race_paid_collab_redirect'), {
    registrationRedirectEnabled: false,
  }));
  await assertFails(updateDoc(doc(runnerDb, 'races', 'race_paid_collab_redirect'), {
    registrationRedirectEnabled: false,
  }));

  // Runner self-registration with valid core schema succeeds on race_redirect_off (positive control)
  // and is blocked on both free and manual-payment races when registrationRedirectEnabled == true.
  const validFreeRunnerPayload = {
    uid: 'runner',
    fullName: 'Verified Runner',
    gender: 'male',
    age: 28,
    distance: '5K',
    entryCategory: 'solo',
    bibNumber: '5-001',
    shirtSize: 'M',
    createdAt: '2026-12-09T01:00:00Z',
  };
  await assertSucceeds(setDoc(doc(runnerDb, 'runners', 'runner_race_redirect_off'), {
    ...validFreeRunnerPayload,
    raceId: 'race_redirect_off',
  }));
  await assertFails(setDoc(doc(runnerDb, 'runners', 'runner_race_redirect_valid'), {
    ...validFreeRunnerPayload,
    raceId: 'race_redirect_valid',
  }));
  await assertFails(setDoc(doc(runnerDb, 'runners', 'runner_race_redirect_manual_paid'), {
    ...validFreeRunnerPayload,
    raceId: 'race_redirect_manual_paid',
    distance: '10K',
    bibNumber: '10-001',
    paymentStatus: 'pending',
    paymentMethod: 'manual',
    paymentAmount: 850,
    paymentReference: 'GCASH-9999',
  }));
});

test('organizer with legacy sparse permissions map can save full multi-field race and payment settings without hitting the 1000-expression limit', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const root = ctx.firestore();
    await setDoc(doc(root, 'users', 'org_sparse'), {
      uid: 'org_sparse',
      role: 'organizer',
      approved: true,
      email: 'org_sparse@example.com',
      displayName: 'Org Sparse',
      createdAt: '2026-01-01',
    });
    // Sparse legacy userAccess with empty permissions map forces presetForRole fallback on every checked permission.
    await setDoc(doc(root, 'userAccess', 'org_sparse'), {
      status: 'active',
      scope: 'owned-assigned',
      raceIds: [],
      overrides: {},
      permissions: {},
    });
    await setDoc(doc(root, 'races', 'race_sparse_pay'), {
      id: 'race_sparse_pay',
      createdBy: 'org_sparse',
      createdAt: '2026-12-01T00:00:00Z',
      name: 'Sparse Perm Race',
      date: '2027-03-01',
      registrationOpen: true,
      onlinePaymentEnabled: false,
      manualPaymentEnabled: false,
      paymentFeeMode: 'absorbed',
      podiumIneligibleBibs: { '10K-001': 'Sub-runner' },
      distances: [{ id: 'd1', km: 10, label: '10K', price: 1500 }],
      checkpoints: [
        { id: 's', label: 'Start', type: 'start', order: 0 },
        { id: 'f', label: 'Finish', type: 'finish', order: 1 },
      ],
      inclusions: ['Medal'],
    });
  });

  const orgSparseDb = db('org_sparse');
  // Full multi-field Race Setup + Payment save must stay well under the 1,000-expression budget.
  await assertSucceeds(updateDoc(doc(orgSparseDb, 'races', 'race_sparse_pay'), {
    name: 'Sparse Perm Race Updated',
    date: '2027-03-02',
    inclusions: ['Medal', 'Shirt'],
    onlinePaymentEnabled: false,
    manualPaymentEnabled: true,
    manualPaymentInstructions: 'GCash 0917 555 0101',
    paymentFeeMode: 'passed_on',
    registrationOpen: true,
    registrationCloseDate: '2027-02-28',
    distances: [
      { id: 'd1', km: 10, label: '10K', price: 1600 },
      { id: 'd2', km: 21, label: '21K', price: 2100 },
    ],
    checkpoints: [
      { id: 's', label: 'Start Arch', type: 'start', order: 0 },
      { id: 'f', label: 'Finish Arch', type: 'finish', order: 1 },
    ],
    posterImage: 'https://firebasestorage.googleapis.com/v0/b/racepulseph.appspot.com/o/p.jpg',
    raceBibShowQrCode: true,
    penaltyAffectsCutoff: false,
  }));

  // Clearing podiumIneligibleBibs via deleteField() by authorized timing staff succeeds cleanly (no undefined-property crash),
  // while unauthorized callers still cannot clear or alter it.
  await assertSucceeds(updateDoc(doc(orgSparseDb, 'races', 'race_sparse_pay'), {
    podiumIneligibleBibs: deleteField(),
  }));
  await assertFails(updateDoc(doc(db('runner'), 'races', 'race_sparse_pay'), {
    podiumIneligibleBibs: deleteField(),
  }));
});

test('first-time runner can get own non-existent registration doc and complete full runTransaction registration (free and manual payment)', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const root = ctx.firestore();
    await setDoc(doc(root, 'races', 'race_first_reg_free'), {
      id: 'race_first_reg_free',
      createdBy: 'organizer',
      createdAt: '2026-01-01',
      name: 'First-Time Free Race',
      date: '2026-12-20',
      registrationOpen: true,
      checkpoints: [],
      distances: [{ id: '5K', label: '5K', km: 5, price: 0 }],
    });
    await setDoc(doc(root, 'races', 'race_first_reg_manual'), {
      id: 'race_first_reg_manual',
      createdBy: 'organizer',
      createdAt: '2026-01-01',
      name: 'First-Time Manual Payment Race',
      date: '2026-12-21',
      registrationOpen: true,
      manualPaymentEnabled: true,
      checkpoints: [],
      distances: [{ id: '10K', label: '10K', km: 10, price: 850 }],
    });
  });

  const runnerDb = db('runner');

  // Own non-existent registration doc getDoc succeeds and reports exists() === false.
  const missingOwnSnap = await assertSucceeds(getDoc(doc(runnerDb, 'runners', 'runner_race_first_reg_free')));
  assert.equal(missingOwnSnap.exists(), false);

  // Another user's non-existent registration doc, prefix collision, empty raceId, and unauthenticated getDoc all fail.
  await assertFails(getDoc(doc(runnerDb, 'runners', 'other_race_first_reg_free')));
  await assertFails(getDoc(doc(runnerDb, 'runners', 'runner2_race_first_reg_free')));
  await assertFails(getDoc(doc(runnerDb, 'runners', 'runner_')));
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'runners', 'runner_race_first_reg_free')));

  // Full first-time registration transaction for a free race: tx.get(runnerRef), tx.get(counterRef), tx.set(counterRef), tx.set(runnerRef).
  const freeRunnerRef = doc(runnerDb, 'runners', 'runner_race_first_reg_free');
  const freeCounterRef = doc(runnerDb, 'bibCounters', 'race_first_reg_free_5K_solo');
  await assertSucceeds(runTransaction(runnerDb, async (tx) => {
    const [existingSnap, counterSnap] = await Promise.all([
      tx.get(freeRunnerRef),
      tx.get(freeCounterRef),
    ]);
    assert.equal(existingSnap.exists(), false);
    const next = (counterSnap.exists() ? Number(counterSnap.data().count || 0) : 0) + 1;
    tx.set(freeCounterRef, { count: next, raceId: 'race_first_reg_free' });
    tx.set(freeRunnerRef, {
      uid: 'runner',
      raceId: 'race_first_reg_free',
      fullName: 'RUNNER ONE',
      firstName: 'RUNNER',
      lastName: 'ONE',
      bibNumber: '5-001',
      distance: '5K',
      entryCategory: 'solo',
      gender: 'male',
      age: 28,
      emergencyContactName: 'JANE DOE',
      emergencyContactPhone: '09171234567',
      shirtSize: 'M',
      createdAt: '2026-12-14T09:00:00Z',
      termsAcceptedAt: '2026-12-14T09:00:00Z',
      marketingOptIn: false,
    });
  }));

  // Full first-time registration transaction for a manual-payment race.
  const manualRunnerRef = doc(runnerDb, 'runners', 'runner_race_first_reg_manual');
  const manualCounterRef = doc(runnerDb, 'bibCounters', 'race_first_reg_manual_10K_solo');
  await assertSucceeds(runTransaction(runnerDb, async (tx) => {
    const [existingSnap, counterSnap] = await Promise.all([
      tx.get(manualRunnerRef),
      tx.get(manualCounterRef),
    ]);
    assert.equal(existingSnap.exists(), false);
    const next = (counterSnap.exists() ? Number(counterSnap.data().count || 0) : 0) + 1;
    tx.set(manualCounterRef, { count: next, raceId: 'race_first_reg_manual' });
    tx.set(manualRunnerRef, {
      uid: 'runner',
      raceId: 'race_first_reg_manual',
      fullName: 'RUNNER ONE',
      firstName: 'RUNNER',
      lastName: 'ONE',
      bibNumber: '10-001',
      distance: '10K',
      entryCategory: 'solo',
      gender: 'male',
      age: 28,
      emergencyContactName: 'JANE DOE',
      emergencyContactPhone: '09171234567',
      shirtSize: 'M',
      createdAt: '2026-12-14T09:05:00Z',
      termsAcceptedAt: '2026-12-14T09:05:00Z',
      marketingOptIn: false,
      paymentStatus: 'pending',
      paymentMethod: 'manual',
      paymentAmount: 850,
      paymentReference: 'GCASH-20261214',
    });
  }));
});





