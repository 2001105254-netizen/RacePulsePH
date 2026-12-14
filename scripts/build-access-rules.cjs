const fs = require('fs');
const policy = require('../functions/access-policy');
let source = fs.readFileSync('scripts/firestore-base.rules', 'utf8').replace(/^\uFEFF/, '').replaceAll('\r\n','\n');
function block(marker, replacement) {
  const start=source.indexOf(marker); if(start<0)throw Error(marker);
  const open=source.indexOf('{',start+marker.length); let depth=1,i=open+1;
  for(;i<source.length && depth;i++){if(source[i]==='{')depth++;else if(source[i]==='}')depth--;}
  source=source.slice(0,start)+replacement+source.slice(i);
}
// Regenerate this bounded helper region whenever presets change.
const markerStart = '    // ACCESS POLICY GENERATED START', markerEnd = '    // ACCESS POLICY GENERATED END';
if(source.includes(markerStart)) source=source.slice(0,source.indexOf(markerStart))+source.slice(source.indexOf(markerEnd)+markerEnd.length);
const presets = Object.fromEntries(policy.roles.map(role=>[role,policy.defaults(role)]));
const literal = value => JSON.stringify(value).replaceAll('"', "'");
const helpers = `${markerStart}
    match /userAccess/{uid} { allow read: if request.auth != null && (request.auth.uid == uid || isSuperAdmin()); allow write: if false; }
    match /accessHistory/{id} { allow read, write: if false; }
    match /accessSystem/{id} { allow read: if isSuperAdmin(); allow write: if false; }
    function accessForCaller(caller) {
      let accSnap = get(/databases/$(database)/documents/userAccess/$(request.auth.uid));
      return accSnap != null
        ? accSnap.data
        : {'status': 'active', 'scope': caller.role in ['admin','superadmin'] ? 'all' : 'owned-assigned', 'raceIds': [], 'overrides': {}};
    }
    function access() {
      return accessForCaller(callerDoc().data);
    }
    function presetForRole(role, action) {
      let parts = action.split('[.]');
      return role == 'superadmin'
        || (role == 'admin' && !(action in ['highlights.playlist', 'bibs.studio']))
        || (role == 'organizer' && !(parts[0] in ['engraving', 'highlights', 'badges', 'clubs', 'moderation']) && !(action in ['users.view', 'timing.correct', 'bibs.studio']))
        || (role == 'runner' && parts.size() >= 2 && parts[0] == 'personal');
    }
    function preset(action) {
      return presetForRole(callerDoc().data.role, action);
    }
    function directAction(p, o, role, action) {
      let val = o.get(action, p.get(action, null));
      return val != null ? val == true : presetForRole(role, action);
    }
    function rolePerm(action, role, p, o) {
      return role == 'superadmin' || directAction(p, o, role, action);
    }
    function racePerm(action, role, p, o) {
      let val = o.get(action, p.get(action, null));
      return role == 'superadmin' || (val != null ? val == true : (role == 'admin' || (role == 'organizer' && action != 'timing.correct')));
    }
    function runnerPerm(action, role, approved, p, o) {
      let val = o.get(action, p.get(action, null));
      return (role != 'organizer' || approved || action == 'personal.register')
        && (role == 'superadmin' || (val != null ? val == true : (action == 'personal.register' || role == 'admin' || role == 'organizer')));
    }
    function permBase(action, role, approved, p, o) {
      return (role != 'organizer' || approved || action == 'personal.register')
        && rolePerm(action, role, p, o);
    }
    function actionDepsOk(p, o, role, action) {
      return (action == 'highlights.manage' || action == 'highlights.settings') ? directAction(p, o, role, 'highlights.view')
        : action == 'highlights.playlist' ? (directAction(p, o, role, 'highlights.view') && directAction(p, o, role, 'highlights.settings'))
        : (action == 'routes.create' || action == 'routes.edit' || action == 'routes.media' || action == 'routes.archive') ? directAction(p, o, role, 'routes.view')
        : action == 'routes.publish' ? (directAction(p, o, role, 'routes.view') && directAction(p, o, role, 'routes.edit'))
        : action == 'routes.assign' ? (directAction(p, o, role, 'routes.view') && directAction(p, o, role, 'race.view'))
        : (action == 'badges.manage' || action == 'badges.grant') ? directAction(p, o, role, 'badges.view')
        : action == 'clubs.manage' ? directAction(p, o, role, 'clubs.view')
        : action == 'personal.checkout' ? directAction(p, o, role, 'personal.register')
        : action == 'personal.certificates' ? directAction(p, o, role, 'personal.results')
        : action == 'personal.invites' ? directAction(p, o, role, 'personal.friends')
        : true;
    }
    function callerHasAction(acc, role, action) {
      return directAction(acc.get('permissions', {}), acc.get('overrides', {}), role, action);
    }
    function fallbackPermission(action) {
      let caller = callerDoc().data;
      return callerHasAction(accessForCaller(caller), caller.role, action);
    }
    function permissionForCaller(action, caller, acc) {
      let role = caller.role;
      let p = acc.get('permissions', {});
      let o = acc.get('overrides', {});
      return acc.status == 'active'
        && caller.get('accessRemoved', false) != true
        && (role != 'organizer' || caller.get('approved', false) == true || action.matches('personal[.].*'))
        && (role == 'superadmin'
          || (directAction(p, o, role, action)
            && (!(action in ['highlights.manage','highlights.settings','highlights.playlist','routes.create','routes.edit','routes.media','routes.publish','routes.assign','routes.archive','badges.manage','badges.grant','clubs.manage','personal.checkout','personal.certificates','personal.invites'])
              || actionDepsOk(p, o, role, action))));
    }
    function permissionWithCaller(action, caller) {
      return permissionForCaller(action, caller, accessForCaller(caller));
    }
    function permission(action) {
      let callerSnap = request.auth != null ? get(/databases/$(database)/documents/users/$(request.auth.uid)) : null;
      let accSnap = request.auth != null ? get(/databases/$(database)/documents/userAccess/$(request.auth.uid)) : null;
      return callerSnap != null && permissionForCaller(action, callerSnap.data,
        accSnap != null ? accSnap.data : {'status': 'active', 'scope': callerSnap.data.role in ['admin','superadmin'] ? 'all' : 'owned-assigned', 'raceIds': [], 'overrides': {}});
    }
    function isSuperAdminWithCaller(caller) {
      return caller.role == 'superadmin'
        && caller.get('accessRemoved', false) != true
        && accessForCaller(caller).status == 'active';
    }
    function raceOwnedOrAssigned(raceId) {
      let race = get(/databases/$(database)/documents/races/$(raceId)).data;
      return race.createdBy == request.auth.uid || request.auth.uid in race.get('organizerIds', []);
    }
    function raceScopeForCaller(raceId, caller, acc) {
      // Super Admin remains global even if an older userAccess document has
      // an obsolete selected/owned scope.
      return caller.role == 'superadmin' || acc.scope == 'all'
        || (acc.scope == 'selected' && raceId in acc.raceIds)
        || (acc.scope == 'owned-assigned' && raceOwnedOrAssigned(raceId));
    }
    function raceScopeWithCaller(raceId, caller) {
      return raceScopeForCaller(raceId, caller, accessForCaller(caller));
    }
    function raceScope(raceId) {
      let callerSnap = request.auth != null ? get(/databases/$(database)/documents/users/$(request.auth.uid)) : null;
      return callerSnap != null && raceScopeWithCaller(raceId, callerSnap.data);
    }
    function racePermissionWithCaller(action, raceId, caller) {
      let acc = accessForCaller(caller);
      return permissionForCaller(action, caller, acc) && raceScopeForCaller(raceId, caller, acc);
    }
    function racePermission(action, raceId) {
      let callerSnap = request.auth != null ? get(/databases/$(database)/documents/users/$(request.auth.uid)) : null;
      return callerSnap != null && racePermissionWithCaller(action, raceId, callerSnap.data);
    }
    function changed(fields) { return request.resource.data.diff(resource.data).affectedKeys().hasAny(fields); }
    function raceTimingLocked(raceId) {
      let raceData = get(/databases/$(database)/documents/races/$(raceId)).data;
      return (raceData.get('completedAt', null) != null && raceData.get('completedAt', '') != '')
        || (raceData.get('gunStartTime', null) != null && raceData.get('gunStartTime', '') != '')
        || (raceData.get('waveStartTimes', {}) is map && raceData.get('waveStartTimes', {}).size() > 0);
    }
    function canDeleteTestRaceWithCaller(raceId, raceData, caller) {
      let acc = accessForCaller(caller);
      return acc.status == 'active'
        && caller.get('accessRemoved', false) != true
        && (
          caller.role == 'superadmin'
          || (
            permissionForCaller('race.edit', caller, acc)
            && raceScopeForCaller(raceId, caller, acc)
            && (raceData.createdBy == request.auth.uid || caller.role == 'admin')
          )
        );
    }
    function canDeleteTestRaceDoc(raceId, raceData) {
      return raceData != null
        && raceData.get('isTestRace', false) == true
        && request.auth != null
        && exists(/databases/$(database)/documents/users/$(request.auth.uid))
        && canDeleteTestRaceWithCaller(raceId, raceData, callerDoc().data);
    }
    function canDeleteTestRace(raceId) {
      return request.auth != null
        && isValidId(raceId)
        && exists(/databases/$(database)/documents/races/$(raceId))
        && canDeleteTestRaceDoc(raceId, get(/databases/$(database)/documents/races/$(raceId)).data);
    }
${markerEnd}`;
source=source.replace('    function isValidId(id)',helpers+'\n\n    function isValidId(id)');
block('function isSuperAdmin()',`function isSuperAdmin() {
      let callerSnap = request.auth != null ? get(/databases/$(database)/documents/users/$(request.auth.uid)) : null;
      return callerSnap != null && isSuperAdminWithCaller(callerSnap.data);
    }`);
