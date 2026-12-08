const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { transformSync } = require('esbuild');

const host = process.env.FIRESTORE_EMULATOR_HOST;
if (!/^127\.0\.0\.1:\d+$/.test(host || '')) throw Error('Disposable Firestore emulator required.');
const project = 'demo-townloop-december-newsletter';
const database = 'projects/' + project + '/databases/(default)/documents';
const base = 'http://' + host + '/v1/' + database;
const stamp = Symbol('serverTimestamp');

function token(uid) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  return encode({ alg: 'none', typ: 'JWT' }) + '.' + encode({ aud: project, iss: 'https://securetoken.google.com/' + project,
    sub: uid, user_id: uid, iat: now, exp: now + 3600, firebase: { sign_in_provider: 'password' } }) + '.';
}
function encodeField(value) {
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (value === null) return { nullValue: null };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encodeField) } };
  if (typeof value === 'object') return { mapValue: { fields: fields(value) } };
  if (typeof value === 'number') return { integerValue: String(value) };
  return { [typeof value + 'Value']: value };
}
const fields = data => Object.fromEntries(Object.entries(data).filter(([, value]) => value !== stamp && value !== undefined)
  .map(([key, value]) => [key, encodeField(value)]));
function decodeField(value) {
  if ('nullValue' in value) return null;
  if (value.integerValue !== undefined) return Number(value.integerValue);
  if (value.mapValue) return decodeFields(value.mapValue.fields);
  if (value.arrayValue) return (value.arrayValue.values || []).map(decodeField);
  return Object.values(value)[0];
}
const decodeFields = value => Object.fromEntries(Object.entries(value || {}).map(([k, v]) => [k, decodeField(v)]));
const get = (path, bearer = 'owner') => fetch(base + '/' + path, { headers: { Authorization: 'Bearer ' + bearer } });
const seed = async (path, data) => {
  const response = await fetch(base + '/' + path, { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: fields(data) }) });
  assert.equal(response.status, 200);
};
function client(uid) {
  const bearer = token(uid);
  const doc = (_db, ...parts) => parts.join('/');
  const headers = { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' };
  const request = (method, body) => fetch(base + ':' + method, { method: 'POST', headers, body: JSON.stringify(body) });
  const read = async path => {
    const response = await get(path, bearer);
    if (response.status === 404) return { exists: () => false, data: () => undefined, precondition: { exists: false } };
    assert.equal(response.status, 200);
    const data = await response.json();
    return { exists: () => true, data: () => decodeFields(data.fields), precondition: { updateTime: data.updateTime } };
  };
  async function runTransaction(_db, perform) {
    const writes = [];
    const save = (path, data, update) => {
      const transforms = Object.entries(data).filter(([, value]) => value === stamp).map(([fieldPath]) => ({ fieldPath, setToServerValue: 'REQUEST_TIME' }));
      writes.push({ update: { name: database + '/' + path, fields: fields(data) }, ...(update ? {
        currentDocument: { exists: true }, updateMask: { fieldPaths: Object.keys(fields(data)) }
      } : {}), ...(transforms.length ? { updateTransforms: transforms } : {}) });
    };
    // Match the mobile SDK's optimistic reads: commit all writes with the
    // read-version preconditions, so a competing publication cannot win twice.
    const readVersions = new Map();
    await perform({
      async get(path) {
        const snap = await read(path);
        readVersions.set(database + '/' + path, snap.precondition);
        return snap;
      },
      set: (path, data) => save(path, data, false),
      update: (path, data) => save(path, data, true),
      delete: path => writes.push({ delete: database + '/' + path }),
    });
    if (!writes.length) return;
    for (const write of writes) {
      const name = write.update?.name || write.delete;
      if (readVersions.has(name)) {
        write.currentDocument = readVersions.get(name);
        readVersions.delete(name);
      }
    }
    for (const [verify, currentDocument] of readVersions) writes.push({ verify, currentDocument });
    const result = await request('commit', { writes });
    if (!result.ok) throw Error('Firestore HTTP ' + result.status + ' ' + (await result.json()).error?.message);

  }
  function load(filename) {
    const code = transformSync(readFileSync(filename, 'utf8'), { loader: 'ts', format: 'cjs' }).code;
    const module = { exports: {} };
    const imports = {
      'firebase/firestore': { doc, collection: doc, runTransaction, serverTimestamp: () => stamp,
        getDoc: read, getDocFromServer: read,
        getDocsFromServer: async path => {
          const result = await get(path, bearer);
          assert.equal(result.status, 200);
          const docs = ((await result.json()).documents || []).map(d => ({ ref: d.name.slice(database.length + 1) }));
          return { docs, size: docs.length };
        },
        deleteDoc: path => runTransaction({}, tx => tx.delete(path)),
        writeBatch: () => {
          const refs = [];
          return { delete: path => refs.push(path), commit: () => runTransaction({}, tx => refs.forEach(path => tx.delete(path))) };
        },
        setDoc: (path, data) => runTransaction({}, tx => tx.set(path, data)),
      },
      'firebase/storage': { ref: (_storage, path) => path, deleteObject: async () => {
        throw Object.assign(Error('disposable Firestore PDF'), { code: 'storage/object-not-found' });
      }},
      '../../../src/utils/permissions': { canManageNewsletter: profile => ['admin','vip'].includes(profile.role) },
      './actions': { approvedUser: async () => ({ id: uid }) },
      '../lib/firebase': { auth: { currentUser: { uid } } },
      './pdfTransfer': { PDF_PREFIX: 'data:application/pdf;base64,', PDF_CHUNK_BYTES: 480 * 1024 },
      './firestorePdf': { pdfId: value => value, pdfReceipts: async id => ['december-fixture','vip-fixture','no-ai-fixture','race-admin','race-vip'].includes(id) ? [{ index: 0, sha256: 'f'.repeat(64), totalChunks: 1, totalSize: 44 }] : [] },
      './model': filename.endsWith('/model.ts') ? {} : { ...load('native/src/news/model.ts'), editionKey: data => data?.id || '' },
    };
    new Function('require', 'module', 'exports', code)(name => imports[name] || {}, module, module.exports);
    return module.exports;
  }
  return { load, runTransaction };
}
const uploaded = { id: 'december-fixture', uploadState: 'uploaded', uploadedBy: 'manager', editionTitle: 'December',
  monthEdition: 'December 2026', sourceBytes: 12, totalChunks: 1, totalSize: 44, pdfUrl: 'firestore:december-fixture', fileUrl: 'firestore:december-fixture', hasFirestoreBlob: true, uploadBudgetId: 'retained-ticket' };
test.before(async () => {
  const rules = readFileSync(process.env.TOWNLOOP_LIVE_RULES || 'firestore.rules', 'utf8');
  const installed = await fetch('http://' + host + '/emulator/v1/projects/' + project + ':securityRules', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content: rules }] } }),
  });
  assert.equal(installed.status, 200);
  await Promise.all([
    seed('users/manager', { role: 'admin', approved: true }),
    seed('users/vip', { role: 'vip', approved: true }),
    seed('users/crew', { role: 'crew', approved: true }),
    seed('users/resident', { role: 'resident', approved: true, name: 'Disposable Resident', email: 'resident@example.test' }),
    seed('security_controls/abuse_limits', { enforceWrites: true }),
    seed('newsletters/december-fixture', { ...uploaded, draftActivityAt: new Date('2026-12-08T17:07:49Z') }),
    seed('newsletters/current', { id: 'november-fixture', uploadState: 'published' }),
  ]);
});
test('live rules reject the old draftActivityAt heartbeat, but permit the native heartbeat on retained drafts', async () => {
  const manager = client('manager');
  await assert.rejects(manager.runTransaction({}, tx => tx.update('newsletters/december-fixture', { draftActivityAt: stamp })), /HTTP 403/);
  await manager.load('native/src/news/discard.ts').touchNewsletterDraft('december-fixture');
  const { fields: draft } = await (await get('newsletters/december-fixture')).json();
  assert.ok(draft.updatedAt.timestampValue);
  assert.equal(draft.uploadState.stringValue, 'uploaded');
  await assert.rejects(client('resident').load('native/src/news/discard.ts').touchNewsletterDraft('december-fixture'), /HTTP 403/);
  assert.equal((await (await get('newsletters/current')).json()).fields.id.stringValue, 'november-fixture');
});
test('the original replacement write is rejected and cannot publish either pointer or reviewed content', async () => {
  await assert.rejects(client('manager').runTransaction({}, tx => {
    tx.set('community_highlights/blocked-with-draft', { title: 'A reviewed story' });
    tx.set('newsletters/december-fixture', { ...uploaded, uploadState: 'published', updatedAt: stamp });
    tx.set('newsletters/current', { ...uploaded, uploadState: 'published' });
  }), /HTTP 403/);
  assert.equal((await (await get('newsletters/current')).json()).fields.id.stringValue, 'november-fixture');
  assert.equal((await get('community_highlights/blocked-with-draft')).status, 404);
});

