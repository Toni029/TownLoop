# Individual Storage cleanup activation gate

The production rules and the Android versionCode 9 upload flow are the compatibility baseline. The object-level protocol is tested locally. None of the individual Storage deletion triggers are approved for activation by this checkpoint.

## Protocol

Upload reservations and typed attachment authorizations register their expiry against the same server-only Firestore document that records the deletion fence. A worker waits for outstanding grants, claims the exact Storage generation and metageneration, and rechecks existing references, the parent and evidence. It persists a deletion attempt before calling Storage with both generation preconditions. An ambiguous response leaves the fence in place. A retry can complete the same attempt after verifying the active object is absent. An older event cannot select a replacement generation. Fence documents do not expire, and no new scheduler or global write lock is needed for this protocol.

## Verified writer coverage

| Path | Current coverage and activation decision |
| --- | --- |
| Discussion attachment uploads and typed publication | The callable and finalize path consult the object document. Firestore also allows other supported writers to store the same URL. Hold automatic deletion. |
| Marketplace attachment uploads and typed publication | The callable and finalize path consult the object document. Existing buyer and seller threads can copy listing preview URLs. Keep the existing metadata-only preview retirement. Hold automatic Storage deletion. |
| Work Order uploads and typed photos | The callable and finalize path consult the object document for original and later photo uploads. Other client fields and compatible legacy writes can store references. Hold automatic deletion. |
| Profile media | Current native photos are inline. Existing URL-backed profiles and copied avatars remain supported. No independently verified automatic Storage deletion scope. |
| Legacy, private and privileged references | Historical aliases, direct URL writes, copied avatars, Inbox migration and messages, moderation/evidence writes, and newsletter or account records may retain references without a typed grant. Existing account deletion and bulk cleanup use their own safety barriers. Keep those barriers and exclude these paths from individual deletion. |

The Auth, Firestore and Storage emulator test claims an actual fixture object in each eligible directory, then uses an authenticated Resident profile write through the current rules to attach its canonical URL. The write succeeds after the claim. This reproduces the race without issuing a deletion against the shared object. A successful generation precondition only identifies which object Storage removes. It gives no guarantee that Firestore has stopped accepting its URL.

## Release conditions

- Enforce typed reference authorization for a clearly defined cohort of objects at all supported reference and evidence writes, including profile and preview copies and applicable privileged writers. Preserve legacy objects where ownership or references cannot be proven. A reference scan and an upload timestamp are insufficient to prove that older writers are fenced.
- Prove existing resumable upload sessions cannot create an eligible object after its deletion claim. The emulator verifies that a late finalize event cannot publish a matching reservation after fencing. It does not establish that a previously authorized Storage transport session is revoked.
- Verify the account-deletion and Admin Cleanup safeguards against the final release. Admin Cleanup currently checks that individual destructive triggers are disabled. The coordinated release must verify precisely which protected revisions it can coexist with before any flag is set.
- Until these conditions are met, leave automatic individual Storage cleanup disabled. Do not enable the existing flag in isolation or deploy the older draft ownership rules over the reviewed Marketplace rules.

## Verification at this checkpoint

- 40 focused unit tests passed. The 11 object-coordination cases passed in the Auth, Firestore and Storage emulators.
- The account-deletion authorization case passed when the Auth emulator used the suite's project ID. Two existing bulk Storage assertions about retention and historical generation reporting still fail with identical results at the release baseline. This work did not modify those paths.
- The live default Firestore and Storage rules match the emulator rules. The legacy named-database rules and both compatibility receipts matched. Existing account deletion, the 30-day monitor and Admin Cleanup remain enabled, and both historical account deadlines match. Only Marketplace's metadata-only preview retirement is deployed among the three individual deletion handlers.

## v1.0 release decision following the profile correction

**NO-GO with the current production media access behavior.** Automatic per-record garbage collection can be deferred once retained attachments are private and accounted for. The reason to hold this gate today is that an issued download URL can continue serving a detached object without sign-in.

