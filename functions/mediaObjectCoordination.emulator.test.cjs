'use strict';
const {test,after}=require('node:test');
const assert=require('node:assert/strict');
for(const key of ['FIRESTORE_EMULATOR_HOST','FIREBASE_STORAGE_EMULATOR_HOST','FIREBASE_AUTH_EMULATOR_HOST']){
 assert.match(process.env[key]||'',/^127\.0\.0\.1:\d+$/,'A disposable loopback emulator is required');
}
const project='demo-townloop-object-media';
const {initializeApp,deleteApp}=require('firebase-admin/app');
const {getFirestore}=require('firebase-admin/firestore');
const {getStorage}=require('firebase-admin/storage');
const {getAuth}=require('firebase-admin/auth');
const app=initializeApp({projectId:project,storageBucket:project+'.appspot.com'},project);
const db=getFirestore(app);
const bucket=getStorage(app).bucket();
const {objectStateRef,reserveObjectGrant,claimObjectDeletion,armObjectDeletion,finishObjectDeletion}=require('./mediaObjectCoordination.cjs');
const {issue,finalized}=require('./mediaUploadQuota.cjs');
const now=Date.now();
after(async()=>deleteApp(app));

function grant(path,kind='reference',until=now+900000){
 return db.runTransaction(async tx=>{
  const state=await tx.get(objectStateRef(db,path));
  reserveObjectGrant(tx,state,kind,until,now);
 });
}
const target=(path,extra={})=>({path,jobId:'a'.repeat(64),generation:'100',metageneration:'1',now,...extra});
const claim=proof=>db.runTransaction(async tx=>{
 const state=await tx.get(objectStateRef(db,proof.path));
 return claimObjectDeletion(tx,state,proof);
});

test('a genuine Firestore transaction serializes new reference grants with a deletion claim',async()=>{
 for(const path of ['feed/race.jpg','marketplace/race.mp4','work_orders/race.jpg']){
  const result=await Promise.allSettled([grant(path),claim(target(path))]);
  assert.equal(result.filter(r=>r.status==='fulfilled').length,1);
  const state=(await objectStateRef(db,path).get()).data();
  if(result[0].status==='fulfilled'){
   assert.equal(result[1].reason.reason,'pending_reference_grant');
   assert.equal(state.referenceUntil,now+900000);
   await claim(target(path,{now:now+900001}));
  }else assert.equal(result[0].reason.reason,'object_fenced');
  await assert.rejects(grant(path),{reason:'object_fenced'});
  await grant(path.replace('race','independent'));
 }
});

test('a real upload reservation fences its object until expiry and a late finalize cannot alter that fence',async()=>{
 const uid='uploader';
 await getAuth(app).createUser({uid,email:'uploader@example.test',password:'synthetic-only-password'});
 await db.doc('users/'+uid).set({id:uid,approved:true,role:'resident'});
 const parent=db.doc('work_orders/disposable');
 await parent.set({userId:uid,status:'Queued',storageDraft:false});
 const path='work_orders/late.jpg';
 const input={path,bytes:3,contentType:'image/jpeg',metadata:{uploadedBy:uid,collection:'work_orders',recordId:'disposable',securityVersion:'1'}};
 const ticket=await issue(db,uid,input,{now});
 await assert.rejects(claim(target(path)),{reason:'pending_upload_grant'});
 const proof=target(path,{now:ticket.expiresAt+1});
 await claim(proof);
 await assert.rejects(issue(db,uid,input,{now:ticket.expiresAt+2}),{reason:'object_fenced'});
 assert.equal(await finalized(db,{bucket:bucket.name,name:path,size:'3',contentType:input.contentType,timeCreated:new Date(now+1).toISOString(),generation:'101',metadata:{...input.metadata,quotaReservation:ticket.reservationId}},{bucket:bucket.name,now:ticket.expiresAt+2}),false);
 assert.equal((await objectStateRef(db,path).get()).data().generation,'100');
 await issue(db,uid,{...input,path:'work_orders/independent.jpg'},{now:ticket.expiresAt+2});
 assert.equal((await parent.get()).exists,true);
});

test('uncertain outcomes keep the exact object fenced through retries and replacement generations',async()=>{
 const path='feed/uncertain.jpg';
 const file=bucket.file(path);
 await file.save(Buffer.from('synthetic'));
 const [metadata]=await file.getMetadata();
 const proof=target(path,{generation:String(metadata.generation),metageneration:String(metadata.metageneration)});
 await claim(proof);
 await assert.rejects(grant(path),{reason:'object_fenced'});
 await assert.rejects(db.runTransaction(async tx=>finishObjectDeletion(tx,await tx.get(objectStateRef(db,path)),proof)),{reason:'object_generation_changed'});
 await db.runTransaction(async tx=>armObjectDeletion(tx,await tx.get(objectStateRef(db,path)),proof));
 // The provider deleted it, but the worker did not persist a successful response.
 await file.delete({ifGenerationMatch:proof.generation,ifMetagenerationMatch:proof.metageneration});
 assert.equal((await file.exists())[0],false);
 assert.equal((await claim(proof)).state,'deleting');
 await assert.rejects(claim({...proof,generation:String(BigInt(proof.generation)+1n)}),{reason:'object_generation_changed'});
 await db.runTransaction(async tx=>finishObjectDeletion(tx,await tx.get(objectStateRef(db,path)),proof));
 assert.equal((await claim(proof)).state,'removed');
 await assert.rejects(grant(path),{reason:'object_fenced'});
});

