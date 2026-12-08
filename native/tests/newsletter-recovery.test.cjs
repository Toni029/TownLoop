const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('../node_modules/typescript');
function load(name,modules,extra={}){modules={'../lib/appCheck':{appCheckHeaders:async()=>({})},'../../newsletter-api.json':{url:''},'expo-crypto':{CryptoDigestAlgorithm:{SHA256:'SHA-256'},digestStringAsync:async(_,s)=>require('crypto').createHash('sha256').update(s).digest('hex')},...modules};modules['react-native']={AppState:{currentState:'active'},...(modules['react-native']||{})};const m={exports:{}};const code=ts.transpileModule(fs.readFileSync('native/src/news/'+name,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;new Function('require','module','exports',...Object.keys(extra),code)(id=>modules[id],m,m.exports,...Object.values(extra));return m.exports;}
const auth={currentUser:{uid:'manager',getIdToken:async()=> 'fixture-id-token'}};
test('analysis rejects missing URL before any PDF read or upload',async()=>{
 const api=load('api.ts',{'../lib/firebase':{auth},'./actions':{approvedUser:async()=>({id:'manager'})},'react-native':{Platform:{OS:'android'}}},{process:{env:{}},fetch:()=>{throw Error('unexpected request');}});
 await assert.rejects(api.preflightAnalysis(42*1024*1024),/HTTPS.*service|service.*configured/i);
});
test('preflight rejects website HTML, wrong database, unavailable Gemini and size over the declared limit',async()=>{
 for(const body of [null,{service:'townloop-newsletter',projectId:'cc-livingcommunity-app',database:'website',version:1,configured:true,maxPdfBytes:50000000},{service:'townloop-newsletter',projectId:'cc-livingcommunity-app',database:'(default)',version:1,configured:false,maxPdfBytes:50000000},{service:'townloop-newsletter',projectId:'cc-livingcommunity-app',database:'(default)',version:1,configured:true,maxPdfBytes:32*1024*1024}]){
 const api=load('api.ts',{'../../newsletter-api.json':{url:'https://api.example.test'},'../lib/firebase':{auth},'./actions':{approvedUser:async()=>({id:'manager'})},'react-native':{Platform:{OS:'android'}}},{process:{env:{EXPO_PUBLIC_TOWNLOOP_API_URL:'https://api.example.test'}},fetch:async()=>({ok:true,json:async()=>body})});await assert.rejects(api.preflightAnalysis(42*1024*1024));}
});
test('direct PDF commit uses Firebase identity/rules, exact paths, transforms and bounded payload; no service key',async()=>{
 const requests=[];const rest=load('firestorePdf.ts',{'../lib/firebase':{auth},'../../firebase-config.json':{projectId:'cc-livingcommunity-app'},'./pdfTransfer':{PDF_PREFIX:'data:application/pdf;base64,'}},{fetch:async(url,opts)=>{requests.push({url,opts});return {ok:true,json:async()=>({writeResults:[{}]})};}});
 await rest.commitPdfChunks('draft-1',[{index:0,data:'data:application/pdf;base64,JVBERi0=',bytes:5}],1,34);
 assert.match(requests[0].url,/databases\/\(default\)\/documents:commit$/);assert.equal(requests[0].opts.headers.Authorization,'Bearer fixture-id-token');const body=JSON.parse(requests[0].opts.body);assert.match(body.writes[0].update.name,/newsletters\/draft-1\/chunks\/0$/);assert.equal(body.writes[0].update.fields.data.stringValue,'data:application/pdf;base64,JVBERi0=');assert.equal(body.writes[0].updateTransforms[0].setToServerValue,'REQUEST_TIME');
 await assert.rejects(rest.commitPdfChunks('../unsafe',[],0,0));
});
test('analysis sends only the current upload ID and never re-reads or retransmits the PDF',async()=>{
 const requests=[];const helper=load('analysisJobs.ts',{'./api':load('api.ts',{'../lib/firebase':{auth},'react-native':{Platform:{OS:'android'}}},{process:{env:{}}}),'../lib/firebase':{auth}},{fetch:async(url,options)=>{requests.push({url,options});return {ok:true,json:async()=>({jobId:'a'.repeat(64),state:'succeeded',result:{rsvp_events:[],pinned_highlights:[]}})};}});
 const api=load('ai.ts',{'./analysisJobs':helper,'./api':{preflightAnalysis:async()=> 'https://api.example.test'},'firebase/firestore':{},'../lib/firebase':{auth},'./actions':{approvedUser:async()=>({id:'manager'})},'./edition':{activeEdition:async()=>{}},'./model':{},'./analysisModel':{analysisItems:()=>[]}});
 await api.analyzeNewsletter({id:'retained',fileName:'newsletter.pdf'},true);await api.analyzeNewsletter({id:'retained'},true);
 assert.equal(requests.length,2);for(const r of requests){assert.match(r.url,/native\/analysis-jobs$/);const body=JSON.parse(r.options.body);assert.equal(body.newsletterId,'retained');assert.equal(body.isNewUpload,true);assert.equal('base64Data' in body,false);assert.ok(r.options.body.length<500);}
});
test('Android/iOS default configuration resolves the prepared Firebase endpoint without a public API key',()=>{
 const backend=JSON.parse(fs.readFileSync('native/newsletter-api.json','utf8'));
 for(const platform of ['android','ios']){const api=load('api.ts',{'../../newsletter-api.json':backend,'../lib/firebase':{auth},'./actions':{},'react-native':{Platform:{OS:platform}}},{process:{env:{}}});assert.equal(api.analysisServiceUrl(),'https://us-central1-cc-livingcommunity-app.cloudfunctions.net/newsletterApi');}
 assert.deepEqual(Object.keys(backend).sort(),['deploymentStatus','fallbackUrl','functionName','projectId','url']);
});



test('native analysis ignores misspelled or untrusted environment endpoints in favor of the verified Firebase URL',()=>{
 const backend=JSON.parse(fs.readFileSync('native/newsletter-api.json','utf8'));
 for(const platform of ['android','ios'])for(const override of ['https://us-centrall-cc-livingcommunity-app.cloudfunctions.net/newsletterApi','https://untrusted.example']){
 const api=load('api.ts',{'../../newsletter-api.json':backend,'../lib/firebase':{auth},'./actions':{},'react-native':{Platform:{OS:platform}}},{process:{env:{EXPO_PUBLIC_TOWNLOOP_API_URL:override}}});
 assert.equal(api.analysisServiceUrl(),backend.url);
 }
});
test('DNS failure retries only through the verified alternate service; HTTP authorization denial never falls back',async()=>{
 const backend=JSON.parse(fs.readFileSync('native/newsletter-api.json','utf8'));
 const api=load('api.ts',{'../../newsletter-api.json':backend,'../lib/firebase':{auth},'./actions':{},'react-native':{Platform:{OS:'android'}}},{process:{env:{}}});
 const calls=[],init={method:'POST',headers:{Authorization:'Bearer fixture'},body:'{"newsletterId":"retained"}'};
 const result=await api.newsletterFetch(backend.url+'/api/newsletter/native/analysis-jobs',init,async(url,options)=>{calls.push({url,options});if(calls.length===1)throw Error('UnknownHostException');return {status:200};});
 assert.equal(result.status,200);assert.equal(calls.length,2);assert.equal(calls[1].url,backend.fallbackUrl+'/api/newsletter/native/analysis-jobs');assert.equal(calls[1].options.body,init.body);
 calls.length=0;const denied=await api.newsletterFetch(backend.url+'/api/newsletter/native/capabilities',{},async url=>{calls.push(url);return {status:403};});assert.equal(denied.status,403);assert.equal(calls.length,1);
 const controller=new AbortController();controller.abort();await assert.rejects(api.newsletterFetch(backend.url+'/api/newsletter/native/capabilities',{signal:controller.signal},async()=>{throw Error('aborted');}));
});
test('preflight refreshes one expired token, while real Admin/VIP denials remain denials',async()=>{
 const backend=JSON.parse(fs.readFileSync('native/newsletter-api.json','utf8')),refreshes=[],checks=[],headers=[];
 const session={currentUser:{uid:'manager',getIdToken:async force=>{refreshes.push(force);return force?'fresh-token':'old-token';}}};
 const body={service:'townloop-newsletter',projectId:'cc-livingcommunity-app',database:'(default)',version:1,configured:true,maxPdfBytes:64*1048576,analysisJobsVersion:1};
 let calls=0,denied=false;
 const api=load('api.ts',{'../../newsletter-api.json':backend,'../lib/firebase':{auth:session},'./actions':{approvedUser:async(...args)=>{checks.push(args);return {id:'manager'};}},'react-native':{Platform:{OS:'android'}}},{process:{env:{}},fetch:async(_url,init)=>{headers.push(new Headers(init.headers).get('Authorization'));calls++;const status=denied?403:calls===1?401:200;return {status,ok:status===200,json:async()=>body};}});
 assert.equal(await api.preflightAnalysis(42*1048576,true),backend.url);assert.deepEqual(checks[0],[true,true]);assert.deepEqual(headers,['Bearer old-token','Bearer fresh-token']);assert.equal(refreshes.filter(x=>x===true).length,1);
 denied=true;const before=calls;await assert.rejects(api.preflightAnalysis(),/authorized/);assert.equal(calls-before,1);
});
test('a network failure cannot replay the previous account’s token after an account change',async()=>{
 const backend=JSON.parse(fs.readFileSync('native/newsletter-api.json','utf8')),session={currentUser:{uid:'first'}};
 const api=load('api.ts',{'../../newsletter-api.json':backend,'../lib/firebase':{auth:session},'./actions':{},'react-native':{Platform:{OS:'android'}}},{process:{env:{}}});
 let calls=0;await assert.rejects(api.newsletterFetch(backend.url+'/api/newsletter/native/capabilities',{},async()=>{calls++;session.currentUser={uid:'second'};throw Error('UnknownHostException');}),/account changed/);assert.equal(calls,1);
});

test('account switch during App Check preparation prevents dispatching a stale newsletter credential',async()=>{
 const backend=JSON.parse(fs.readFileSync('native/newsletter-api.json','utf8')),session={currentUser:{uid:'first'}};
 const appCheckHeaders=async()=>{session.currentUser={uid:'second'};return {};};
 const api=load('api.ts',{'../../newsletter-api.json':backend,'../lib/appCheck':{appCheckHeaders},'../lib/firebase':{auth:session},'./actions':{},'react-native':{Platform:{OS:'android'}}},{process:{env:{}}});
 let requests=0;
 await assert.rejects(api.newsletterFetch(backend.url+'/api/newsletter/native/analysis-jobs',{method:'POST',headers:{Authorization:'Bearer fixture'}},async()=>{requests++;return {ok:true};}),/account changed/);
 assert.equal(requests,0);
 session.currentUser={uid:'first',getIdToken:async()=> 'fixture'};
 const pdf=load('firestorePdf.ts',{'../lib/firebase':{auth:session},'../../firebase-config.json':{projectId:'fixture'},'../lib/appCheck':{appCheckHeaders}},{fetch:async()=>{requests++;return {ok:true,json:async()=>({})};}});
 await assert.rejects(pdf.pdfRequest(':commit',{method:'POST'}),/account changed/);
 assert.equal(requests,0);
});
