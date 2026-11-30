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

## Coordinated reference-writer pass

| Surface | Reviewed write paths and disposition |
| --- | --- |
| Inbox | `inbox-groups.cjs` creates subjects and message links. `inbox-group-legacy.cjs` copies old subject and message fields. The candidate reads the existing per-file fence in the same transaction before committing. Existing history remains intact. Direct legacy chat appends in the Firestore rules still accept free-text links. |
| Discussion and Marketplace | Canonical `discussion_feed` and `marketplace_posts` attachment changes use exact server tickets. Root publishes allow only the established fields. The older `posts` and `marketItems` paths preserve reads and ordinary text edits. They can no longer add structured attachments without migration. Free-text content or comments can still contain an object path. |
| Marketplace chat previews | The candidate binds the preview to the source listing and refuses new inquiries while that listing is locked. Existing messages, independent attachments and protected chat evidence remain. Individual retirement removes an exact listing thumbnail through the authorized backend. |
| Work Orders | Typed root photos and Crew reply pictures require the exact ticket or an existing authorized attachment. Retention and moderation can still remove or mutate records through Admin SDK writes outside the Secure Delete contract. |
| Profiles and directory | Native inline photo updates, identity-supplied photos and grandfathered existing avatars use the candidate profile rules. The trusted directory projection prevents introducing a new copy of an unverified historical URL. |
| Uploads and finalizers | `issueMediaUpload` checks record and object fences. `completeMediaUpload` cannot republish a fenced reservation. The existing parent Storage lock rejects previously started resumable uploads while inventory is in progress in the emulator. |
| Reports and moderation | New report details and review notes check the per-file fence in the same transaction. The existing `reviewSafetyReport(remove_content)` action still deletes a reported parent directly and writes a reviewed status, bypassing token confirmation. A fixture exercises that exact behavior. |
| Other privileged writers | Account-deletion and Admin Cleanup retain their independent approved barriers. Newsletter/admin event publishing and account-review reasons can still write user-supplied links. The production moderation and Work Order retention workers must not be assumed to honor client rules. |
| Named legacy database | Existing deny-all client rule stays in force. Admin SDK paths remain subject to server review. |

The coordinated release is still **NO-GO**. Two different classes of writer matter. Remaining accepted text or privileged data can establish a reference after the last scan. Independently, the existing moderation removal action deletes a reported listing or post directly and succeeds without revoking its token. With automatic physical cleanup disabled, the old link may remain usable. Route eligible moderation and retention removals through the verified access-revocation step with their existing evidence/retention semantics, and cover every live reference surface before changing the rule pins or activation flag. The work in this pass did not alter production functions, rules, receipts, schedules, resident data or the production OTA.

The two retained historical objects still have bearer tokens and no authoritative parent association. Resolve each as retained evidence or verified obsolete media with an administrative disposition and a restricted access path; then remove the obsolete token without deleting the object. The previously remediated Marketplace token remains absent.

### Release acceptance once the gate clears

- Android tablet on the Play-signed code 9 build: confirm production OTA receipt, approved login, local list persistence after restart, authenticated media playback, role-authorized disposable removal and denial of its old link, held/shared access, and background push/deep links. Do not use resident records for the destructive check.
- Play Console: verify the signed code 9 artifact and target SDK in App Bundle Explorer; complete the Store Listing and content rating, App Access reviewer instructions and a preapproved reviewer account, Data Safety and external account deletion, Health Apps disclosure, and Social/Child Safety declarations. Confirm any permissions declarations Play flags and Production eligibility. The inaccessible Samsung's code 7 update issue still needs device eligibility/install-source inspection; it does not establish a need for a new AAB.

## Shared moderation and retention entry points

Production containment paused only the hourly `firebase-schedule-cleanupCompletedWorkOrders-us-central1` schedule. Its deployed direct-delete revision was still active before the pause. Other Scheduler jobs and both production safety receipts stayed intact. Restore the same schedule only after deploying and testing an eligible, coordinated worker. Existing records and policy deadlines are unchanged during the pause.

The local callable, moderation whole-parent removal, and retention worker now use `secureRecordRemoval.cjs` and one runtime compatibility check. The scheduler rechecks the existing exact 30-day threshold at every stage. A provider outage preserves the parent and durable manifest for a retry. Moderation rechecks the same approved office role and exact report, confirms revocation before deleting, then atomically saves restricted report evidence and the completed status. Distinct reports, explicit evidence/retention holds, unknown and shared attachments remain blocking. Moderation comments with an unclassified attachment are held instead of being stripped from their parent. Canonical and legacy direct parent deletes are denied by the unpublished rule candidate.

