'use strict';
const {test,after}=require('node:test');
const assert=require('node:assert/strict');
for(const key of ['FIRESTORE_EMULATOR_HOST','FIREBASE_STORAGE_EMULATOR_HOST','FIREBASE_AUTH_EMULATOR_HOST']){
 assert.match(process.env[key]||'',/^127\.0\.0\.1:\d+$/);
}
const project='demo-townloop-object-media';
const {initializeApp,deleteApp}=require('firebase-admin/app');
const {getFirestore}=require('firebase-admin/firestore');
const {getAuth}=require('firebase-admin/auth');
const {getStorage}=require('firebase-admin/storage');
const {randomUUID}=require('node:crypto');
const app=initializeApp({projectId:project,storageBucket:project+'.appspot.com'},'secure-removal');
const db=getFirestore(app);
const {removeRecord,removalStatus}=require('./secureRecordRemoval.cjs');
const {objectStateRef}=require('./mediaObjectCoordination.cjs');
after(()=>deleteApp(app));
const author='remove-author',vip='remove-vip';
test.before(async()=>{
 for(const [uid,role] of [[author,'resident'],[vip,'vip']]){
  await getAuth(app).createUser({uid,email:uid+'@example.test',password:'synthetic-only-password'});
  await db.doc('users/'+uid).set({approved:true,role});
 }
});
async function identityToken(uid) {
 const session=await fetch('http://'+process.env.FIREBASE_AUTH_EMULATOR_HOST+
  '/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=synthetic',{
   method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
    email:uid+'@example.test',password:'synthetic-only-password',returnSecureToken:true,
   }),
  }).then(response=>response.json());
 assert(session.idToken);
 return session.idToken;
}
async function oldClientDelete(path,uid) {
 return fetch('http://'+process.env.FIRESTORE_EMULATOR_HOST+'/v1/projects/'+project+
  '/databases/(default)/documents/'+path,{
   method:'DELETE',headers:{Authorization:'Bearer '+await identityToken(uid)},
  });
}
for(const [collection,folder,uid] of [['discussion_feed','feed',author],['marketplace_posts','marketplace',author],['work_orders','work_orders',vip]]){
 test(collection+' retains the parent during outage, then resumes exactly once',async()=>{
  const id='secure',ref=db.doc(collection+'/'+id),path=folder+'/disposable.jpg';
  await ref.set({userId:author,storageDraft:false,status:'Queued',media:[{url:path}]});
  const proof={name:path,generation:'12',metageneration:'1'};
  let calls=0;
  assert.equal((await oldClientDelete(ref.path,uid)).status,403);
  const deps={
   getIdentity:uid=>getAuth(app).getUser(uid),
   inventory:async()=>[proof],
   revoke:async()=>{
    assert.equal((await objectStateRef(db,path).get()).get('state'),'fenced');
    calls++;
    if(calls===1)throw new Error('synthetic outage');
   },
  };
  const run=(actor=uid)=>removeRecord(db,{collection,id,uid:actor},deps);
  await assert.rejects(run('missing-resident'),{code:'permission-denied'});
  const status=(actor=uid)=>removalStatus(db,{collection,id,uid:actor});
  assert.deepEqual(await status(),{status:'ready'});
  await assert.rejects(status('missing-resident'),{code:'permission-denied'});
  await assert.rejects(run(),{code:'unavailable'});
  assert.equal((await ref.get()).exists,true);
  const outcomes=await Promise.allSettled([run(),run()]);
  assert(outcomes.some(r=>r.status==='fulfilled'&&r.value.status==='removed'));
  assert.equal((await ref.get()).exists,false);
  assert.deepEqual(await status(),{status:'removed'});
  assert.deepEqual(await run(),{status:'removed'});
  assert.equal(calls,2);
 });
}

