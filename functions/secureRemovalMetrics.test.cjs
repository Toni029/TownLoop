'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const {createRemovalMetrics}=require('./secureRemovalMetrics.cjs');

test('instrumented ownership verification retains all four rules requests and all three receipts',async()=>{
 const wrapped={exports:{}},paths=[];
 const database={doc:path=>({get:async()=>{paths.push(path);return {data:()=>({proof:true})};}})};
 const modules={
  'firebase-admin/app':{getApp:()=>({options:{credential:{getAccessToken:async()=>({access_token:'disposable-test'})}}})},
  'firebase-admin/firestore':{getFirestore:()=>database},
  './deletionRulesCompatibility.cjs':{secureRemovalRulesCompatible:proof=>{
   assert(proof.policy.proof&&proof.receipt.proof&&proof.mediaPolicy.proof);
   return true;
  }},
 };
 const source=fs.readFileSync(require.resolve('./recordMediaOwnership.cjs'),'utf8');
 vm.runInNewContext(source,{module:wrapped,require:key=>modules[key]||require(key),AbortSignal,
  fetch:async url=>({ok:true,json:async()=>url.includes('/releases/')?
   {rulesetName:'fixture-rules',updateTime:'synthetic'}:{source:{files:[{content:'rules'}]}}}),
 });
 const trace=createRemovalMetrics();
 await wrapped.exports.verifyOwnershipRules({secureRemoval:true,trace});
 assert.equal(paths.length,3);
 assert.equal(trace.summary().counts.rulesApiRequests,4);
 assert.equal(trace.summary().counts.firestoreDocumentResults,3);
});
