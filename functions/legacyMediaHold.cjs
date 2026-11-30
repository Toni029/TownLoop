'use strict';

const {references}=require('./databaseCleanupStorage.cjs');
const {reservationId,TTL_MS}=require('./mediaUploadQuota.cjs');
const {ms}=require('./abusePolicy.cjs');
const {FOLDERS}=require('./mediaCleanupPolicy.cjs');
const {objectStateRef}=require('./mediaObjectCoordination.cjs');
const proofUnavailable=()=>Object.assign(Error('legacy_media_inventory_incomplete'),{code:'unavailable'});
const maxDocuments=500;

function blocked(reason,retryAt,holdProof){
 throw Object.assign(Error(reason),{code:'failed-precondition',reason,retryAt,holdProof});
}

function matchingCompletion(file,ticket,parent,state){
 const custom=file.metadata||{};
 const id=custom.quotaReservation;
 const created=Date.parse(file.timeCreated||'');
 const issued=ms(ticket?.issuedAt),expires=ms(ticket?.expiresAt),complete=ms(ticket?.completedAt);
 return id===reservationId(custom.uploadedBy,file.name)&&ticket?.status==='complete'&&
  ticket.path===file.name&&ticket.parentGeneration===parent.mediaUploadGeneration&&
  typeof ticket.parentGeneration==='string'&&ticket.generation===String(file.generation)&&
  ticket.bytes===Number(file.size)&&ticket.contentType===file.contentType&&
  ['collection','recordId','uploadedBy','securityVersion'].every(key=>ticket.metadata?.[key]===custom[key])&&
  issued>0&&expires-issued===TTL_MS&&expires===state.uploadUntil&&created>=issued&&created<=expires&&complete>=created;
}

// The parent is already frozen by Secure Delete. An earlier issuer stored only
// the highest expiry per path, so a matching receipt alone cannot exclude a
// second old upload or a foreign reference ticket. Read the two rule-facing
// ticket inventories in the same transaction as the object state change.
async function reconcileLegacyHolds(db,parent,files,publishedPaths){
 if(!files.length)return;
 const refs=files.map(file=>objectStateRef(db,file.name));
 await db.runTransaction(async tx=>{
  const [target,fence,control,settings,states]=await Promise.all([
   tx.get(parent),
   tx.get(db.doc('media_deletion_tombstones/'+parent.path.replace('/','/records/'))),
   tx.get(db.doc('database_cleanup_control/active')),
   tx.get(db.doc('security_controls/abuse_limits')),
   Promise.all(refs.map(ref=>tx.get(ref))),
  ]);
  const record=target.data();
  const now=Date.now();
  const jobId=fence.get('secureRemovalJob');
  if(!record||!/^([a-f0-9]{64})$/.test(jobId||'')||record.databaseCleanupLock?.blocked!==true||
    record.databaseCleanupLock.jobId!=='cleanup_'+jobId.slice(0,40)||
    control.get('referenceWritesBlocked')===true||control.get('accountDeletionOwner'))throw proofUnavailable();
  const rollForward=settings.get('boundMediaGrants')===true&&settings.get('requireMediaReservations')===true;
  const upload=[],publication=[];
  for(const [index,file] of files.entries()){
   const state=states[index].data();
   if(state?.state!=='open')continue;
   const candidate=rollForward&&record.storageDraft===false&&publishedPaths.has(file.name)&&
    file.metadata?.collection===parent.parent.id&&file.metadata?.recordId===parent.id;
   if(state.uploadUntil>now){
    if(!candidate||state.uploadBinding)blocked('pending_upload_grant',state.uploadUntil,'active_or_unbound_upload');
    upload.push({state,file,ref:refs[index]});
   }
   if(state.referenceUntil>now&&state.referenceParent!==parent.path){
    if(!candidate||state.referenceParent)blocked('pending_reference_grant',state.referenceUntil,'foreign_or_unbound_reference');
    publication.push({state,file,ref:refs[index]});
   }
  }
  if(!upload.length&&!publication.length)return;

  const owners=new Map();
  for(const {file} of upload)owners.set(file.metadata.uploadedBy,db.doc('safety_limits/'+file.metadata.uploadedBy));
  const receipts=await Promise.all([...owners].map(async([uid,ref])=>[uid,(await tx.get(ref)).data()]));
  const byOwner=new Map(receipts);
  for(const entry of upload){
   const {file,state}=entry,id=file.metadata.quotaReservation;
   const completed=byOwner.get(file.metadata.uploadedBy)?.uploads?.[id];
   if(!matchingCompletion(file,completed,record,state)||record.mediaUploadTickets?.[id]) {
    blocked('pending_upload_grant',state.uploadUntil,'matching_completion_missing');
   }
  }

  // A deleted quota row cannot hide an upload ticket still present on another
  // parent. Storage Rules consume the projections; exact retries use quotas.
  const queries=[db.collection('safety_limits').select('uploads','recordMediaAuthorizations').limit(maxDocuments+1)];
  if(upload.length)for(const name of Object.keys(FOLDERS)){
   queries.push(db.collection(name).select('mediaUploadTickets').limit(maxDocuments+1));
  }
  const [quotas,...parents]=await Promise.all(queries.map(query=>tx.get(query)));
  if(quotas.size>maxDocuments||parents.some(result=>result.size>maxDocuments))throw proofUnavailable();
  const uploadTargets=new Map(upload.map(item=>[item.file.name,item]));
  const publicationTargets=new Map(publication.map(item=>[item.file.name,item]));
  for(const result of [quotas,...parents]){
   for(const row of result.docs){
    const data=row.data();
    const tickets=data.uploads||data.mediaUploadTickets||{};
    for(const ticket of Object.values(tickets)){
     const hit=uploadTargets.get(ticket?.path);
     if(hit&&ticket.status!=='complete'&&(!ms(ticket.expiresAt)||ms(ticket.expiresAt)>now)){
      blocked('pending_upload_grant',Math.max(hit.state.uploadUntil,ms(ticket.expiresAt)||0),'outstanding_upload_ticket');
     }
    }
    if(!publication.length)continue;
    for(const ticket of Object.values(data.recordMediaAuthorizations||{})){
     if(ms(ticket?.expiresAt)<=now||ticket.collection+'/'+ticket.recordId===parent.path)continue;
     const desired=references(ticket.desired||{}).paths;
     for(const path of desired){
      const hit=publicationTargets.get(path);
      if(hit)blocked('pending_reference_grant',Math.max(hit.state.referenceUntil,ms(ticket.expiresAt)),'outstanding_reference_ticket');
     }
    }
   }
  }

  for(const {state,file,ref} of upload){
   tx.update(ref,{uploadUntil:0,uploadBinding:null,completedUploadGeneration:String(file.generation),
    legacyUploadReconciliation:{record:parent.path,jobId,generation:String(file.generation),
     metageneration:String(file.metageneration),originalExpiry:state.uploadUntil,verifiedAt:now}});
  }
  // Keep the deadline. If this job later unlocks its parent, its ticket must
  // still block a different parent from treating this attachment as exclusive.
  for(const {file,ref,state} of publication){
   tx.update(ref,{referenceParent:parent.path,
    legacyReferenceReconciliation:{record:parent.path,jobId,originalExpiry:state.referenceUntil,verifiedAt:now}});
  }
 });
}

module.exports={reconcileLegacyHolds};
