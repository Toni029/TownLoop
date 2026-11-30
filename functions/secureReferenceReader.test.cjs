'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createSecureReferenceReader}=require('./secureReferenceReader.cjs');

test('reference pages preserve nested strings and enumerate descendants of missing parents',async()=>{
 const prefix='projects/demo-townloop/databases/(default)/documents/';
 const seen=[];
 const reader=createSecureReferenceReader({project:'demo-townloop',databaseId:'(default)',fetchJSON:async(url,body)=>{
  seen.push({url,body});
  if(body)return {collectionIds:['messages']};
  return {documents:[
   {name:prefix+'inbox_threads/old'},
   {name:prefix+'inbox_threads/current',createTime:'2026-01-01',fields:{
    notes:{arrayValue:{values:[{mapValue:{fields:{body:{stringValue:'feed/test.jpg'}}}}]}},
   }},
  ],nextPageToken:'page-2'};
 }});
 const page=await reader.page('inbox_threads','page-1',25);
 assert.deepEqual(page.paths,['inbox_threads/old','inbox_threads/current']);
 assert.equal(page.records[0].data,undefined);
 assert.equal(page.records[1].data.notes[0].body,'feed/test.jpg');
 assert.equal(page.next,'page-2');
 assert.equal(new URL(seen[0].url).searchParams.get('showMissing'),'true');
 assert.deepEqual(await reader.children(page.paths[0]),[{id:'messages',path:'inbox_threads/old/messages'}]);
 assert.equal(seen[1].body.pageSize,51);
});

test('a truncated descendant inventory is rejected',async()=>{
 const reader=createSecureReferenceReader({project:'demo-townloop',databaseId:'(default)',fetchJSON:async()=>({collectionIds:['messages'],nextPageToken:'more'})});
 await assert.rejects(reader.children('threads/old'),/reference_inventory_incomplete/);
});
