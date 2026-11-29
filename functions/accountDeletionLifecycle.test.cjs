const test=require('node:test'),assert=require('node:assert/strict');
const {memoryFirestore}=require('./testSupport/memoryFirestore.cjs');
const L=require('./accountDeletionLifecycle.cjs'),{jobIdFor}=require('./accountDeletionPolicy.cjs');
const now=Date.parse('2026-11-19T12:00:00Z');
const policy=()=>({ownerApproved:true,policyVersion:3,approvalReference:L.POLICY_ID,pendingPeriodDays:30,executionMode:'firestore-event-v1',effectiveFrom:new Date(now-1000),receiptRetentionDays:60,identityCoverageVerified:true,mediaCoverageVerified:true,databaseScopeVerified:true,scopeWriteFreezeVerified:Object.fromEntries(require('./accountDeletionScope.cjs').DATABASES.map(id=>[id,true])),scopeRuleHashes:Object.fromEntries(require('./accountDeletionScope.cjs').DATABASES.map(id=>[id,'a'.repeat(64)])),tokenDrainMs:3900000});
function fixture(extra={}){const h=memoryFirestore({'deletion_policies/account':policy(),'users/resident':{approved:true,role:'resident'},'users/manager':{approved:true,role:'vip'},...extra});return {...h,path:'account_deletion_jobs/'+jobIdFor('resident')};}
test('verified pending submit has exact server 30-day deadline, is idempotent and leaves access unchanged',async()=>{const h=fixture();const a=await L.submitRequest(h.db,'resident',{now,requestId:'first'});const b=await L.submitRequest(h.db,'resident',{now:now+1000,requestId:'second'});const j=h.records.get(h.path);assert.equal(a.requestId,'first');assert.equal(b.requestId,'first');assert.equal(+j.autoDeleteAt,now+30*86400000);assert.equal(j.workflowVersion,3);assert.equal(h.records.get('users/resident').approved,true);assert.equal(h.records.get('users/resident').deletionPending,undefined);});
test('approval atomically authorizes immediate event dispatch without scheduler or fake review',async()=>{const h=fixture();await L.submitRequest(h.db,'resident',{now,requestId:'first'});const input={jobId:jobIdFor('resident'),requestId:'first',decision:'approved',reason:'Verified',confirmation:'approved'};const a=await L.decideRequest(h.db,'manager',input,{now:now+1000});const j=h.records.get(h.path);assert.equal(a.status,'queued');assert.equal(j.authorization.source,'admin_approval');assert.equal(j.authorization.actorId,'manager');assert(L.executionAuthorized(j,h.records.get('deletion_policies/account')));await L.decideRequest(h.db,'manager',input,{now:now+2000});assert.equal(h.records.get(h.path).executionSignal,1);});
test('documented invalid-request rejection notifies resident and permits a fresh verified generation',async()=>{const h=fixture();await L.submitRequest(h.db,'resident',{now,requestId:'first'});await L.decideRequest(h.db,'manager',{jobId:jobIdFor('resident'),requestId:'first',decision:'rejected',confirmation:'rejected',reason:'Duplicate request was submitted in error',reasonCategory:'invalid_request',reasonReference:'case-1'},{now:now+1000});assert.equal(h.records.get(h.path).status,'rejected');assert.equal(h.records.get('users/resident').accountDeletionNotice.decision,'rejected');assert.equal(h.records.get('users/resident').approved,true);const r=await L.submitRequest(h.db,'resident',{now:now+2000,requestId:'new'});assert.equal(r.requestId,'new');assert.equal(h.records.get(h.path).review,undefined);assert.equal(+h.records.get(h.path).autoDeleteAt,now+2000+30*86400000);});
test('timeout claims only undecided v3 requests after 30 full days and records system authorization',async()=>{const h=fixture();await L.submitRequest(h.db,'resident',{now,requestId:'first'});assert.equal(await L.authorizeOverdue(h.db,{now:now+30*86400000-1}),0);assert.equal(await L.authorizeOverdue(h.db,{now:now+30*86400000}),1);const j=h.records.get(h.path);assert.equal(j.authorization.source,'pending_timeout');assert.equal(j.review,undefined);assert(L.executionAuthorized(j,h.records.get('deletion_policies/account')));assert.equal(await L.authorizeOverdue(h.db,{now:now+31*86400000}),0);});
test('rejection or approval wins over timeout and closed states cannot be auto-authorized',async()=>{for(const decision of ['approved','rejected']){const h=fixture();await L.submitRequest(h.db,'resident',{now,requestId:'first'});await L.decideRequest(h.db,'manager',{jobId:jobIdFor('resident'),requestId:'first',decision,confirmation:decision,reason:'Verified decision',reasonCategory:'invalid_request',reasonReference:'case-1'},{now:now+1});assert.equal(await L.authorizeOverdue(h.db,{now:now+31*86400000}),0);}});
test('old requests, both historical retained jobs and cancelled/completed requests are untouched',async()=>{for(const status of ['requested','queued','retention_pending','complete','cancelled']){const old={uid:'resident',status,phase:'scoped_retention',createdAt:new Date(now-100*86400000),retentionDueAt:1798394096000,review:{decision:'approved'}};const h=fixture({['account_deletion_jobs/'+jobIdFor('resident')]:old});const before=structuredClone(old);assert.equal(await L.authorizeOverdue(h.db,{now:now+100*86400000}),0);assert.deepEqual(h.records.get(h.path),before);}});
test('Resident, Crew, stale generation, self-review and undocumented rejection are denied',async()=>{for(const mode of ['resident','crew','stale','self','undocumented']){const h=fixture();await L.submitRequest(h.db,'resident',{now,requestId:'first'});if(mode==='crew')h.records.get('users/manager').role='crew';if(mode==='self')h.records.set('users/resident',{approved:true,role:'admin'});const actor=mode==='resident'||mode==='self'?'resident':'manager',input={jobId:jobIdFor('resident'),requestId:mode==='stale'?'wrong':'first',decision:mode==='undocumented'?'rejected':'approved',confirmation:mode==='undocumented'?'rejected':'approved',reason:'Decision'};await assert.rejects(L.decideRequest(h.db,actor,input,{now:now+1}));assert.equal(h.records.get(h.path).status,'requested');}});
test('timeout cannot forge due dates or authorize malformed/early generations',async()=>{const h=fixture();await L.submitRequest(h.db,'resident',{now,requestId:'first'});h.records.get(h.path).autoDeleteAt=new Date(now);assert.equal(await L.authorizeOverdue(h.db,{now:now+1}),0);});
module.exports={policy,fixture,now};
test('explicit same-generation recheck retains authorization and never removes evidence itself',async()=>{const h=fixture();await L.submitRequest(h.db,'resident',{now,requestId:'first'});await L.decideRequest(h.db,'manager',{jobId:jobIdFor('resident'),requestId:'first',decision:'approved',confirmation:'approved',reason:'Verified'},{now:now+1});const j=h.records.get(h.path);Object.assign(j,{status:'needs_review',lastError:'reported_evidence_requires_disposition',preflight:{holds:[{reason:'reported_evidence_requires_disposition'}]}});await L.decideRequest(h.db,'manager',{jobId:jobIdFor('resident'),requestId:'first',decision:'retry',confirmation:'retry',reason:'Recheck resolved case'},{now:now+2});assert.equal(h.records.get(h.path).recheckRequested,true);assert.equal(h.records.get(h.path).preflight.holds.length,1);assert.equal(h.records.get(h.path).authorization.source,'admin_approval');});