test('reports stop removal before any Storage mutation',async()=>{
 const ref=db.doc('discussion_feed/protected');
 await ref.set({userId:author,storageDraft:false});
 await db.doc('moderation_reports/secure-removal').set({collection:'discussion_feed',id:ref.id});
 await assert.rejects(removeRecord(db,{collection:'discussion_feed',id:ref.id,uid:author},{
  getIdentity:uid=>getAuth(app).getUser(uid),
  inventory:()=>assert.fail('protected attachments are not eligible'),
  revoke:()=>assert.fail('no token may be changed'),
 }),{code:'failed-precondition'});
 assert.equal((await ref.get()).exists,true);
});


test('a real Firebase download link stops working before the backend removes the parent',async()=>{
 const bucket=getStorage(app).bucket();
 const file=bucket.file('feed/real-revocation.jpg');
 const oldToken=randomUUID();
 await file.save(Buffer.from('disposable test data'),{resumable:false,
  metadata:{contentType:'image/jpeg',metadata:{firebaseStorageDownloadTokens:oldToken}}});
 const ref=db.doc('discussion_feed/real-revocation');
 await ref.set({userId:author,storageDraft:false,media:[{url:file.name}]});
 const download=new URL('http://'+process.env.FIREBASE_STORAGE_EMULATOR_HOST+
  '/v0/b/'+bucket.name+'/o/'+encodeURIComponent(file.name));
 download.search=new URLSearchParams({alt:'media',token:oldToken}).toString();
 const permission=()=>fetch(download).then(res=>res.status);
 assert.equal(await permission(),200);
 const [metadata]=await file.getMetadata();
 const result=await removeRecord(db,{collection:'discussion_feed',id:ref.id,uid:author},{
  getIdentity:uid=>getAuth(app).getUser(uid),
  inventory:async()=>[metadata],
  revoke:async entry=>{
   assert.equal(entry.generation,metadata.generation);
   assert.equal((await ref.get()).exists,true);
   const revoke=new URL(download.href);
   revoke.search=new URLSearchParams({delete_token:oldToken}).toString();
   assert.equal((await fetch(revoke,{method:'POST',headers:{Authorization:'Bearer owner'}})).status,200);
   assert.equal(await permission(),403);
  },
 });
 assert.deepEqual(result,{status:'removed'});
 assert.equal((await ref.get()).exists,false);
 assert.equal((await file.exists())[0],true);
});


test('an existing resumable upload cannot finalize while secure removal inventories the parent',async()=>{
 const bucket=getStorage(app).bucket();
 const ref=db.doc('discussion_feed/inflight-upload');
 await ref.set({userId:author,storageDraft:false});
 const name='feed/inflight-upload.jpg';
 const metadata={uploadedBy:author,securityVersion:'1',collection:'discussion_feed',recordId:ref.id};
 const ticket=await require('./mediaUploadQuota.cjs').issue(db,author,{path:name,bytes:4,contentType:'image/jpeg',metadata});
 const host=process.env.FIREBASE_STORAGE_EMULATOR_HOST;
 const auth='Firebase '+await identityToken(author);
 const started=await fetch('http://'+host+'/v0/b/'+bucket.name+'/o?name='+encodeURIComponent(name),{
  method:'POST',headers:{Authorization:auth,'Content-Type':'application/json','X-Goog-Upload-Protocol':'resumable',
   'X-Goog-Upload-Command':'start','X-Goog-Upload-Header-Content-Length':'4',
   'X-Goog-Upload-Header-Content-Type':'image/jpeg'},
  body:JSON.stringify({name,contentType:'image/jpeg',metadata:{...metadata,quotaReservation:ticket.reservationId}}),
 });
 assert.equal(started.status,200);
 const session=new URL(started.headers.get('X-Goog-Upload-URL'));
 assert.equal(session.host,host);
 const result=await removeRecord(db,{collection:'discussion_feed',id:ref.id,uid:author},{
  getIdentity:uid=>getAuth(app).getUser(uid),
  inventory:async()=>{
   assert.equal((await ref.get()).exists,true);
   const finalized=await fetch(session,{method:'POST',headers:{Authorization:auth,'Content-Type':'image/jpeg',
    'X-Goog-Upload-Command':'upload, finalize','X-Goog-Upload-Offset':'0'},body:Buffer.from('test')});
   assert.ok([401,403].includes(finalized.status));
   return [];
  },
  revoke:()=>assert.fail('the rejected upload created no file'),
 });
 assert.equal(result.status,'removed');
 assert.equal((await bucket.file(name).exists())[0],false);
});

