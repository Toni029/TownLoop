'use strict';

// Staged entry point. Keep the execution flag unset until the reference-writer
// and transport compatibility requirements are verified for the exact release.
const {onCall,HttpsError}=require('firebase-functions/v2/https');
const {getApps,initializeApp}=require('firebase-admin/app');
const {getFirestore}=require('firebase-admin/firestore');
const {getAuth}=require('firebase-admin/auth');
const {removeRecord}=require('./secureRecordRemoval.cjs');
const {verifiedRemovalDependencies}=require('./secureRecordRemovalRuntime.cjs');

if(!getApps().length)initializeApp();

exports.secureRemoveRecord=onCall({region:'us-central1',maxInstances:4,timeoutSeconds:60},async request=>{
  const uid=request.auth?.uid;
  if(!uid||request.auth.token.firebase?.sign_in_provider==='anonymous')throw new HttpsError('unauthenticated','Sign in to remove this item.');
  if(process.env.TOWNLOOP_SECURE_RECORD_REMOVAL_ENABLED!=='true')throw new HttpsError('failed-precondition','Secure removal is not available yet.');
  try{
    const db=getFirestore();
    return await removeRecord(db,{uid,collection:request.data?.collection,id:request.data?.id},{
      ...await verifiedRemovalDependencies(db),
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
