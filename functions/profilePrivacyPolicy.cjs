const { assertReferenceWritesAllowed } = require('./referenceWriteBarrier.cjs');
// Shared by the trusted projection trigger and the offline migration planner.
const ROLES = new Set(['resident', 'crew', 'vip', 'admin']);
function directoryProjection(uid, profile, previousAvatar) {
  if (!profile || profile.approved !== true || profile.deletionPending === true || !ROLES.has(profile.role)) return null;
  const text = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
  const avatar = text(profile.avatarUrl || profile.avatar_url, 700000);
  const allowed = /^(data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}|https:\/\/lh[0-9]+[.]googleusercontent[.]com\/[A-Za-z0-9_./=+~-]+)$/.test(avatar);
  const name = text(profile.name || profile.displayName, 200);
  const mediaLink = /cc-livingcommunity-app[.]firebasestorage[.]app|(feed|marketplace|work_orders)\//i;
  return {
    uid,
    name: name && !mediaLink.test(name) ? name : 'Resident',
    avatarUrl: allowed || avatar === previousAvatar ? avatar : '',
    role: profile.role,
    approved: true,
  };
}
async function syncDirectoryProfile(db, uid) {
  // Re-read current source inside the transaction: Firestore events may arrive out of order.
  // This also prevents an old approval event from restoring a removed/revoked resident.
  return db.runTransaction(async transaction => {
    await assertReferenceWritesAllowed(transaction, db);
    const source = await transaction.get(db.doc(`users/${uid}`));
    const target = db.doc(`resident_directory/${uid}`);
    const existing = await transaction.get(target);
    const projection = directoryProjection(uid, source.exists ? source.data() : null, existing.data()?.avatarUrl);
    if (projection) transaction.set(target, projection); // replace removes legacy sensitive fields
    else transaction.delete(target);
  });
}
module.exports = { directoryProjection, syncDirectoryProfile };
