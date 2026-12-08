'use strict';
// Newsletter-only cleanup. No Gemini secret or account-deletion import.
const {getApps,initializeApp,getApp}=require('firebase-admin/app');
const {getFirestore}=require('firebase-admin/firestore');
const {getAuth}=require('firebase-admin/auth');
const {getStorage}=require('firebase-admin/storage');
const {createHash}=require('node:crypto');
const {onCall,HttpsError}=require('firebase-functions/v2/https');
const {onSchedule}=require('firebase-functions/v2/scheduler');
const {purgeDraft,sweepDrafts}=require('./newsletterDraftCleanup.cjs');
const VERIFIED_DEFAULT_RULES=new Set([
 '5201f4a0cac5c587d6d96d251d79c8503b99e6761aa175d0d31b9877a8154e20',
 '1f3734e5e9c0b508db0c91062139a57e87c5f41457b3d09467719c84f188c276',
 '8d105d51885783e5b98993ca185d0ac968abf4d1eb423f53d78710e78dcc9047',
 '131cd432198c5d70c331480658d0409b7c21f3b78fe73fe965eab4245bc79bc6',
]);
if(!getApps().length)initializeApp();
const options={region:'us-central1',timeoutSeconds:300,maxInstances:1,serviceAccount:'883715389126-compute@developer.gserviceaccount.com'};
const PROJECT='cc-livingcommunity-app';
async function verifyRules(){
 const token=(await getApp().options.credential.getAccessToken()).access_token;
 const read=async url=>{const r=await fetch(url,{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error('rules-check-unavailable');return r.json();};
 const release=await read('https://firebaserules.googleapis.com/v1/projects/'+PROJECT+'/releases/cloud.firestore');
 const set=await read('https://firebaserules.googleapis.com/v1/'+release.rulesetName);
 if(set.source.files.length!==1||!VERIFIED_DEFAULT_RULES.has(createHash('sha256').update(set.source.files[0].content).digest('hex')))
  throw Object.assign(Error('Newsletter cleanup requires matching publication and write protections.'),{code:'failed-precondition'});
}
async function assertStorageEmpty(id){
 const [files]=await getStorage().bucket(PROJECT+'.firebasestorage.app').getFiles({prefix:`newsletters/${id}/`,maxResults:1,autoPaginate:false});
 if(files.length)throw Object.assign(Error('This upload has historical Storage files requiring ownership review.'),{code:'failed-precondition'});
}
exports.discardNewsletterDraft=onCall(options,async request=>{
 const bearer=request.rawRequest.headers.authorization?.match(/^Bearer ([^\s]+)$/i)?.[1];
 if(!request.auth?.uid||!bearer)throw new HttpsError('unauthenticated','Sign in again.');
 const identity=await getAuth().verifyIdToken(bearer,true).catch(()=>null);
 if(!identity||identity.uid!==request.auth.uid||identity.firebase?.sign_in_provider==='anonymous')
  throw new HttpsError('unauthenticated','Sign in again.');
 try{
  if(process.env.TOWNLOOP_NEWSLETTER_DRAFT_DISCARD_ENABLED!=='true')throw Object.assign(Error('Newsletter cancellation cleanup is unavailable.'),{code:'failed-precondition'});
  await verifyRules();
  return await purgeDraft(getFirestore('(default)'),request.data?.newsletterId,{
   actor:identity.uid,reason:'discarded',enabled:true,assertStorageEmpty,
  });
 }catch(e){
  const code=['permission-denied','failed-precondition'].includes(e.code)?e.code:'unavailable';
  throw new HttpsError(code,code==='unavailable'?'Cleanup could not finish. Automatic cleanup will retry eligible drafts.':e.message);
 }
});
exports.cleanupAbandonedNewsletterDrafts=onSchedule({...options,schedule:'every 60 minutes',timeZone:'Etc/UTC'},async()=>{
 if(process.env.TOWNLOOP_NEWSLETTER_DRAFT_SWEEP_ENABLED!=='true')return;
 await verifyRules();
 const db=getFirestore('(default)');
 const approved=JSON.parse(process.env.TOWNLOOP_NEWSLETTER_ABANDONMENT_APPROVAL||'null');
 if(approved&&Number.isSafeInteger(approved.validUntil)&&approved.validUntil>Date.now()){
  try{
   const result=await purgeDraft(db,approved.id,{reason:'approved-abandonment',approvedAbandonment:approved,enabled:true,assertStorageEmpty});
   console.info('[Newsletter approved abandonment]',{purged:result.purged,pending:!!result.pending});
  }catch(error){
   if(error.code!=='failed-precondition')throw error;
   console.warn('[Newsletter approved abandonment] Eligibility changed; draft preserved.');
  }
 }
 const result=await sweepDrafts(db,{enabled:true,assertStorageEmpty});
 console.info('[Newsletter draft expiration]',result);
});
