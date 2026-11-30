'use strict';
const {test,after}=require('node:test');
const assert=require('node:assert/strict');
for(const key of ['FIRESTORE_EMULATOR_HOST','FIREBASE_STORAGE_EMULATOR_HOST','FIREBASE_AUTH_EMULATOR_HOST']){
 assert.match(process.env[key]||'',/^127\.0\.0\.1:\d+$/,'A disposable loopback emulator is required');
}
const project='demo-townloop-object-media';
const {randomUUID}=require('node:crypto');
const {initializeApp,deleteApp}=require('firebase-admin/app');
const {getFirestore}=require('firebase-admin/firestore');
const {getStorage}=require('firebase-admin/storage');
const {getAuth}=require('firebase-admin/auth');
const app=initializeApp({projectId:project,storageBucket:project+'.appspot.com'},project);
const db=getFirestore(app);
const bucket=getStorage(app).bucket();
const {objectStateRef,reserveObjectGrant,claimObjectDeletion,armObjectDeletion,finishObjectDeletion}=require('./mediaObjectCoordination.cjs');
const {issue,finalized}=require('./mediaUploadQuota.cjs');
const now=Date.now();
after(async()=>deleteApp(app));

function grant(path,kind='reference',until=now+900000){
 return db.runTransaction(async tx=>{
  const state=await tx.get(objectStateRef(db,path));
  reserveObjectGrant(tx,state,kind,until,now);
 });
}
const target=(path,extra={})=>({path,jobId:'a'.repeat(64),generation:'100',metageneration:'1',now,...extra});
const claim=proof=>db.runTransaction(async tx=>{
 const state=await tx.get(objectStateRef(db,proof.path));
 return claimObjectDeletion(tx,state,proof);
});

test('a genuine Firestore transaction serializes new reference grants with a deletion claim',async()=>{
 for(const path of ['feed/race.jpg','marketplace/race.mp4','work_orders/race.jpg']){
  const result=await Promise.allSettled([grant(path),claim(target(path))]);
  assert.equal(result.filter(r=>r.status==='fulfilled').length,1);
  const state=(await objectStateRef(db,path).get()).data();
  if(result[0].status==='fulfilled'){
   assert.equal(result[1].reason.reason,'pending_reference_grant');
   assert.equal(state.referenceUntil,now+900000);
   await claim(target(path,{now:now+900001}));
  }else assert.equal(result[0].reason.reason,'object_fenced');
  await assert.rejects(grant(path),{reason:'object_fenced'});
  await grant(path.replace('race','independent'));
 }
});

test('a real upload reservation fences its object until expiry and a late finalize cannot alter that fence',async()=>{
 const uid='uploader';
 await getAuth(app).createUser({uid,email:'uploader@example.test',password:'synthetic-only-password'});
 await db.doc('users/'+uid).set({id:uid,approved:true,role:'resident'});
 const parent=db.doc('work_orders/disposable');
 await parent.set({userId:uid,status:'Queued',storageDraft:false});
 const path='work_orders/late.jpg';
 const input={path,bytes:3,contentType:'image/jpeg',metadata:{uploadedBy:uid,collection:'work_orders',recordId:'disposable',securityVersion:'1'}};
 const ticket=await issue(db,uid,input,{now});
 await assert.rejects(claim(target(path)),{reason:'pending_upload_grant'});
 const proof=target(path,{now:ticket.expiresAt+1});
 await claim(proof);
 await assert.rejects(issue(db,uid,input,{now:ticket.expiresAt+2}),{reason:'object_fenced'});
 assert.equal(await finalized(db,{bucket:bucket.name,name:path,size:'3',contentType:input.contentType,timeCreated:new Date(now+1).toISOString(),generation:'101',metadata:{...input.metadata,quotaReservation:ticket.reservationId}},{bucket:bucket.name,now:ticket.expiresAt+2}),false);
 assert.equal((await objectStateRef(db,path).get()).data().generation,'100');
 await issue(db,uid,{...input,path:'work_orders/independent.jpg'},{now:ticket.expiresAt+2});
 assert.equal((await parent.get()).exists,true);
});