test('a verified upload can publish only through the explicit atomic publish call', async () => {
  const metadata = { ...uploaded, retainedAt: '2026-12-08T00:00:00Z', partial: false, discardPending: false, confirmedChunks: 1 };
  const managerClient = client('manager');
  const { analysisItems } = managerClient.load('native/src/news/analysisModel.ts');
  const items = analysisItems({ sourceModel: 'fixture',
    rsvp_events: [{ title: 'Reviewed event', month: 'DEC', day: '20', deadline: 'RSVP by Dec 18', sourcePage: 2 }],
    pinned_highlights: [{ title: 'Reviewed notice', summary: 'Reviewed item', sourcePage: 3 }],
  }, metadata);
  const event = items[0], story = items[1];
  for (let i = 1; i < 4; i++) items.push({ ...event, id: 'additional-event-' + i });
  for (let i = 1; i < 23; i++) items.push({ ...story, id: 'additional-highlight-' + i });
  assert.equal(items.length, 27);
  const manager = managerClient.load('native/src/news/edition.ts');
  await assert.rejects(client('resident').load('native/src/news/edition.ts').finishEdition(metadata, 'november-fixture', items), /uploader/);
  assert.equal((await (await get('newsletters/current')).json()).fields.id.stringValue, 'november-fixture');
  for (const item of items) assert.equal((await get(item.collection + '/' + item.id)).status, 404);
  await assert.rejects(manager.finishEdition({ ...metadata, id: 'incomplete' }, 'november-fixture', items), /full PDF/);
  await manager.finishEdition(metadata, 'november-fixture', items);
  const pointer = (await (await get('newsletters/current')).json()).fields;
  assert.equal(pointer.id.stringValue, uploaded.id);
  assert.equal(pointer.retainedAt, undefined);
  const draft = (await (await get('newsletters/december-fixture')).json()).fields;
  assert.equal(draft.uploadBudgetId.stringValue, uploaded.uploadBudgetId);
  assert.equal(draft.totalChunks.integerValue, '1');
  assert.equal(draft.draftActivityAt.timestampValue, '2026-12-08T17:07:49Z');
  assert.equal(pointer.draftActivityAt, undefined);
  for (const item of items) assert.equal((await get(item.collection + '/' + item.id)).status, 200);
});

