'use strict';

// Staged entry point. Keep the execution flag unset until the reference-writer
// and transport compatibility requirements are verified for the exact release.
const {onCall,HttpsError}=require('firebase-functions/v2/https');
const {getApps,initializeApp,getApp}=require('firebase-admin/app');
const {getFirestore}=require('firebase-admin/firestore');
const {getStorage}=require('firebase-admin/storage');
const {getAuth}=require('firebase-admin/auth');
const {removeRecord}=require('./secureRecordRemoval.cjs');
const {removalStorage}=require('./secureRecordRemovalStorage.cjs');
const {verifyOwnershipRules,BUCKET}=require('./recordMediaOwnership.cjs');

if(!getApps().length)initializeApp();

exports.secureRemoveRecord=onCall({region:'us-central1',maxInstances:4,timeoutSeconds:60},async request=>{
  const uid=request.auth?.uid;
  if(!uid||request.auth.token.firebase?.sign_in_provider==='anonymous')throw new HttpsError('unauthenticated','Sign in to remove this item.');
  if(process.env.TOWNLOOP_SECURE_RECORD_REMOVAL_ENABLED!=='true')throw new HttpsError('failed-precondition','Secure removal is not available yet.');
  try{
    await verifyOwnershipRules();
    const db=getFirestore();
    const {createDocumentPager}=require('./databaseCleanup.cjs');
    const ids=require('./accountDeletionScope.cjs').DATABASES;
    return await removeRecord(db,{uid,collection:request.data?.collection,id:request.data?.id},{
      ...removalStorage(db,getStorage().bucket(BUCKET),{
        databases:ids.map(id=>getFirestore(id)),
        listPage:source=>createDocumentPager({project:'cc-livingcommunity-app',databaseId:source.databaseId,
          getAccessToken:async()=>(await getApp().options.credential.getAccessToken()).access_token}),
      }),
      getIdentity:async()=>getAuth().verifyIdToken(request.rawRequest.headers.authorization?.replace(/^Bearer /i,''),true),
    });
  }catch(error){
    if(typeof error.code==='string'&&error.code.startsWith('auth/'))throw new HttpsError('unauthenticated','Sign in again to retry removal.');
    const code=['permission-denied','not-found','invalid-argument','failed-precondition','unavailable','aborted']
      .includes(error.code)?error.code:'unavailable';
    throw new HttpsError(code,code==='failed-precondition'
      ?'This item cannot be removed safely yet. Contact the community office if it remains unavailable.'
      :'Secure removal could not be confirmed. Retry to continue.');
  }
});
