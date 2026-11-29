const { test } = require('node:test');
const assert = require('node:assert/strict');
const { eligible, deleteIfExpired, RETENTION_MS } = require('./retention.cjs');
const now = Date.now();
const old = { status: 'Done', retentionVersion: 1, completedAt: { toMillis: () => now - RETENTION_MS } };
test('retention respects exact 30-day boundary, reopening, and historical opt-out', () => {
  assert.equal(eligible(old, now), true);
  assert.equal(eligible(old, now - 1), false);
  assert.equal(eligible({ ...old, status: 'In Progress' }, now), false);
  assert.equal(eligible({ ...old, retentionVersion: undefined }, now), false);
  assert.equal(eligible({ ...old, completedAt: new Date(0).toISOString() }, now), false);
  assert.equal(eligible({ ...old, completedAt: { toMillis: () => now } }, now), false);
});
test('retention never deletes an eligible record when secure removal dependencies are unavailable', async () => {
  const row = data => ({path:'work_orders/test',id:'test',get:async()=>({exists:!!data,data:()=>data})});
  await assert.rejects(deleteIfExpired({},row(old),now),/secure_retention_dependencies_required/);
  assert.equal(await deleteIfExpired({},row(undefined),now),false);
  assert.equal(await deleteIfExpired({},row({...old,status:'In Progress'}),now),false);
  for(const hold of [{legalHold:true},{evidenceHold:{by:'fixture'}},{retentionUntil:{toMillis:()=>now+1}}])
    assert.equal(await deleteIfExpired({},row({...old,...hold}),now),false);
});