- The local profile candidate restricts changed avatar values to inline images, the caller's Google profile image or a cleared value. It preserves unchanged historical values and adds no Firestore document lookups. The trusted directory writer avoids publishing a new copy of an unverified avatar URL and preserves an unchanged historical copy.
- The exact production Firestore and Storage rules were verified by hash. A disposable emulator test confirms that deleting an attachment's parent closes ordinary unauthenticated access, but the same retained object still responds to its previously issued Firebase bearer URL. A separate test confirms that switching to the profile candidate alone still allows a post edit to introduce a reference to a fenced object. The individual deletion flag must remain disabled.
- Production Storage metadata was inspected read-only for the three managed prefixes. Six live objects had download-token metadata. Four had supported versioned parent links, of which one Marketplace attachment's parent was absent. Two objects lacked sufficient verified linkage to classify. The token-free media flag is disabled, and Cloud Storage App Check is in monitoring mode. The download-token values, file identifiers and resident contents are excluded from this report. No production media bytes were requested via a bearer link.
- The live privacy policy discloses that historical download links can outlive a removal. Both the privacy and account-deletion pages returned HTTP 200 and describe the 30-day account-request policy. Post/listing removal in the app confirms removal of the record. Neither the disclosure nor removing the record restricts a previously issued download token.
- The account-deletion integration exercises approved account removal, owned media deletion, recovery after Storage failure, and preservation of shared/evidence-held media. Production read-only inspection found two historical retention-pending account jobs and no completed request to use as end-to-end evidence.

### Minimal path to release with automation deferred

1. Verify which of the retained files lack a live authoritative owner and whether any live references or retention holds apply. The Marketplace attachment with the absent parent is the first candidate for review. Keep evidence and shared bytes where required.
2. With separate authorization for any production metadata change, revoke the old download tokens on verified detached or protected files, comparing the current object generation and metageneration. Confirm stale links are denied with disposable fixtures. Preserve authorized access to assets still in use. Keep an internal inventory of the disposition, any basis for retention, and when it will be reviewed.
3. Verify the existing Android build can display active assets through authenticated downloads before changing download-link issuance. Then verify that future removed records cannot leave publicly retrievable files. Physical cleanup of inaccessible bytes can remain an explicit post-launch task if retention and account-deletion requirements are met.

No production cleanup worker, rule, receipt, upload configuration, client, or data changed in this verification.

## November 25, 2026 production disposition

The authorized response was a metadata-only change to one exact live generation. The inventory covered the three managed Storage prefixes and 395 Firestore documents across both databases. The applicable Storage rules and media-provenance receipt matched the current release.

| Object identifier (hash prefix) | Disposition |
| --- | --- |
| `ba1e8bcf7b80` (Marketplace) | No canonical or alternate parent, live references or evidence reports. A matching expired server-issued grant confirmed the owner and exact listing attachment. Removed the existing Firebase token using both generation and metageneration checks. Provider readback found no token. Generation, size, checksum, and ownership metadata matched the preflight. |
| `8baf5082751e` (Discussion) | Preserved. Prior cleanup manifests hold it for missing metadata or unverifiable ownership. Existing token remains unrevoked. |
| `61a9b06aa311` (Work Orders) | Preserved. The media-provenance quarantine covers this object. Existing token remains unrevoked. |
| Other three objects in scope | Live authorized parents or references. No metadata changed. |

The tests use disposable files to verify old-link denial. The emulator maintains download tokens separately from GCS custom metadata, so its Firebase admin endpoint tests the HTTP access transition. The GCS PATCH request and ambiguous-response handling have separate tests, and the production readback confirmed the actual metadata change. No resident media was downloaded.

The local Firestore candidate closes the demonstrated direct attachment edit in canonical Discussion and Marketplace records by requiring the existing exact-value server ticket for media changes. Unchanged media and ordinary text edits can proceed without another lookup. Profile rules and directory validation remain in the same local checkpoint. Neither change establishes coverage for legacy references, arbitrary previews, every Work Order path, or the existing direct removal actions.