test('uncertain outcomes keep the exact object fenced through retries and replacement generations',async()=>{
 const path='feed/uncertain.jpg';
 const file=bucket.file(path);
 await file.save(Buffer.from('synthetic'));
 const [metadata]=await file.getMetadata();
 const proof=target(path,{generation:String(metadata.generation),metageneration:String(metadata.metageneration)});
 await claim(proof);
 await assert.rejects(grant(path),{reason:'object_fenced'});
 await assert.rejects(db.runTransaction(async tx=>finishObjectDeletion(tx,await tx.get(objectStateRef(db,path)),proof)),{reason:'object_generation_changed'});
 await db.runTransaction(async tx=>armObjectDeletion(tx,await tx.get(objectStateRef(db,path)),proof));
 // The provider deleted it, but the worker did not persist a successful response.
 await file.delete({ifGenerationMatch:proof.generation,ifMetagenerationMatch:proof.metageneration});
 assert.equal((await file.exists())[0],false);
 assert.equal((await claim(proof)).state,'deleting');
 await assert.rejects(claim({...proof,generation:String(BigInt(proof.generation)+1n)}),{reason:'object_generation_changed'});
 await db.runTransaction(async tx=>finishObjectDeletion(tx,await tx.get(objectStateRef(db,path)),proof));
 assert.equal((await claim(proof)).state,'removed');
 await assert.rejects(grant(path),{reason:'object_fenced'});
});

async function clientRequest(path,{fields,writes,email='uploader@example.test',mask=[],method='PATCH'}={}){
 const response=await fetch('http://'+process.env.FIREBASE_AUTH_EMULATOR_HOST+'/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=synthetic',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password:'synthetic-only-password',returnSecureToken:true})});
 const session=await response.json();assert(session.idToken);
 const suffix=path.startsWith(':')?path:'/'+path;
 const url=new URL('http://'+process.env.FIRESTORE_EMULATOR_HOST+'/v1/projects/'+project+'/databases/(default)/documents'+suffix);
 for(const field of mask)url.searchParams.append('updateMask.fieldPaths',field);
 return fetch(url,{method,headers:{Authorization:'Bearer '+session.idToken,'Content-Type':'application/json'},...(writes?{body:JSON.stringify({writes})}:fields?{body:JSON.stringify({fields})}:{})});
}

const clientWrite=(path,fields,email,mask)=>clientRequest(path,{fields,email,mask});

test('the object state cannot be authorized or edited through client Rules',async()=>{
 const ref=objectStateRef(db,'marketplace/unauthorized.jpg');
 const denied=await clientWrite(ref.path,{state:{stringValue:'deleting'}});
 assert.equal(denied.status,403);
 assert.equal((await ref.get()).exists,false);
});

test('a resident cannot create a new profile reference to a fenced attachment',async()=>{
 const {canonicalPath}=require('./databaseCleanupStorage.cjs');
 const {BUCKET}=require('./recordMediaOwnership.cjs');
 const ref=db.doc('users/uploader');
 const original=(await ref.get()).data();
 for(const folder of ['feed','marketplace','work_orders']){
  const path=folder+'/legacy-direct.jpg';
  const sample=bucket.file(path);
  await sample.save(Buffer.from('synthetic legacy profile reference'));
  const [metadata]=await sample.getMetadata();
  await claim(target(path,{generation:String(metadata.generation),metageneration:String(metadata.metageneration)}));
  const avatarUrl='https://firebasestorage.googleapis.com/v0/b/'+BUCKET+'/o/'+encodeURIComponent(path)+'?alt=media';
  assert.equal(canonicalPath(avatarUrl),path);
  const written=await clientWrite(ref.path,{
   id:{stringValue:original.id},approved:{booleanValue:original.approved},
   role:{stringValue:original.role},avatarUrl:{stringValue:avatarUrl},
  });
  assert.equal(written.status,403);
  assert.equal((await ref.get()).get('avatarUrl'),original.avatarUrl);
  assert.equal((await objectStateRef(db,path).get()).get('state'),'fenced');
 }
 await ref.set(original);
});

