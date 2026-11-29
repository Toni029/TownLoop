'use strict';

const { onSchedule } = require('firebase-functions/v2/scheduler');
const { getApps, initializeApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { logger } = require('firebase-functions');
const { RETENTION_MS, deleteIfExpired } = require('./retention.cjs');
if (!getApps().length) initializeApp();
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
