'use strict';

const {getApp}=require('firebase-admin/app');
const {getFirestore}=require('firebase-admin/firestore');
const {getStorage}=require('firebase-admin/storage');
const {getAuth}=require('firebase-admin/auth');
const {createSecureReferenceReader}=require('./secureReferenceReader.cjs');
const {removalStorage}=require('./secureRecordRemovalStorage.cjs');
const {firestore}=require('./secureRemovalMetrics.cjs');
const {verifyOwnershipRules,BUCKET}=require('./recordMediaOwnership.cjs');

async function verifiedRemovalDependencies(db,trace) {
  if(process.env.TOWNLOOP_SECURE_RECORD_REMOVAL_ENABLED!=='true'||db.databaseId!=='(default)')
    throw Object.assign(new Error('secure_removal_not_ready'),{code:'failed-precondition'});
  const [_, rollout]=await Promise.all([
    verifyOwnershipRules({secureRemoval:true,trace}),
    firestore(trace,()=>db.doc('security_controls/abuse_limits').get()),
  ]);
  let accessToken;
  return {
    ...removalStorage(db,getStorage().bucket(BUCKET),{
      databases:require('./accountDeletionScope.cjs').DATABASES.map(id=>getFirestore(id)),
      timeoutMs:24000,trace,
      referenceReader:source=>createSecureReferenceReader({
        project:'cc-livingcommunity-app',databaseId:source.databaseId,
        token:accessToken||=(getApp().options.credential.getAccessToken().then(value=>value.access_token)),trace,
      }),
    }),
    getIdentity:uid=>getAuth().getUser(uid),
    singleScan:rollout.get('secureRemovalSingleScan')===true,
  };
}
module.exports={verifiedRemovalDependencies};