test('inline profile photos and unrelated edits to historical profiles still work',async()=>{
 const ref=db.doc('users/uploader');
 const original=(await ref.get()).data();
 const inline='data:image/jpeg;base64,/9j/2Q==';
 const historical='gs://cc-livingcommunity-app.firebasestorage.app/feed/old.jpg';
 const save=async(avatar,name)=>clientWrite(ref.path,{
  id:{stringValue:original.id},approved:{booleanValue:original.approved},
  role:{stringValue:original.role},avatarUrl:{stringValue:avatar},name:{stringValue:name},
 });
 assert.equal((await save(inline,'Synthetic resident')).status,200);
 await ref.set({...original,avatarUrl:historical});
 assert.equal((await save(historical,'Renamed synthetic resident')).status,200);
 assert.equal((await ref.get()).get('avatarUrl'),historical);
 assert.equal((await save(inline,'Renamed synthetic resident')).status,200);
 await ref.set(original);
});

test('the photo supplied by the signed-in identity remains supported',async()=>{
 const uid='provider-avatar';
 const email=uid+'@example.test';
 const photoURL='https://lh3.googleusercontent.com/a/synthetic=s96-c';
 await getAuth(app).createUser({uid,email,password:'synthetic-only-password',photoURL});
 const ref=db.doc('users/'+uid);
 await ref.set({id:uid,approved:true,role:'resident'});
 const save=avatar=>clientWrite(ref.path,{avatar_url:{stringValue:avatar}},email,['avatar_url']);
 assert.equal((await save(photoURL)).status,200);
 assert.equal((await save('https://lh3.googleusercontent.com/a/another-image')).status,403);
 assert.equal((await ref.get()).get('avatar_url'),photoURL);
});

test('an ordinary post edit cannot attach fenced media without a verified ticket',async()=>{
 const parent=db.doc('discussion_feed/independent-post');
 await parent.set({userId:'uploader',storageDraft:false,media:[]});
 const file=bucket.file('feed/post-edit-reference.jpg');
 await file.save(Buffer.from('synthetic attachment'));
 const [metadata]=await file.getMetadata();
 await claim(target(file.name,{generation:String(metadata.generation),metageneration:String(metadata.metageneration)}));
 const reference='gs://cc-livingcommunity-app.firebasestorage.app/'+file.name;
 const config=db.doc('security_controls/abuse_limits');
 await config.set({enforceWrites:true});
 const base='projects/'+project+'/databases/(default)/documents/';
 try {
  const update=await clientRequest(':commit',{method:'POST',writes:[
   {update:{name:base+'safety_limits/uploader',fields:{
    activityScope:{stringValue:'edits'},
    activity:{mapValue:{fields:{edits:{mapValue:{fields:{
     target:{stringValue:parent.path},windowCount:{integerValue:'1'},
     dayCount:{integerValue:'1'},bytesDay:{integerValue:'0'},
    }}}}}},
   }},updateMask:{fieldPaths:['activityScope','activity.edits']},updateTransforms:
    ['windowAt','dayAt','lastAt'].map(field=>({fieldPath:'activity.edits.'+field,setToServerValue:'REQUEST_TIME'}))},
   {update:{name:base+parent.path,fields:{mediaUrl:{stringValue:reference}}},
    updateMask:{fieldPaths:['mediaUrl']}},
  ]});
  assert.equal(update.status,403,await update.text());
  assert.equal((await parent.get()).get('mediaUrl'),undefined);
 }finally{await config.delete();}
});

test('legacy social aliases preserve ordinary edits and cannot add a fenced attachment',async()=>{
 const path='feed/legacy-reference.jpg';
 await claim(target(path));
 for(const scope of ['posts','marketItems']){
  const ref=db.doc(scope+'/legacy-edit');
  await ref.set({authorId:'uploader',storageDraft:false,title:'Original',media:[]});
  const mediaUrl='gs://cc-livingcommunity-app.firebasestorage.app/'+path;
  const unsafe=await clientWrite(ref.path,{mediaUrl:{stringValue:mediaUrl}},undefined,['mediaUrl']);
  assert.equal(unsafe.status,403);
  const ordinary=await clientWrite(ref.path,{title:{stringValue:'Edited title'}},undefined,['title']);
  assert.equal(ordinary.status,200);
  assert.equal((await ref.get()).get('title'),'Edited title');
 }
});