test('VIP can publish the complete reviewed PDF, repeat safely and replace the previous edition', async () => {
  const id = 'vip-fixture';
  const fixture = { ...uploaded, id, uploadedBy: 'vip', pdfUrl: 'firestore:'+id, fileUrl: 'firestore:'+id };
  await seed('newsletters/'+id, { ...fixture, draftActivityAt: new Date('2026-12-08T17:07:49Z') });
  const c = client('vip');
  const items = c.load('native/src/news/analysisModel.ts').analysisItems({
    rsvp_events: Array.from({length:4}, (_, i) => ({title:'VIP event '+i, month:'DEC', day:20+i, deadline:'RSVP by December 18'})),
    pinned_highlights: Array.from({length:23}, (_, i) => ({title:'VIP highlight '+i, summary:'Reviewed fixture text'})),
  }, fixture);
  const lib = c.load('native/src/news/edition.ts');
  await assert.rejects(lib.finishEdition(fixture, 'stale-pointer', items), /Another administrator/);
  await lib.finishEdition(fixture, 'december-fixture', items);
  await lib.finishEdition(fixture, 'december-fixture', items);
  const pointer = (await (await get('newsletters/current', token('resident'))).json()).fields;
  assert.equal(pointer.id.stringValue, id);
  assert.equal((await (await get('newsletters/december-fixture')).json()).fields.uploadState.stringValue,'published');
  const event = items.find(item => item.collection === 'community_events');
  assert.equal((await get(event.collection+'/'+event.id, token('resident'))).status, 200);
  const resident = client('resident').load('native/src/news/actions.ts');
  await resident.setRsvp({id:event.id, userRsvp:false});
  assert.equal((await (await get(event.collection+'/'+event.id)).json()).fields.attendeesCount.integerValue,'1');
  await resident.setRsvp({id:event.id, userRsvp:true});
  assert.equal((await (await get(event.collection+'/'+event.id)).json()).fields.attendeesCount.integerValue,'0');
});