Deployment remains gated. An old installed client can still use the live parent-write rules. The candidate requires the exact coordinated rules, ownership pin, compatibility receipts and code 9 OTA before replacing that contract. Some legacy free-text and privileged reference writes, including direct legacy chat appends and account review or newsletter metadata links, still do not serialize with the per-object fence. An authenticated office evidence-access transition for the historical objects has not been approved. The Discussion file has no ownership receipt. The Work Order file remains in quarantine without a parent proof. Two file bytes and both tokens remain untouched.

Required administrative disposition for each historical object: identify the approving office custodian, determine whether the exact generation must be retained as evidence and under what basis, establish and verify a restricted retrieval route for that custodian, then approve token-only revocation for the exact generation if the bearer link is obsolete.

## Production cutover acceptance matrix

The schema candidate treats every new or changed field as either typed data without a Storage reference, an exact authorized attachment, or server-owned state. On updates, unchanged historical values are retained. Nested lists can change only through an exact app mutation such as appending one typed note, recording a resolution revision, or removing an existing RSVP. For structured Work Order and social media, the permissions check also requires an exact authorization ticket. The ticket issuer reserves every canonical path in the same transaction that records the allowed values and rejects managed references in display filenames.

| Writer | v1.0 treatment | Verification and remaining qualification |
| --- | --- | --- |
| Direct legacy chat appends and Marketplace message bodies | Retire direct managed-media links. Preserve ordinary text, external links, previous subjects and history. | Candidate Firestore rules deny a managed object path in an Office append. Ordinary text still succeeds. Typed listing thumbnails retain their existing ownership and listing-lock checks. |
| Discussion posts and comments, Marketplace listings and previews | Supported typed fields use the existing authorization ticket and transaction fence. Direct managed links are rejected in new comments and changed post or listing text. | Candidate tests exercise old-client direct deletion, validated attachment publication, concurrent reference grants, and existing chat thumbnail retirement. Legacy aliases grant no new attachment fields. |
| Work Order photos, replies and retention | Supported typed attachment fields use the same ticket and upload lock. The replacement retention handler keeps the 30-day threshold and confirms revocation first. | Candidate tests cover fixtures with holds, retries, older direct deletion and concurrent uploads. The candidate rejects unknown or changed historical fields, links in descriptions, and unexpected nested note fields. Ordinary request edits, Crew notes, and status changes are exercised against the actual rules. |
| Profile and directory | Support inline and identity-supplied pictures. Keep unchanged historical profile values. Reject new unverified Storage links, new directory copies of unknown avatars, and extra fields under profile update requests. | Profile rules and projection tests passed. |
| Upload reservations and completion | Keep existing capabilities and parent locks. The issue and reference-ticket transactions read file fences; the parent lock stops started uploads from finalizing during deletion. | Firebase Auth/Firestore/Storage emulator scenarios exercise reservation and late-finalize behavior. |
| Trusted Inbox sends and legacy migrations, moderation disclosures | Consult the file fence within the trusted write transaction. Keep historical messages and reports. | Previously implemented transaction guard remains in the candidate. Moderation and Secure Delete retain their existing shared/evidence policies. |
| Newsletter API and analysis worker | Supported job request metadata, copied checkpoint data, new checkpoints and final results transact on the existing file fence. | Positive ordinary job exercise and negative managed-link tests. The codebase builds with its existing Firestore dependency. |
| Direct newsletter PDF configuration | Permit ordinary Firestore pointers and leave old images unchanged. Retire new direct managed URLs and unguarded page-image replacement. | The candidate validates the metadata shape and restricts chunk records to their typed PDF fields. Direct highlights now guard typed fields, including extracted notes; manager event creates and edits now use typed metadata, with separate constrained branches for RSVP joins and manager removals. |
| Account-deletion review, both workflows | Review notes and case references consult the file fence before any new audit, job or resident-notice write. Retry does not recopy user text. | Normal decisions and held-link cases are covered. The account-deletion policy, work scheduling, historical requests and processing engine are unchanged. |
| Named legacy database, secure deletion, Admin Cleanup and privileged maintenance | Existing deny-all named database rule stays in force. Individual, moderation and retention deletion use the existing coordinator candidate. Independent authorized account and Admin Cleanup guards stay intact. | Existing compatibility receipts still match production. The staged Secure Delete ownership pin cannot be activated until the direct client and privileged-reference contracts above are complete. |

