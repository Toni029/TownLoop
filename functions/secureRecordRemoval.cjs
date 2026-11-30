'use strict';

const {measure}=require('./secureRemovalMetrics.cjs');
const {createHash,randomUUID}=require('node:crypto');
const {protectedRecord}=require('./databaseCleanup.cjs');
const {FieldValue}=require('firebase-admin/firestore');
const {freeze,version}=require('./cleanupParentLock.cjs');
const {objectStateRef,claimObjectDeletion,restoreUnarmedObject}=require('./mediaObjectCoordination.cjs');
const {assertReferenceWritesAllowed}=require('./referenceWriteBarrier.cjs');
const {FOLDERS}=require('./mediaCleanupPolicy.cjs');
const hash=value=>createHash('sha256').update(value).digest('hex');
const leaseMs=120_000;
const deny=code=>{throw Object.assign(new Error(code),{code});};

function canRemove(profile, parent, collection, uid) {
  if(!profile?.approved||profile.deletionPending)return false;
  if(['admin','vip'].includes(profile.role))return true;
  if(collection==='work_orders')return profile.role==='resident'&&parent.userId===uid&&parent.status!=='Done';
  return ['resident','crew'].includes(profile.role)&&(parent.userId??parent.authorId)===uid;
}

async function removalStatus(db,{collection,id,uid}){
  if(!Object.hasOwn(FOLDERS,collection)||typeof id!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(id))deny('invalid-argument');
  const path=collection+'/'+id;
  const [parent,job,profile,revoked]=await db.getAll(
    db.doc(path),db.doc('media_cleanup_jobs/'+hash('secure-record-access-removal:'+path)),
    db.doc('users/'+uid),db.doc('account_access_revocations/'+uid),
  );
  const receipt=job.data();
  if(revoked.exists||!canRemove(profile.data(),parent.data()||receipt?.owner||{},collection,uid))deny('permission-denied');
  if(receipt?.status==='removed'&&!parent.exists)return {status:'removed'};
  if(!parent.exists)deny('not-found');
  if(receipt?.leaseUntil>Date.now())return {status:'working',retryAt:receipt.leaseUntil};
  return {status:'ready'};
}