test('legacy direct chat can send ordinary text but cannot add a managed media link',async()=>{
 const ref=db.doc('office_chats/uploader');
 const {name='Resident'}=(await db.doc('users/uploader').get()).data();
 await ref.set({id:'uploader',residentId:'uploader',subject:'Community Office',messages:[]});
 const append=body=>{
  const text=value=>({stringValue:value});
  const fields={
   lastMessage:text(body),updatedAt:{integerValue:'1'},unreadByResident:{booleanValue:false},
   unreadByVip:{booleanValue:true},messages:{arrayValue:{values:[{mapValue:{fields:{
    id:text('sample'),senderId:text('uploader'),senderName:text(name),senderRole:text('resident'),
    body:text(body),time:text('Today'),createdAt:{integerValue:'1'},
   }}}]}},
  };
  return clientWrite(ref.path,fields,undefined,Object.keys(fields));
 };
 assert.equal((await append('gs://cc-livingcommunity-app.firebasestorage.app/feed/disposable-legacy.jpg')).status,403);
 assert.equal((await append('The meeting starts at 10.')).status,200);
 assert.equal((await ref.get()).get('messages')[0].body,'The meeting starts at 10.');
});

test('newsletter and event schemas reject new media references while preserving supported updates',async()=>{
 const uid='news-rules-manager',email=uid+'@example.test';
 await getAuth(app).createUser({uid,email,password:'synthetic-only-password'});
 await db.doc('users/'+uid).set({approved:true,role:'vip'});
 const ref=db.doc('newsletters/direct-media-check');
 const historical='gs://cc-livingcommunity-app.firebasestorage.app/feed/retained-news-pointer.jpg';
 await ref.set({pdfUrl:historical,uploadState:'uploaded'});
 const title={stringValue:'Ordinary edition title'};
 assert.equal((await clientWrite(ref.path,{editionTitle:title},email,['editionTitle'])).status,200);
 assert.equal((await ref.get()).get('pdfUrl'),historical);
 const newUrl={stringValue:'gs://cc-livingcommunity-app.firebasestorage.app/feed/disposable-news.jpg'};
 assert.equal((await clientWrite(ref.path,{pdfUrl:newUrl},email,['pdfUrl'])).status,403);
 assert.equal((await clientWrite(ref.path,{description:newUrl},email,['description'])).status,403);
 assert.equal((await clientWrite(ref.path,{metadata:{mapValue:{fields:{sourcePhoto:newUrl}}}},email,['metadata'])).status,403);
 assert.equal((await clientWrite(ref.path,{pdfUrl:{stringValue:'firestore:direct-media-check'}},email,['pdfUrl'])).status,200);
 const chunk=ref.collection('chunks').doc('0');
 const pdf={index:{integerValue:'0'},data:{stringValue:'data:application/pdf;base64,JVBERg=='},totalChunks:{integerValue:'1'},totalSize:{integerValue:'36'}};
 assert.equal((await clientWrite(chunk.path,{...pdf,metadata:{mapValue:{fields:{link:newUrl}}}},email)).status,403);
 assert.equal((await clientWrite(chunk.path,{...pdf,data:newUrl},email)).status,403);
 assert.equal((await clientWrite(chunk.path,pdf,email)).status,200);
 const highlight=db.doc('community_highlights/disposable-reference-check');
 assert.equal((await clientWrite(highlight.path,{title:{stringValue:'Disposable note'},sourcePhoto:newUrl},email)).status,403);
 assert.equal((await clientWrite(highlight.path,{title:{stringValue:'Disposable note'},summary:newUrl},email)).status,403);
 assert.equal((await clientWrite(highlight.path,{title:{stringValue:'Disposable note'},summary:{stringValue:'Ordinary notice'}},email)).status,200);
 await claim(target('feed/disposable-news.jpg'));
 const event=db.doc('community_events/disposable-reference-check');
 const eventTitle={stringValue:'Disposable event'};
 assert.equal((await clientWrite(event.path,{title:eventTitle,sourcePhoto:newUrl},email)).status,403);
 assert.equal((await clientWrite(event.path,{title:eventTitle,description:newUrl},email)).status,403);
 assert.equal((await clientWrite(event.path,{title:eventTitle},email)).status,200);
 assert.equal((await clientWrite(event.path,{location:{stringValue:'Clubhouse'}},email,['location'])).status,200);
 assert.equal((await clientWrite(event.path,{attendees:{arrayValue:{values:[{mapValue:{fields:{id:{stringValue:uid},photo:newUrl}}}]}}},email,['attendees'])).status,403);
 assert.equal((await event.get()).get('location'),'Clubhouse');
 await event.update({attendees:[{id:'existing-attendee',name:'Test Neighbor'}],attendeesCount:1});
 const removal={attendees:{arrayValue:{values:[]}},attendeesCount:{integerValue:'0'},rsvpMembers:{mapValue:{fields:{'existing-attendee':{booleanValue:false}}}}};
 assert.equal((await clientWrite(event.path,removal,email,Object.keys(removal))).status,200);
 assert.deepEqual((await event.get()).get('attendees'),[]);
});

