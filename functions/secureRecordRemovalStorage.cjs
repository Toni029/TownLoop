'use strict';

const {references,canonicalPath}=require('./databaseCleanupStorage.cjs');
const {FOLDERS,sharedReferenceState}=require('./postMediaCleanup.cjs');
const {trustedMedia}=require('./mediaCleanupPolicy.cjs');
const {revokeVerifiedToken}=require('./mediaTokenRevocation.cjs');
const {retireFencedListingThumbnail}=require('./marketplaceListingRetirement.cjs');

const blocked=()=>Object.assign(new Error('media_access_requires_review'),{code:'failed-precondition'});

function removalStorage(db,bucket,scanOptions) {
  async function assertExclusive(name,parent) {
    const state=await sharedReferenceState(name,{...scanOptions,excludeDefaultPath:parent.path});
    if(state.shared||state.ambiguous)throw blocked();
  }

  async function inventory(parent,record) {
    if((await parent.listCollections()).length)throw blocked();
    const collection=parent.parent.id, uid=record.userId??record.authorId;
    const {paths,unknown}=references(Object.fromEntries(
      ['media','mediaUrl','photos','photoUrl','videoUrl','imageUrl','images','attachments','comments']
        .filter(key=>record[key]!=null).map(key=>[key,record[key]])
    ));
    if(unknown.length||!uid)throw blocked();
    const policy=await db.doc('deletion_policies/media').get();
    const files=new Set(paths);
    let pageToken;
    for(let page=0;page<20;page++){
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
      const [metadata]=await bucket.file(name).getMetadata();
      const uploader=collection==='work_orders'?metadata.metadata?.uploadedBy:uid;
      if(typeof uploader!=='string'||!uploader||metadata.metadata?.uploadedBy!==uploader||
         !trustedMedia(metadata,{uid:uploader,collection,recordId:parent.id,databaseId:'(default)'},policy.data()))throw blocked();
      manifest.push(metadata);
    }
    for(const file of manifest){
      if(collection==='marketplace_posts')await retireFencedListingThumbnail(db,parent,file.name);
      await assertExclusive(file.name,parent);
    }
    return manifest;
  }

  return {
    inventory,
    revoke:async (entry,parent)=>{
      await assertExclusive(entry.name,parent);
      await revokeVerifiedToken(bucket.file(entry.name),entry);
    },
  };
}

module.exports={removalStorage};