async function removeRecord(db,{collection,id,uid},{getIdentity,inventory,revoke,verifyFencedReferences,retentionEligible,moderation,trace,singleScan=false}) {
  if(!Object.hasOwn(FOLDERS,collection)||typeof id!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(id))deny('invalid-argument');
  if(!retentionEligible){
    if(typeof uid!=='string'||!uid||uid.includes('/'))deny('unauthenticated');
    const identity=await getIdentity(uid).catch(error=>{
      if(error.code==='auth/user-not-found')return null;
      throw error;
    });
    if(!identity||identity.disabled||identity.uid!==uid)deny('permission-denied');
  }else if(collection!=='work_orders'||moderation)deny('invalid-argument');
  const target=db.doc(collection+'/'+id);
  const lock=db.doc('media_deletion_tombstones/'+collection+'/records/'+id);
  const jobId=hash('secure-record-access-removal:'+target.path);
  const job=db.doc('media_cleanup_jobs/'+jobId);
  const storageLockId='cleanup_'+jobId.slice(0,40);
  const authRef=retentionEligible?null:db.doc('users/'+uid);
  const revocation=retentionEligible?null:db.doc('account_access_revocations/'+uid);
  const reports=db.collection('moderation_reports').where('collection','==',collection).where('id','==',id).limit(2);
  const lease=randomUUID();

  async function load(tx, previousLease) {
    await assertReferenceWritesAllowed(tx,db);
    const [previous,parent,profile,revoked,evidence,control]=await Promise.all([
      tx.get(job),tx.get(target),authRef?tx.get(authRef):null,
      revocation?tx.get(revocation):null,tx.get(reports),tx.get(db.doc('database_cleanup_control/active')),
    ]);
    const saved=previous.data(), record=parent.data();
    if(control.get('accountDeletionOwner')||control.get('collections')?.includes(collection))deny('failed-precondition');
    if(!retentionEligible&&(revoked.exists||!canRemove(profile.data(),record||saved?.owner||{},collection,uid)))
      deny('permission-denied');
    if(moderation&&!['admin','vip'].includes(profile.get('role')))deny('permission-denied');
    if(saved?.status==='removed'){
      if(parent.exists)deny('failed-precondition');
      if(moderation&&saved.reviewReportId!==moderation.reportId)deny('failed-precondition');
      return {saved};
    }
    if(!parent.exists)deny('not-found');
    if(retentionEligible&&!retentionEligible(record))deny('failed-precondition');
    if(protectedRecord(record,Date.now()))deny('failed-precondition');
    if(saved&&(saved.reviewReportId??null)!==(moderation?.reportId??null))deny('failed-precondition');
    if(moderation){
      const report=evidence.docs?.length===1?evidence.docs[0]:null;
      if(report?.id!==moderation.reportId||report.get('status')!=='open'||
         !['post','listing'].includes(report.get('kind'))||protectedRecord(report.data(),Date.now()))deny('failed-precondition');
      await require('./mediaObjectCoordination.cjs').assertReferencedObjectsWritable(tx,db,{reviewNote:moderation.note});
    }else if(!evidence.empty)deny('failed-precondition');
    if(previousLease&&(saved?.lease!==previousLease||saved.leaseUntil<Date.now()))deny('aborted');
    if(saved?.recordVersion&&version(parent)!==saved.recordVersion)deny('failed-precondition');
    if(previousLease&&(record.databaseCleanupLock?.jobId!==storageLockId||record.databaseCleanupLock.blocked!==true))deny('failed-precondition');
    return {saved,parent};
  }

  const start=await measure(trace,'authorizationAndParentLock',()=>db.runTransaction(async tx=>{
    const state=await load(tx);
    if(state.saved?.status==='removed')return state;
    if(state.saved?.leaseUntil>Date.now())deny('aborted');
    const existingLock=await tx.get(lock);
    if(existingLock.exists&&existingLock.get('secureRemovalJob')!==jobId)deny('failed-precondition');
    const recordVersion=version(state.parent);
    await freeze(tx,db,{id:storageLockId},{path:target.path,documents:[{path:target.path,version:recordVersion}]});
    tx.set(lock,{secureRemovalJob:jobId});
    const data=state.parent.data();
    tx.set(job,{
      kind:'secure_record_access_removal',collection,recordId:id,status:'pending',lease,
      leaseUntil:Date.now()+leaseMs,recordVersion,
      owner:{userId:data.userId??data.authorId??'',status:data.status??''},
      reviewReportId:moderation?.reportId??null,
    },{merge:true});
    return state;
  }));
  if(start.saved?.status==='removed')return {status:'removed'};

  let completed=false;
  try {
    let checking=start.saved?.fencePhase==='checking';
    let manifest=start.saved?.manifest;
    if(!manifest){
      const deferReferenceScan=singleScan&&typeof verifyFencedReferences==='function';
      manifest=await measure(trace,'inventoryInclusive',()=>inventory(target,start.parent.data(),{deferReferenceScan}));
      if(!Array.isArray(manifest)||manifest.length>100||
         new Set(manifest.map(file=>file.name)).size!==manifest.length||
         manifest.some(file=>!file.name.startsWith(FOLDERS[collection]+'/')))deny('failed-precondition');
      manifest=manifest.map(({name,generation,metageneration})=>({name,generation,metageneration}));
      await measure(trace,'attachmentFence',()=>db.runTransaction(async tx=>{
        const {parent}=await load(tx,lease);
        const files=await Promise.all(manifest.map(file=>tx.get(objectStateRef(db,file.name))));
        checking=deferReferenceScan&&manifest.length>0;
        if(checking&&files.some(snapshot=>snapshot.exists&&snapshot.get('state')!=='open'))deny('failed-precondition');
        for(const [index,file] of manifest.entries()){
          claimObjectDeletion(tx,files[index],{...file,jobId,now:Date.now(),frozenParentPath:parent.ref.path});
        }
        const prior=checking?files.map(snapshot=>snapshot.exists?snapshot.data():null):null;
        tx.update(job,{manifest,...(checking?{fencePhase:'checking',priorObjectStates:prior}:{})});
      }));
    }
    if(checking&&!verifyFencedReferences)deny('failed-precondition');
    if(verifyFencedReferences)await verifyFencedReferences(manifest,target);
    // A durable phase transition must commit before the first Storage mutation.
    // Once armed, no request can reopen the fence, including after a timeout.
    if(checking)await measure(trace,'armAfterReferenceCheck',()=>db.runTransaction(async tx=>{
      const {saved}=await load(tx,lease);
      if(saved.fencePhase!=='checking')deny('aborted');
      tx.update(job,{fencePhase:'revoking',priorObjectStates:FieldValue.delete()});
    }));
    for(const entry of manifest){
      await measure(trace,'revocationAuthorization',()=>db.runTransaction(async tx=>{
        const {saved}=await load(tx,lease);
        if(saved.fencePhase==='checking')deny('aborted');
      }));
      try { await measure(trace,'tokenRevocation',()=>revoke(entry,target)); }
      catch(error){
        if(error.code==='failed-precondition')throw error;
        deny('unavailable');
      }
    }
    await measure(trace,'finalization',()=>db.runTransaction(async tx=>{
      const {parent}=await load(tx,lease);
      if(moderation){
        const report=db.doc('moderation_reports/'+moderation.reportId);
        const record=parent.data();
        delete record.databaseCleanupLock;
        tx.create(report.collection('evidence').doc('removed_parent'),record);
        tx.update(report,{status:'resolved',action:'remove_content',reviewNote:moderation.note,
          reviewedBy:uid,reviewedAt:FieldValue.serverTimestamp()});
      }
      tx.delete(target);
      tx.update(job,{status:'removed',lease:null,leaseUntil:0,completedAt:new Date()});
    }));
    completed=true;
    return {status:'removed'};
  } finally {
    if(!completed)await measure(trace,'jobCleanup',()=>db.runTransaction(async tx=>{
      const [jobSnapshot,parent]=await Promise.all([tx.get(job),tx.get(target)]);
      const current=jobSnapshot.data();
      if(current?.lease!==lease)return;
      if(current.fencePhase==='checking'){
        const {manifest,priorObjectStates}=current;
        if(!Array.isArray(manifest)||!Array.isArray(priorObjectStates)||priorObjectStates.length!==manifest.length)deny('failed-precondition');
        const states=await Promise.all(manifest.map(entry=>tx.get(objectStateRef(db,entry.name))));
        for(const [index,entry] of manifest.entries()){
          restoreUnarmedObject(tx,states[index],{...entry,jobId},priorObjectStates[index]);
        }
      }
      if(!current.manifest||current.fencePhase==='checking'){
        if(parent.exists&&parent.get('databaseCleanupLock.jobId')===storageLockId)
          tx.update(target,{databaseCleanupLock:FieldValue.delete()});
        tx.delete(lock);
        tx.delete(job);
      }else tx.update(job,{lease:null,leaseUntil:0});
    }));
  }
}

async function moderateParentRemoval(db,{uid,reportId,note},deps){
  const report=await db.doc('moderation_reports/'+reportId).get();
  if(!report.exists)deny('not-found');
  const data=report.data();
  if(!['post','listing'].includes(data.kind)||
     !['discussion_feed','marketplace_posts','posts','marketItems'].includes(data.collection))deny('failed-precondition');
  await removeRecord(db,{collection:data.collection,id:data.id,uid},{...deps,moderation:{reportId,note}});
  return {reviewed:true};
}
module.exports={removeRecord,moderateParentRemoval,removalStatus};
