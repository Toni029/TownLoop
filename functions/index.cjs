Object.assign(exports, require('./workOrderRetentionEntry.cjs'));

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