test('secure listing deletion retires its verified thumbnail and revokes the old link without removing the chat',async()=>{
 const bucket=getStorage(app).bucket();
 const name='marketplace/preview-listing.jpg';
 const file=bucket.file(name),token=randomUUID();
 const ref=db.doc('marketplace_posts/preview-listing');
 const privateChat=db.doc('marketplace_chats/mkt_preview-listing_remove-vip');
 const messages=[{senderId:vip,text:'Existing private reply',attachmentUrl:'gs://private.example/independent.jpg'}];
 await ref.set({userId:author,storageDraft:false,mediaUrl:name});
 await privateChat.set({itemId:ref.id,sellerId:author,buyerId:vip,participantIds:[author,vip],itemMediaUrl:name,messages});
 await file.save(Buffer.from('disposable thumbnail'),{resumable:false,metadata:{contentType:'image/jpeg',metadata:{
  firebaseStorageDownloadTokens:token,uploadedBy:author,recordId:ref.id,collection:'marketplace_posts',securityVersion:'1',
 }}});
 const link=new URL('http://'+process.env.FIREBASE_STORAGE_EMULATOR_HOST+'/v0/b/'+bucket.name+'/o/'+encodeURIComponent(name));
 link.search=new URLSearchParams({alt:'media',token}).toString();
 assert.equal((await fetch(link)).status,200);
 await db.doc('deletion_policies/media').set({
  ownerApproved:true,approvalReference:'fixture',trustedUploadsAfter:new Date(Date.now()-86400000),
  storageRulesSha256:require('./deletionMediaProvenance.json').storageRulesSha256,
  collections:{marketplace_posts:{action:'delete_linked_media_on_parent_deletion',reason:'fixture'}},
 },{merge:true});
 const {removalStorage}=require('./secureRecordRemovalStorage.cjs');
 // The Storage emulator keeps tokens separately from custom metadata. Bridge
 // only the PATCH transport, retaining the worker's normal verification.
 let removed=false;
 const adapter={getFiles:options=>bucket.getFiles(options),file:()=>{
  return {
   name,
   getMetadata:async()=>{
    const [metadata]=await file.getMetadata();
    if(removed)delete metadata.metadata.firebaseStorageDownloadTokens;
    return [metadata];
   },
   setMetadata:async(_patch,condition)=>{
    assert.equal((await privateChat.get()).get('itemMediaUrl'),'');
    const [current]=await file.getMetadata();
    assert.equal(condition.ifGenerationMatch,current.generation);
    assert.equal(condition.ifMetagenerationMatch,current.metageneration);
    const revoke=new URL(link);
    revoke.search=new URLSearchParams({delete_token:token}).toString();
    assert.equal((await fetch(revoke,{method:'POST',headers:{Authorization:'Bearer owner'}})).status,200);
    removed=true;
   },
  };
 }};
 const deps=removalStorage(db,adapter,{
  databases:[db],
  listPage:source=>async path=>({paths:(await source.collection(path).get()).docs.map(doc=>doc.ref.path),next:''}),
 });
 const remove=()=>removeRecord(db,{collection:'marketplace_posts',id:ref.id,uid:author},{
  ...deps,getIdentity:uid=>getAuth(app).getUser(uid),
 });
 const report=db.doc('moderation_reports/held-thumbnail');
 await report.set({collection:'marketplace_chats',id:privateChat.id,status:'open'});
 await assert.rejects(remove(),{code:'failed-precondition'});
 assert.equal((await privateChat.get()).get('itemMediaUrl'),name);
 assert.equal((await fetch(link)).status,200);
 await report.delete();
 assert.deepEqual(await remove(),{status:'removed'});
 assert.equal((await ref.get()).exists,false);
 assert.equal((await privateChat.get()).get('itemMediaUrl'),'');
 assert.deepEqual((await privateChat.get()).get('messages'),messages);
 assert.equal((await fetch(link)).status,403);
 assert.equal((await file.exists())[0],true);
});

