const {assertReferencedObjectsWritable}=require('./mediaObjectCoordination.cjs');
const {assertReferenceWritesAllowed}=require('./referenceWriteBarrier.cjs');
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { getAuth } = require('firebase-admin/auth');
const { getApps, initializeApp } = require('firebase-admin/app');
if (!getApps().length) initializeApp();
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { approved, manager, id, reportInput, reportKey, followupReportKey, reportTarget } = require('./safetyPolicy.cjs');
const database = process.env.TOWNLOOP_FIRESTORE_DATABASE_ID || '(default)';
const options = { region: 'us-central1', maxInstances: 2, timeoutSeconds: 60 };
async function actor(request, needManager = false) {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Please sign in.');
  const token = request.rawRequest.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
  try { if (!token || (await getAuth().verifyIdToken(token, true)).uid !== request.auth.uid) throw Error(); }
  catch { throw new HttpsError('unauthenticated', 'Please sign in again.'); }
  const db = getFirestore(database), uid = request.auth.uid;
  const data = (await db.doc(`users/${uid}`).get()).data();
  if (!(needManager ? manager(data) : approved(data))) throw new HttpsError('permission-denied', 'An approved account with the required role is needed.');
  return { db, uid };
}
function validated(action) { try { return action(); } catch (e) { throw new HttpsError('invalid-argument', e.message); } }
async function checkMediaReferences(tx,db,data){
  try { await assertReferencedObjectsWritable(tx,db,data); }
  catch(error){
    if(error.reason==='object_fenced'||error.reason==='media_reference_inventory_bound')
      throw new HttpsError('failed-precondition','This report contains a link to media awaiting removal or review.');
    throw error;
  }
}
exports.submitSafetyReport = onCall(options, async request => {
  const { db, uid } = await actor(request);
  const target = validated(() => reportInput(request.data));
  const key = reportKey(uid, target), reference = db.doc(`moderation_reports/${key}`);
  return db.runTransaction(async tx => {
    await assertReferenceWritesAllowed(tx, db, message => new HttpsError('failed-precondition', message));
    const [existing, content, quota, author] = await Promise.all([tx.get(reference), tx.get(db.doc(`${target.collection}/${target.id}`)), tx.get(db.doc(`safety_limits/${uid}`)), tx.get(db.doc(`users/${uid}`))]);
    if (!approved(author.data())) throw new HttpsError('permission-denied', 'Account approval changed.');
    const prior = existing.data();
    if (prior?.reason === target.reason && (prior.details || '') === target.details)
      return { reportId: key, status: prior.status };
    const reportId = existing.exists ? followupReportKey(key, target) : key;
    const destination = existing.exists ? db.doc(`moderation_reports/${reportId}`) : reference;
    if (existing.exists) {
      const priorFollowup = await tx.get(destination);
      if (priorFollowup.exists) return { reportId, status: priorFollowup.data().status };
    }
    const targetUid = validated(() => reportTarget(target, content.data(), uid));
    const day = new Date().toISOString().slice(0, 10), state = quota.data() || {};
    const count = state.day === day ? state.count || 0 : 0;
    if (count >= 20) throw new HttpsError('resource-exhausted', 'Daily report limit reached. Contact the office for urgent concerns.');
    await checkMediaReferences(tx,db,{details:target.details});
    tx.create(destination, { ...target, reporterId: uid, targetUid, status: 'open', createdAt: FieldValue.serverTimestamp(),
      ...(existing.exists ? { previousReportId: key } : {}) });
    tx.set(db.doc(`safety_limits/${uid}`), { day, count: count + 1 }, {merge:true});
    return { reportId, status: 'open' };
  });
});
exports.setUserBlock = onCall(options, async request => {
  const { db, uid } = await actor(request);
  const { targetUid, blocked } = request.data || {};
  if (!id(targetUid) || targetUid === uid || typeof blocked !== 'boolean') throw new HttpsError('invalid-argument', 'Choose another resident.');
  await db.runTransaction(async tx => {
    await assertReferenceWritesAllowed(tx, db);
    const [target, author, quota] = await Promise.all([tx.get(db.doc(`users/${targetUid}`)),tx.get(db.doc(`users/${uid}`)),tx.get(db.doc(`safety_limits/${uid}`))]);
    if (!approved(author.data())) throw new HttpsError('permission-denied', 'Account approval changed.');
    const day = new Date().toISOString().slice(0,10), prior = quota.data() || {};
    const count = prior.blockDay === day ? prior.blockCount || 0 : 0;
    if (count >= 200) throw new HttpsError('resource-exhausted', 'Please try blocking changes again later.');
    if (!target.exists) throw new HttpsError('not-found', 'This account is unavailable.');
    const ref = db.doc(`user_blocks/${uid}/targets/${targetUid}`);
    if (blocked) tx.set(ref, { createdAt: FieldValue.serverTimestamp() }); else tx.delete(ref);
    tx.set(db.doc(`safety_limits/${uid}`),{blockDay:day,blockCount:count+1},{merge:true});
  });
  return { blocked };
});
exports.reviewSafetyReport = onCall(options, async request => {
  const { db, uid } = await actor(request, true);
  const { reportId, action, note = '' } = request.data || {};
  if (!id(reportId) || !['dismiss', 'resolve', 'remove_content'].includes(action) || typeof note !== 'string' || note.length > 1000)
    throw new HttpsError('invalid-argument', 'Choose a valid moderation action.');
  if(action==='remove_content'){
    const report=(await db.doc('moderation_reports/'+reportId).get()).data();
    if(!report)throw new HttpsError('not-found','Report unavailable.');
    if(['post','listing'].includes(report.kind)){
      try {
        const {verifiedRemovalDependencies}=require('./secureRecordRemovalRuntime.cjs');
        const {moderateParentRemoval}=require('./secureRecordRemoval.cjs');
        return await moderateParentRemoval(db,{uid,reportId,note},await verifiedRemovalDependencies(db));
      }catch(error){
        const code=['permission-denied','not-found','failed-precondition','aborted','unavailable'].includes(error.code)?error.code:'unavailable';
        throw new HttpsError(code,'Secure removal was not confirmed. The report remains available for review.');
      }
    }
  }
  await db.runTransaction(async tx => {
    await assertReferenceWritesAllowed(tx, db);
    const ref = db.doc(`moderation_reports/${reportId}`);
    const [snapshot, reviewer] = await Promise.all([tx.get(ref), tx.get(db.doc(`users/${uid}`))]);
    if (!manager(reviewer.data())) throw new HttpsError('permission-denied', 'Office approval changed.');
    const report = snapshot.data();
    if (!report) throw new HttpsError('not-found', 'Report unavailable.');
    if (report.status !== 'open') return;
    await checkMediaReferences(tx,db,{reviewNote:note});
    if (action === 'remove_content') {
      if (report.kind!=='comment' || !['discussion_feed', 'marketplace_posts', 'posts', 'marketItems'].includes(report.collection))
        throw new HttpsError('failed-precondition', 'User reports need office account review; no account is automatically removed.');
      const parent = db.doc(`${report.collection}/${report.id}`), content = await tx.get(parent);
      if (content.exists) {
        const comments = content.data().comments || [];
        const selected=comments.filter(c=>String(c.id)===report.commentId);
        if(selected.length!==1)throw new HttpsError('failed-precondition','Comment changed. Review it again.');
        const {paths,unknown}=require('./databaseCleanupStorage.cjs').references(selected[0]);
        if(paths.length||unknown.length)throw new HttpsError('failed-precondition','This comment has media that requires review.');
        tx.update(parent,{comments:comments.filter(c=>String(c.id)!==report.commentId),updatedAt:FieldValue.serverTimestamp()});
      }
    }
    tx.update(ref, { status: action === 'dismiss' ? 'dismissed' : 'resolved', action, reviewNote: note,
      reviewedBy: uid, reviewedAt: FieldValue.serverTimestamp() });
  });
  return { reviewed: true };
});