block('function managesRace(raceId)',`function managesRace(raceId) { return racePermission('race.view', raceId); }`);
block('function ownsRecordedSplit(raceId, bibNumber)',`function ownsRecordedSplit(raceId, bibNumber) {
      let directRegistration = exists(/databases/$(database)/documents/runners/$(request.auth.uid + '_' + raceId))
        && get(/databases/$(database)/documents/runners/$(request.auth.uid + '_' + raceId)).data.bibNumber == bibNumber;
      // Imported/Google Form runners can securely link their physical bib to
      // their account through the server-side QR claim flow. The claim stores
      // only the profile needed for their own race screen.
      let bibClaim = exists(/databases/$(database)/documents/runnerClaims/$(request.auth.uid + '_' + raceId))
        && get(/databases/$(database)/documents/runnerClaims/$(request.auth.uid + '_' + raceId)).data.bibNumber == bibNumber;
      return isSignedIn() && (directRegistration || bibClaim);
    }`);
block('match /users/{uid}',`match /users/{uid} {
      allow read: if (request.auth != null && request.auth.uid == uid) || isSuperAdmin() || permission('users.view') || (permission('race.team') && resource.data.role == 'organizer' && resource.data.approved == true);
      allow create: if request.auth != null && request.auth.token.email_verified == true && request.auth.uid == uid
        && !isRemovedAccount(uid) && isValidUserCreate(request.resource.data)
        && request.resource.data.role in ['runner','organizer','superadmin']
        && request.resource.data.uid == uid && request.resource.data.email == request.auth.token.email;
      allow update: if request.auth != null && request.auth.uid == uid
        && !isRemovedAccount(uid)
        && (!exists(/databases/$(database)/documents/userAccess/$(uid)) || get(/databases/$(database)/documents/userAccess/$(uid)).data.get('status', 'active') == 'active')
        && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['displayName','firstName','middleInitial','lastName','nickname','photoURL','coverURL','coverPreset','bio','location','runClub','favoriteDistance','socialLink','emergencyContactName','emergencyContactPhone','shirtSize','medicalNotes','username','marketingOptIn','marketingUpdatedAt','weightKg','heightCm','onboardingSteps','primaryClubId','allowMessageRequests'])
        && request.resource.data.displayName is string && request.resource.data.displayName.size() >= 1 && request.resource.data.displayName.size() <= 100
        && hasSafeProfileDetails(request.resource.data)
        && (!changed(['username']) || (resource.data.get('username', '') in [null, ''] && hasValidUsernameBinding(uid, request.resource.data)));
      allow delete: if request.auth != null && request.auth.uid == uid && resource.data.role != 'superadmin';
    }`);