test('Work Order writes validate new and changed fields and nested notes',async()=>{
 const ref=db.doc('work_orders/schema-check');
 const url={stringValue:'gs://cc-livingcommunity-app.firebasestorage.app/feed/disposable-news.jpg'};
 const resident='schema-resident',residentEmail=resident+'@example.test';
 await getAuth(app).createUser({uid:resident,email:residentEmail,password:'synthetic-only-password'});
 await db.doc('users/'+resident).set({approved:true,role:'resident',name:'Resident test'});
 await ref.set({userId:resident,storageDraft:false,status:'Queued',comments:[],historical:{file:'retained'}});
 const patch=(fields,email=residentEmail)=>clientWrite(ref.path,fields,email,Object.keys(fields));
 assert.equal((await patch({title:{stringValue:'Repair the door'}})).status,200);
 assert.equal((await patch({unexpectedPhoto:url})).status,403);
 assert.equal((await patch({description:url})).status,403);
 assert.equal((await patch({historical:{mapValue:{fields:{file:url}}}})).status,403);
 assert.deepEqual((await ref.get()).get('historical'),{file:'retained'});
 const uid='schema-crew',email=uid+'@example.test';
 await getAuth(app).createUser({uid,email,password:'synthetic-only-password'});
 await db.doc('users/'+uid).set({approved:true,role:'crew',name:'Maintenance test'});
 const text=value=>({stringValue:value});
 const note={id:text('note'),role:text('Maintenance Crew'),author:text('Maintenance test'),authorId:text(uid),text:text('Door inspected'),timestamp:text('Just now')};
 const comments=fields=>({arrayValue:{values:[{mapValue:{fields}}]}});
 assert.equal((await patch({comments:comments({...note,metadata:{mapValue:{fields:{photo:url}}}})},email)).status,403);
 const crewNote=await patch({comments:comments(note)},email);
 assert.equal(crewNote.status,200,await crewNote.text());
 assert.equal((await patch({status:text('In Progress'),statusNote:text('Inspection in progress')},email)).status,200);
});

test('Work Order read and delete permissions remain unchanged',async()=>{
 for(const role of ['resident','crew','vip']){
  const uid='order-'+role;
  await getAuth(app).createUser({uid,email:uid+'@example.test',password:'synthetic-only-password'});
  await db.doc('users/'+uid).set({id:uid,approved:true,role});
 }
 const ref=db.doc('work_orders/authorization-check');
 await ref.set({userId:'uploader',storageDraft:false,status:'Done'});
 const request=(email,method)=>clientRequest(ref.path,{email,method});
 assert.equal((await request('uploader@example.test','GET')).status,200);
 assert.equal((await request('order-resident@example.test','GET')).status,403);
 assert.equal((await request('order-crew@example.test','GET')).status,200);
 assert.equal((await request('order-crew@example.test','DELETE')).status,403);
 assert.equal((await request('uploader@example.test','DELETE')).status,403);
 assert.equal((await request('order-vip@example.test','DELETE')).status,403);
 assert.equal((await ref.get()).exists,true);
});

