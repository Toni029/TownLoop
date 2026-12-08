const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { transformSync } = require('esbuild');

function harness() {
  const cache = 'file:///cache';
  const copies = new Map();
  const requests = [];
  const account = { currentUser: { uid: 'admin' } };
  let pick;
  const calls = [];
  class File {
    constructor(...parts) { this.uri = parts.map(part => part.uri || part).join('/'); }
    get exists() { return copies.has(this.uri); }
    get size() { return copies.get(this.uri)?.length || 0; }
    delete() { copies.delete(this.uri); }
  }
  class Directory extends File {
    get exists() { return [...copies.keys()].some(key => key.startsWith(this.uri + '/')); }
    delete() { for (const key of copies.keys()) if (key.startsWith(this.uri + '/')) copies.delete(key); }
  }
  const files = {
    readDirectoryAsync: async () => [...copies.keys()].map(x => x.slice(cache.length + 1)).filter(x => !x.includes('/')),
    deleteAsync: async uri => { copies.delete(uri); },
    moveAsync: async ({ from, to }) => { copies.set(to, copies.get(from)); copies.delete(from); },
    readAsStringAsync: async (uri, { position, length }) => {
      const data = copies.get(uri);
      return data.subarray(position, length === undefined ? undefined : position + length).toString('base64');
    },
    EncodingType: { Base64: 'base64' },
  };
  const modules = {
    'expo-file-system/legacy': files,
    'expo-file-system': { Directory, File, Paths: { cache: { uri: cache } } },
    'react-native': { Platform: { OS: 'android' } },
    'expo-document-picker': { async getDocumentAsync(options) { calls.push(options); return pick(); } },
    '../lib/firebase': { auth: account },
    '../localData/privateMediaCache': { accountMediaPrefix: uid => 'townloop-private-' + uid.length + '_' + uid + '-' },
    './edition': { MAX_PDF_BYTES: 1024, MAX_PDF_MB: 0.001 },
  };
  function load(name) {
    const m = { exports: {} };
    const source = fs.readFileSync('native/src/news/' + name + '.ts', 'utf8');
    new Function('module', 'exports', 'require', transformSync(source, { loader: 'ts', format: 'cjs' }).code)
      (m, m.exports, key => { requests.push(key); return modules[key] || {}; });
    return m.exports;
  }
  const uploadCache = modules['./uploadCache'] = load('uploadCache');
  return { account, calls, copies, uploadCache, picker: load('files'), setPicker: fn => { pick = fn; } };
}
const chosen = uri => ({ canceled: false, assets: [{ uri, name: 'fixture.pdf' }] });
test('Android providers with generic MIME types can be selected and cancellation releases the picker lock', async () => {
  const fixture = harness();
  let release;
  fixture.setPicker(() => new Promise(resolve => { release = resolve; }));
  const first = fixture.picker.pickPdf();
  assert.equal(await fixture.picker.pickPdf(), null);
  assert.equal(fixture.calls.length, 1);
  assert.deepEqual(fixture.calls[0], { type: '*/*', copyToCacheDirectory: true, multiple: false });
  release({ canceled: true });
  assert.equal(await first, null);
  const uri = 'file:///cache/DocumentPicker/generic.bin';
  fixture.copies.set(uri, Buffer.from('%PDF-1.7 fixture'));
  fixture.setPicker(async () => chosen(uri));
  const valid = await fixture.picker.pickPdf();
  assert.equal(valid.name, 'fixture.pdf');
  assert.equal(valid.size, 16);
  assert.equal(fixture.copies.has(uri), false);
  assert.equal(fixture.copies.has(valid.identity), true);
  valid.dispose();
  assert.equal(fixture.copies.has(valid.identity), false);
});
test('invalid copies are removed and startup cleanup leaves active files and published caches alone', async () => {
  const fixture = harness();
  const uri = 'file:///cache/DocumentPicker/bad.pdf';
  fixture.copies.set(uri, Buffer.from('not a PDF'));
  fixture.setPicker(async () => chosen(uri));
  await assert.rejects(fixture.picker.pickPdf(), /valid PDF/);
  assert.equal(fixture.copies.has(uri), false);
  const active = 'file:///cache/townloop-private-5_admin-newsletter-upload-123-on.pdf';
  const abandoned = 'file:///cache/townloop-private-5_admin-newsletter-upload-124-off.pdf';
  const published = 'file:///cache/townloop-private-5_admin-newsletter-123-ok.pdf';
  [active, abandoned, published].forEach(path => fixture.copies.set(path, Buffer.from('%PDF-1.7 saved')));
  fixture.uploadCache.activeUploadCopies.add(active);
  await fixture.uploadCache.removeAbandonedNewsletterCopies();
  assert.deepEqual([...fixture.copies.keys()], [active, published]);
});
test('the upload screen starts empty and contains no automatic draft discovery', () => {
  const code = fs.readFileSync('native/src/news/UploadEdition.tsx','utf8');
  assert.match(code,/useState\(\(\) => newNewsId\("newsletters"\)\)/);
  assert.match(code,/\[file, setFile\] = useState<PickedPdf \| null>\(null\)/);
  assert.doesNotMatch(code,/resume an uploaded PDF|retainedEditions|findNewsletterAnalysis/i);
});
