'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {revokeVerifiedToken}=require('./mediaTokenRevocation.cjs');

const original={name:'marketplace/synthetic.jpg',generation:'42',metageneration:'1',
 metadata:{securityVersion:'1',firebaseStorageDownloadTokens:'disposable-one,disposable-two'}};
function fixture(mode){
 let current=structuredClone(original), calls=0;
 return {
  get state(){return current;},
  get calls(){return calls;},
  file:{
   name:original.name,
   async getMetadata(){return [structuredClone(current)];},
   async setMetadata(patch,condition){
    calls++;
    assert.deepEqual(condition,{ifGenerationMatch:'42',ifMetagenerationMatch:'1'});
    if(mode==='outage')throw Object.assign(new Error('synthetic outage'),{code:503});
    assert.deepEqual(patch,{metadata:{firebaseStorageDownloadTokens:null}});
    delete current.metadata.firebaseStorageDownloadTokens;
    current.metageneration='2';
    if(mode==='lost-response')throw Object.assign(new Error('synthetic lost response'),{code:503});
   },
  },
 };
}

test('verified detach revokes every download token on the same generation without removing metadata or bytes',async()=>{
 const h=fixture();
 assert.equal(await revokeVerifiedToken(h.file,original),'revoked');
 assert.equal(h.state.metadata.securityVersion,'1');
 assert.equal(h.calls,1);
 assert.equal(await revokeVerifiedToken(h.file,original),'already_revoked');
 assert.equal(h.calls,1);
});

test('an ambiguous response requires a successful verification before completion',async()=>{
 const h=fixture('lost-response');
 assert.equal(await revokeVerifiedToken(h.file,original),'revoked');
 const outage=fixture('outage');
 await assert.rejects(revokeVerifiedToken(outage.file,original),{code:503});
 assert.equal(outage.state.metadata.firebaseStorageDownloadTokens,original.metadata.firebaseStorageDownloadTokens);
});

test('a replacement or changed metadata cannot be modified using stale proof',async()=>{
 for(const key of ['generation','metageneration']){
  const h=fixture();
  h.state[key]='73';
  await assert.rejects(revokeVerifiedToken(h.file,original),{code:'failed-precondition'});
  assert.equal(h.calls,0);
 }
});

test('held metadata is preserved instead of unconditionally revoking access',async()=>{
 const h=fixture();
 h.state.temporaryHold=true;
 await assert.rejects(revokeVerifiedToken(h.file,original),{code:'failed-precondition'});
 assert.equal(h.calls,0);
});
