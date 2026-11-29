'use strict';

const {getApp}=require('firebase-admin/app');
const {getFirestore}=require('firebase-admin/firestore');
const {getStorage}=require('firebase-admin/storage');
const {getAuth}=require('firebase-admin/auth');
const {createDocumentPager}=require('./databaseCleanup.cjs');
const {removalStorage}=require('./secureRecordRemovalStorage.cjs');
const {verifyOwnershipRules,BUCKET}=require('./recordMediaOwnership.cjs');

async function verifiedRemovalDependencies(db) {
  if(process.env.TOWNLOOP_SECURE_RECORD_REMOVAL_ENABLED!=='true'||db.databaseId!=='(default)')
    throw Object.assign(new Error('secure_removal_not_ready'),{code:'failed-precondition'});
  await verifyOwnershipRules({secureRemoval:true});
  return {
    ...removalStorage(db,getStorage().bucket(BUCKET),{
      databases:require('./accountDeletionScope.cjs').DATABASES.map(id=>getFirestore(id)),
      listPage:source=>createDocumentPager({
        project:'cc-livingcommunity-app',databaseId:source.databaseId,
        getAccessToken:async()=>(await getApp().options.credential.getAccessToken()).access_token,
      }),
    }),
    getIdentity:uid=>getAuth().getUser(uid),
  };
}
module.exports={verifiedRemovalDependencies};