block('match /removedAccounts/{uid}',`match /removedAccounts/{uid} { allow read: if isSuperAdmin(); allow write: if false; }`);
block('match /races/{raceId}',`function isValidWaveTimingSettings(settings) {
      return settings is map && settings.size() <= 32;
    }

    function isValidRaceRedirect(data) {
      return (!('registrationRedirectEnabled' in data) || data.registrationRedirectEnabled is bool)
        && (!('registrationRedirectUrl' in data) || data.registrationRedirectUrl == '' || isSafeHttpUrl(data.registrationRedirectUrl))
        && (!(data.get('registrationRedirectEnabled', false) == true) || isSafeHttpUrl(data.get('registrationRedirectUrl', '')));
    }

    function hasValidVirtualRaceFields(data) {
      return (!('raceMode' in data) || data.raceMode in ['onsite', 'virtual'])
        && (!('virtualWindowStart' in data) || (data.virtualWindowStart is string && data.virtualWindowStart.size() <= 16))
        && (!('virtualWindowEnd' in data) || (data.virtualWindowEnd is string && data.virtualWindowEnd.size() <= 16));
    }

    function raceCreateAllowed(raceId) {
      let callerSnap = request.auth != null ? get(/databases/$(database)/documents/users/$(request.auth.uid)) : null;
      return callerSnap != null && raceCreateAllowedWithCaller(raceId, callerSnap.data);
    }

    function raceCreateAllowedWithCaller(raceId, caller) {
      let acc = accessForCaller(caller);
      let role = caller.role;
      let p = acc.get('permissions', {});
      let o = acc.get('overrides', {});
      let data = request.resource.data;
      return acc.status == 'active'
        && caller.get('accessRemoved', false) != true
        && (role != 'organizer' || caller.get('approved', false) == true)
        && racePerm('race.create', role, p, o)
        && data.createdBy == request.auth.uid && data.id == raceId
        && data.get('createdAt', '') is string
        && hasValidVirtualRaceFields(data)
        && (!('livestreamUrl' in data) || data.livestreamUrl == '' || isSafeHttpUrl(data.livestreamUrl))
        && (!('routeMapUrl' in data) || data.routeMapUrl == '' || isSafeHttpUrl(data.routeMapUrl))
        && isValidRaceRedirect(data)
        && (!(data.get('registrationRedirectEnabled', false) == true) || racePerm('race.registration', role, p, o))
        && (!('routeGpxUrl' in data) || data.routeGpxUrl == '' || isSafeStorageOrHttpsUrl(data.routeGpxUrl))
        && !('gunStartTime' in data) && !('waveStartTimes' in data) && !('completedAt' in data)
        && !('disqualifiedBibs' in data) && !('podiumIneligibleBibs' in data) && !('gearPenalties' in data)
        && (!('penaltyAffectsCutoff' in data) || data.penaltyAffectsCutoff is bool)
        && (!('isMysteryRace' in data) || data.isMysteryRace is bool)
        && (!('isTestRace' in data) || data.isTestRace is bool)
        && (!('testRunnerUid' in data) || (data.testRunnerUid is string && isValidId(data.testRunnerUid) && data.get('isTestRace', false) == true))
        && (!('waveTimingSettings' in data) || isValidWaveTimingSettings(data.waveTimingSettings))
        && (!data.keys().hasAny(['posterImage','inclusionImage','routeGpxUrl','routeGpxFileName','routeGpxUploadedAt']) || racePerm('race.artwork', role, p, o))
        && (!data.keys().hasAny(['raceBibTemplateImage','raceBibCustomFont','raceBibLayout','raceBibTemplatesByDistance','raceBibTemplatesByEntryCategory','raceBibShowRaffleNumber','raceBibShowQrCode']) || racePerm('race.bibs', role, p, o))
        && (data.get('organizerIds', []).size() == 0 || racePerm('race.team', role, p, o))
        && (!(data.get('onlinePaymentEnabled', false) || data.get('manualPaymentEnabled', false)) || racePerm('payment.configure', role, p, o));
    }

    match /races/{raceId} {
      allow read: if true;
      allow create: if raceCreateAllowed(raceId);
      allow update: if raceScope(raceId) && request.resource.data.createdBy == resource.data.createdBy && request.resource.data.createdAt == resource.data.createdAt
        && hasValidVirtualRaceFields(request.resource.data)
        && (!changed(['livestreamUrl']) || request.resource.data.get('livestreamUrl', '') == '' || isSafeHttpUrl(request.resource.data.livestreamUrl))
        && (!changed(['routeMapUrl']) || request.resource.data.get('routeMapUrl', '') == '' || isSafeHttpUrl(request.resource.data.routeMapUrl))
        && (!changed(['registrationRedirectEnabled','registrationRedirectUrl']) || isValidRaceRedirect(request.resource.data))
        && (!changed(['routeGpxUrl']) || request.resource.data.get('routeGpxUrl', '') == '' || isSafeStorageOrHttpsUrl(request.resource.data.routeGpxUrl))
        && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['name','date','inclusions','raceMode','virtualWindowStart','virtualWindowEnd','checkpoints','ageCategories','youngestRunnerAwardEnabled','oldestRunnerAwardEnabled','distances','entryCategories','registrationOpen','registrationCloseDate','registrationRedirectEnabled','registrationRedirectUrl','onlinePaymentEnabled','paymentFeeMode','manualPaymentEnabled','manualPaymentInstructions','manualPaymentQrImage','posterImage','inclusionImage','routeGpxUrl','routeGpxFileName','routeGpxUploadedAt','raceBibTemplateImage','raceBibCustomFont','raceBibLayout','raceBibTemplatesByDistance','raceBibTemplatesByEntryCategory','raceBibShowRaffleNumber','raceBibShowQrCode','organizerIds','gunStartTime','waveStartTimes','waveTimingSettings','completedAt','liveBroadcastEnabled','livestreamUrl','routeMapUrl','finishReviewWindowMs','disqualifiedBibs','podiumIneligibleBibs','gearPenalties','penaltyAffectsCutoff','isMysteryRace','isTestRace','testRunnerUid'])
        && (!changed(['name','date','inclusions','raceMode','virtualWindowStart','virtualWindowEnd','isMysteryRace','isTestRace','testRunnerUid']) || permission('race.edit'))
        && (!changed(['isMysteryRace']) || !('isMysteryRace' in request.resource.data) || request.resource.data.isMysteryRace is bool)
        && (!changed(['isTestRace','testRunnerUid']) || ((!('isTestRace' in request.resource.data) || request.resource.data.isTestRace is bool) && (!('testRunnerUid' in request.resource.data) || (request.resource.data.testRunnerUid is string && isValidId(request.resource.data.testRunnerUid) && request.resource.data.get('isTestRace', false) == true))))
        && (!changed(['finishReviewWindowMs']) || (permission('timing.correct') && request.resource.data.finishReviewWindowMs is number && request.resource.data.finishReviewWindowMs >= 0 && request.resource.data.finishReviewWindowMs <= 60000))
        && (!changed(['disqualifiedBibs','podiumIneligibleBibs','gearPenalties']) || permission('timing.correct') || permission('timing.scan'))
        && (!changed(['disqualifiedBibs']) || !('disqualifiedBibs' in request.resource.data) || (request.resource.data.disqualifiedBibs is map && request.resource.data.disqualifiedBibs.size() <= 500))
        && (!changed(['podiumIneligibleBibs']) || !('podiumIneligibleBibs' in request.resource.data) || (request.resource.data.podiumIneligibleBibs is map && request.resource.data.podiumIneligibleBibs.size() <= 500))
        && (!changed(['gearPenalties']) || !('gearPenalties' in request.resource.data) || (request.resource.data.gearPenalties is map && request.resource.data.gearPenalties.size() <= 500))
        && (!changed(['penaltyAffectsCutoff']) || ((permission('race.categories') || permission('timing.correct')) && request.resource.data.penaltyAffectsCutoff is bool))
        && (!changed(['waveTimingSettings']) || ((permission('timing.start') || permission('timing.correct') || permission('race.categories')) && (!('waveTimingSettings' in request.resource.data) || isValidWaveTimingSettings(request.resource.data.waveTimingSettings))))
        && (!changed(['checkpoints','ageCategories','youngestRunnerAwardEnabled','oldestRunnerAwardEnabled','entryCategories','distances']) || permission('race.categories'))
        && (!changed(['registrationRedirectEnabled','registrationRedirectUrl','registrationOpen','registrationCloseDate']) || permission('race.registration') || (!changed(['registrationRedirectEnabled','registrationRedirectUrl','registrationCloseDate']) && permission('timing.finish') && changed(['completedAt']) && request.resource.data.registrationOpen == false))
        && (!changed(['distances','onlinePaymentEnabled','paymentFeeMode','manualPaymentEnabled','manualPaymentInstructions','manualPaymentQrImage']) || permission('payment.configure'))
        && (!changed(['posterImage','inclusionImage','routeGpxUrl','routeGpxFileName','routeGpxUploadedAt']) || permission('race.artwork'))
        && (!changed(['raceBibTemplateImage','raceBibCustomFont','raceBibLayout','raceBibTemplatesByDistance','raceBibTemplatesByEntryCategory','raceBibShowRaffleNumber','raceBibShowQrCode']) || permission('race.bibs'))
        && (!changed(['organizerIds']) || (permission('race.team') && (resource.data.createdBy == request.auth.uid || isSuperAdmin())))
        && (!changed(['liveBroadcastEnabled']) || permission('hub.publish'))
        && (!changed(['livestreamUrl','routeMapUrl']) || permission('hub.manage'))
        && (!changed(['completedAt']) || (request.resource.data.get('completedAt', null) == null ? permission('timing.reopen') : permission('timing.finish') && getAfter(/databases/$(database)/documents/liveResults/$(raceId)).data.updatedAt == request.resource.data.completedAt))
        && (!changed(['gunStartTime','waveStartTimes']) || permission('timing.reset') || (permission('timing.start') && !resource.data.get('waveStartTimes', {}).diff(request.resource.data.get('waveStartTimes', {})).affectedKeys().hasAny(resource.data.get('waveStartTimes', {}).keys()) && (!changed(['gunStartTime']) || resource.data.get('gunStartTime', null) == null || resource.data.get('gunStartTime', '') == '')));
      allow delete: if (isSuperAdmin() && raceScope(raceId)) || canDeleteTestRaceDoc(raceId, resource.data);
    }`);