**NO-GO.** Current individual removals can delete or edit a Firestore record without waiting for token revocation. If Storage is unavailable, deletion of the record still succeeds and an old link may remain usable. The smallest remaining workflow change is to make eligible removals start through the trusted backend, save the exact-generation revocation intent, and complete the Firestore change only after verifying obsolete link access is revoked. The final write must preserve active shared references and held material, and the direct client path must require the verified result. Do not activate physical cleanup to address link access. The two uncertain token-bearing files also need either verified disposition or an authenticated replacement access path before revoking their old links.

## Secure Delete candidate

The local native Delete handlers now call `secureRemoveRecord`. The worker verifies identity, role, ownership and evidence before placing a per-record fence. It records exact object generations before revocation and commits the parent deletion and completion receipt in one transaction. A retry resumes the same manifest. The candidate client only reports completion on a verified `removed` response. No physical Storage deletion is performed.

The candidate rules deny direct deletes on canonical Discussion, Marketplace and Work Order records, freeze edits to the selected parent, and validate typed Work Order media and Marketplace preview ownership. The upload callable refuses new reservations once the parent is fenced.

**Release gate remains NO-GO.** The candidate takes the same per-parent upload lock already used by Admin Cleanup, before inventory. The existing Storage rules use that parent lock during upload authorization. Activation still requires verification of the independent privileged and legacy reference writers. The staged callable intentionally checks the existing ownership-rule pin, which does not match the deployed rules. In addition, a Marketplace chat preview pointing to its listing file is currently held as a shared reference. The approved preview-retirement helper operates after parent deletion and cannot certify pre-deletion revocation. The secure workflow must distinguish that authoritative preview from unrelated private or historical references and retire only the verified preview before revocation can complete. Coordinate the exact rules and safety receipts before any rollout. Publish and verify the code 9 client update before requiring the backend for production users.

No historical file changed in this rollout. Both the Discussion and Work Order objects have uploader metadata but lack an authoritative parent link. The previous Discussion holds for unverifiable ownership and missing metadata still apply. The Work Order object remains on the provenance quarantine list. Both tokens remain present. The prior detached Marketplace link remains revoked. To resolve these two cases, bind each object to an authoritative record or approved evidence disposition and verify a restricted evidence access route before revoking its bearer token. Do not delete either file based on uploader metadata alone.

The existing code 9 artifact and published update receipt identify the `production` channel and runtime `cb1537777d6277d7c0c4beab59024b02e5a0e911`. No candidate OTA was published. The live account-deletion and Cleanup receipts still match, both historical deadlines match, and individual physical cleanup remains disabled.

## Marketplace thumbnail correction

The previously blocked Marketplace scenario passes locally. The worker recognizes a thumbnail only when it matches the fenced listing's configured image, exact buyer/seller conversation binding, and verified Storage metadata. It clears just that preview field before checking for other references and revoking the old token. Existing conversation messages and private attachment links remain untouched. Chat and listing holds prevent thumbnail retirement. The candidate Firestore rules prevent new inquiries from recreating a preview while the listing is fenced. The existing listing-delete trigger still marks the preview deleted after the parent is removed.

The verification includes an actual Firebase Storage emulator link and the normal record-removal coordinator. The emulator-specific token transport is used only in the test. The historical ownership exemptions and production account-deletion policy remain unchanged.

Deployment remains blocked by the reference-writer invariant. The focused `release gate diagnostic` exercises the existing trusted Inbox writer and demonstrates that it can save a media reference while the per-object fence is active. The new Marketplace preview guard and canonical attachment-ticket rules cannot constrain that Admin SDK write. The same release must cover supported server and legacy reference writers before enabling the existing callable and refreshing its exact rule pins. The two historical link exposures remain as documented above. No production data changed in this checkpoint.