test('revocation closes a detached attachment’s old download link while keeping its bytes',async()=>{
 const content='disposable attachment';
 const uploadToken=randomUUID();
 const parent=db.doc('discussion_feed/token-check');
 const file=bucket.file('feed/token-check.jpg');
 await parent.set({userId:'uploader',storageDraft:false});
 await file.save(Buffer.from(content),{resumable:false,metadata:{contentType:'image/jpeg',metadata:{
  securityVersion:'1',collection:'discussion_feed',recordId:parent.id,uploadedBy:'uploader',firebaseStorageDownloadTokens:uploadToken,
 }}});
 const url=new URL('http://'+process.env.FIREBASE_STORAGE_EMULATOR_HOST+'/v0/b/'+bucket.name+'/o/'+encodeURIComponent(file.name));
 url.searchParams.set('alt','media');
 await parent.delete();
 const unauthorized=await fetch(url);
 assert.ok([401,403].includes(unauthorized.status));
 url.searchParams.set('token',uploadToken);
 const retained=await fetch(url);
 assert.equal(retained.status,200);
 assert.equal(await retained.text(),content);
 // The emulator stores its tokens separately from editable custom metadata. Use
 // its Firebase admin endpoint for the access test. The production JSON PATCH
 // contract (no replacement token) is tested in mediaTokenRevocation.test.cjs.
 const [before]=await file.getMetadata();
 const emulatorRevoke=new URL(url);
 emulatorRevoke.search='';
 emulatorRevoke.searchParams.set('delete_token',uploadToken);
 assert.equal((await fetch(emulatorRevoke,{method:'POST'})).status,403);
 const result=await fetch(emulatorRevoke,{method:'POST',headers:{Authorization:'Bearer owner'}});
 assert.equal(result.status,200);
 const [after]=await file.getMetadata();
 assert.equal(after.generation,before.generation);
 assert.equal(after.crc32c,before.crc32c);
 assert.equal(after.metadata.recordId,parent.id);
 const denied=await fetch(url);
 assert.ok([401,403,404].includes(denied.status));

});

const {handleDeletedPost,deletedPostJob}=require('./postMediaCleanup.cjs');
async function ownedFixture(collection,id,folder){
 const path=folder+'/'+id+'.jpg';
 await bucket.file(path).save(Buffer.from('synthetic fixture'),{
  metadata:{contentType:'image/jpeg',metadata:{securityVersion:'1',collection,recordId:id,uploadedBy:'uploader'}},
 });
 await db.doc('deletion_policies/media').set({
  ownerApproved:true,approvalReference:'synthetic',
  storageRulesSha256:require('./deletionMediaProvenance.json').storageRulesSha256,
  trustedUploadsAfter:new Date(now-86400000),
  collections:{[collection]:{action:'delete_linked_media_on_parent_deletion',reason:'Synthetic test'}},
 },{merge:true});
 return {path,job:deletedPostJob(collection,id,{userId:'uploader',storageDraft:false,media:[path]},'fixture-'+id)};
}

// Test only. All writers participating in the synthetic race use Firestore
// object transactions. Production's legacy direct writers are tested below.
const coordinated={databases:[db],verifyRules:async()=>{},withReferenceProtection:async(_job,_path,run)=>run()};

test('the actual reference issuer binds new tickets to the object transaction',async()=>{
 const {authorizeReferences,BUCKET}=require('./recordMediaOwnership.cjs');
 const collection='discussion_feed', id='publication';
 const {path}=await ownedFixture(collection,id,'feed');
 await db.doc(collection+'/'+id).set({userId:'uploader',storageDraft:false});
 const storage={name:BUCKET,file:name=>bucket.file(name)};
 const input={collection,recordId:id,media:[{type:'image',url:path}]};
 const protectedPath='feed/typed-display-name.jpg';
 await claim(target(protectedPath));
 await assert.rejects(authorizeReferences(db,storage,'uploader',{
  ...input,media:[{...input.media[0],name:protectedPath}],
 }),{code:'invalid-argument'});
 const first=Date.now();
 assert.deepEqual(await authorizeReferences(db,storage,'uploader',input),{authorized:true});
 const fields={media:{arrayValue:{values:[{mapValue:{fields:{
  type:{stringValue:'image'},url:{stringValue:path},
 }}}]}},mediaUrl:{stringValue:path}};
 assert.equal((await clientWrite(collection+'/'+id,fields,undefined,['media','mediaUrl'])).status,200);
 const object=(await objectStateRef(db,path).get()).data();
 assert.ok(object.referenceUntil>=first+900000);
 await assert.rejects(claim(target(path,{now:first})),{reason:'pending_reference_grant'});
 await claim(target(path,{now:object.referenceUntil+1}));
 await assert.rejects(authorizeReferences(db,storage,'uploader',input),{reason:'object_fenced'});
});

