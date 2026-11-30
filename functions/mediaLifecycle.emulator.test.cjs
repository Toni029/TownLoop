'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const ts=require('typescript');
const firebase=require('firebase/firestore');
const {initializeApp,deleteApp}=require('firebase/app');
const {connectAuthEmulator,getAuth:clientAuth,signInWithEmailAndPassword}=require('firebase/auth');
const {initializeApp:initializeServer,deleteApp:deleteServer}=require('firebase-admin/app');
const {getFirestore}=require('firebase-admin/firestore');
const {getStorage}=require('firebase-admin/storage');
const {getAuth}=require('firebase-admin/auth');
const {authorizeAuthenticated,BUCKET}=require('./recordMediaOwnership.cjs');
const {issueAuthenticated,finalized}=require('./mediaUploadQuota.cjs');
const {objectStateRef}=require('./mediaObjectCoordination.cjs');
const {removeRecord}=require('./secureRecordRemoval.cjs');
const {removalStorage}=require('./secureRecordRemovalStorage.cjs');
const {ensureMediaDraft}=require('../src/services/mediaAuthorization.ts');

for(const env of ['FIRESTORE_EMULATOR_HOST','FIREBASE_STORAGE_EMULATOR_HOST','FIREBASE_AUTH_EMULATOR_HOST']){
 assert.match(process.env[env]||'',/^127\.0\.0\.1:\d+$/);
}
const project='demo-townloop-object-media';
const CAPTURES=new Map();
function loadNativeAction(area,db,user,authorize){
 const modules={
  'firebase/firestore':firebase,'../lib/firebase':{db},'../news/actions':{approvedUser:async()=>user},
  '../news/model':{singleFlight:()=>async(_key,action)=>action()},
  '../media/authorizeReferences':{authorizeReferences:authorize},
  '../../../src/security/abuseBudget':require('../src/security/abuseBudget.ts'),
  '../../../src/data/allocateWorkOrder':require('../src/data/allocateWorkOrder.ts'),
  '../../../src/utils/permissions':require('../src/utils/permissions.ts'),
  '../../../src/data/workOrderCategories':require('../src/data/workOrderCategories.ts'),
  './model':require('../native/src/'+area+'/model.ts'),
 };
 const exports={};
 const code=ts.transpileModule(readFileSync('native/src/'+area+'/actions.ts','utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
 }).outputText;
 vm.compileFunction(code,['exports','require'])(exports,key=>modules[key]||{});
 return exports;
}