async function clientWrite(path,fields){
 const response=await fetch('http://'+process.env.FIREBASE_AUTH_EMULATOR_HOST+'/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=synthetic',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'uploader@example.test',password:'synthetic-only-password',returnSecureToken:true})});
 const session=await response.json();assert(session.idToken);
 const url='http://'+process.env.FIRESTORE_EMULATOR_HOST+'/v1/projects/'+project+'/databases/(default)/documents/'+path;
 return fetch(url,{method:'PATCH',headers:{Authorization:'Bearer '+session.idToken,'Content-Type':'application/json'},body:JSON.stringify({fields})});
}

test('the object state cannot be authorized or edited through client Rules',async()=>{
 const ref=objectStateRef(db,'marketplace/unauthorized.jpg');
 const denied=await clientWrite(ref.path,{state:{stringValue:'deleting'}});
 assert.equal(denied.status,403);
 assert.equal((await ref.get()).exists,false);
});

test('the live rules still allow a profile to introduce a media reference after a claim',async()=>{
 const {canonicalPath}=require('./databaseCleanupStorage.cjs');
 const {BUCKET}=require('./recordMediaOwnership.cjs');
 const ref=db.doc('users/uploader');
 const original=(await ref.get()).data();
 for(const folder of ['feed','marketplace','work_orders']){
  const path=folder+'/legacy-direct.jpg';
  const sample=bucket.file(path);
  await sample.save(Buffer.from('synthetic legacy profile reference'));
  const [metadata]=await sample.getMetadata();
  await claim(target(path,{generation:String(metadata.generation),metageneration:String(metadata.metageneration)}));
  const avatarUrl='https://firebasestorage.googleapis.com/v0/b/'+BUCKET+'/o/'+encodeURIComponent(path)+'?alt=media';
  assert.equal(canonicalPath(avatarUrl),path);
  const written=await clientWrite(ref.path,{
   id:{stringValue:original.id},approved:{booleanValue:original.approved},
   role:{stringValue:original.role},avatarUrl:{stringValue:avatarUrl},
  });
  assert.equal(written.status,200);
  assert.equal((await ref.get()).get('avatarUrl'),avatarUrl);
  assert.equal((await objectStateRef(db,path).get()).get('state'),'fenced');
 }
 await ref.set(original);
});

const {handleDeletedPost,deletedPostJob}=require('./postMediaCleanup.cjs');
async function ownedFixture(collection,id,folder){
 const path=folder+'/'+id+'.jpg';
 await bucket.file(path).save(Buffer.from('synthetic fixture'),{
  metadata:{contentType:'image/jpeg',metadata:{securityVersion:'1',collection,recordId:id,uploadedBy:'uploader'}},
 });
 await db.doc('deletion_policies/media').set({
  ownerApproved:true,approvalReference:'synthetic',
  storageRulesSha256:require('./deletionMediaProvenance.json').storageRulesSha256,
  trustedUploadsAfter:new Date(now-86400000),
  collections:{[collection]:{action:'delete_linked_media_on_parent_deletion',reason:'Synthetic test'}},
 },{merge:true});
 return {path,job:deletedPostJob(collection,id,{userId:'uploader',storageDraft:false,media:[path]},'fixture-'+id)};
}

// Test only. All writers participating in the synthetic race use Firestore
// object transactions. Production's legacy direct writers are tested below.
const coordinated={databases:[db],verifyRules:async()=>{},withReferenceProtection:async(_job,_path,run)=>run()};

test('the actual reference issuer binds new tickets to the object transaction',async()=>{
 const {authorizeReferences,BUCKET}=require('./recordMediaOwnership.cjs');
 const collection='discussion_feed', id='publication';
 const {path}=await ownedFixture(collection,id,'feed');
 await db.doc(collection+'/'+id).set({userId:'uploader',storageDraft:false});
 const storage={name:BUCKET,file:name=>bucket.file(name)};
 const input={collection,recordId:id,media:[{type:'image',url:path}]};
 const first=Date.now();
 assert.deepEqual(await authorizeReferences(db,storage,'uploader',input),{authorized:true});
 const object=(await objectStateRef(db,path).get()).data();
 assert.ok(object.referenceUntil>=first+900000);
 await assert.rejects(claim(target(path,{now:first})),{reason:'pending_reference_grant'});
 await claim(target(path,{now:object.referenceUntil+1}));
 await assert.rejects(authorizeReferences(db,storage,'uploader',input),{reason:'object_fenced'});
});