test('real worker fences and deletes exclusively owned objects, preserving duplicates and independent objects',async()=>{
 for(const [collection,folder] of [['discussion_feed','feed'],['marketplace_posts','marketplace'],['work_orders','work_orders']]){
  const {path,job}=await ownedFixture(collection,'owned-'+folder,folder);
  let scan=0;
  const deps={...coordinated,referenceState:async()=>{
   if(++scan===2){
    assert.equal((await objectStateRef(db,path).get()).data().state,'fenced');
    await assert.rejects(grant(path),{reason:'object_fenced'});
    await grant(folder+'/safe-independent.jpg');
   }
   return {shared:false,ambiguous:false};
  }};
  const result=await handleDeletedPost(db,bucket,job,deps);
  assert.deepEqual(result.deleted,[path]);
  assert.equal((await bucket.file(path).exists())[0],false);
  assert.equal((await objectStateRef(db,path).get()).data().state,'removed');
  const retried=await handleDeletedPost(db,bucket,job,deps);
  assert.deepEqual(retried.deleted,[path]);
 }
});

test('shared and evidence-held media remain, including a reference found only after acquisition',async()=>{
 for(const mode of ['shared','after-claim','legal']){
  const {path,job}=await ownedFixture('discussion_feed','protection-'+mode,'feed');
  let reads=0;
  if(mode==='legal')await db.doc('moderation_reports/evidence').set({collection:'discussion_feed',id:job.recordId,status:'open'});
  const result=await handleDeletedPost(db,bucket,job,{...coordinated,referenceState:async()=>({shared:mode==='shared'||mode==='after-claim'&&++reads===2,ambiguous:false})});
  assert.equal(result.status,'held');
  assert.deepEqual(result.deleted,[]);
  assert.equal((await bucket.file(path).exists())[0],true);
  if(mode==='after-claim')assert.equal((await objectStateRef(db,path).get()).data().state,'fenced');
 }
});

test('a timeout after the provider removed an object is reconciled by the same exact job',async()=>{
 const {path,job}=await ownedFixture('discussion_feed','lost-response','feed');
 const storage={getFiles:(...a)=>bucket.getFiles(...a),file:name=>{
  const file=bucket.file(name);
  return {getMetadata:(...a)=>file.getMetadata(...a),delete:async options=>{
   await file.delete(options);
   throw Object.assign(Error('Synthetic response loss'),{code:503});
  }};
 }};
 const deps={...coordinated,referenceState:async()=>({shared:false,ambiguous:false})};
 await assert.rejects(handleDeletedPost(db,storage,job,deps),/post_media_retry_required/);
 assert.equal((await bucket.file(path).exists())[0],false);
 assert.equal((await objectStateRef(db,path).get()).data().state,'deleting');
 await assert.rejects(grant(path),{reason:'object_fenced'});
 const complete=await handleDeletedPost(db,bucket,job,deps);
 assert.deepEqual(complete.deleted,[path]);
 assert.equal((await objectStateRef(db,path).get()).data().state,'removed');
});