block('match /races/{raceId}/coupons/{couponId}',`function canReadRaceCoupons(raceId) {
      let callerSnap = request.auth != null ? get(/databases/$(database)/documents/users/$(request.auth.uid)) : null;
      return callerSnap != null && canReadRaceCouponsWithCaller(raceId, callerSnap.data);
    }

    function canReadRaceCouponsWithCaller(raceId, caller) {
      let acc = accessForCaller(caller);
      return (
        permissionForCaller('payment.configure', caller, acc)
        || permissionForCaller('payment.confirm', caller, acc)
        || permissionForCaller('revenue.view', caller, acc)
      ) && raceScopeForCaller(raceId, caller, acc);
    }

    match /races/{raceId}/coupons/{couponId} {
      allow read: if isValidId(raceId) && canReadRaceCoupons(raceId);
      allow create: if isValidId(raceId)
        && isValidId(couponId)
        && existsAfter(/databases/$(database)/documents/races/$(raceId))
        && racePermission('payment.configure', raceId)
        && isValidRaceCoupon(request.resource.data, raceId, couponId)
        && request.resource.data.usedCount == 0;
      allow update: if isValidId(raceId)
        && isValidId(couponId)
        && racePermission('payment.configure', raceId)
        && isValidRaceCoupon(request.resource.data, raceId, couponId)
        && request.resource.data.id == resource.data.id
        && request.resource.data.raceId == resource.data.raceId
        && request.resource.data.code == resource.data.code
        && request.resource.data.distanceLabel == resource.data.distanceLabel
        && request.resource.data.createdAt == resource.data.createdAt
        && request.resource.data.usedCount == resource.data.usedCount;
      allow delete: if isValidId(raceId) && isValidId(couponId) && (racePermission('payment.configure', raceId) || canDeleteTestRace(raceId));
    }`);