test('a single fenced scan that finds a shared reference restores exactly the prior open state',async()=>{
 const id='scan-shared',parent=db.doc('discussion_feed/'+id),name='feed/scan-shared.jpg';
 await parent.set({userId:author,storageDraft:false,mediaUrl:name});
 const state=objectStateRef(db,name), prior={state:'open',referenceUntil:Date.now()+180000,referenceParent:parent.path,uploadUntil:0};
 await state.set(prior);
 const file={name,generation:'21',metageneration:'1'};
 let scans=0;
 const result=removeRecord(db,{collection:'discussion_feed',id,uid:author},{
  singleScan:true,getIdentity:uid=>getAuth(app).getUser(uid),
  inventory:async(_parent,_record,options)=>{assert.equal(options.deferReferenceScan,true);return [file];},
  verifyFencedReferences:async()=>{
   scans++;assert.equal((await state.get()).get('state'),'fenced');
   throw Object.assign(Error('media_access_requires_review'),{code:'failed-precondition'});
  },
  revoke:()=>assert.fail('No token mutation is allowed for a shared attachment'),
 });
 await assert.rejects(result,{code:'failed-precondition'});
 assert.equal(scans,1);
 assert.deepEqual((await state.get()).data(),prior);
 assert.equal((await parent.get()).get('databaseCleanupLock'),undefined);
 assert.deepEqual(await removalStatus(db,{collection:'discussion_feed',id,uid:author}),{status:'ready'});
});

test('a crashed checking phase resumes safely and an armed Storage outage never reopens a fence',async()=>{
 const {createHash}=require('node:crypto');
 const id='scan-resume',parent=db.doc('discussion_feed/'+id),name='feed/scan-resume.jpg';
 await parent.set({userId:author,storageDraft:false,mediaUrl:name});
 const jobId=createHash('sha256').update('secure-record-access-removal:'+parent.path).digest('hex');
 const job=db.doc('media_cleanup_jobs/'+jobId),state=objectStateRef(db,name);
 const file={name,generation:'22',metageneration:'1'};
 let scans=0,revocations=0;
 const deps={
  singleScan:true,getIdentity:uid=>getAuth(app).getUser(uid),
  inventory:async()=>[file],
  verifyFencedReferences:async()=>{
   scans++;
   if(scans===1){
    assert.equal((await job.get()).get('fencePhase'),'checking');
    await job.update({lease:'simulated-expired-lease',leaseUntil:0});
    throw Error('Interrupted before authorization');
   }
   assert.equal((await state.get()).get('state'),'fenced');
  },
  revoke:async()=>{
   assert.equal((await job.get()).get('fencePhase'),'revoking');
   if(++revocations===1)throw Error('Ambiguous Storage response');
  },
 };
 const request={collection:'discussion_feed',id,uid:author};
 await assert.rejects(removeRecord(db,request,deps),/Interrupted before authorization/);
 assert.equal((await state.get()).get('state'),'fenced');
 await assert.rejects(removeRecord(db,request,{...deps,singleScan:false}),{code:'unavailable'});
 assert.equal((await state.get()).get('state'),'fenced');
 assert.equal((await job.get()).get('priorObjectStates'),undefined);
 assert.deepEqual(await removeRecord(db,request,deps),{status:'removed'});
 assert.equal(revocations,2);
 assert.equal((await parent.get()).exists,false);
});
