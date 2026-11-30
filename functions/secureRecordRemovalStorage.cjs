'use strict';
const {count,measure,firestore}=require('./secureRemovalMetrics.cjs');

const {references,canonicalPath}=require('./databaseCleanupStorage.cjs');
const {sharedReferencesState}=require('./postMediaCleanup.cjs');
const {FOLDERS,trustedMedia}=require('./mediaCleanupPolicy.cjs');
const {revokeVerifiedToken,isMediaHeld}=require('./mediaTokenRevocation.cjs');
const {reconcileLegacyHolds}=require('./legacyMediaHold.cjs');
const {retireFencedListingThumbnail}=require('./marketplaceListingRetirement.cjs');

const blocked=()=>Object.assign(new Error('media_access_requires_review'),{code:'failed-precondition'});

function removalStorage(db,bucket,scanOptions) {
  const {trace}=scanOptions;
  async function assertExclusive(entries,parent) {
    if(!entries.length)return;
    count(trace,'referenceScans');
    const state=await sharedReferencesState(entries.map(entry=>entry.name),{...scanOptions,excludeDefaultPath:parent.path});
    if(state.shared.size||state.ambiguous)throw blocked();
  }

  async function inventory(parent,record,{deferReferenceScan=false}={}) {
    count(trace,'parentCollectionLookups');
    if((await parent.listCollections()).length)throw blocked();
    const collection=parent.parent.id, uid=record.userId??record.authorId;
    const {paths,unknown}=references(Object.fromEntries(
      ['media','mediaUrl','photos','photoUrl','videoUrl','imageUrl','images','attachments','comments']
        .filter(key=>record[key]!=null).map(key=>[key,record[key]])
    ));
    if(unknown.length||!uid)throw blocked();
    const policy=await firestore(trace,()=>db.doc('deletion_policies/media').get());
    const files=new Set(paths);
    let pageToken;
    for(let page=0;page<20;page++){
      count(trace,'storageListCalls');
      const [listed,next]=await bucket.getFiles({prefix:FOLDERS[collection]+'/',maxResults:100,
        autoPaginate:false,...(pageToken?{pageToken}:{})});
      for(const file of listed){
        const m=file.metadata?.metadata;
        if(m?.collection===collection&&m.recordId===parent.id)files.add(file.name);
      }
      if(!next?.pageToken)break;
      pageToken=next.pageToken;
      if(page===19)throw blocked();
    }
    if(files.size>100)throw blocked();
    const manifest=[];
    for(const name of files){
      if(canonicalPath(name)!==name||!name.startsWith(FOLDERS[collection]+'/'))throw blocked();
      count(trace,'storageMetadataReads');
      const [metadata]=await measure(trace,'metadata',()=>bucket.file(name).getMetadata());
      const uploader=collection==='work_orders'?metadata.metadata?.uploadedBy:uid;
      if(typeof uploader!=='string'||!uploader||metadata.metadata?.uploadedBy!==uploader||
         !trustedMedia(metadata,{uid:uploader,collection,recordId:parent.id,databaseId:'(default)'},policy.data()))throw blocked();
      if(isMediaHeld(metadata))throw blocked();
      manifest.push(metadata);
    }
    count(trace,'attachments',manifest.length);
    await measure(trace,'uploadHolds',()=>reconcileLegacyHolds(db,parent,manifest,new Set(paths)));
    if(collection==='marketplace_posts'&&manifest.length)await measure(trace,'thumbnailRetirement',async()=>{
      for(const file of manifest)await retireFencedListingThumbnail(db,parent,file.name,trace);
    });
    if(!deferReferenceScan)await measure(trace,'referenceBeforeFence',()=>assertExclusive(manifest,parent));
    return manifest;
  }

  return {
    inventory,
    verifyFencedReferences:(manifest,parent)=>measure(trace,'referenceAfterFence',()=>assertExclusive(manifest,parent)),
    revoke:async entry=>revokeVerifiedToken(bucket.file(entry.name),entry,trace),
  };
}

module.exports={removalStorage};