source=source.replace("return organizerConfirmsManualPaymentWithPerm(managesRace(resource.data.raceId));", "return organizerConfirmsManualPaymentWithPerm(racePermission('payment.confirm', resource.data.raceId));");
block('match /runners/{regId}',`match /runners/{regId} {
      allow get: if (resource == null && isSignedIn() && regId.size() > request.auth.uid.size() + 1 && regId[0:request.auth.uid.size() + 1] == request.auth.uid + '_' && (permission('personal.register') || permission('personal.results') || permission('personal.bibs') || permission('personal.certificates')))
        || (resource != null && (racePermission('roster.view', resource.data.raceId) || (isSignedIn() && resource.data.uid == request.auth.uid && (permission('personal.register') || permission('personal.results') || permission('personal.bibs') || permission('personal.certificates')))));
      allow list: if racePermission('roster.view', resource.data.raceId) || (isSignedIn() && resource.data.uid == request.auth.uid && (permission('personal.register') || permission('personal.results') || permission('personal.bibs') || permission('personal.certificates')));
      allow create: if isValidRunnerProfile(request.resource.data) && hasValidRegistrationId(regId, request.resource.data)
        && !('kitClaimedAt' in request.resource.data) && !('chipId' in request.resource.data) && !('startsAfterBib' in request.resource.data)
        && ((permission('personal.register') && request.resource.data.uid == request.auth.uid && !request.resource.data.get('isFreeSlot', false) && selfRegistrationAllowedWithRole(request.resource.data, role))
          || ((racePermission('roster.add', request.resource.data.raceId) || racePermission('roster.import', request.resource.data.raceId) || (request.resource.data.get('isFreeSlot', false) && racePermission('roster.slots', request.resource.data.raceId))) && (hasNoPaymentMetadata(request.resource.data) || createsManualPaymentReservation(request.resource.data)))
          || (request.resource.data.get('isTestRunner', false) == true && permission('race.create') && exists(/databases/$(database)/documents/races/$(request.resource.data.raceId)) && get(/databases/$(database)/documents/races/$(request.resource.data.raceId)).data.get('isTestRace', false) == true && get(/databases/$(database)/documents/races/$(request.resource.data.raceId)).data.createdBy == request.auth.uid && request.resource.data.uid == get(/databases/$(database)/documents/races/$(request.resource.data.raceId)).data.get('testRunnerUid', request.auth.uid) && hasNoPaymentMetadata(request.resource.data)));
      allow update: if isValidRunnerCore(request.resource.data) && hasValidRegistrationId(regId, request.resource.data)
        && request.resource.data.uid == resource.data.uid && request.resource.data.raceId == resource.data.raceId && request.resource.data.createdAt == resource.data.createdAt
        && ((resource.data.get('paymentStatus', '') == 'pending' && request.resource.data.get('paymentStatus', '') == 'paid' && hasValidPaymentMetadata(request.resource.data) && organizerConfirmsManualPaymentWithFields(racePermission('payment.confirm', resource.data.raceId), fields)) || (request.resource.data.diff(resource.data).affectedKeys().hasOnly(['fullName','firstName','middleInitial','lastName','gender','age','ageNotProvided','shirtSize','emergencyContactName','emergencyContactPhone','entryCategory','teamName','teamMembers','distance','bibNumber','chipId','startsAfterBib','kitClaimedAt'])
          && (!changed(['chipId']) || racePermission('roster.chips', resource.data.raceId))
          && (!changed(['bibNumber']) || racePermission('roster.bibs', resource.data.raceId))
          && (!changed(['startsAfterBib']) || racePermission('roster.edit', resource.data.raceId))
          && (!changed(['kitClaimedAt']) || racePermission('roster.kits', resource.data.raceId))
          && (fields.hasOnly(['chipId','bibNumber','startsAfterBib','kitClaimedAt'])
            || (resource.data.uid == request.auth.uid && permission('personal.register')
              && (!changed(['distance','entryCategory']) || resource.data.get('paymentStatus', '') == '')
              && (fields.hasOnly(['shirtSize','emergencyContactName','emergencyContactPhone','chipId','bibNumber','startsAfterBib','kitClaimedAt'])
                || (!('kitClaimedAt' in resource.data) && !('chipId' in resource.data) && !raceTimingLocked(resource.data.raceId))))
            || racePermission('roster.edit', resource.data.raceId))));
      allow delete: if (isSuperAdmin() && raceScope(resource.data.raceId)) || racePermission('roster.remove', resource.data.raceId) || (permission('personal.register') && resource.data.uid == request.auth.uid && resource.data.get('paymentStatus', '') != 'paid' && !('chipId' in resource.data) && !('kitClaimedAt' in resource.data)) || canDeleteTestRace(resource.data.raceId);
    }`);
source=source.replace('    match /bibCounters/{counterId} {',`    // A server-side QR claim lets a Google Form/imported runner attach their
    // own physical bib to their personal account without exposing the roster.
    // Browser clients can read only their own claim and can never forge one.
    match /runnerClaims/{claimId} {
      allow read: if isSignedIn() && resource.data.uid == request.auth.uid
        && (permission('personal.register') || permission('personal.results') || permission('personal.bibs') || permission('personal.certificates'));
      allow write: if false;
    }

    function bibCounterWriteAllowed(counterId, minCount, prevCount) {
      let data = request.resource.data;
      return data.keys().hasOnly(['count','raceId'])
        && data.raceId is string
        && isValidId(data.raceId)
        && counterId.matches(data.raceId + '_.*')
        && data.count is int
        && data.count >= minCount
        && request.auth != null
        && exists(/databases/$(database)/documents/users/$(request.auth.uid))
        && exists(/databases/$(database)/documents/races/$(data.raceId))
        && bibCounterWriteAllowedWithCaller(data.raceId, data.count, prevCount, callerDoc().data);
    }

    function bibCounterWriteAllowedWithCaller(raceId, nextCount, prevCount, caller) {
      let acc = accessForCaller(caller);
      let isBulkStaff = (permissionForCaller('roster.add', caller, acc) || permissionForCaller('roster.slots', caller, acc))
        && raceScopeForCaller(raceId, caller, acc);
      let runnerRegPath = /databases/$(database)/documents/runners/$(request.auth.uid + '_' + raceId);
      let raceData = get(/databases/$(database)/documents/races/$(raceId)).data;
      let assignedTestRunnerRegPath = /databases/$(database)/documents/runners/$(raceData.get('testRunnerUid', request.auth.uid) + '_' + raceId);
      return acc.status == 'active'
        && caller.get('accessRemoved', false) != true
        && (
          (isBulkStaff && nextCount <= prevCount + 5000)
          || (!isBulkStaff
            && permissionForCaller('personal.register', caller, acc)
            && nextCount == prevCount + 1
            && !exists(runnerRegPath)
            && existsAfter(runnerRegPath))
          || (!isBulkStaff
            && permissionForCaller('race.create', caller, acc)
            && raceData.get('isTestRace', false) == true
            && raceData.createdBy == request.auth.uid
            && nextCount == prevCount + 1
            && !exists(assignedTestRunnerRegPath)
            && existsAfter(assignedTestRunnerRegPath))
        );
    }

    match /bibCounters/{counterId} {`);
