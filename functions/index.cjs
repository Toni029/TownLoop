const { onSchedule } = require('firebase-functions/v2/scheduler');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { logger } = require('firebase-functions');
const { RETENTION_MS, deleteIfExpired } = require('./retention.cjs');
initializeApp();
exports.cleanupCompletedWorkOrders = onSchedule({ schedule: 'every 60 minutes', region: 'us-central1', timeZone: 'Etc/UTC', timeoutSeconds: 300, maxInstances: 1 }, async () => {
  const db = getFirestore();
  const {verifiedRemovalDependencies}=require('./secureRecordRemovalRuntime.cjs');
  const dependencies=await verifiedRemovalDependencies(db);
  const now = Date.now();
  let cursor;
  let deleted = 0, retryable = 0;
  const deadline = now + 240000;
  // Bounded runs resume naturally next hour. Transactions tolerate overlapping jobs.
  for (let page = 0; page < 10; page++) {
    let query = db.collection('work_orders').where('retentionVersion', '==', 1)
      .where('completedAt', '<=', Timestamp.fromMillis(now - RETENTION_MS))
      .orderBy('completedAt').limit(100);
    if (cursor) query = query.startAfter(cursor);
    const snapshot = await query.get();
    if (snapshot.empty) break;
    for (const ticket of snapshot.docs) {
      if (Date.now() >= deadline) {
        logger.info('Work order retention reached this run’s time limit', { deleted, retryable });
        return;
      }
      try {
        if (await deleteIfExpired(db, ticket.ref, now, dependencies)) deleted++;
      } catch (error) {
        if(error.code!=='unavailable')throw error;
        retryable++;
      }
    }
    cursor = snapshot.docs[snapshot.docs.length - 1];
  }
  logger.info('Work order retention completed', { deleted, retryable });
});

// Prepared locally; deploy only after notification credentials and rules review.
Object.assign(exports, require('./inbox.cjs'));

Object.assign(exports, require("./translation.cjs"));

// Prepared privacy projection; deploy only with reviewed directory backfill/rules rollout.
Object.assign(exports, require("./profilePrivacy.cjs"));

// Local launch-security batch: deployment requires separate approval and matching rules/clients.
Object.assign(exports, require('./safety.cjs'));

// Prepared locally; do not deploy without owner-approved deletion/media policies.
Object.assign(exports, require('./accountDeletion.cjs'), require('./mediaCleanup.cjs'));

// C2 authorization projection only; separate explicit deployment approval required.
Object.assign(exports, require('./storageWebAccess.cjs'));

// Prepared only: cleanup-only proof capabilities and scoped processing operations.
const cleanupProof=require('./cleanupProof.cjs');
exports.registerAccountCleanupDevice=cleanupProof.registerAccountCleanupDevice;
exports.checkAccountCleanupProof=cleanupProof.checkAccountCleanupProof;
Object.assign(exports,require('./accountDeletionOperations.cjs'));

// Read-only resident queue lookup; deploy separately from all workers.
exports.getWorkOrderQueuePositions = require("./workOrderQueue.cjs").getWorkOrderQueuePositions;

// Stage A only, disabled by default; scoped deployment and rules require separate approval.
Object.assign(exports, require('./inbox-groups-entry.cjs'));

// User-triggered canonical post media only. Do not export broad orphan/draft/retry cleanup.
const postDeletionTriggers = require('./mediaCleanup.cjs');
exports.cleanupDeleted_marketplace_posts = postDeletionTriggers.cleanupDeleted_marketplace_posts;
exports.cleanupDeleted_discussion_feed = postDeletionTriggers.cleanupDeleted_discussion_feed;

// Reuse existing upload callable for per-record attachment ownership validation.
exports.issueMediaUpload = require('./media-upload-entry.cjs').issueMediaUpload;
exports.cleanupDeleted_work_orders = postDeletionTriggers.cleanupDeleted_work_orders;
exports.completeMediaUpload = require('./media-upload-entry.cjs').completeMediaUpload;
