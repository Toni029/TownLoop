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
 if((before?.referenceUntil||0)>now)fail('pending_reference_grant');
 if((before?.uploadUntil||0)>now)fail('pending_upload_grant');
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

module.exports={isObjectFencePath,objectStateRef,assertObjectWritable,reserveObjectGrant,claimObjectDeletion,armObjectDeletion,finishObjectDeletion};
