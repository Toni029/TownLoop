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
