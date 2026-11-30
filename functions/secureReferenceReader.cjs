'use strict';
const {count,measure}=require('./secureRemovalMetrics.cjs');

const fieldsToData=fields=>Object.fromEntries(Object.entries(fields||{}).map(([key,value])=>[key,readValue(value)]));
function readValue(value){
 if(value.mapValue)return fieldsToData(value.mapValue.fields);
 if(value.arrayValue)return (value.arrayValue.values||[]).map(readValue);
 return value.stringValue??value.referenceValue??null;
}

function createSecureReferenceReader({project,databaseId,token,fetchJSON,trace}){
 const prefix='projects/'+project+'/databases/'+databaseId+'/documents/';
 const origin='https://firestore.googleapis.com/v1/projects/'+project+'/databases/'+encodeURIComponent(databaseId)+'/documents';
 const pathUrl=path=>path?origin+'/'+path.split('/').map(encodeURIComponent).join('/'):origin;
 const send=fetchJSON|| (async(url,body)=>{
  // An interrupted Firestore page is retried once. No partial page is
  // accepted as evidence, and the overall scan retains its own deadline.
  for(const timeout of [6500,9500]){
   try {
    count(trace,'referenceHttpRequests');
    const response=await fetch(url,{
     method:body?'POST':'GET',
     headers:{Authorization:'Bearer '+await token,'Content-Type':'application/json'},
     ...(body?{body:JSON.stringify(body)}:{}),
     signal:AbortSignal.timeout(timeout),
    });
    if(!response.ok)throw Object.assign(Error('reference_inventory_transport'),{code:response.status});
    return await response.json();
   } catch(error) {
    const transient=error.name==='TimeoutError'||error.name==='TypeError'||[429,502,503,504].includes(error.code);
    if(!transient||timeout===9500)throw error;
   }
  }
 });
 return {
  async page(path,pageToken,pageSize){
   const query=new URLSearchParams({showMissing:'true',pageSize:String(pageSize)});
   if(pageToken)query.set('pageToken',pageToken);
   count(trace,'firestorePages');
   const result=await measure(trace,'firestorePageRequestTotal',()=>send(pathUrl(path)+'?'+query));
   const records=(result.documents||[]).map(doc=>{
    if(!doc.name?.startsWith(prefix))throw Error('reference_inventory_incomplete');
    return {path:doc.name.slice(prefix.length),data:doc.createTime?fieldsToData(doc.fields):undefined};
   });
   count(trace,'referenceDocumentResults',records.filter(record=>record.data).length);
   return {paths:records.map(record=>record.path),records,next:result.nextPageToken||''};
  },
  async children(path){
   count(trace,path?'firestoreChildLookups':'firestoreRootLookups');
   const result=await measure(trace,'firestoreCollectionRequestTotal',()=>send(pathUrl(path)+':listCollectionIds',{pageSize:path?51:101}));
   if(result.nextPageToken)throw Error('reference_inventory_incomplete');
   return (result.collectionIds||[]).map(id=>({id,path:path?path+'/'+id:id}));
  },
 };
}
module.exports={createSecureReferenceReader};