test('the request transaction chooses the active workflow without converting historical jobs', async () => {
 const oldPolicy = {policyVersion:2};
 const h = fixture({'deletion_policies/account':oldPolicy});
 const legacy = await L.submitRequest(h.db, 'resident', {now, requestId:'first', allowLegacy:true});
 assert.equal(legacy.workflowVersion, null);
 assert.equal(legacy.status, 'requested');
 const prior = structuredClone(h.records.get(h.path));
 h.records.set('deletion_policies/account', policy());
 const duplicate = await L.submitRequest(h.db, 'resident', {now, requestId:'second', allowLegacy:true});
 assert.equal(duplicate.workflowVersion, null);
 assert.deepEqual(h.records.get(h.path), prior);
 const afterCutover = await L.submitRequest(h.db, 'new-resident', {now, requestId:'third', allowLegacy:true});
 assert.equal(afterCutover.workflowVersion, 3);
 assert.equal(afterCutover.autoDeleteAt, now + L.PENDING_MS);
});

test('a staged version 3 receipt cannot produce a version 2 request', async () => {
 const h = fixture({'deletion_policies/account':{...policy(), effectiveFrom:new Date(now+1000)}});
 await assert.rejects(L.submitRequest(h.db, 'resident', {now, requestId:'first', allowLegacy:true}), error=>error.code==='failed-precondition');
 assert.equal(h.records.has(h.path), false);
});

test('a paused processor cannot accept an approval that would lose its dispatch', async () => {
 const h = fixture();
 await L.submitRequest(h.db, 'resident', {now, requestId:'first'});
 const input = {jobId:jobIdFor('resident'), requestId:'first', decision:'approved', confirmation:'approved', reason:'Verified'};
 await assert.rejects(L.decideRequest(h.db, 'manager', input, {now, processingAvailable:false}), error=>error.code==='failed-precondition');
 assert.equal(h.records.get(h.path).status, 'requested');
 assert.equal(h.records.get(h.path).executionSignal, 0);
 await L.decideRequest(h.db, 'manager', {...input, decision:'rejected', confirmation:'rejected', reasonCategory:'invalid_request', reasonReference:'case-1'}, {now, processingAvailable:false});
 assert.equal(h.records.get(h.path).status, 'rejected');
});

test('a new account review cannot introduce a reference to fenced media',async()=>{
 const path='feed/disposable-account-review.jpg';
 const key=require('node:crypto').createHash('sha256').update(path).digest('hex');
 const h=fixture({['media_deletion_tombstones/objects/paths/'+key]:{state:'fenced'}});
 await L.submitRequest(h.db,'resident',{now,requestId:'first'});
 await assert.rejects(L.decideRequest(h.db,'manager',{jobId:jobIdFor('resident'),requestId:'first',
  decision:'approved',confirmation:'approved',reason:'gs://cc-livingcommunity-app.firebasestorage.app/'+path},{now:now+1}),
 {code:'failed-precondition'});
 assert.equal(h.records.get(h.path).status,'requested');
});
