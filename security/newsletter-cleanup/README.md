# Temporary newsletter uploads

Each app opening creates a new upload session. Only an authorized Admin or VIP
can explicitly publish a complete edition. The native publication checks the
confirmed chunk receipts and commits the edition, current pointer, and reviewed
items in one transaction. A failed publish preserves the old pointer. AI
completion alone leaves the draft temporary.

Closing, canceling, replacing a PDF, or a final transfer/analysis failure calls
the authenticated uploader-only discard operation. It fences the draft against
late chunk writes and publication, invalidates analysis generations, and waits
for any live worker lease before deleting. The same fence can protect a canceled
first write when a matching server upload reservation already exists. The
discard response distinguishes completed cleanup from scheduled follow-up.

An hourly newsletter-only sweep processes bounded pages of eligible drafts and
failed analysis jobs. Abandoned drafts qualify after 24 hours without
Firestore-assigned upload or review activity. The sweep also handles terminal
analysis failures and fenced work whose lease has drained. A saved cursor avoids
scanning every draft on each run, so a queue backlog may take additional hourly
passes. The device removes its local PDF on close and reclaims abandoned local
copies at the next launch.

Current, previously published, referenced, or held editions are excluded.
Protection and ownership checks are repeated during deletion. The worker
removes only native Firestore PDF chunks, the draft, its analysis records, and its
matching upload receipt. Historical Storage objects, orphaned namespaces with
unverified ownership, and unexpected subcollections are held for review. There
is no legacy bulk deletion dependency or change to Firestore or Storage rules.

Production entry points are in `discard-entry.cjs`. Run
`node security/newsletter-cleanup/prepare.cjs` to package the isolated functions.
The callable and hourly scheduler share the existing newsletter discard runtime,
check the deployed rules fingerprint, and use separate enable flags
`TOWNLOOP_NEWSLETTER_DRAFT_DISCARD_ENABLED` and
`TOWNLOOP_NEWSLETTER_DRAFT_SWEEP_ENABLED`. Use the Firestore emulator for
destructive and publication tests. Keep the production published pointer out of
disposable tests.
