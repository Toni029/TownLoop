'use strict';

function createRemovalMetrics() {
 const start=performance.now(),timings={},counts={};
 function count(name,value=1){counts[name]=(counts[name]||0)+value;}
 async function span(name,run){
  const start=performance.now();
  try{return await run();}
  finally{timings[name]=(timings[name]||0)+performance.now()-start;}
 }
 async function firestore(run){
  count('firestoreReadCalls');
  const result=await run();
  count('firestoreDocumentResults',Array.isArray(result)?result.length:result.docs?.length??1);
  return result;
 }
 function database(db){
  return new Proxy(db,{get(target,key){
   if(key==='getAll')return (...args)=>firestore(()=>target.getAll(...args));
   if(key==='runTransaction')return (run,...args)=>{
    count('firestoreTransactions');
    return target.runTransaction(tx=>{
     count('firestoreTransactionAttempts');
     return run(new Proxy(tx,{get(target,key){
      if(key==='get'||key==='getAll')return (...args)=>firestore(()=>target[key](...args));
      const value=Reflect.get(target,key);
      return typeof value==='function'?value.bind(target):value;
     }}));
    },...args);
   };
   const value=Reflect.get(target,key);
   return typeof value==='function'?value.bind(target):value;
  }});
 }
 return {count,span,firestore,database,summary:()=>({
  elapsedMs:Math.round(performance.now()-start),
  ms:Object.fromEntries(Object.entries(timings).map(([key,value])=>[key,Math.round(value)])),
  counts,
 })};
}

function measure(trace,name,fn){return trace?trace.span(name,fn):fn();}
function firestore(trace,fn){return trace?trace.firestore(fn):fn();}
function count(trace,name,amount){if(trace)trace.count(name,amount);}
module.exports={createRemovalMetrics,measure,firestore,count};