test('a provider outage leaves the object fenced and retries without freezing unrelated objects',async()=>{
 const {path,job}=await ownedFixture('work_orders','outage','work_orders');
 const storage={getFiles:(...a)=>bucket.getFiles(...a),file:name=>{
  const file=bucket.file(name);
  return {getMetadata:(...a)=>file.getMetadata(...a),delete:async()=>{
   throw Object.assign(Error('Synthetic outage'),{code:503});
  }};
 }};
 const deps={...coordinated,referenceState:async()=>({shared:false,ambiguous:false})};
 await assert.rejects(handleDeletedPost(db,storage,job,deps),/post_media_retry_required/);
 assert.equal((await bucket.file(path).exists())[0],true);
 assert.equal((await objectStateRef(db,path).get()).get('state'),'deleting');
 await assert.rejects(grant(path),{reason:'object_fenced'});
 await grant('work_orders/unrelated-during-outage.jpg');
 const complete=await handleDeletedPost(db,bucket,job,deps);
 assert.deepEqual(complete.deleted,[path]);
});

test('without complete production writer enforcement, the worker holds even a provenance-backed object',async()=>{
 const {path,job}=await ownedFixture('discussion_feed','unenforced-adapter','feed');
 const outcome=await handleDeletedPost(db,bucket,job,{...coordinated,withReferenceProtection:undefined});
 assert.equal(outcome.retained[0].reason,'concurrent_reference_protection_required');
 assert.equal((await bucket.file(path).exists())[0],true);
 assert.equal((await objectStateRef(db,path).get()).exists,false);
});

test('a frozen parent can use its own reference grant; unknown and cross-parent grants still block',async()=>{
 const now=Date.now(),own='discussion_feed/scope-test';
 const grantFor=(path,parent)=>db.runTransaction(async tx=>{
  const row=await tx.get(objectStateRef(db,path));
  reserveObjectGrant(tx,row,'reference',now+60_000,now,parent);
 });
 await grantFor('feed/scoped-release.jpg',own);
 await assert.rejects(claim(target('feed/scoped-release.jpg',{now})),{reason:'pending_reference_grant'});
 assert.equal((await claim(target('feed/scoped-release.jpg',{now,frozenParentPath:own}))).state,'fenced');
 for(const [suffix,parent] of [['mixed','discussion_feed/other'],['legacy',undefined]]){
  const path='feed/scoped-'+suffix+'.jpg';
  await grantFor(path,parent);
  await grantFor(path,own);
  await assert.rejects(claim(target(path,{now,frozenParentPath:own})),{reason:'pending_reference_grant'});
 }
});

test('attachment authorization tolerates the finalizer changing only the server upload receipt',async()=>{
 const {authorizeReferences,BUCKET}=require('./recordMediaOwnership.cjs');
 const uid='reference-finalization-author',id='reference-finalization-record';
 const parent=db.doc('marketplace_posts/'+id);
 await db.doc('security_controls/abuse_limits').set({boundMediaGrants:true},{merge:true});
 await db.doc('users/'+uid).set({approved:true,role:'resident'});
 await parent.set({userId:uid,storageDraft:false});
 const path='marketplace/finalization-race.jpg', bytes=4,contentType='image/jpeg';
 const metadata={collection:'marketplace_posts',recordId:id,uploadedBy:uid,securityVersion:'1'};
 const ticket=await issue(db,uid,{path,bytes,contentType,metadata});
 const file={bucket:BUCKET,name:path,size:String(bytes),contentType,generation:'100',metageneration:'1',
  timeCreated:new Date().toISOString(),metadata:{...metadata,quotaReservation:ticket.reservationId}};
 await db.doc('deletion_policies/media').set({
  ownerApproved:true,approvalReference:'fixture',trustedUploadsAfter:new Date(Date.now()-86_400_000),
  storageRulesSha256:require('./deletionMediaProvenance.json').storageRulesSha256,
  collections:{marketplace_posts:{action:'delete_linked_media_on_parent_deletion',reason:'fixture'}},
 },{merge:true});
 const storage={name:BUCKET,file:()=>({getMetadata:async()=>{
  assert.equal(await finalized(db,file,{bucket:BUCKET}),true);
  return [file];
 }})};
 assert.deepEqual(await authorizeReferences(db,storage,uid,{
  collection:'marketplace_posts',recordId:id,media:[{type:'image',url:'gs://'+BUCKET+'/'+path}],
 }),{authorized:true});
 assert.equal((await objectStateRef(db,path).get()).get('uploadUntil'),0);
});
