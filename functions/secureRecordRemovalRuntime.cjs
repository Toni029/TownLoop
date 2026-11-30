'use strict';

const {getApp}=require('firebase-admin/app');
const {getFirestore}=require('firebase-admin/firestore');
const {getStorage}=require('firebase-admin/storage');
const {getAuth}=require('firebase-admin/auth');
const {createSecureReferenceReader}=require('./secureReferenceReader.cjs');
const {removalStorage}=require('./secureRecordRemovalStorage.cjs');
const {verifyOwnershipRules,BUCKET}=require('./recordMediaOwnership.cjs');

async function verifiedRemovalDependencies(db) {
  if(process.env.TOWNLOOP_SECURE_RECORD_REMOVAL_ENABLED!=='true'||db.databaseId!=='(default)')
    throw Object.assign(new Error('secure_removal_not_ready'),{code:'failed-precondition'});
  await verifyOwnershipRules({secureRemoval:true});
  let accessToken;
  return {
    ...removalStorage(db,getStorage().bucket(BUCKET),{
      databases:require('./accountDeletionScope.cjs').DATABASES.map(id=>getFirestore(id)),
      timeoutMs:24000,
      referenceReader:source=>createSecureReferenceReader({
        project:'cc-livingcommunity-app',databaseId:source.databaseId,
        token:accessToken||=(getApp().options.credential.getAccessToken().then(value=>value.access_token)),
      }),
    }),
    getIdentity:uid=>getAuth().getUser(uid),
  };
}
module.exports={verifiedRemovalDependencies};
