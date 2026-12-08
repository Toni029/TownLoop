'use strict';
const {FieldPath,FieldValue}=require('firebase-admin/firestore');
const AGE_MS=24*60*60*1000;
const PDF_PREFIX_LENGTH='data:application/pdf;base64,'.length;
const eligibleId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(id)&&id!=='current';
const millis=t=>t?.toMillis?.()||0;
const version=t=>t&&`${t.seconds}:${t.nanoseconds}`;
const protectedData=d=>['legalHold','evidenceHold','retentionHold','hold','holds','evidence','retention','reportId','reported','reportIds'].some(k=>d?.[k]&&d[k]!==false);
const activeAnalysis=(data,now)=>['queued','running','retrying'].includes(data.state)&&
 (millis(data.leaseUntil)>now || millis(data.expiresAt)>now && now-millis(data.updatedAt)<AGE_MS);
function ownerOnly(actor,draft,job){
 if(actor&&(draft?.uploadedBy||job?.ownerUid)&&actor!==(draft?.uploadedBy||job?.ownerUid))
  throw Object.assign(Error('Only the uploader can cancel this temporary newsletter.'),{code:'permission-denied'});
}
function manifestEligible(id,d){
 return eligibleId(id)&&['uploading','uploaded','purging'].includes(d?.uploadState)&&d.id===id&&typeof d.uploadedBy==='string'&&d.uploadedBy.length>0&&d.hasFirestoreBlob===true&&
 d.pdfUrl===`firestore:${id}`&&d.fileUrl===`firestore:${id}`&&(!d.pageImages||Array.isArray(d.pageImages)&&d.pageImages.length===0)&&
 Number.isInteger(d.totalChunks)&&d.totalChunks===Math.ceil(d.sourceBytes/(480*1024))&&d.totalChunks>0&&d.totalChunks<=200&&Number.isSafeInteger(d.sourceBytes)&&d.sourceBytes>0&&d.sourceBytes<=64*1048576&&d.totalSize===PDF_PREFIX_LENGTH+Math.ceil(d.sourceBytes/3)*4;
}
function references(id,row){return row.id==='current'&&row.data()?.id===id||row.id!==id&&(row.data()?.id===id||row.data()?.pdfUrl===`firestore:${id}`||row.data()?.fileUrl===`firestore:${id}`);}
function failure(message){return Object.assign(Error(message),{code:'failed-precondition'});}
/** Default database only. Persistent non-PDF fence prevents late clients recreating purged chunks. */
async function purgeDraft(db,id,{reason='abandoned',actor,now=Date.now(),enabled=false,assertStorageEmpty,approvedAbandonment}={}){
 if(!enabled)throw failure('Newsletter draft cleanup is not activated. Nothing was removed.');
 if(!eligibleId(id))throw failure('Invalid unpublished newsletter upload.');
 // A known Storage hold must not fence an otherwise usable draft or cancel its analysis.
 if(assertStorageEmpty)await assertStorageEmpty(id);
 const ref=db.collection('newsletters').doc(id),fence=db.collection('newsletter_draft_cleanup').doc(id);
 const scopes=await ref.listCollections();
 if(scopes.some(c=>c.id!=='chunks'))throw failure('This upload has additional records that need review before cleanup.');
 const claimed=await db.runTransaction(async tx=>{
  const [draft,job,roots,chunks,control,analyses,reports,events,highlights]=await Promise.all([tx.get(ref),tx.get(fence),tx.get(db.collection('newsletters').select('id','pdfUrl','fileUrl','uploadState').limit(501)),tx.get(ref.collection('chunks').select('index','totalChunks','totalSize','legalHold','evidenceHold','retentionHold','hold','reported','holds','evidence','retention','reportId','reportIds').limit(201)),tx.get(db.doc('database_cleanup_control/active')),tx.get(db.collection('newsletter_analysis_jobs').where('newsletterId','==',id).limit(101)),tx.get(db.collection('moderation_reports').where('collection','==','newsletters').where('id','==',id).limit(1)),tx.get(db.collection('community_events').where('newsletterId','==',id).limit(1)),tx.get(db.collection('community_highlights').where('newsletterId','==',id).limit(1))]);
  if(actor){const [profile,revoked]=await Promise.all([tx.get(db.collection('users').doc(actor)),tx.get(db.collection('account_access_revocations').doc(actor))]);const p=profile.data();if(revoked.exists||p?.approved!==true||p.deletionPending===true||!['admin','vip'].includes(p.role))throw Object.assign(Error('Only approved Admin/VIP accounts can discard newsletter uploads.'),{code:'permission-denied'});}
  if(control.data()?.referenceWritesBlocked===true||control.data()?.accountDeletionOwner)throw failure('Other protected maintenance is active. Retry later.');
  ownerOnly(actor,draft.data(),job.data());
  if(analyses.size>100||analyses.docs.some(row=>protectedData(row.data()))||!reports.empty||!events.empty||!highlights.empty)throw failure('This draft has protected or referenced records. Nothing was removed.');
  if(protectedData(draft.data()))throw failure('This draft has a protection or retention hold. Nothing was removed.');
  if(roots.size>500)throw failure('Newsletter inventory requires review before cleanup.');
  if(roots.docs.some(row=>references(id,row))||draft.data()?.uploadState==='published')throw failure('Published or referenced newsletters cannot be discarded.');
  if(job.data()?.state==='purged')return 'done';
  if(!draft.exists&&actor&&chunks.empty&&analyses.empty){
   // Cancellation can reach the server before a delayed first upload write.
   // Only a matching server-issued upload ticket authorizes this reservation fence.
   const quota=db.doc('safety_limits/'+actor),q=(await tx.get(quota)).data();
   const matches=Object.entries(q?.pdfUploads||{}).filter(([,ticket])=>ticket?.uid===actor&&ticket.newsletterId===id&&ticket.status==='issued');
   if(matches.length!==1) return 'not-started';
   tx.set(fence,{state:'purged',reason,startedAt:new Date(now),completedAt:new Date(now)});
   tx.set(db.doc('database_cleanup_fences/newsletters/records/'+id),{kind:'newsletter-draft-discard',createdAt:new Date(now)});
   tx.update(quota,new FieldPath('pdfUploads',matches[0][0]),FieldValue.delete());
   return 'done';
  }
  if(!draft.exists||!manifestEligible(id,draft.data()))throw failure('This historical upload needs verified unpublished metadata before cleanup.');
  const d=draft.data();
  if(analyses.docs.some(row=>row.data().ownerUid&&row.data().ownerUid!==d.uploadedBy))throw failure('Analysis ownership conflicts with the uploader. Nothing was removed.');
  if(chunks.size>200||chunks.docs.some(c=>{const v=c.data();return protectedData(v)||!Number.isInteger(v.index)||String(v.index)!==c.id||v.index<0||v.index>=d.totalChunks||v.totalChunks!==d.totalChunks||v.totalSize!==d.totalSize;}))throw failure('Unexpected PDF chunk metadata; cleanup stopped.');
  // updateTime is assigned by Firestore, never a client-supplied clock.
  const latest=Math.max(millis(draft.updateTime),...chunks.docs.map(c=>millis(c.updateTime)));
  if(d.uploadState!=='purging'&&reason!=='discarded'){
   if(analyses.docs.some(row=>activeAnalysis(row.data(),now)))return false;
   if(reason==='approved-abandonment'){
    const approval=approvedAbandonment;
    const job=analyses.docs.find(row=>row.id===approval?.jobId)?.data();
    if(!approval||approval.id!==id||approval.ownerUid!==d.uploadedBy||
      approval.draftVersion!==version(draft.updateTime)||approval.sourceBytes!==d.sourceBytes||
      approval.totalChunks!==d.totalChunks||approval.validUntil<=now||approval.validUntil>now+4*60*60*1000||
      analyses.size!==1||job?.ownerUid!==approval.ownerUid||job.state!=='succeeded'||
      millis(job.updatedAt)!==approval.jobUpdatedAt)
     throw failure('The abandonment approval no longer matches this draft. Nothing was removed.');
   }else if(reason==='analysis-failed'){
    const jobs=analyses.docs.map(row=>row.data()).sort((a,b)=>millis(b.updatedAt)-millis(a.updatedAt));
    if(jobs[0]?.state!=='failed'||jobs[0]?.ownerUid!==d.uploadedBy||!millis(jobs[0]?.updatedAt))return false;
   }else if(!latest||now-latest<AGE_MS)return false;
  }
  if(d.uploadState==='purging'&&job.data()?.state!=='purging')throw failure('Cleanup fence is missing.');
  const drain=analyses.docs.filter(r=>r.data().state==='running'&&r.data().lease).reduce((max,r)=>Math.max(max,millis(r.data().leaseUntil)),0);
  if(drain>now+410000)throw failure('Analysis lease needs review before discarding.');
  if(d.uploadState!=='purging'){
   tx.set(fence,{state:'purging',reason,ownerUid:d.uploadedBy,startedAt:new Date(now),analysisDrainUntil:new Date(drain)});
   tx.set(db.doc('database_cleanup_fences/newsletters/records/'+id),{kind:'newsletter-draft-discard',createdAt:new Date(now)});
   for(const row of analyses.docs)tx.update(row.ref,{state:'cancelled',generation:(row.data().generation||0)+1,error:'This draft was discarded.',updatedAt:new Date(now)});
   tx.update(ref,{uploadState:'purging'});
  }
  return true;
 });
 if(assertStorageEmpty)await assertStorageEmpty(id);
 if(claimed==='done')return {purged:true};
 if(claimed==='not-started')return {purged:false,notStarted:true};
 if(!claimed)return {purged:false};
 // Only the established chunk namespace belongs to this upload. Never recurse
 // into arbitrary subcollections or touch Storage paths inferred from URLs.
 for(let batch=0;batch<3;batch++){
  const done=await db.runTransaction(async tx=>{
   const [job,draft,roots,chunks,analyses,control,reports,events,highlights]=await Promise.all([
    tx.get(fence),tx.get(ref),tx.get(db.collection('newsletters').select('id','pdfUrl','fileUrl','uploadState').limit(501)),
    tx.get(ref.collection('chunks').select('legalHold','evidenceHold','retentionHold','hold','reported','holds','evidence','retention','reportId','reportIds').limit(100)),
    tx.get(db.collection('newsletter_analysis_jobs').where('newsletterId','==',id).limit(101)),
    tx.get(db.doc('database_cleanup_control/active')),
    tx.get(db.collection('moderation_reports').where('collection','==','newsletters').where('id','==',id).limit(1)),
    tx.get(db.collection('community_events').where('newsletterId','==',id).limit(1)),
    tx.get(db.collection('community_highlights').where('newsletterId','==',id).limit(1)),
   ]);
   if(job.data()?.state==='purged')return true;
   if(millis(job.data()?.analysisDrainUntil)>now)return 'waiting';
   const d=draft.data();
   if(control.data()?.referenceWritesBlocked===true||control.data()?.accountDeletionOwner||
    job.data()?.state!=='purging'||d?.uploadState!=='purging'||protectedData(d)||roots.size>500||
    analyses.size>100||!reports.empty||!events.empty||!highlights.empty||chunks.docs.some(row=>protectedData(row.data()))||
    analyses.docs.some(row=>protectedData(row.data())||row.data().ownerUid&&row.data().ownerUid!==d.uploadedBy)||roots.docs.some(row=>references(id,row)))throw failure('Cleanup eligibility changed. Nothing further was removed.');
   if(chunks.size<100&&d.uploadBudgetId){
    const quota=db.doc('safety_limits/'+d.uploadedBy),existing=(await tx.get(quota)).data()?.pdfUploads?.[d.uploadBudgetId];
    if(existing?.newsletterId===id&&existing.uid===d.uploadedBy)
     tx.update(quota,new FieldPath('pdfUploads',d.uploadBudgetId),FieldValue.delete());
   }
   for(const chunk of chunks.docs)tx.delete(chunk.ref);
   if(chunks.size<100){for(const analysis of analyses.docs)tx.delete(analysis.ref);tx.delete(ref);tx.update(fence,{state:'purged',completedAt:new Date(now),ownerUid:FieldValue.delete()});return true;}
   return false;
  });
  if(done==='waiting')return {purged:false,pending:true};
  if(done){if(assertStorageEmpty)await assertStorageEmpty(id);return {purged:true};}
 }
 return {purged:false,pending:true};
}
async function sweepDrafts(db,{enabled=false,now=Date.now(),limit=25,assertStorageEmpty}={}){
 if(!enabled)return {disabled:true};
 if(!Number.isInteger(limit)||limit<1||limit>25)throw Error('Invalid newsletter sweep bound.');
 const progress=db.doc('newsletter_cleanup_control/sweep');
 const cursors=(await progress.get()).data()||{};
 async function page(collection,field,operator,value,cursor){
  const query=db.collection(collection).where(field,operator,value).orderBy(FieldPath.documentId()).limit(limit);
  return (typeof cursor==='string'&&cursor ? query.startAfter(cursor) : query).get();
 }
 const [drafts,failures]=await Promise.all([
  page('newsletters','uploadState','in',['uploading','uploaded','purging'],cursors.draftCursor),
  page('newsletter_analysis_jobs','state','==','failed',cursors.failureCursor),
 ]);
 let purged=0,pending=0,excluded=0;
 async function process(id,reason){
  try{const result=await purgeDraft(db,id,{enabled,now,reason,assertStorageEmpty});if(result.purged)purged++;if(result.pending)pending++;}
  catch(error){if(error.code==='failed-precondition')excluded++;else throw error;}
 }
 const checked=new Set();
 for(const row of failures.docs){
  const id=row.data().newsletterId;
  if(eligibleId(id)&&!checked.has(id)){checked.add(id);await process(id,'analysis-failed');}
 }
 for(const row of drafts.docs){
  const d=row.data();
  if(!manifestEligible(row.id,d)||checked.has(row.id))continue;
  if(d.uploadState==='purging'||now-millis(row.updateTime)>=AGE_MS)await process(row.id,'abandoned');
 }
 await progress.set({draftCursor:drafts.size===limit ? drafts.docs.at(-1).id : '',
  failureCursor:failures.size===limit ? failures.docs.at(-1).id : '',updatedAt:new Date(now)});
 return {purged,pending,excluded};
}
module.exports={AGE_MS,manifestEligible,purgeDraft,sweepDrafts};