block('match /bibCounters/{counterId}',`match /bibCounters/{counterId} {
      allow read: if permission('personal.register') || permission('roster.add') || permission('roster.slots') || permission('race.create');
      // Counters contain no private data. Staff bulk operations remain bounded;
      // runner self-registrations may advance a counter by exactly 1 only inside
      // the same transaction that creates their registration document.
      allow create: if bibCounterWriteAllowed(counterId, 1, 0);
      allow update: if (!('raceId' in resource.data) || request.resource.data.raceId == resource.data.raceId)
        && resource.data.count is int
        && bibCounterWriteAllowed(counterId, resource.data.count, resource.data.count);
      allow delete: if ('raceId' in resource.data) && canDeleteTestRace(resource.data.raceId);
    }`);
block('match /chipReads/{readId}',`match /chipReads/{readId} {
      allow read: if racePermission('timing.view', resource.data.raceId) || (permission('personal.results') && ownsRecordedSplit(resource.data.raceId, resource.data.bibNumber));
      allow create: if isValidChipRead(request.resource.data) && request.resource.data.recordedBy == request.auth.uid && racePermission('timing.scan', request.resource.data.raceId) && !('completedAt' in get(/databases/$(database)/documents/races/$(request.resource.data.raceId)).data);
      allow update: if request.resource.data == resource.data && racePermission('timing.scan', resource.data.raceId);
      allow delete: if (isSuperAdmin() && raceScope(resource.data.raceId)) || racePermission('timing.correct', resource.data.raceId) || canDeleteTestRace(resource.data.raceId);
    }`);
block('match /liveRunnerPresence/{presenceId}',`match /liveRunnerPresence/{presenceId} {
      allow read: if racePermission('timing.view', resource.data.raceId)
        || (resource.data.shareLive == true && exists(/databases/$(database)/documents/races/$(resource.data.raceId))
            && get(/databases/$(database)/documents/races/$(resource.data.raceId)).data.get('liveBroadcastEnabled', false) == true);
      allow write: if false;
    }`);
block('match /liveResults/{raceId}',`function isRaceCompletedSnap(raceSnap) {
      return raceSnap != null
        && ('completedAt' in raceSnap.data)
        && raceSnap.data.completedAt != null
        && raceSnap.data.completedAt != '';
    }

    function liveResultsWriteAllowed(raceId) {
      let callerSnap = request.auth != null ? get(/databases/$(database)/documents/users/$(request.auth.uid)) : null;
      return isValidId(raceId)
        && isValidLiveResults(request.resource.data, raceId)
        && callerSnap != null
        && liveResultsWriteAllowedWithCaller(raceId, callerSnap.data);
    }

    function liveResultsWriteAllowedWithCaller(raceId, caller) {
      let acc = accessForCaller(caller);
      let role = caller.role;
      let approved = caller.get('approved', false) == true;
      let p = acc.get('permissions', {});
      let o = acc.get('overrides', {});
      let raceAfterSnap = getAfter(/databases/$(database)/documents/races/$(raceId));
      let raceBeforeSnap = get(/databases/$(database)/documents/races/$(raceId));
      return acc.status == 'active'
        && caller.get('accessRemoved', false) != true
        && permBase('results.publish', role, approved, p, o)
        && raceAfterSnap != null
        && raceScopeForCaller(raceId, caller, acc)
        && (
          // Live or upcoming race (not completed after this write/batch).
          !isRaceCompletedSnap(raceAfterSnap)
          // Atomic Finish Race completion batch: race transitions from open to completed
          // with liveResults.updatedAt matching races.completedAt.
          || (!isRaceCompletedSnap(raceBeforeSnap)
            && permBase('timing.finish', role, approved, p, o)
            && request.resource.data.updatedAt == raceAfterSnap.data.completedAt
            && (!('status' in request.resource.data) || request.resource.data.status == 'completed'))
          // Explicit post-completion republish or post-edit sync on an already-completed race:
          // must explicitly carry status == 'completed' so stale pre-completion tabs (status 'live'/'upcoming')
          // can never overwrite the finalized leaderboard.
          || (isRaceCompletedSnap(raceBeforeSnap)
            && request.resource.data.get('status', '') == 'completed'
            && (permBase('timing.finish', role, approved, p, o)
              || permBase('timing.correct', role, approved, p, o)
              || permBase('roster.edit', role, approved, p, o)))
        );
    }

    match /liveResults/{raceId} {
      allow read: if true;
      allow create, update: if liveResultsWriteAllowed(raceId);
      allow delete: if (isSuperAdmin() && raceScope(raceId)) || canDeleteTestRace(raceId);
    }`);
block('match /orders/{orderId}',`match /orders/{orderId} {
      allow read: if permission('engraving.view') || (permission('personal.engraving') && resource.data.get('ownerUid', null) == request.auth.uid);
      allow create: if isValidId(orderId) && isValidOrder(request.resource.data) && request.resource.data.status == 'queued' && (permission('engraving.create') || (permission('personal.engraving') && request.resource.data.ownerUid == request.auth.uid));
      allow update: if isValidOrder(request.resource.data) && permission('engraving.status') && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['status','updatedAt']);
      allow delete: if isSuperAdmin() || (permission('personal.engraving') && resource.data.get('ownerUid', null) == request.auth.uid && resource.data.status == 'queued');
    }`);
