'use strict';

const {createHash,randomUUID}=require('node:crypto');
const {protectedRecord}=require('./databaseCleanup.cjs');
const {FieldValue}=require('firebase-admin/firestore');
const {freeze,version}=require('./cleanupParentLock.cjs');
const {objectStateRef,claimObjectDeletion}=require('./mediaObjectCoordination.cjs');
const {assertReferenceWritesAllowed}=require('./referenceWriteBarrier.cjs');
const {FOLDERS}=require('./postMediaCleanup.cjs');
const hash=value=>createHash('sha256').update(value).digest('hex');
const leaseMs=120_000;
const deny=code=>{throw Object.assign(new Error(code),{code});};

function canRemove(profile, parent, collection, uid) {
  if(!profile?.approved||profile.deletionPending)return false;
  if(['admin','vip'].includes(profile.role))return true;
  if(collection==='work_orders')return profile.role==='resident'&&parent.userId===uid&&parent.status!=='Done';
  return ['resident','crew'].includes(profile.role)&&(parent.userId??parent.authorId)===uid;
}

async function removeRecord(db,{collection,id,uid},{getIdentity,inventory,revoke}) {
  if(!Object.hasOwn(FOLDERS,collection)||typeof id!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(id))deny('invalid-argument');
  if(typeof uid!=='string'||!uid||uid.includes('/'))deny('unauthenticated');
  const identity=await getIdentity(uid).catch(error=>{
    if(error.code==='auth/user-not-found')return null;
    throw error;
  });
  if(!identity||identity.disabled||identity.uid!==uid)deny('permission-denied');
  const target=db.doc(collection+'/'+id);
  const lock=db.doc('media_deletion_tombstones/'+collection+'/records/'+id);
  const jobId=hash('secure-record-access-removal:'+target.path);
  const job=db.doc('media_cleanup_jobs/'+jobId);
  const storageLockId='cleanup_'+jobId.slice(0,40);
  const authRef=db.doc('users/'+uid);
  const revocation=db.doc('account_access_revocations/'+uid);
  const reports=db.collection('moderation_reports').where('collection','==',collection).where('id','==',id).limit(1);
  const lease=randomUUID();

  async function load(tx, previousLease) {
    await assertReferenceWritesAllowed(tx,db);
    const [previous,parent,profile,revoked,evidence]=await Promise.all([
      tx.get(job),tx.get(target),tx.get(authRef),tx.get(revocation),tx.get(reports),
    ]);
    const saved=previous.data(), record=parent.data();
    if(revoked.exists||!canRemove(profile.data(),record||saved?.owner||{},collection,uid))deny('permission-denied');
    if(saved?.status==='removed'){
      if(parent.exists)deny('failed-precondition');
      return {saved};
    }
    if(!parent.exists)deny('not-found');
    if(!evidence.empty||protectedRecord(record,Date.now()))deny('failed-precondition');
    if(previousLease&&(saved?.lease!==previousLease||saved.leaseUntil<Date.now()))deny('aborted');
    if(saved?.recordVersion&&version(parent)!==saved.recordVersion)deny('failed-precondition');
    if(previousLease&&(record.databaseCleanupLock?.jobId!==storageLockId||record.databaseCleanupLock.blocked!==true))deny('failed-precondition');
    return {saved,parent};
  }

  const start=await db.runTransaction(async tx=>{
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
    },{merge:true});
    return state;
  });
  if(start.saved?.status==='removed')return {status:'removed'};

  try {
    let manifest=start.saved?.manifest;
    if(!manifest){
      manifest=await inventory(target,start.parent.data());
      if(!Array.isArray(manifest)||manifest.length>100||
         new Set(manifest.map(file=>file.name)).size!==manifest.length||
         manifest.some(file=>!file.name.startsWith(FOLDERS[collection]+'/')))deny('failed-precondition');
      manifest=manifest.map(({name,generation,metageneration})=>({name,generation,metageneration}));
      await db.runTransaction(async tx=>{
        await load(tx,lease);
        const files=await Promise.all(manifest.map(file=>tx.get(objectStateRef(db,file.name))));
        for(const [index,file] of manifest.entries()){
          claimObjectDeletion(tx,files[index],{...file,jobId,now:Date.now()});
        }
        tx.update(job,{manifest});
      });
    }
    for(const entry of manifest){
      await db.runTransaction(async tx=>{await load(tx,lease);});
      try { await revoke(entry,target); }
      catch(error){
        if(error.code==='failed-precondition')throw error;
        deny('unavailable');
      }
    }
    await db.runTransaction(async tx=>{
      await load(tx,lease);
      tx.delete(target);
      tx.update(job,{status:'removed',lease:null,leaseUntil:0,completedAt:new Date()});
    });
    return {status:'removed'};
  } finally {
    await db.runTransaction(async tx=>{
      const [jobSnapshot,parent]=await Promise.all([tx.get(job),tx.get(target)]);
      const current=jobSnapshot.data();
      if(current?.lease!==lease)return;
      if(!current.manifest){
        if(parent.exists&&parent.get('databaseCleanupLock.jobId')===storageLockId)
          tx.update(target,{databaseCleanupLock:FieldValue.delete()});
        tx.delete(lock);
        tx.delete(job);
      }else tx.update(job,{lease:null,leaseUntil:0});
    });
  }
}

module.exports={removeRecord};
