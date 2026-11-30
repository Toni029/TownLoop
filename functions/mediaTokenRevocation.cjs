'use strict';

const TOKEN_KEY = 'firebaseStorageDownloadTokens';
const hasDownloadToken = metadata => Boolean(metadata?.metadata?.[TOKEN_KEY]);

function precondition() {
  return Object.assign(new Error('media_access_proof_changed'), {code: 'failed-precondition'});
}

function hold(metadata) {
  const custom = metadata.metadata || {};
  return metadata.temporaryHold === true || metadata.eventBasedHold === true || metadata.retention != null ||
    Date.parse(metadata.retentionExpirationTime) > Date.now() ||
    ['legalHold', 'evidenceHold', 'retentionHold', 'quarantined'].some(key => custom[key] === 'true');
}

// The caller must verify detachment (or exclusive ownership and authorization for
// removal) before supplying this evidence. This method never deletes the object.
// Do not supply a generation-qualified File: preconditions must target the live object.
async function revokeVerifiedToken(file, expected) {
  if (!expected || file.generation != null || file.name !== expected.name ||
      !/^[1-9]\d*$/.test(expected.generation) || !/^[1-9]\d*$/.test(expected.metageneration)) throw precondition();

  const [before] = await file.getMetadata();
  if (before.name !== expected.name || before.generation !== expected.generation || hold(before)) throw precondition();
  if (!hasDownloadToken(before)) return 'already_revoked';
  if (before.metageneration !== expected.metageneration) throw precondition();

  let patchCode;
  try {
    await file.setMetadata({metadata: {[TOKEN_KEY]: null}}, {
      ifGenerationMatch: expected.generation,
      ifMetagenerationMatch: expected.metageneration,
    });
  } catch (error) {
    patchCode = Number.isInteger(error.code) ? error.code : 'unavailable';
  }

  // A timeout can occur after Storage committed the metadata change.
  const [after] = await file.getMetadata();
  if (after.name !== expected.name || after.generation !== expected.generation || hold(after)) throw precondition();
  if (hasDownloadToken(after)) {
    if (patchCode === 412) throw precondition();
    throw Object.assign(new Error('media_access_revocation_unverified'), {code: patchCode || 'unavailable'});
  }
  return 'revoked';
}

module.exports = {revokeVerifiedToken, hasDownloadToken, isMediaHeld:hold};