block('match /runnerHighlights/{highlightId}',`match /runnerHighlights/{highlightId} {
      allow read: if true;
      allow create, update: if isValidId(highlightId) && isValidHighlight(request.resource.data) && permission('highlights.manage');
      allow delete: if isSuperAdmin() || permission('highlights.manage');
    }`);
block('match /system/highlightsConfig',`match /system/highlightsConfig {
      allow read: if true;
      allow create: if permission('highlights.settings')
        && ((!('pinPodiumFirst' in request.resource.data) && !('filterRaceId' in request.resource.data) && !('hideExpired' in request.resource.data)) || permission('highlights.playlist'));
      allow update: if permission('highlights.settings')
        && (!changed(['pinPodiumFirst','filterRaceId','hideExpired']) || permission('highlights.playlist'));
      allow delete: if isSuperAdmin();
    }

    function canAccessPresetDataWithCaller(presetData, caller, acc) {
      return (caller.role == 'superadmin' && acc.status == 'active' && caller.get('accessRemoved', false) != true)
        || (acc.scope == 'all' && permissionForCaller('routes.view', caller, acc))
        || presetData.ownerUid == request.auth.uid
        || request.auth.uid in presetData.get('editorIds', []);
    }

    function canAccessPresetDataWithAuth(presetData, caller) {
      return canAccessPresetDataWithCaller(presetData, caller, accessForCaller(caller));
    }

    function canAccessPresetData(presetData) {
      return request.auth != null
        && exists(/databases/$(database)/documents/users/$(request.auth.uid))
        && canAccessPresetDataWithAuth(presetData, callerDoc().data);
    }

    function canAccessPreset(presetId) {
      return exists(/databases/$(database)/documents/routePresets/$(presetId))
        && canAccessPresetData(get(/databases/$(database)/documents/routePresets/$(presetId)).data);
    }

    function canReadPrivateRoutePublication(data) {
      let raceId = data.get('raceId', '');
      return request.auth != null
        && exists(/databases/$(database)/documents/users/$(request.auth.uid))
        && canReadPrivateRoutePublicationWithCaller(raceId, callerDoc().data);
    }

    function canReadPrivateRoutePublicationWithCaller(raceId, caller) {
      let acc = accessForCaller(caller);
      return acc.status == 'active'
        && caller.get('accessRemoved', false) != true
        && (caller.role == 'superadmin'
          || (permissionForCaller('routes.view', caller, acc)
            && isValidId(raceId)
            && exists(/databases/$(database)/documents/races/$(raceId))
            && raceScopeForCaller(raceId, caller, acc)));
    }

    function canPublishOrAssignRoute(raceId) {
      return request.auth != null
        && isValidId(raceId)
        && exists(/databases/$(database)/documents/users/$(request.auth.uid))
        && exists(/databases/$(database)/documents/races/$(raceId))
        && canPublishOrAssignRouteWithCaller(raceId, callerDoc().data);
    }

    function canPublishOrAssignRouteWithCaller(raceId, caller) {
      let acc = accessForCaller(caller);
      return (permissionForCaller('routes.publish', caller, acc) || permissionForCaller('routes.assign', caller, acc))
        && raceScopeForCaller(raceId, caller, acc);
    }

    function canReadRouteActivity(data) {
      return request.auth != null
        && exists(/databases/$(database)/documents/users/$(request.auth.uid))
        && canReadRouteActivityWithCaller(data, callerDoc().data);
    }

    function canReadRouteActivityWithCaller(data, caller) {
      let acc = accessForCaller(caller);
      let raceId = data.get('raceId', '');
      let presetId = data.get('presetId', '');
      return acc.status == 'active'
        && caller.get('accessRemoved', false) != true
        && (caller.role == 'superadmin'
          || (permissionForCaller('routes.view', caller, acc)
            && (data.get('ownerUid', '') == request.auth.uid
              || data.get('actorUid', '') == request.auth.uid
              || (isValidId(raceId) && exists(/databases/$(database)/documents/races/$(raceId)) && raceScopeForCaller(raceId, caller, acc))
              || (isValidId(presetId) && exists(/databases/$(database)/documents/routePresets/$(presetId)) && canAccessPresetDataWithCaller(get(/databases/$(database)/documents/routePresets/$(presetId)).data, caller, acc)))));
    }

    match /routePresets/{presetId} {
      allow read: if permission('routes.view') && canAccessPresetData(resource.data);
      allow create: if isValidId(presetId) && permission('routes.create') && request.resource.data.ownerUid == request.auth.uid;
      allow update: if permission('routes.edit') && canAccessPresetData(resource.data)
        && request.resource.data.ownerUid == resource.data.ownerUid
        && (!changed(['archived']) || permission('routes.archive'));
      allow delete: if isSuperAdmin();

      match /drafts/{draftId} {
        allow read: if permission('routes.view') && canAccessPreset(presetId);
        allow create, update: if isValidId(draftId) && permission('routes.edit') && canAccessPreset(presetId);
        allow delete: if isSuperAdmin();

        match /markers/{markerId} {
          allow read: if permission('routes.view') && canAccessPreset(presetId);
          allow create, update: if isValidId(markerId) && permission('routes.edit') && canAccessPreset(presetId);
          allow delete: if isSuperAdmin() || (permission('routes.edit') && canAccessPreset(presetId));
        }
      }

      match /versions/{versionId} {
        allow read: if permission('routes.view') && canAccessPreset(presetId);
        allow create: if isValidId(versionId) && permission('routes.publish') && canAccessPreset(presetId);
        allow update, delete: if false;
      }
    }

    match /races/{raceId}/routeBindings/{distanceId} {
      allow read: if true;
      allow create, update: if isValidId(distanceId) && racePermission('routes.assign', raceId);
      allow delete: if (isSuperAdmin() && raceScope(raceId)) || canDeleteTestRace(raceId);
    }

    match /publishedRaceRoutes/{publicationId} {
      allow get, list: if resource.data.get('status', '') == 'published' || canReadPrivateRoutePublication(resource.data);
      allow create: if isValidId(publicationId)
        && request.resource.data.raceId is string
        && canPublishOrAssignRoute(request.resource.data.raceId);
      allow update: if isValidId(publicationId)
        && request.resource.data.raceId is string
        && resource.data.raceId == request.resource.data.raceId
        && canPublishOrAssignRoute(request.resource.data.raceId);
      allow delete: if isSuperAdmin();
    }

    match /raceRouteCatalog/{entryId} {
      allow read: if true;
      allow create: if isValidId(entryId)
        && request.resource.data.raceId is string
        && canPublishOrAssignRoute(request.resource.data.raceId);
      allow update: if isValidId(entryId)
        && request.resource.data.raceId is string
        && resource.data.raceId == request.resource.data.raceId
        && canPublishOrAssignRoute(request.resource.data.raceId);
      allow delete: if isSuperAdmin();
    }

    match /routeJobs/{jobId} {
      allow read: if canReadRouteActivity(resource.data);
      allow create, update, delete: if false;
    }

    match /routeAudit/{eventId} {
      allow read: if canReadRouteActivity(resource.data);
      allow create, update, delete: if false;
    }`);
