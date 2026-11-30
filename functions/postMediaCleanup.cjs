// Only user-deleted canonical posts. Reuses media_cleanup_jobs; no schedules or account operations.
const {createHash,randomUUID}=require('node:crypto');
const {references,canonicalPath}=require('./databaseCleanupStorage.cjs');
const {trustedMedia}=require('./mediaCleanupPolicy.cjs');
const {protectedRecord}=require('./databaseCleanup.cjs');
const {objectStateRef,claimObjectDeletion,armObjectDeletion,finishObjectDeletion}=require('./mediaObjectCoordination.cjs');
const FOLDERS=Object.freeze({marketplace_posts:'marketplace',discussion_feed:'feed',work_orders:'work_orders'});
const hash=value=>createHash('sha256').update(value).digest('hex');
function deletedPostJob(collection,recordId,before,eventId){
 if(!FOLDERS[collection]||typeof recordId!=='string'||!recordId||recordId.includes('/')||!before)return null;
 const uid=before.userId??before.authorId;
 const refs=references(Object.fromEntries(['media','mediaUrl','photos','photoUrl','videoUrl','imageUrl','images','attachments','comments'].filter(k=>before[k]!=null).map(k=>[k,before[k]])));
 return{kind:'post_delete_v1',collection,recordId,uid:typeof uid==='string'?uid:'',databaseId:'(default)',eventHash:hash(eventId),paths:refs.paths,unknownReferences:refs.unknown.length,
 hold:before.storageDraft!==false?'unpublished_record':protectedRecord(before,Date.now())?'protected_record':typeof uid!=='string'||!uid||uid.includes('/')||before.userId!=null&&before.authorId!=null&&before.userId!==before.authorId?'ownership_unverified':refs.paths.length>100?'inventory_incomplete':null};
}
// Exhaustive bounded, read-only scan; unknown references fail closed.
function scanReferenceData(data){
 const omit=new Set(['mediaUploadGeneration','mediaUploadTickets','previewCopyKey','previewCopySource']);let nodes=0;
 function clean(value,depth=0){if(++nodes>20000||depth>20)throw Error('reference_inventory_incomplete');if(Array.isArray(value))return value.map(v=>clean(v,depth+1));if(value&&typeof value==='object'&&typeof value.toMillis!=='function')return Object.fromEntries(Object.entries(value).filter(([k])=>!omit.has(k)).map(([k,v])=>[k,clean(v,depth+1)]));return value;}
 const content=clean(data),refs=references(content);let ambiguous=false;
 function strings(v){if(typeof v==='string'){if(v.includes('cc-livingcommunity-app.firebasestorage.app')&&!references({text:v}).paths.length)ambiguous=true;}else if(Array.isArray(v))v.forEach(strings);else if(v&&typeof v==='object'&&typeof v.toMillis!=='function')Object.values(v).forEach(strings);}
 strings(content);return{paths:refs.paths,ambiguous};
}
async function sharedReferencesState(names,{databases,listPage,referenceReader,maxDocuments=2500,timeoutMs=20000,excludeDefaultPath}){
 const targets=new Set(names),shared=new Set();
 let seen=0,ambiguous=false;
 const deadline=Date.now()+timeoutMs;
 const check=()=>{if(Date.now()>deadline)throw Error('reference_inventory_incomplete');};
 // Interleave roots and both databases. Each task schedules just one network
 // operation, so no recursive visit can hold a slot while waiting for children.
 let available=32;
 const queue=[];
 async function read(action){
  if(available===0)await new Promise(resolve=>queue.push(resolve));
  else available--;
  try{check();return await action();}
  finally{const next=queue.shift();if(next)next();else available++;}
 }
 async function visitDatabase(db){
  const source=referenceReader?.(db);
  const pager=source?.page||listPage(db);
  async function visit(collection){
   let token='';
   do{
    if(shared.size===targets.size)return;
    const page=await read(()=>pager(collection,token,25));
    seen+=page.paths.length;
    if(seen>maxDocuments)throw Error('reference_inventory_incomplete');
    if(page.paths.length){
     const records=source ? page.records : (await read(()=>db.getAll(...page.paths.map(path=>db.doc(path))))).map(snap=>({path:snap.ref.path,data:snap.data()}));
     for(const record of records){
      if(!record.data||(db.databaseId==='(default)'&&record.path===excludeDefaultPath))continue;
      const found=scanReferenceData(record.data);
      for(const path of found.paths)if(targets.has(path))shared.add(path);
      ambiguous=ambiguous||found.ambiguous;
     }
     if(shared.size===targets.size)return;
     const children=await Promise.all(page.paths.map(path=>read(()=>source?source.children(path):db.doc(path).listCollections())));
     const paths=children.flatMap(collections=>{
      if(collections.length>50)throw Error('reference_inventory_incomplete');
      return collections.map(child=>child.path);
     });
     await Promise.all(paths.map(visit));
    }
    token=page.next;
   }while(token);
  }
  const roots=await read(()=>source?source.children(''):db.listCollections());
  if(roots.length>100)throw Error('reference_inventory_incomplete');
  await Promise.all(roots.filter(root=>!['safety_limits','media_cleanup_jobs','media_deletion_tombstones','media_cleanup_cursors','deletion_policies','database_cleanup_jobs','database_cleanup_control','database_cleanup_fences','database_cleanup_audit','database_cleanup_policies'].includes(root.id)).map(root=>visit(root.path)));
 }
 await Promise.all(databases.map(visitDatabase));
 check();
 return{shared,ambiguous};
}
async function sharedReferenceState(name,options){
 const state=await sharedReferencesState([name],options);
 return {shared:state.shared.has(name),ambiguous:state.ambiguous};
}
async function processDeletedPost(job,deps){
 const outcome={status:'held',deleted:[],retained:[],retry:[]};
 const hold=(path,reason)=>outcome.retained.push({path,reason});
 if(job.kind!=='post_delete_v1'||job.databaseId!=='(default)'||!FOLDERS[job.collection]){hold('','invalid_scope');return outcome;}
 if(job.hold){hold('',job.hold);return outcome;}
 if(job.unknownReferences){hold('','unknown_media_reference');return outcome;}
 if(await deps.parentExists(job)){hold('','parent_restored');return outcome;}
 if(await deps.hasEvidence(job)){hold('','moderation_evidence');return outcome;}
 const paths=new Set(job.paths||[]);
 for(const path of await deps.linkedObjects(job)){paths.add(path);if(paths.size>100){hold('','inventory_incomplete');return outcome;}}
 for(const path of paths){
  try{
   if(canonicalPath(path)!==path||!path.startsWith(FOLDERS[job.collection]+'/')){hold(path,'ownership_unverified');continue;}
   const metadata=await deps.metadata(path),prior=deps.previousIntent?await deps.previousIntent(path):null;
   if(prior?.status==='active_removed'){if(!metadata){outcome.deleted.push(path);continue;}hold(path,'object_or_reference_changed');continue;}
   if(!metadata){
    if(prior?.status==='deleting'&&deps.withReferenceProtection){
     await deps.markRemoved(path);
     outcome.deleted.push(path);
    }else hold(path,'missing_object_or_recovery_unknown');
    continue;
   }
   if(['fenced','deleting'].includes(prior?.status)&&(prior.generation!==String(metadata.generation)||prior.metageneration!==String(metadata.metageneration))){
    hold(path,'object_or_reference_changed');continue;
   }
   const custom=metadata.metadata||{};
   if((job.collection!=='work_orders'&&custom.uploadedBy!==job.uid)||custom.collection!==job.collection||custom.recordId!==job.recordId||!metadata.metageneration||!trustedMedia(metadata,job.collection==='work_orders'?{...job,uid:custom.uploadedBy}:job,await deps.policy())){hold(path,'ownership_unverified');continue;}
   if(metadata.temporaryHold||metadata.eventBasedHold||metadata.retention||metadata.retentionExpirationTime&&Date.parse(metadata.retentionExpirationTime)>Date.now()||['legalHold','evidenceHold','retentionHold','quarantined'].some(k=>custom[k]==='true')){hold(path,'storage_hold');continue;}
   // No production writer protection is supplied until separately reviewed; do not buy a scan that cannot authorize deletion.
   if(!deps.withReferenceProtection){hold(path,'concurrent_reference_protection_required');continue;}
   const shared=await deps.referenceState(path);
   if(shared.shared||shared.ambiguous){hold(path,shared.shared?'shared_reference':'ambiguous_reference');continue;}
   // A point-in-time scan alone is not a race-safe exclusivity guarantee. Never pretend otherwise.
   await deps.withReferenceProtection(job,path,async()=>{
    const proof={generation:String(metadata.generation),metageneration:String(metadata.metageneration)};
    await deps.persistIntent(path,proof);
    // A ticket may have committed a reference shortly before the fence was acquired.
    if(await deps.parentExists(job)||await deps.hasEvidence(job))throw Error('protection_changed');
    const again=await deps.referenceState(path);if(again.shared||again.ambiguous)throw Error('protection_changed');
    await deps.armDelete(path);
    await deps.remove(path,{ifGenerationMatch:proof.generation,ifMetagenerationMatch:proof.metageneration});
    await deps.markRemoved(path);outcome.deleted.push(path);
   });
  }catch(error){
   if(error.code===412||error.message==='protection_changed'||error.reason==='object_generation_changed')hold(path,'object_or_reference_changed');
   else outcome.retry.push({path,reason:['pending_reference_grant','pending_upload_grant'].includes(error.reason)?error.reason:'storage_or_inventory_retry'});
  }
 }
 // Active deletion is distinct from the bucket's seven-day recovery retention.
 outcome.status=outcome.retry.length?'queued':outcome.retained.length?'held':outcome.deleted.length?'active_removed_recovery_pending':'complete';return outcome;
}
async function handleDeletedPost(db,bucket,job,{referenceState,withReferenceProtection,databases,listPage,verifyRules}={}){
 const id=hash('post-delete:'+job.collection+':'+job.recordId+':'+job.eventHash),ref=db.doc('media_cleanup_jobs/'+id);
 const lease=randomUUID();
 const acquired=await db.runTransaction(async tx=>{const [snapshot,parentSnapshot]=await Promise.all([tx.get(ref),tx.get(db.doc(job.collection+'/'+job.recordId))]);const data=snapshot.data();if(!parentSnapshot.exists)tx.set(db.doc('media_deletion_tombstones/'+job.collection+'/records/'+job.recordId),{deletedAt:new Date()});if(data?.leaseUntil>Date.now())return false;if(data)tx.update(ref,{lease,leaseUntil:Date.now()+360000});else tx.create(ref,{...job,status:'queued',lastAttemptAt:new Date(),intents:{},lease,leaseUntil:Date.now()+360000});return true;});
 if(!acquired)throw Error('post_media_retry_required');
 const assertLease=data=>{if(data?.lease!==lease||data.leaseUntil<Date.now())throw Error('post_media_lease_lost');};
 try {
 // No arbitrary request can select a UID/file. Only a trusted Firestore delete-event snapshot enters here.
 if(job.collection==='marketplace_posts')await require('./marketplaceListingRetirement.cjs').retireListingPreviews(db,job.recordId);
 const activeVerify=verifyRules||require('./recordMediaOwnership.cjs').verifyOwnershipRules;
 await activeVerify(); // No Storage deletions before ownership rules are active.
 // A rules hash and a scan do not serialize every reference writer. Do not
 // supply an unproven production deletion capability. Held jobs expose the gap.
 const protectedDelete=withReferenceProtection;
 const {getFirestore}=require('firebase-admin/firestore');
 const sources=databases||require('./accountDeletionScope.cjs').DATABASES.map(id=>getFirestore(id));
 const pager=listPage||(source=>require('./databaseCleanup.cjs').createDocumentPager({project:'cc-livingcommunity-app',databaseId:source.databaseId,getAccessToken:async()=>(await require('firebase-admin/app').getApp().options.credential.getAccessToken()).access_token}));
 const outcome=await processDeletedPost(job,{
  parentExists:async()=> (await db.doc(job.collection+'/'+job.recordId).get()).exists,
  hasEvidence:async()=> !(await db.collection('moderation_reports').where('collection','==',job.collection).where('id','==',job.recordId).limit(1).get()).empty,
  linkedObjects:async()=>{let token='',paths=[];for(let page=0;page<20;page++){const [files,next]=await bucket.getFiles({prefix:FOLDERS[job.collection]+'/',autoPaginate:false,maxResults:100,...(token?{pageToken:token}:{})});for(const file of files){const m=file.metadata||{};if(m.metadata?.collection===job.collection&&m.metadata?.recordId===job.recordId)paths.push(file.name);}if(!next?.pageToken)return paths;token=next.pageToken;}throw Error('reference_inventory_incomplete');},
  metadata:async path=>{try{return(await bucket.file(path).getMetadata())[0];}catch(e){if(e.code===404)return null;throw e;}},
  policy:async()=> (await db.doc('deletion_policies/media').get()).data(),
  previousIntent:async path=>(await ref.get()).data()?.intents?.[hash(path)],
  referenceState:referenceState||(path=>sharedReferenceState(path,{databases:sources,listPage:pager})),withReferenceProtection:protectedDelete,
  persistIntent:async(path,proof)=>db.runTransaction(async tx=>{
   const [current,object,parent]=await Promise.all([tx.get(ref),tx.get(objectStateRef(db,path)),tx.get(db.doc(job.collection+'/'+job.recordId))]);
   const data=current.data();
   assertLease(data);
   if(parent.exists)throw Error('protection_changed');
   const state=claimObjectDeletion(tx,object,{...proof,jobId:id,now:Date.now()});
   if(!['fenced','deleting'].includes(state.state))throw Error('protection_changed');
   tx.update(ref,{intents:{...data.intents,[hash(path)]:{path,...proof,status:state.state}}});
  }),
  armDelete:async path=>db.runTransaction(async tx=>{
   const [current,object,parent]=await Promise.all([tx.get(ref),tx.get(objectStateRef(db,path)),tx.get(db.doc(job.collection+'/'+job.recordId))]);
   const data=current.data(),key=hash(path),intent=data?.intents?.[key];
   assertLease(data);
   if(parent.exists||!['fenced','deleting'].includes(intent?.status))throw Error('protection_changed');
   armObjectDeletion(tx,object,{...intent,jobId:id,now:Date.now()});
   if(intent.status!=='deleting')tx.update(ref,{intents:{...data.intents,[key]:{...intent,status:'deleting'}}});
  }),
  remove:(path,options)=>bucket.file(path).delete(options),
  markRemoved:async path=>db.runTransaction(async tx=>{
   const [current,object]=await Promise.all([tx.get(ref),tx.get(objectStateRef(db,path))]);
   const data=current.data(),key=hash(path),intent=data?.intents?.[key];
   assertLease(data);
   if(intent?.status!=='deleting')throw Error('protection_changed');
   finishObjectDeletion(tx,object,{...intent,jobId:id,now:Date.now()});
   tx.update(ref,{intents:{...data.intents,[key]:{...intent,status:'active_removed'}}});
  })
 });
 await db.runTransaction(async tx=>{const current=(await tx.get(ref)).data();assertLease(current);tx.update(ref,{...outcome,lastAttemptAt:new Date()});});if(outcome.retry.length)throw Error('post_media_retry_required');return outcome;
 } finally {await db.runTransaction(async tx=>{if((await tx.get(ref)).data()?.lease===lease)tx.update(ref,{lease:null,leaseUntil:0});});}
}
module.exports={sharedReferencesState,FOLDERS,deletedPostJob,processDeletedPost,sharedReferenceState,handleDeletedPost};