**Production cutover complete (November 29, 2026).** The Storage diagnostic 403 came from a disabled Policy Troubleshooter API and denied service-account impersonation. A one-time Cloud Run Job confirmed the actual compute identity could read metadata and update it with generation and metageneration preconditions on disposable objects in all three supported folders. All valid updates preserved content checksums, and stale and wrong-generation requests returned 412. Temporary jobs and objects were removed. No IAM grants changed.

The active Firestore ruleset is `65c8f3f1-1b4b-42a3-b507-13bd1827eed8` with SHA-256 `1f3734e5e9c0b508db0c91062139a57e87c5f41457b3d09467719c84f188c276`. The account-deletion and Database Cleanup receipts were updated in the same Firestore commit. The named Firestore and Storage rules were left on their existing revisions. Deployed archives matched the prepared packages, and the Secure Delete callable denied an unauthenticated request with HTTP 401.

| Backend operation | Production revision |
| --- | --- |
| `secureRemoveRecord` | `secureremoverecord-00001-mip` |
| `submitSafetyReport` | `submitsafetyreport-00004-yuf` |
| `cleanupCompletedWorkOrders` | `cleanupcompletedworkorders-00003-sox` |
| `reviewSafetyReport` | `reviewsafetyreport-00003-daf` |
| `manageDatabaseCleanup` | `managedatabasecleanup-00012-cor` |
| `manageInboxConversation` | `manageinboxconversation-00008-kem` |
| `syncResidentDirectory` | `syncresidentdirectory-00003-xug` |
| `issueMediaUpload` | `issuemediaupload-00003-her` |
| `completeMediaUpload` | `completemediaupload-00003-jaf` |
| `reviewAccountDeletionRequest` | `reviewaccountdeletionrequest-00006-tam` |
| `fulfillApprovedAccountDeletions` | `fulfillapprovedaccountdeletions-00010-gaz` |
| `processAccountDeletionJob` | `processaccountdeletionjob-00004-tam` |
| `reconcileAccountDeletionUpload` | `reconcileaccountdeletionupload-00003-hap` |
| `newsletterApi` | `newsletterapi-00011-kip` |
| `discardNewsletterDraft` | `discardnewsletterdraft-00004-qol` |
| `runNewsletterAnalysis` | `runnewsletteranalysis-00006-hix` |

Android Production group `9c304204-db6e-4e1b-b348-6cb79bad862a` contains update `01a2299d-d919-76ca-b2ad-56cd69bf463c` for runtime `cb1537777d6277d7c0c4beab59024b02e5a0e911`. The public Expo updates endpoint returned that update for the code 9 Android headers. The hourly Work Order retention schedule is `ENABLED`. No production cleanup was manually invoked for verification. Automatic individual physical Storage cleanup remains disabled.

| Historical object hash prefix | Exact generation / metadata generation | Verified record and admin decision |
| --- | --- | --- |
| `8baf5082751e` (Discussion) | `1791036522473731` / `1` | No parent, storage grant, matching generation receipt, approved legacy disposition or live reference found in the bounded 395-document inventory. Existing cleanup manifests held it for missing metadata and unverified ownership. Firebase download token is present. An office custodian must establish the evidence or obsolete disposition, verify restricted retrieval if retained, and authorize token-only revocation of this generation. |
| `61a9b06aa311` (Work Order) | `1789916830998146` / `1` | Existing quarantine remains. No verified live reference, parent, matching grant, generation receipt or approved disposition found. Firebase download token is present. An authorized office custodian must record the quarantine disposition and validate restricted evidence access before approving revocation of this exact generation. |

No direct production download was performed. Designated evidence-custodian access has not been verified. Existing privileged Cloud Storage access is the administrative route to evaluate; a token-bearing URL cannot serve as restricted access.

### November 29 production write hotfix

Firestore ruleset `e4052e8f-6f88-40b8-9075-369b6aaf089b` restores publishing drafts that preserve server-owned upload metadata and shortens repeated reads and validation in Work Order allocation. Attachment authorization and quota checks still apply. The shared rules cleanup barrier preserves the same control and per-record fences. The standalone moderation wrapper now initializes Firebase Admin.

Both compatibility receipts match the new ruleset. Production smoke tests exercised approved disposable Resident, Admin, VIP, and Crew identities. Text posts and listings, Discussion comments and replies, supported Work Order creation, Crew notes, Inbox sends and replies, Marketplace inquiries and replies, authorized media upload and publication, and old-client direct-delete rejection passed. Publication and deletion checks used disposable data. The account-deletion and Work Order retention schedules remained enabled. The current Android runtime and OTA are unchanged.
