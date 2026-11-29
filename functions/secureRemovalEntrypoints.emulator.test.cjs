'use strict';
const {test,after}=require('node:test');
const assert=require('node:assert/strict');
for(const key of ['FIRESTORE_EMULATOR_HOST','FIREBASE_AUTH_EMULATOR_HOST'])
 assert.match(process.env[key]||'',/^127\.0\.0\.1:\d+$/);
const {initializeApp,deleteApp}=require('firebase-admin/app');
const {getFirestore,Timestamp}=require('firebase-admin/firestore');
const {deleteIfExpired,RETENTION_MS}=require('./retention.cjs');
const {getAuth}=require('firebase-admin/auth');
const fs=require('node:fs');
const app=initializeApp({projectId:'demo-townloop-object-media'},'removal-entrypoints');
const db=getFirestore(app);
after(()=>deleteApp(app));

function storageFor(path,parent){
 let attempts=0;
 return {
  getIdentity:async uid=>({uid}),
  inventory:async()=>[{name:path,generation:'1',metageneration:'1'}],
  revoke:async()=>{
   assert.equal((await parent.get()).exists,true);
   if(++attempts===1)throw new Error('disposable Storage outage');
  },
 };
}

test('the scheduled path retains a ticket during outage and securely resumes at the 30-day boundary',async()=>{
 const ref=db.doc('work_orders/retention-disposable'),now=Date.now();
 const row={userId:'resident',status:'Done',retentionVersion:1,completedAt:Timestamp.fromMillis(now-RETENTION_MS)};
 await ref.set({...row,evidenceHold:true});
 const deps=storageFor('work_orders/owned.jpg',ref);
 assert.equal(await deleteIfExpired(db,ref,now,deps),false);
 await ref.set(row);
 await assert.rejects(deleteIfExpired(db,ref,now,deps),{code:'unavailable'});
 assert.equal((await ref.get()).exists,true);
 assert.equal(await deleteIfExpired(db,ref,now,deps),true);
 assert.equal((await ref.get()).exists,false);
 assert.equal(await deleteIfExpired(db,ref,now,deps),false);
});

test('moderation retains the report and parent during outage and completes only after confirmed revocation',async()=>{
 const auth=getAuth(app),tokens={};
 for(const [uid,role] of [['moderator','vip'],['unauthorized','resident']]){
  const email=uid+'@example.test',password='synthetic-only-password';
  await auth.createUser({uid,email,password});
  await db.doc('users/'+uid).set({role,approved:true});
  const authUrl='http://'+process.env.FIREBASE_AUTH_EMULATOR_HOST+'/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=synthetic';
  const session=await fetch(authUrl,{method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({email,password,returnSecureToken:true})}).then(response=>response.json());
  assert(session.idToken);
  tokens[uid]=session.idToken;
 }
 const parent=db.doc('discussion_feed/moderation-disposable');
 const report=db.doc('moderation_reports/moderation-disposable');
 await parent.set({userId:'resident',storageDraft:false,content:'Disposable evidence',mediaUrl:'feed/moderation.jpg'});
 await report.set({status:'open',kind:'post',collection:'discussion_feed',id:parent.id});
 const deps=storageFor('feed/moderation.jpg',parent);
 const handlers={};
 class HttpsError extends Error{
  constructor(code,message){super(message);this.code=code;}
 }
 const load=name=>{
  if(name==='firebase-functions/v2/https')return {onCall:(_,handler)=>handler,HttpsError};
  if(name==='firebase-admin/auth')return {getAuth:()=>auth};
  if(name==='firebase-admin/firestore')return {getFirestore:()=>db,FieldValue:require(name).FieldValue};
  if(name==='./secureRecordRemovalRuntime.cjs')return {verifiedRemovalDependencies:async()=>deps};
  return require(name);
 };
 new Function('require','exports',fs.readFileSync(require.resolve('./safety.cjs'),'utf8'))(load,handlers);
 const run=uid=>handlers.reviewSafetyReport({
  auth:{uid},rawRequest:{headers:{authorization:'Bearer '+tokens[uid]}},
  data:{reportId:report.id,action:'remove_content',note:'Reviewed'},
 });
 await assert.rejects(run('unauthorized'),{code:'permission-denied'});
 await assert.rejects(run('moderator'),{code:'unavailable'});
 assert.equal((await parent.get()).exists,true);
 assert.equal((await report.get()).get('status'),'open');
 assert.deepEqual(await run('moderator'),{reviewed:true});
 assert.equal((await parent.get()).exists,false);
 assert.equal((await report.get()).get('status'),'resolved');
 assert.equal((await report.collection('evidence').doc('removed_parent').get()).get('content'),'Disposable evidence');
 assert.deepEqual(await run('moderator'),{reviewed:true});
});
