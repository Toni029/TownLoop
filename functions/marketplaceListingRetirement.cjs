// Listing previews are disposable; private chat messages and attachments are not.
const {firestore}=require('./secureRemovalMetrics.cjs');
const {FieldValue}=require('firebase-admin/firestore');
async function retireListingPreviews(db,recordId,{allowExisting=false}={}){
 let cursor;
 for(let page=0;page<20;page++){
  let query=db.collection('marketplace_chats').where('itemId','==',recordId).orderBy('__name__').limit(100);
  if(cursor)query=query.startAfter(cursor);
  const rows=await query.get();
  for(const row of rows.docs)await db.runTransaction(async tx=>{
   const [listing,current,control]=await Promise.all([tx.get(db.doc('marketplace_posts/'+recordId)),tx.get(row.ref),tx.get(db.doc('database_cleanup_control/active'))]);
   // Bulk cleanup owns these chat versions; do not race its confirmed manifest.
   if(!allowExisting&&control.data()?.referenceWritesBlocked===true&&control.data()?.collections?.includes('marketplace_chats'))return;
   const bulk=allowExisting&&control.data()?.referenceWritesBlocked===true&&control.data()?.collections?.includes('marketplace_posts');
   if(listing.exists&&!bulk)throw Error('listing_restored_requires_review');
   if(!current.exists||current.data().itemId!==recordId)return;
   if(current.data().listingDeleted===true&&current.data().itemMediaUrl==='')return;
   tx.update(row.ref,{listingDeleted:true,itemMediaUrl:'',previewCopyKey:FieldValue.delete(),previewCopySource:FieldValue.delete()});
  });
  if(rows.size<100)return;
  cursor=rows.docs.at(-1);
 }
 throw Error('listing_preview_retirement_retry_required');
}
// Clear only an authoritative listing thumbnail while the listing is fenced.
// The ordinary delete trigger will mark the listing deleted after commit.
async function retireFencedListingThumbnail(db,parent,name,trace){
 const {canonicalPath}=require('./databaseCleanupStorage.cjs');
 const {marketplaceBinding}=require('./databaseCleanupMarketplace.cjs');
 const {protectedRecord}=require('./databaseCleanup.cjs');
 const readView=tx=>({doc:path=>({get:()=>tx.get(db.doc(path))})});
 const hold=()=>Object.assign(new Error('listing_preview_ownership_unverified'),{code:'failed-precondition'});
 let cursor;
 for(let page=0;page<20;page++){
  let query=db.collection('marketplace_chats').where('itemId','==',parent.id).orderBy('__name__').limit(100);
  if(cursor)query=query.startAfter(cursor);
  const rows=await firestore(trace,()=>query.get());
  for(const row of rows.docs){
   if(canonicalPath(row.get('itemMediaUrl'))!==name)continue;
   await db.runTransaction(async tx=>{
    const [listing,chat,fence,control]=await Promise.all([
     tx.get(parent),tx.get(row.ref),
     tx.get(db.doc('media_deletion_tombstones/marketplace_posts/records/'+parent.id)),
     tx.get(db.doc('database_cleanup_control/active')),
    ]);
    if(!chat.exists||canonicalPath(chat.get('itemMediaUrl'))!==name)return;
    const id=fence.get('secureRemovalJob'),marker=listing.get('databaseCleanupLock');
    if(control.get('referenceWritesBlocked')===true||!listing.exists||
      typeof id!=='string'||marker?.blocked!==true||marker.jobId!=='cleanup_'+id.slice(0,40))throw hold();
    const job=await tx.get(db.doc('media_cleanup_jobs/'+id));
    if(job.get('status')!=='pending'||job.get('leaseUntil')<=Date.now()||
      job.get('collection')!=='marketplace_posts'||job.get('recordId')!==parent.id)throw hold();
    const preview=listing.get('media')?.[0]?.url||listing.get('mediaUrl');
    if(canonicalPath(preview)!==name||protectedRecord(chat.data(),Date.now())||protectedRecord(listing.data(),Date.now()))throw hold();
    const binding=await marketplaceBinding(readView(tx),row.id,chat.data());
    if(binding.listingCollection!=='marketplace_posts'||binding.listingId!==parent.id)throw hold();
    const reports=(collection,id)=>tx.get(db.collection('moderation_reports').where('collection','==',collection).where('id','==',id).limit(1));
    const [chatReports,listingReports]=await Promise.all([reports('marketplace_chats',row.id),reports('marketplace_posts',parent.id)]);
    if(!chatReports.empty||!listingReports.empty)throw hold();
    tx.update(row.ref,{itemMediaUrl:''});
   });
  }
  if(rows.size<100)return;
  cursor=rows.docs.at(-1);
 }
 throw hold();
}
module.exports={retireListingPreviews,retireFencedListingThumbnail};
