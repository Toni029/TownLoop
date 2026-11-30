import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {initializeApp, deleteApp} from 'firebase/app';
import {connectFirestoreEmulator, doc, getDocFromServer, getFirestore, serverTimestamp, Timestamp, setDoc, terminate, deleteDoc} from 'firebase/firestore';
import {allocateWorkOrder} from '../../src/data/allocateWorkOrder';
import {runBudgetedTransaction} from '../../src/security/abuseBudget';
import {ensureMediaDraft} from '../../src/services/mediaAuthorization';
import {mutateSocial} from '../../src/services/socialIntegrity';
import {sendMarketInquiry, mutateMarketChat} from '../../src/services/marketplaceChatProtocol';

const host=process.env.FIRESTORE_EMULATOR_HOST || '';
assert.match(host,/^127\.0\.0\.1:\d+$/);
const project=process.env.GCLOUD_PROJECT || '';
assert.match(project,/^demo-townloop-/);
const roles=['resident','admin','vip','crew'] as const;
const clients=new Map<string,ReturnType<typeof getFirestore>>();
const applications: ReturnType<typeof initializeApp>[]=[];
const encode=(v:any):any=>v instanceof Timestamp?{timestampValue:v.toDate().toISOString()}:Array.isArray(v)?{arrayValue:{values:v.map(encode)}}:typeof v==='boolean'?{booleanValue:v}:typeof v==='number'?{integerValue:String(v)}:typeof v==='object'?{mapValue:{fields:fields(v)}}:{stringValue:String(v)};
const fields=(v:Record<string,unknown>)=>Object.fromEntries(Object.entries(v).map(([k,value])=>[k,encode(value)]));
async function seed(path:string,data:Record<string,unknown>){
  const mask=new URLSearchParams(Object.keys(data).map(key=>['updateMask.fieldPaths',key]));
  const r=await fetch('http://'+host+'/v1/projects/'+project+'/databases/(default)/documents/'+path+'?'+mask,{method:'PATCH',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},body:JSON.stringify({fields:fields(data)})});
  assert.equal(r.status,200,await r.text());
}
before(async()=>{
  await seed('security_controls/abuse_limits',{protocolVersion:1,prepareClients:true,enforceWrites:true});
  await seed('database_cleanup_control/active',{referenceWritesBlocked:false});
  await seed('counters/work_orders_four_digit',{ready:true,lastNumber:1000,orderId:''});
  for(const role of roles){
    const app=initializeApp({projectId:project,apiKey:'demo'},'core-'+role);applications.push(app);
    const db=getFirestore(app);clients.set(role,db);
    connectFirestoreEmulator(db,'127.0.0.1',Number(host.split(':')[1]),{mockUserToken:{sub:role}});
    await seed('users/'+role,{approved:true,name:role,role,email:role+'@example.test'});
    await seed('resident_directory/'+role,{approved:true,name:role,role,uid:role,avatarUrl:''});
  }
});
after(async()=>{for(const db of clients.values())await terminate(db);for(const app of applications)await deleteApp(app);});

function postPayload(role:string){
  return {storageDraft:false,title:'Synthetic chair',createdAt:serverTimestamp(),userId:role,author:role,authorAvatar:'',authorEmail:'',unit:'TownLoop Resident',media:[],mediaUrl:'',comments:[],timeAgo:'Just now'};
}
async function publish(role:string,collection:string){
  const db=clients.get(role)!;
  const ref=doc(db,collection,'test-'+role);
  await runBudgetedTransaction(db,role,async tx=>{
    const previous=await tx.get(ref);
    if(previous.exists()&&previous.get('storageDraft')!==true)return;
    tx.set(ref,{...postPayload(role),...(collection==='discussion_feed'?{content:'Synthetic content',tag:'Community',likes:0,likedBy:{}}:{description:'Synthetic listing',price:'FREE',sold:false,claimed:false})});
  });
  assert.equal((await getDocFromServer(ref)).get('userId'),role);
}
for(const role of roles){
  test(role+' publishes text discussion, comments and replies',async()=>{
    await publish(role,'discussion_feed');
    const db=clients.get(role)!,id='test-'+role;
    await mutateSocial(db,role,'discussion_feed',id,'comment',{text:'Test comment',commentId:'comment'});
    await mutateSocial(db,role,'discussion_feed',id,'comment',{text:'Test reply',commentId:'reply',replyToCommentId:'comment'});
    const ref=doc(db,'discussion_feed',id);
    assert.equal((await getDocFromServer(ref)).get('comments').length,2);
    await assert.rejects(deleteDoc(ref),{code:'permission-denied'});
  });
  test(role+' publishes text Marketplace listings',()=>publish(role,'marketplace_posts'));
}
for(const role of ['resident','admin','vip']){
  test(role+' allocates and reads a new ticket from the native payload',async()=>{
    const db=clients.get(role)!,ref=doc(db,'work_orders','test-'+role);
    await allocateWorkOrder(db,ref,{title:'Test tap',description:'Test description',category:'General Maintenance',categoryEmoji:'🛠️',photos:[],photoUrl:'',unit:'Test Unit',userId:role,userName:role,userEmail:role+'@example.test',status:'Queued',statusNote:'Queued for maintenance technician',placeInLine:1,aheadCount:0,comments:[],createdAt:serverTimestamp(),timeAgo:'Just now'});
    assert.equal((await getDocFromServer(ref)).get('status'),'Queued');
  });
}
test('authorized marketplace inquiry and reply persist with enforcement active',async()=>{
  const buyer=clients.get('crew')!,seller=clients.get('admin')!;
  const id=await sendMarketInquiry(buyer,'crew','test-admin','Is this available?','ask');
  await mutateMarketChat(seller,'admin',id,'reply','Yes.','reply');
  assert.equal((await getDocFromServer(doc(buyer,'marketplace_chats',id))).get('messages').length,2);
});

