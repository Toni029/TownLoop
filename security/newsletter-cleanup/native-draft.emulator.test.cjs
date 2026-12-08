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
const encodeField = value => value === null ? { nullValue: null } :
  Array.isArray(value) ? { arrayValue: { values: value.map(encodeField) } } :
  typeof value === 'number' ? { integerValue: String(value) } : { [typeof value + 'Value']: value };
const fields = data => Object.fromEntries(Object.entries(data).filter(([, value]) => value !== stamp)
  .map(([key, value]) => [key, encodeField(value)]));
const get = (path, bearer = 'owner') => fetch(base + '/' + path, { headers: { Authorization: 'Bearer ' + bearer } });
const seed = async (path, data) => {
  const response = await fetch(base + '/' + path, { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: fields(data) }) });
  assert.equal(response.status, 200);
};
function client(uid) {
  const bearer = token(uid);
  async function runTransaction(_db, perform) {
    const writes = [];
    const save = (path, data, update) => {
      const transforms = Object.entries(data).filter(([, value]) => value === stamp).map(([fieldPath]) => ({ fieldPath, setToServerValue: 'REQUEST_TIME' }));
      writes.push({ update: { name: database + '/' + path, fields: fields(data) }, ...(update ? {
        currentDocument: { exists: true }, updateMask: { fieldPaths: Object.keys(fields(data)) }
      } : {}), ...(transforms.length ? { updateTransforms: transforms } : {}) });
    };
    await perform({
      async get(path) {
        const response = await get(path, bearer);
        if (response.status === 404) return { exists: () => false, data: () => undefined };
        assert.equal(response.status, 200);
        const data = await response.json();
        return { exists: () => true, data: () => Object.fromEntries(Object.entries(data.fields || {}).map(([key, value]) => [key, value.integerValue !== undefined ? Number(value.integerValue) : Object.values(value)[0]])) };
      },
      set: (path, data) => save(path, data, false),
      update: (path, data) => save(path, data, true),
    });
    if (!writes.length) return;
    const result = await fetch(base + ':commit', { method: 'POST', headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' }, body: JSON.stringify({ writes }) });
    if (!result.ok) throw Error('Firestore HTTP ' + result.status);
  }
  function load(filename) {
    const code = transformSync(readFileSync(filename, 'utf8'), { loader: 'ts', format: 'cjs' }).code;
    const module = { exports: {} };
    const imports = {
      'firebase/firestore': { doc: (_db, ...parts) => parts.join('/'), runTransaction, serverTimestamp: () => stamp },
      './actions': { approvedUser: async () => ({ id: uid }) },
      '../lib/firebase': { auth: { currentUser: { uid } } },
      './pdfTransfer': { PDF_PREFIX: 'data:application/pdf;base64,', PDF_CHUNK_BYTES: 480 * 1024 },
      './firestorePdf': { pdfId: value => value, pdfReceipts: async id => ['december-fixture', 'without-ai'].includes(id) ? [{ index: 0, sha256: 'f'.repeat(64), totalChunks: 1, totalSize: 44 }] : [] },
      './model': { editionKey: data => data?.id || '' },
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
    seed('users/resident', { role: 'resident', approved: true }),
    seed('security_controls/abuse_limits', { enforceWrites: true }),
    seed('newsletters/december-fixture', uploaded),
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
test('a verified upload can publish only through the explicit atomic publish call', async () => {
  const metadata = { ...uploaded, retainedAt: '2026-12-08T00:00:00Z', partial: false, discardPending: false, confirmedChunks: 1 };
  const managerClient = client('manager');
  const { analysisItems } = managerClient.load('native/src/news/analysisModel.ts');
  const items = analysisItems({ sourceModel: 'fixture',
    rsvp_events: [{ title: 'Reviewed event', month: 'DEC', day: '20', deadline: 'RSVP by Dec 18', sourcePage: 2 }],
    pinned_highlights: [{ title: 'Reviewed notice', summary: 'Reviewed item', sourcePage: 3 }],
  }, metadata);
  assert.equal(items.length, 2);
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
  for (const item of items) assert.equal((await get(item.collection + '/' + item.id)).status, 200);
});

test('AI-off publication replaces the reviewed pointer without creating synthetic events', async () => {
  const edition = { ...uploaded, id: 'without-ai', pdfUrl: 'firestore:without-ai', fileUrl: 'firestore:without-ai' };
  await seed('newsletters/without-ai', edition);
  const manager = client('manager').load('native/src/news/edition.ts');
  await assert.rejects(manager.finishEdition(edition, 'stale-pointer'), /administrator changed/);
  assert.equal((await (await get('newsletters/current')).json()).fields.id.stringValue, 'december-fixture');
  await manager.finishEdition(edition, 'december-fixture');
  await manager.finishEdition(edition, 'december-fixture');
  assert.equal((await (await get('newsletters/current')).json()).fields.id.stringValue, 'without-ai');
  assert.equal((await (await get('newsletters/december-fixture')).json()).fields.uploadState.stringValue, 'published');
});