test('approved Admin and VIP manage events and highlights, while resident and crew writes fail at the rules', async () => {
  const event = { title:'A manual event', month:'DEC', day:'20', description:'Example', spotsLeft:null };
  const highlight = { title:'A manual story', category:'Facility Update', authorLabel:'Office', description:'Example' };
  for (const uid of ['manager','vip']) {
    const actions = client(uid).load('native/src/news/actions.ts');
    await actions.saveEvent('event-'+uid,event,false);
    await actions.saveEvent('event-'+uid,{...event,title:'Edited event'},true);
    const storyId='story-'+uid;
    await actions.saveHighlight(storyId,highlight);
    await seed('community_highlights/'+storyId,{...highlight,isAiExtracted:true,newsletterId:'vip-fixture',summary:'Old summary'});
    await actions.saveHighlight(storyId,{...highlight,description:'Edited story'},true);
    const desc=(await (await get('community_highlights/'+storyId)).json()).fields;
    assert.equal(desc.newsletterId.stringValue,'vip-fixture');
    assert.equal(desc.summary.stringValue,'Edited story');
    await actions.removeNewsItem('community_events','event-'+uid);
    await actions.removeNewsItem('community_highlights',storyId);
  }
  await seed('community_events/protected-fixture',event);
  await seed('community_highlights/protected-fixture',highlight);
  for (const uid of ['resident','crew']) {
    const c=client(uid);
    for (const collection of ['community_events','community_highlights']) {
      const path=collection+'/protected-fixture';
      await assert.rejects(c.runTransaction({},tx=>tx.update(path,{title:'Unauthorized edit'})),/HTTP 403/);
      await assert.rejects(c.runTransaction({},tx=>tx.delete(path)),/HTTP 403/);
    }
    for (const [collection,data] of [['community_events',event],['community_highlights',highlight],['newsletters',{...uploaded,uploadState:'published'}]]) {
      await assert.rejects(c.runTransaction({},tx => tx.set(collection+'/forbidden-'+uid, data)),/HTTP 403/);
    }
    await assert.rejects(c.runTransaction({},tx=>tx.update('newsletters/current',{isRemoved:true})),/HTTP 403/);
  }
});

test('AI-off publication works and authorized managers can remove the eligible edition', async () => {
  const id='no-ai-fixture', fixture={...uploaded,id,pdfUrl:'firestore:'+id,fileUrl:'firestore:'+id};
  await seed('newsletters/'+id,fixture);
  const admin=client('manager').load('native/src/news/edition.ts');
  await admin.finishEdition(fixture,'vip-fixture');
  const expected={...fixture,uploadState:'published'};
  const vip=client('vip').load('native/src/news/edition.ts');
  await vip.removeEdition(expected);
  assert.equal((await (await get('newsletters/current')).json()).fields.isRemoved.booleanValue,true);
  assert.equal((await get('newsletters/'+id)).status,404);
  assert.equal((await get('newsletters/vip-fixture')).status,200);
});

test('concurrent Admin and VIP publication from one pointer commits at most one edition', async () => {
  const fixtures = [['race-admin','manager'],['race-vip','vip']].map(([id,uploader]) => ({
    ...uploaded, id, uploadedBy:uploader, pdfUrl:'firestore:'+id, fileUrl:'firestore:'+id,
  }));
  await Promise.all(fixtures.map(fixture => seed('newsletters/'+fixture.id, fixture)));
  const outcomes = await Promise.allSettled(fixtures.map(fixture =>
    client(fixture.uploadedBy).load('native/src/news/edition.ts').finishEdition(fixture, 'no-ai-fixture')));
  assert.equal(outcomes.filter(outcome => outcome.status==='fulfilled').length,1);
  const states = await Promise.all(fixtures.map(async fixture =>
    (await (await get('newsletters/'+fixture.id)).json()).fields.uploadState.stringValue));
  assert.deepEqual(states.sort(),['published','uploaded']);
});