test('Android payloads upload and publish Work Orders, Discussion and Marketplace, then immediately revoke links on independent deletes',async t=>{
 const app=initializeServer({projectId:project,storageBucket:BUCKET},'media-lifecycle-server');
 const web=initializeApp({projectId:project,apiKey:'synthetic'},'media-lifecycle-client');
 const db=getFirestore(app),sdk=firebase.getFirestore(web);
 t.after(async()=>{await firebase.terminate(sdk);await deleteApp(web);await deleteServer(app);});
 const uid='media-lifecycle-test',email=uid+'@example.test',password='synthetic-only-password';
 await getAuth(app).createUser({uid,email,password});
 const user={id:uid,role:'resident',name:'Synthetic media test',email,approved:true};
 await db.doc('users/'+uid).set(user);
 await db.doc('security_controls/abuse_limits').set({protocolVersion:1,prepareClients:true,enforceWrites:true,requireMediaReservations:true,boundMediaGrants:true});
 await db.doc('counters/work_orders_four_digit').set({ready:true,lastNumber:1000,orderId:''});
 const collections=[['work_orders','work_orders',2],['discussion_feed','feed',2],['marketplace_posts','marketplace',1]];
 await db.doc('deletion_policies/media').set({
  ownerApproved:true,approvalReference:'synthetic',trustedUploadsAfter:new Date(Date.now()-86400000),
  storageRulesSha256:require('./deletionMediaProvenance.json').storageRulesSha256,
  collections:Object.fromEntries(collections.map(([name])=>[name,{action:'delete_linked_media_on_parent_deletion',reason:'synthetic'}])),
 });
 const auth=clientAuth(web);
 connectAuthEmulator(auth,'http://'+process.env.FIREBASE_AUTH_EMULATOR_HOST,{disableWarnings:true});
 const signed=await signInWithEmailAndPassword(auth,email,password);
 const token=await signed.user.getIdToken();
 const claims=(await signed.user.getIdTokenResult()).claims;
 const request=data=>({auth:{uid,token:claims},data});
 firebase.connectFirestoreEmulator(sdk,'127.0.0.1',Number(process.env.FIRESTORE_EMULATOR_HOST.split(':')[1]));
 const bucket=getStorage(app).bucket();
 const nativeAuthorization=(collection,recordId,selection)=>authorizeAuthenticated(db,bucket,uid=>getAuth(app).getUser(uid),request({collection,recordId,...selection}));
 const social=loadNativeAction('social',sdk,user,nativeAuthorization);
 const work=loadNativeAction('workorders',sdk,user,nativeAuthorization);
 const storageURL=path=>'http://'+process.env.FIREBASE_STORAGE_EMULATOR_HOST+'/v0/b/'+BUCKET+'/o/'+encodeURIComponent(path);
 const bytes=Buffer.from('test');
 async function upload(collection,recordId,folder,index){
  const path=folder+'/lifecycle-'+recordId+'-'+index+'.jpg',contentType='image/jpeg';
  const metadata={uploadedBy:uid,recordId,collection,securityVersion:'1'};
  const payload={path,bytes:bytes.length,metadata,contentType};
  const issue=data=>issueAuthenticated(db,uid=>getAuth(app).getUser(uid),request(data));
  const issued=await issue(payload);
  assert.deepEqual(await issue(payload),issued);
  const grant=await objectStateRef(db,path).get();
  assert.equal(grant.get('uploadUntil'),issued.expiresAt);
  const endpoint=storageURL('').split('/o/')[0]+'/o?name='+encodeURIComponent(path);
  const start=await fetch(endpoint,{method:'POST',headers:{Authorization:'Firebase '+token,'Content-Type':'application/json',
   'X-Goog-Upload-Protocol':'resumable','X-Goog-Upload-Command':'start','X-Goog-Upload-Header-Content-Length':String(bytes.length),
   'X-Goog-Upload-Header-Content-Type':contentType,
  },body:JSON.stringify({name:path,contentType,metadata:{...metadata,quotaReservation:issued.reservationId}})});
  assert.equal(start.status,200);
  const session=start.headers.get('X-Goog-Upload-URL');
  assert.equal(new URL(session).host,process.env.FIREBASE_STORAGE_EMULATOR_HOST);
  const authHeader={Authorization:'Firebase '+token};
  if(index===1){
   const interrupted=await fetch(session,{method:'POST',headers:{...authHeader,'X-Goog-Upload-Command':'query'}});
   assert.equal(interrupted.status,200);
   assert.equal((await objectStateRef(db,path).get()).get('uploadUntil'),issued.expiresAt);
  }
  const response=await fetch(session,{method:'POST',headers:{...authHeader,'Content-Type':contentType,
   'X-Goog-Upload-Command':'upload, finalize','X-Goog-Upload-Offset':'0'},body:bytes});
  assert.equal(response.status,200);
  const raw=await response.json();
  const download=(raw.downloadTokens||'').split(',')[0];
  assert(download);
  const link=storageURL(path)+'?alt=media&token='+encodeURIComponent(download);
  assert.equal((await fetch(link)).status,200);
  const [object]=await bucket.file(path).getMetadata();
  assert.equal(object.metadata.quotaReservation,issued.reservationId);
  assert.equal(object.metadata.recordId,recordId);
  if(index===1)assert.equal(await finalized(db,object,{bucket:BUCKET}),true);
  CAPTURES.set(path,{download,link,object,revoked:false});
  return {path,url:folder==='work_orders'?'gs://'+BUCKET+'/'+path:
   'https://firebasestorage.googleapis.com/v0/b/'+BUCKET+'/o/'+encodeURIComponent(path)+'?alt=media&token='+encodeURIComponent(download)};
 }
 const parents=[];
 for(const [collection,folder,total] of collections){
  const id='lifecycle-'+folder;
  await ensureMediaDraft(sdk,{collection,recordId:id},uid);
  const files=[];
  for(let index=0;index<total;index++)files.push(await upload(collection,id,folder,index));
  // The live Android submit functions perform the guarded Firestore write.
  const draft={title:'Synthetic '+folder,description:'Disposable content',category:'General Maintenance',price:'FREE'};
  if(folder==='work_orders')await work.submitWorkOrder(id,{...draft,photos:files.map(file=>file.url)});
  else await social.publishSocial(id,folder==='feed'?'post':'listing',{...draft,
   media:files.map(file=>({type:'image',url:file.url,name:'Sample.jpg'}))});
  const parent=await firebase.getDocFromServer(firebase.doc(sdk,collection,id));
  assert.equal(parent.get('storageDraft'),false);
  assert.equal(parent.get('userId'),uid);
  for(const file of files){
   const object=await objectStateRef(db,file.path).get();
   assert.equal(object.get('uploadUntil'),0);
   assert.equal(object.get('referenceParent'),parent.ref.path);
   assert.equal((await fetch(CAPTURES.get(file.path).link)).status,200);
  }
  parents.push({collection,id,uid,files});
 }
 // The emulator models token deletion as its own endpoint. Keep the runtime
 // generation and metageneration assertions around that transport adapter.
 const emulatorBucket={getFiles:options=>bucket.getFiles(options),file:name=>{
  const real=bucket.file(name);
  return {name,getMetadata:async()=>{
   const [meta]=await real.getMetadata(),fixture=CAPTURES.get(name);
   if(fixture&&!fixture.revoked)meta.metadata.firebaseStorageDownloadTokens=fixture.download;
   else if(meta.metadata)delete meta.metadata.firebaseStorageDownloadTokens;
   return [meta];
  },setMetadata:async(_patch,condition)=>{
   const item=CAPTURES.get(name),[meta]=await real.getMetadata();
   assert(item);
   assert.equal(condition.ifGenerationMatch,meta.generation);
   assert.equal(condition.ifMetagenerationMatch,meta.metageneration);
   const revoked=await fetch(storageURL(name)+'?delete_token='+encodeURIComponent(item.download),{method:'POST',headers:{Authorization:'Bearer owner'}});
   assert.equal(revoked.status,200);
   item.revoked=true;
  }};
 }};
 const storage=removalStorage(db,emulatorBucket,{databases:[db],listPage:db=>async path=>({paths:(await db.collection(path).get()).docs.map(doc=>doc.ref.path),next:''})});
 const deps={...storage,getIdentity:uid=>getAuth(app).getUser(uid)};
 async function confirm(parent){
  const deleted=await removeRecord(db,parent,deps);
  assert.deepEqual(deleted,{status:'removed'});
  assert.equal((await db.doc(parent.collection+'/'+parent.id).get()).exists,false);
  for(const {path} of parent.files){
   assert.equal((await fetch(CAPTURES.get(path).link)).status,403);
   assert.equal((await bucket.file(path).getMetadata())[0].generation,CAPTURES.get(path).object.generation);
  }
 }
 const [workOrder,discussion,listing]=parents;
 // Independent operations may overlap, and an untouched listing stays usable.
 await Promise.all([confirm(workOrder),confirm(discussion)]);
 assert.equal((await fetch(CAPTURES.get(listing.files[0].path).link)).status,200);
 await confirm(listing);
});