// Social mutations retain their existing ownership/consent restrictions.
const socialStart=source.indexOf('match /friendRequests/'),socialEnd=source.indexOf('// ========== SYSTEM');
source=source.slice(0,socialStart)+source.slice(socialStart,socialEnd).replaceAll('isSignedIn()',"permission('personal.friends')")+source.slice(socialEnd);
const invitesStart=source.indexOf('match /raceInvites/'),invitesEnd=source.indexOf('// ========== SYSTEM');
source=source.slice(0,invitesStart)+source.slice(invitesStart,invitesEnd).replaceAll("permission('personal.friends')", "permission('personal.invites')")+source.slice(invitesEnd);
// Cache field differences and permission maps once for compound settings writes.
for (const [path,name] of [['races','raceUpdateAllowed'],['runners','runnerUpdateAllowed']]) {
 const begin=source.indexOf(`match /${path}/`),allow=source.indexOf('allow update: if ',begin),end=source.indexOf(';',allow);
 const original=source.slice(allow+'allow update: if '.length,end);
 const permCall=path==='races'?"racePerm('$1', role, p, o)":"runnerPerm('$1', role, approved, p, o)";
 const expression=original.replaceAll('request.resource.data.diff(resource.data).affectedKeys()', 'fields')
   .replace(/changed\((\[[^\]]*\])\)/g,'fields.hasAny($1)')
   .replace(/racePermission\('([^']+)', resource.data.raceId\)/g,"(runnerPerm('$1', role, approved, p, o) && scoped)")
   .replace(/permission\('([^']+)'\)/g,permCall)
   .replace(/raceScope\(([^)]+)\)/g,"raceScopeForCaller($1, caller, acc)")
   .replace(/isSuperAdmin\(\)/g,"(role == 'superadmin')");
 const parameter=path==='races'?'raceId':'regId';
 const approvalGate=path==='races'?"(role != 'organizer' || approved) && ":'';
 const helper=`function ${name}(${parameter}) {
      let callerSnap = request.auth != null ? get(/databases/$(database)/documents/users/$(request.auth.uid)) : null;
      return callerSnap != null && ${name}WithCaller(${parameter}, callerSnap.data);
    }
    function ${name}WithCaller(${parameter}, caller) {
      let acc = accessForCaller(caller);
      let role = caller.role;
      let approved = caller.get('approved', false) == true;
      let p = acc.get('permissions', {});
      let o = acc.get('overrides', {});
      let fields = request.resource.data.diff(resource.data).affectedKeys();
      ${path==='runners'?'let scoped = raceScopeForCaller(resource.data.raceId, caller, acc);\n      ':''}return acc.status == 'active' && caller.get('accessRemoved', false) != true && ${approvalGate}${expression};
    }
    `;
 source=source.slice(0,allow)+`allow update: if ${name}(${parameter})`+source.slice(end);
 const match=source.indexOf(`match /${path}/`);source=source.slice(0,match)+helper+source.slice(match);
}
{
 const begin=source.indexOf('match /runners/{regId}'),allow=source.indexOf('allow create: if ',begin),end=source.indexOf(';',allow);
 const original=source.slice(allow+'allow create: if '.length,end);
 const trimmedOriginal=original.replace("isValidRunnerProfile(request.resource.data) && hasValidRegistrationId(regId, request.resource.data)\n        && !('kitClaimedAt' in request.resource.data) && !('chipId' in request.resource.data) && !('startsAfterBib' in request.resource.data)\n        && ",'');
 const expression=trimmedOriginal
   .replace(/racePermission\('([^']+)', ([^)]+)\)/g,"(runnerPerm('$1', role, approved, p, o) && raceScopeForCaller($2, caller, acc))")
   .replace(/permission\('([^']+)'\)/g,"runnerPerm('$1', role, approved, p, o)");
 const helper=`function runnerCreateAllowed(regId) {
      let callerSnap = request.auth != null ? get(/databases/$(database)/documents/users/$(request.auth.uid)) : null;
      return callerSnap != null
        && isValidRunnerProfile(request.resource.data) && hasValidRegistrationId(regId, request.resource.data)
        && !('kitClaimedAt' in request.resource.data) && !('chipId' in request.resource.data) && !('startsAfterBib' in request.resource.data)
        && runnerCreateAllowedWithCaller(callerSnap.data);
    }
    function runnerCreateAllowedWithCaller(caller) {
      let acc = accessForCaller(caller);
      let role = caller.role;
      let approved = caller.get('approved', false) == true;
      let p = acc.get('permissions', {});
      let o = acc.get('overrides', {});
      return acc.status == 'active' && caller.get('accessRemoved', false) != true && ${expression};
    }
    `;
 source=source.slice(0,allow)+'allow create: if runnerCreateAllowed(regId)'+source.slice(end);
 const match=source.indexOf('match /runners/{regId}');source=source.slice(0,match)+helper+source.slice(match);
}
for (const marker of ['function isAdmin()', 'function isStaff()', 'function isOrganizer()', 'function managesRace(raceId)']) block(marker, '');
fs.writeFileSync('firestore.rules', '// Generated by scripts/build-access-rules.cjs; edit the generator and regenerate.\n'+source.replace(/[ \t]+$/gm,''));
fs.writeFileSync('src/lib/access-presets.json', JSON.stringify({roles:policy.roles,groups:policy.groups,dependencies:policy.dependencies,presets},null,2)+'\n');
