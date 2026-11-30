'use strict';

const {createHash}=require('node:crypto');

// This is server-only coordination data, under the existing tombstone namespace.
// Removing or TTL-expiring a fenced row may reauthorize an upload while Storage
// still has a delete in flight. Keep even verified-removed rows immutable.
function isObjectFencePath(path){
 return typeof path==='string'&&/^(feed|marketplace|work_orders)\/[^/\u0000-\u001f\\]{1,350}$/.test(path)&&!['.','..'].includes(path.split('/')[1]);
}

function objectStateRef(db,path){
 if(!isObjectFencePath(path))throw Error('invalid_media_path');
 const id=createHash('sha256').update(path).digest('hex');
 return db.doc('media_deletion_tombstones/objects/paths/'+id);
}

function fail(reason){throw Object.assign(Error(reason),{reason,code:'failed-precondition'});}

function assertObjectWritable(snapshot){
 const state=snapshot.data();
 if(snapshot.exists&&(!state||state.state!=='open'))fail('object_fenced');
 return state;
}

// Call before returning an upload or reference ticket. The transaction must also
// commit that ticket, so a sibling transaction cannot claim the file in between.
function reserveObjectGrant(tx,snapshot,kind,expiresAt,now){
 if(!['reference','upload'].includes(kind)||!Number.isSafeInteger(now)||!Number.isSafeInteger(expiresAt)||expiresAt<=now)throw Error('invalid_media_grant');
 const state=assertObjectWritable(snapshot),field=kind+'Until';
 if((state?.[field]||0)<expiresAt)tx.set(snapshot.ref,{state:'open',[field]:expiresAt},{merge:true});
}

function sameDeletion(state,proof){
 return state.jobId===proof.jobId&&state.generation===proof.generation&&state.metageneration===proof.metageneration;
}

function claimObjectDeletion(tx,snapshot,proof){
 const {jobId,generation,metageneration,now}=proof;
 if(!/^[a-f0-9]{64}$/.test(jobId)||!/^\d+$/.test(generation)||!/^\d+$/.test(metageneration)||!Number.isSafeInteger(now))throw Error('invalid_media_fence');
 const before=snapshot.data();
 if(snapshot.exists&&before?.state!=='open'){
  if(!before||!['fenced','deleting','removed'].includes(before.state)||!sameDeletion(before,proof))fail('object_generation_changed');
  return before;
 }
 const retryAt=Math.max(before?.referenceUntil||0,before?.uploadUntil||0);
 if(retryAt>now){
  const reason=retryAt===(before?.uploadUntil||0)?'pending_upload_grant':'pending_reference_grant';
  throw Object.assign(Error(reason),{reason,retryAt,code:'failed-precondition'});
 }
 const next={state:'fenced',jobId,generation,metageneration,claimedAt:now};
 tx.set(snapshot.ref,next);
 return next;
}

function armObjectDeletion(tx,snapshot,proof){
 const held=snapshot.data();
 if(!held||!['fenced','deleting'].includes(held.state)||!sameDeletion(held,proof))fail('object_generation_changed');
 if(held.state==='fenced')tx.update(snapshot.ref,{state:'deleting',attemptedAt:proof.now});
}

function finishObjectDeletion(tx,snapshot,proof){
 const held=snapshot.data();
 if(!held||!['deleting','removed'].includes(held.state)||!sameDeletion(held,proof))fail('object_generation_changed');
 if(held.state==='deleting')tx.update(snapshot.ref,{state:'removed',verifiedAbsentAt:proof.now});
}

// Trusted writers must read these rows in the same transaction as their
// reference writes. A concurrent fence either sees the committed reference on
// rescan or causes the writer to retry against the fence.
async function assertReferencedObjectsWritable(tx,db,data){
 const {references}=require('./databaseCleanupStorage.cjs');
 const paths=references(data).paths.filter(isObjectFencePath);
 if(paths.length>80)fail('media_reference_inventory_bound');
 const states=await Promise.all(paths.map(path=>tx.get(objectStateRef(db,path))));
 for(const state of states)assertObjectWritable(state);
}

module.exports={assertReferencedObjectsWritable,isObjectFencePath,objectStateRef,assertObjectWritable,reserveObjectGrant,claimObjectDeletion,armObjectDeletion,finishObjectDeletion};