test('real worker fences and deletes exclusively owned objects, preserving duplicates and independent objects',async()=>{
 for(const [collection,folder] of [['discussion_feed','feed'],['marketplace_posts','marketplace'],['work_orders','work_orders']]){
  const {path,job}=await ownedFixture(collection,'owned-'+folder,folder);
  let scan=0;
  const deps={...coordinated,referenceState:async()=>{
   if(++scan===2){
    assert.equal((await objectStateRef(db,path).get()).data().state,'fenced');
    await assert.rejects(grant(path),{reason:'object_fenced'});
    await grant(folder+'/safe-independent.jpg');
   }
   return {shared:false,ambiguous:false};
  }};
  const result=await handleDeletedPost(db,bucket,job,deps);
  assert.deepEqual(result.deleted,[path]);
  assert.equal((await bucket.file(path).exists())[0],false);
  assert.equal((await objectStateRef(db,path).get()).data().state,'removed');
  const retried=await handleDeletedPost(db,bucket,job,deps);
  assert.deepEqual(retried.deleted,[path]);
 }
});

test('shared and evidence-held media remain, including a reference found only after acquisition',async()=>{
 for(const mode of ['shared','after-claim','legal']){
  const {path,job}=await ownedFixture('discussion_feed','protection-'+mode,'feed');
  let reads=0;
  if(mode==='legal')await db.doc('moderation_reports/evidence').set({collection:'discussion_feed',id:job.recordId,status:'open'});
  const result=await handleDeletedPost(db,bucket,job,{...coordinated,referenceState:async()=>({shared:mode==='shared'||mode==='after-claim'&&++reads===2,ambiguous:false})});
  assert.equal(result.status,'held');
  assert.deepEqual(result.deleted,[]);
  assert.equal((await bucket.file(path).exists())[0],true);
  if(mode==='after-claim')assert.equal((await objectStateRef(db,path).get()).data().state,'fenced');
 }
});

test('a timeout after the provider removed an object is reconciled by the same exact job',async()=>{
 const {path,job}=await ownedFixture('discussion_feed','lost-response','feed');
 const storage={getFiles:(...a)=>bucket.getFiles(...a),file:name=>{
  const file=bucket.file(name);
  return {getMetadata:(...a)=>file.getMetadata(...a),delete:async options=>{
   await file.delete(options);
   throw Object.assign(Error('Synthetic response loss'),{code:503});
  }};
 }};
 const deps={...coordinated,referenceState:async()=>({shared:false,ambiguous:false})};
 await assert.rejects(handleDeletedPost(db,storage,job,deps),/post_media_retry_required/);
 assert.equal((await bucket.file(path).exists())[0],false);
 assert.equal((await objectStateRef(db,path).get()).data().state,'deleting');
 await assert.rejects(grant(path),{reason:'object_fenced'});
 const complete=await handleDeletedPost(db,bucket,job,deps);
 assert.deepEqual(complete.deleted,[path]);
 assert.equal((await objectStateRef(db,path).get()).data().state,'removed');
});

test('a provider outage leaves the object fenced and retries without freezing unrelated objects',async()=>{
 const {path,job}=await ownedFixture('work_orders','outage','work_orders');
 const storage={getFiles:(...a)=>bucket.getFiles(...a),file:name=>{
  const file=bucket.file(name);
  return {getMetadata:(...a)=>file.getMetadata(...a),delete:async()=>{
   throw Object.assign(Error('Synthetic outage'),{code:503});
  }};
 }};
 const deps={...coordinated,referenceState:async()=>({shared:false,ambiguous:false})};
 await assert.rejects(handleDeletedPost(db,storage,job,deps),/post_media_retry_required/);
 assert.equal((await bucket.file(path).exists())[0],true);
 assert.equal((await objectStateRef(db,path).get()).get('state'),'deleting');
 await assert.rejects(grant(path),{reason:'object_fenced'});
 await grant('work_orders/unrelated-during-outage.jpg');
 const complete=await handleDeletedPost(db,bucket,job,deps);
 assert.deepEqual(complete.deleted,[path]);
});

test('without complete production writer enforcement, the worker holds even a provenance-backed object',async()=>{
 const {path,job}=await ownedFixture('discussion_feed','unenforced-adapter','feed');
 const outcome=await handleDeletedPost(db,bucket,job,{...coordinated,withReferenceProtection:undefined});
 assert.equal(outcome.retained[0].reason,'concurrent_reference_protection_required');
 assert.equal((await bucket.file(path).exists())[0],true);
 assert.equal((await objectStateRef(db,path).get()).exists,false);
});
