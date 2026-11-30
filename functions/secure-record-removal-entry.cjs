'use strict';
const moduleStart=performance.now();

// Staged entry point. Keep the execution flag unset until the reference-writer
// and transport compatibility requirements are verified for the exact release.
const {onCall,HttpsError}=require('firebase-functions/v2/https');
const {createHash}=require('node:crypto');
const {getApps,initializeApp}=require('firebase-admin/app');
const {getFirestore}=require('firebase-admin/firestore');
const {getAuth}=require('firebase-admin/auth');
const {removeRecord,removalStatus}=require('./secureRecordRemoval.cjs');
const {verifiedRemovalDependencies}=require('./secureRecordRemovalRuntime.cjs');
const {createRemovalMetrics}=require('./secureRemovalMetrics.cjs');

if(!getApps().length)initializeApp();
const initializationMs=Math.round(performance.now()-moduleStart);
let firstInvocation=true;

exports.secureRemoveRecord=onCall({region:'us-central1',maxInstances:4,cpu:1,concurrency:1,timeoutSeconds:60},async request=>{
  const uid=request.auth?.uid;
  if(!uid||request.auth.token.firebase?.sign_in_provider==='anonymous')throw new HttpsError('unauthenticated','Sign in to remove this item.');
  if(process.env.TOWNLOOP_SECURE_RECORD_REMOVAL_ENABLED!=='true')throw new HttpsError('failed-precondition','Secure removal is not available yet.');
  const start=Date.now();
  const trace=createRemovalMetrics(),cold=firstInvocation;
  firstInvocation=false;
  const action=request.data?.action;
  const requestTrace=request.rawRequest.headers['x-cloud-trace-context']?.split('/')[0];
  let stage='identity',outcome='failed';
  try{
    const db=trace.database(getFirestore());
    trace.count('authVerifications');
    const identity=await trace.span('authentication',()=>getAuth().verifyIdToken(request.rawRequest.headers.authorization?.replace(/^Bearer /i,''),true));
    const target={uid,collection:request.data?.collection,id:request.data?.id};
    if(action==='status'){
      const result=await trace.span('jobStatus',()=>removalStatus(db,target));
      outcome=result.status;return result;
    }
    if(request.data?.action!=null)throw Object.assign(Error('unsupported action'),{code:'invalid-argument'});
    stage='verify-configuration';
    const deps=await trace.span('deploymentChecks',()=>verifiedRemovalDependencies(db,trace));
    stage='remove';
    const result=await removeRecord(db,target,{
      ...deps,
      getIdentity:async()=>identity,trace,
    });
    outcome=result.status;return result;
  }catch(error){
    outcome=['pending_upload_grant','pending_reference_grant'].includes(error.reason)?'held':'failed';
    if(typeof error.code==='string'&&error.code.startsWith('auth/'))throw new HttpsError('unauthenticated','Sign in again to retry removal.');
    if(['pending_upload_grant','pending_reference_grant'].includes(error.reason)){
      const {collection,id}=request.data||{};
      const recordHash=createHash('sha256').update(collection+'/'+id).digest('hex').slice(0,16);
      require('firebase-functions/logger').warn('Secure removal held',{
        collection,recordHash,reason:error.reason,holdProof:error.holdProof,retryAt:error.retryAt,elapsedMs:Date.now()-start,
      });
      throw new HttpsError('failed-precondition','This attachment still has an active upload or publishing authorization. Try deleting again after it expires.',{reason:error.reason,retryAt:error.retryAt});
    }
    const code=['permission-denied','not-found','invalid-argument','failed-precondition','unavailable','aborted']
      .includes(error.code)?error.code:'unavailable';
    if(code==='unavailable')require('firebase-functions/logger').warn('Secure removal interrupted',{
      stage,elapsedMs:Date.now()-start,reason:['reference_inventory_incomplete','legacy_media_inventory_incomplete','ownership_rules_unavailable','secure_removal_rules_not_active'].includes(error.message)?error.message:'operation_unavailable',
      ...(Number.isInteger(error.code)?{providerStatus:error.code}:{}),
    });
    throw new HttpsError(code,code==='failed-precondition'
      ?'This item cannot be removed safely yet. Contact the community office if it remains unavailable.'
      :'Secure removal could not be confirmed. Retry to continue.');
  }finally{
    const collection=request.data?.collection;
    if(['discussion_feed','marketplace_posts','work_orders'].includes(collection))
      require('firebase-functions/logger').info('Secure removal performance',{
        collection,action:action==='status'?'status':'remove',outcome,cold,initializationMs:cold?initializationMs:0,
        ...(/^[a-f0-9]{32}$/.test(requestTrace||'')?{requestTrace}:{}),...trace.summary(),
      });
  }
});
