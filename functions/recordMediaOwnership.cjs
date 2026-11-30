// Exact per-record attachment authorization using the existing upload callable and immutable Storage metadata.
const {count,firestore:readFirestore}=require('./secureRemovalMetrics.cjs');
const {canonicalPath,references}=require('./databaseCleanupStorage.cjs');
const {trustedMedia}=require('./mediaCleanupPolicy.cjs');
const {getApp}=require('firebase-admin/app');
const {createHash}=require('node:crypto');
const {budget}=require('./abuseLimits.cjs');
const {assertReferenceWritesAllowed}=require('./referenceWriteBarrier.cjs');
const {isObjectFencePath,objectStateRef,reserveObjectGrant,boundGrantsEnabled}=require('./mediaObjectCoordination.cjs');
const {finalized}=require('./mediaUploadQuota.cjs');
const BUCKET='cc-livingcommunity-app.firebasestorage.app';
const COLLECTIONS=['marketplace_posts','discussion_feed','work_orders'];
const fail=(code,reason)=>{throw Object.assign(Error(code),{code,reason});};
const attachedPaths=data=>references(Object.fromEntries(['media','mediaUrl','photos','photoUrl','comments']
 .filter(key=>data[key]!=null).map(key=>[key,data[key]]))).paths;
function validMediaItem(item){
 return !!item && ['image','video'].includes(item.type) && typeof item.url==='string' &&
  Object.keys(item).every(key=>['type','url','name'].includes(key)) &&
  (item.name===undefined || (typeof item.name==='string' && item.name.length<=512 &&
    !/cc-livingcommunity-app[.]firebasestorage[.]app|(feed|marketplace|work_orders)\//i.test(item.name)));
}
async function authorizeReferences(db,bucket,uid,input){
 const {collection,recordId}=input||{};
 if(db.databaseId!=='(default)'||bucket.name!==BUCKET||!COLLECTIONS.includes(collection)||typeof recordId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(recordId))fail('invalid-argument');
 const order=collection==='work_orders',media=input.media??[],photos=input.photos??[],photo=input.photo??'';
 if(!Array.isArray(media)||!Array.isArray(photos)||media.length>100||photos.length>100||typeof photo!=='string'||photos.some(x=>typeof x!=='string')||!media.every(validMediaItem))fail('invalid-argument');
 if(order&&media.length||!order&&(photos.length||photo))fail('invalid-argument');
 const desired={media:media.map(m=>({type:m.type,url:m.url,...(typeof m.name==='string'?{name:m.name}:{})})),mediaUrl:media[0]?.url||'',photos:[...photos],photoUrl:photos[0]||'',commentPhoto:photo};
 const urls=[...new Set(order?[...photos,photo].filter(Boolean):media.map(m=>m.url))];if(urls.some(x=>x.length>4000))fail('invalid-argument');
 const paths=[...new Set(urls.map(canonicalPath))];if(paths.includes(null))fail('invalid-argument');
 const ref=db.doc(collection+'/'+recordId);
 const first=await db.runTransaction(async tx=>{await assertReferenceWritesAllowed(tx,db);const [p,u,r]=await Promise.all([tx.get(ref),tx.get(db.doc('users/'+uid)),tx.get(db.doc('account_access_revocations/'+uid))]);const profile=u.data(),parent=p.data();if(!p.exists||r.exists||profile?.approved!==true||profile.deletionPending||!['resident','crew','admin','vip'].includes(profile.role))fail('permission-denied');const own=(parent.userId??parent.authorId)===uid,staff=['admin','vip','crew'].includes(profile.role);if(order?!(own||staff&&parent.storageDraft===false):!(own||['admin','vip'].includes(profile.role)))fail('permission-denied');const apply=await budget(tx,db,uid,'expensiveRead','media:'+collection+':'+recordId,Date.now());apply();return p;});
 const parent=first.data(),owner=parent.userId??parent.authorId;const policy=(await db.doc('deletion_policies/media').get()).data();
 const existing=attachedPaths(parent),retained=[];
 for(const path of paths){
  let metadata;
  try{[metadata]=await bucket.file(path).getMetadata();}
  catch(error){fail(Number(error.code)===404?'failed-precondition':'unavailable','attachment_metadata_unavailable');}
  const owned=metadata.name===path&&metadata.metadata?.collection===collection&&metadata.metadata?.recordId===recordId&&metadata.metageneration&&
   trustedMedia(metadata,{collection,recordId,uid:order?metadata.metadata?.uploadedBy:owner,databaseId:'(default)'},policy)&&
   (order||metadata.metadata.uploadedBy===owner);
  if(!owned){
   // A legacy or shared association can only be retained on this exact record.
   if(!existing.includes(path))fail('permission-denied','attachment_ownership_mismatch');
   retained.push(path);
   continue;
  }
  // Storage is authoritative. Eventarc may deliver after the client wants to publish.
  if(metadata.metadata.quotaReservation)await finalized(db,metadata,{bucket:bucket.name});
 }
 if(JSON.stringify(desired).length>128*1024)fail('invalid-argument');
 await db.runTransaction(async tx=>{await assertReferenceWritesAllowed(tx,db);const control=db.doc('safety_limits/'+uid);const [p,u,r,t,c]=await Promise.all([tx.get(ref),tx.get(db.doc('users/'+uid)),tx.get(db.doc('account_access_revocations/'+uid)),tx.get(db.doc('media_deletion_tombstones/'+collection+'/records/'+recordId)),tx.get(control)]);const profile=u.data(),data=p.data();if(!p.exists||t.exists||r.exists||profile?.approved!==true||profile.deletionPending||!['resident','crew','admin','vip'].includes(profile.role))fail('permission-denied');
  // Compare the record's identity and the facts used for ownership proof. An
  // event may update server upload receipts without invalidating those facts.
  if(!first.createTime?.isEqual(p.createTime)||(data.userId??data.authorId)!==owner||
     retained.some(path=>!attachedPaths(data).includes(path)))fail('failed-precondition','attachment_parent_changed');
  const owns=(data.userId??data.authorId)===uid,staff=['admin','vip','crew'].includes(profile.role);
  if(order?!(owns||staff&&data.storageDraft===false):!(owns||['admin','vip'].includes(profile.role)))fail('permission-denied');
  const at=Date.now(),tickets=Object.fromEntries(Object.entries(c.data()?.recordMediaAuthorizations||{}).filter(([,v])=>v.expiresAt?.toMillis?.()>at).slice(-3));
  const expiresAt=at+15*60000;
  const [objects,bound]=await Promise.all([
   Promise.all(paths.filter(isObjectFencePath).map(path=>tx.get(objectStateRef(db,path)))),
   boundGrantsEnabled(tx,db),
  ]);
  for(const object of objects)reserveObjectGrant(tx,object,'reference',expiresAt,at,bound?ref.path:undefined);
  tickets[collection+':'+recordId]={collection,recordId,ownerUid:data.userId??data.authorId??'',desired,expiresAt:new Date(expiresAt)};
  if(c.exists)tx.update(control,{recordMediaAuthorizations:tickets});else tx.set(control,{recordMediaAuthorizations:tickets});
 });return{authorized:true};
}
async function authorizeAuthenticated(db,bucket,identity,request){const uid=request.auth?.uid,claims=request.auth?.token;if(!uid||claims?.firebase?.sign_in_provider==='anonymous'||(!Number.isFinite(claims?.auth_time)||claims.auth_time<=0||claims.auth_time*1000>Date.now()+30000))fail('unauthenticated');const user=await identity(uid);if(!user||user.disabled||user.uid!==uid||claims.auth_time*1000<Date.parse(user.tokensValidAfterTime||'1970-01-01'))fail('unauthenticated');return authorizeReferences(db,bucket,uid,request.data);}
async function verifyOwnershipRules({secureRemoval=false,trace}={}){
 const app=getApp(),token=await app.options.credential.getAccessToken();
 const read=async name=>{
  count(trace,'rulesApiRequests');
  const response=await fetch('https://firebaserules.googleapis.com/v1/'+name,{
   headers:{Authorization:'Bearer '+token.access_token},signal:AbortSignal.timeout(15000),
  });
  if(!response.ok)throw Error('ownership_rules_unavailable');
  return response.json();
 };
 async function liveRules(name){
  const release=await read('projects/cc-livingcommunity-app/releases/'+name);
  const rules=await read(release.rulesetName);
  if(rules.source?.files?.length!==1)throw Error('ownership_rules_unavailable');
  return {hash:createHash('sha256').update(rules.source.files[0].content).digest('hex'),updatedAt:release.updateTime};
 }
 const db=require('firebase-admin/firestore').getFirestore();
 const [storage,firestore,media]=await Promise.all([
  liveRules('firebase.storage/'+BUCKET),liveRules('cloud.firestore'),readFirestore(trace,()=>db.doc('deletion_policies/media').get()),
 ]);
 const mediaPolicy=media.data();
 if(secureRemoval){
  const [receipt,account]=await Promise.all([
   readFirestore(trace,()=>db.doc('database_cleanup_policies/current').get()),readFirestore(trace,()=>db.doc('deletion_policies/account').get()),
  ]);
  if(!require('./deletionRulesCompatibility.cjs').secureRemovalRulesCompatible({
   defaultHash:firestore.hash,storageHash:storage.hash,storageReleaseUpdatedAt:storage.updatedAt,
   mediaPolicy,policy:account.data(),receipt:receipt.data(),
  }))throw Error('secure_removal_rules_not_active');
  return;
 }
 if(storage.hash!==require('./deletionMediaProvenance.json').storageRulesSha256||
    mediaPolicy?.trustedUploadsAfter?.toMillis?.()!==Date.parse(storage.updatedAt))throw Error('ownership_storage_rules_changed');
 if(firestore.hash!==require('./recordMediaRulesPin.json').sha256)throw Error('ownership_rules_not_active');
}

module.exports={authorizeReferences,authorizeAuthenticated,verifyOwnershipRules,BUCKET};
