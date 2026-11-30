'use strict';

const {test,after}=require('node:test');
const assert=require('node:assert/strict');
const {getApp,deleteApp}=require('firebase-admin/app');
const {getAuth}=require('firebase-admin/auth');
const {getFirestore}=require('firebase-admin/firestore');

for(const key of ['FIRESTORE_EMULATOR_HOST','FIREBASE_AUTH_EMULATOR_HOST']){
  assert.match(process.env[key]||'',/^127\.0\.0\.1:\d+$/,'A disposable emulator is required');
}
assert.match(process.env.GCLOUD_PROJECT||'',/^demo-townloop-/);
process.env.INBOX_GROUPS_ENABLED='true';

// Import like the scoped Cloud Function. No shared index or test setup initializes Admin.
const {manageInboxConversation}=require('./inbox-groups-entry.cjs');

test('standalone Inbox accepts authenticated sends and replies for all four roles',async()=>{
  const app=getApp(),auth=getAuth(app),db=getFirestore(app);
  const roles=['resident','admin','vip','crew'];
  const common={auth_time:Math.floor(Date.now()/1000)};
  for(const role of roles){
    await auth.createUser({uid:role});
    await db.doc('users/'+role).set({approved:true,name:role,role});
  }
  const invoke=(uid,data)=>manageInboxConversation.run({auth:{uid,token:common},data});
  for(const role of roles)assert.equal((await invoke(role,{op:'capabilities'})).enabled,true);

  for(const [type,sender,recipient] of [['private','resident','admin'],['office','resident','vip'],['maintenance','resident','crew']]){
    const {conversationId}=await invoke(sender,{op:'create',type,recipientIds:type==='maintenance'?[]:[recipient]});
    await invoke(sender,{op:'send',conversationId,messageId:'initial',body:'Synthetic message'});
    await invoke(recipient,{op:'send',conversationId,messageId:'reply',body:'Synthetic reply'});
    const reply=db.doc('inbox_conversations/'+conversationId+'/messages/reply');
    assert.equal((await reply.get()).get('senderId'),recipient);
    await assert.rejects(invoke(type==='maintenance'?'vip':'crew',{op:'send',conversationId,messageId:'denied',body:'Synthetic outsider'}),{code:'permission-denied'});
  }
});

after(async()=>{let app;try{app=getApp();}catch{return;}await deleteApp(app);});