for(const [collection,folder] of [['discussion_feed','feed'],['marketplace_posts','marketplace']] as const){
  test(collection+' publishes a real draft payload with server-owned upload fields and exact attachment ticket',async()=>{
    const role='resident',db=clients.get(role)!,id='media-'+collection,ref=doc(db,collection,id);
    await ensureMediaDraft(db,{recordId:id,collection},role);
    const file={type:'image',url:'gs://cc-livingcommunity-app.firebasestorage.app/'+folder+'/synthetic.jpg'};
    await seed(ref.path,{mediaUploadGeneration:'synthetic-generation',mediaUploadTickets:{}});
    const desired={media:[file],mediaUrl:file.url};
    await seed('safety_limits/'+role,{recordMediaAuthorizations:{[collection+':'+id]:{
      ownerUid:role,collection,recordId:id,expiresAt:Timestamp.fromMillis(Date.now()+600000),desired
    }}});
    await runBudgetedTransaction(db,role,async tx=>{
      await tx.get(ref);
      tx.set(ref,{...postPayload(role),...desired,...(collection==='discussion_feed'?{content:'Synthetic content',tag:'Community',likes:0,likedBy:{}}:{description:'Synthetic listing',price:'FREE',sold:false,claimed:false})});
    });
    const saved=await getDocFromServer(ref);
    assert.equal(saved.get('mediaUploadGeneration'),'synthetic-generation');
    assert.equal(saved.get('mediaUrl'),file.url);
  });
}

test('Crew notes update a published Work Order and direct deletion is blocked',async()=>{
  const crew=clients.get('crew')!,ref=doc(crew,'work_orders','test-resident');
  await runBudgetedTransaction(crew,'crew',async tx=>{
    const before=await tx.get(ref);
    tx.update(ref,{comments:[...before.get('comments'),{id:'crew-note',author:'crew',authorId:'crew',role:'Maintenance Crew',text:'Checked',timestamp:'Just now',photoUrl:''}],updatedAt:serverTimestamp()});
  });
  assert.equal((await getDocFromServer(ref)).get('comments')[0].authorId,'crew');
  await assert.rejects(deleteDoc(ref),{code:'permission-denied'});
});

test('office publishes and edits ordinary event and current newsletter metadata',async()=>{
  const db=clients.get('admin')!;
  const event=doc(db,'community_events','disposable-event');
  const newsletter=doc(db,'newsletters','current');
  await setDoc(event,{title:'Synthetic meetup',month:'NOV',day:'29',time:'3:00 PM',location:'Clubhouse',category:'Social Event',description:'Test',spotsLeft:null,attendees:[],attendeesCount:0,createdAt:Date.now(),updatedAt:serverTimestamp(),isAiExtracted:false});
  await setDoc(event,{location:'Lobby',updatedAt:serverTimestamp()},{merge:true});
  assert.equal((await getDocFromServer(event)).get('location'),'Lobby');
  await setDoc(newsletter,{id:'test-edition',editionTitle:'Synthetic edition',monthEdition:'November',description:'Test',pdfUrl:'firestore:test-edition',fileUrl:'firestore:test-edition',uploadState:'published',uploadedBy:'admin',uploadedAt:Date.now(),hasFirestoreBlob:false,totalChunks:0,totalSize:0,updatedAt:serverTimestamp()});
  assert.equal((await getDocFromServer(newsletter)).get('pdfUrl'),'firestore:test-edition');
});
