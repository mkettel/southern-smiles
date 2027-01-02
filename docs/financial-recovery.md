# Southern Smiles financial recovery

This is a practice-scoped **logical** archive, not a backup of Auth, every
tenant, or the Supabase control plane. A drill is not a retained backup.
Keep the scheduled job off until the owner controls the recovery key and a
retained restore has passed. Local-only storage is an interim choice, not
protection against loss of that computer. Only replicate to a second
location after the owner's approval. Never put keys, reports,
receipts, database dumps or live invoice fixtures in Git.

## Contents and boundaries

- The runner uses Supabase CLI v3's `db query --read-only` against the pinned
  Board project. The first SQL snapshot fixes the table inventory, typed
  schema, primary and foreign keys, indexes, checks, policies, grants,
  trigger definitions, related public routines, row counts and SHA-256
  digests. Paged payloads must match those digests. A sync race means
  **retry**, not "mostly backed up". Review new tables and columns before
  rollout. Only the Southern Smiles practice is selected. The two shared
  tables without practice IDs are scoped by their linked accounts/schedules.
- Bank scope follows explicit inclusion in practice bookkeeping, not provider
  connection ownership alone. Excluded accounts retain only structural stubs
  and transactions referenced by practice journals, links or loan evidence.
  Never include unrelated purchases, current balances or names from those
  feeds. An unassigned transaction or weekly snapshot outside this scope
  interrupts capture. Rehearse restores against the actual archived rows:
  the live capture filters never run on the restored readback.
- New archives also hold 57 pinned practice migration files as **inert**
  reference material. Each pin covers both filename and exact bytes. A separate
  inventory includes version, name, statement count and SQL hash for the
  corresponding hosted registry names; it does not download unrelated SQL.
  A same-name SQL match ignores surrounding whitespace only. A different
  timestamp is reported separately. Missing or unequal statements need review,
  not automatic replay or a registry repair. Neither inventory proves what is
  installed. Never use the files in an archive to upgrade or recreate the app.
  Use reviewed source and validate the actual catalog. See [release checks](finance-release.md).
- Captures the ledgers including voids, source versions, links, approvals,
  vendor and automatic rules, accounts, bank readings, loans, bills, overhead,
  invoice events and purchasing workspace. Identity parents are ID-only stubs;
  access tokens, cursors and provider error messages are excluded and financial connections
  marked for reconnection. Use the separate identity recovery process for
  real users. This does not synthesize an audit history that was never kept.
- Invoice metadata alone is **partial**. Apply the invoice files migration
  before deploying the webhook. Signed, accepted practice events attempt to
  preserve each original after responding, using existing receiving access.
  Missing or historical originals: Financial > Recovery > Preserve missing
  files. Keep the page open for small resumable batches. Admin access is
  required. No new ledger rows, emails, keys or subscriptions. Retries skip
  originals; duplicate deliveries cannot overwrite them. A provider outage,
  timeout or expired file leaves an explicit gap in the inventory.
  The encrypted archive includes stored originals exactly once. The optional
  local receiving credential fetches only missing attachments. Hash, length and
  basic PDF/PNG checks do not certify document content. Resolve missing evidence
  using the original mail or an earlier verified copy; never discard an older
  complete backup. Files outside the Board require separate preservation or
  the opt-in workpaper list below. They are not recovered implicitly.
- PostgreSQL in memory (PGlite) loads typed rows, re-creates PKs, uniques and
  foreign keys, checks every table hash, posted journal balance, baseline,
  signoffs, loan history, annual trial balances, P&L and balance sheet results.
  With an active source it also verifies all accountant worksheets for every
  completed month through the latest complete year or year to date. Original
  feed statuses are kept in a non-secret sidecar for reporting only. Financial
  connection records themselves always require reconnection after a recovery.
  It never executes captured routines, triggers, defaults, RLS, grants or
  check expressions. Use reviewed source migrations in a clean staging project
  for a full application recovery, not a raw replay of stored SQL.

## Private runner

Use a trusted, pinned checkout with locked dev dependencies, Node 22.17+
or 24+, and an authenticated Supabase CLI v3 with read-only database
access. Test as the OS user running the job. Supply these using a local
secret manager or a private env file (0600) outside the repo:

- FINANCE_RECOVERY_DIR: an existing, dedicated, absolute private local
  directory (0700, not a symlink, outside Git checkouts and shared or
  automatically synced folders). The runner will not create a replacement
  if a destination is disconnected. Do not keep unrelated JSON or keys there.
- FINANCE_LOCAL_ALERTS defaults off. Set to `macos` only on an approved
  logged-in backup Mac to request a generic local OS notification on
  failure, partial status or missing recovery proof. No email or webhooks.
  Allow local notifications for the host and test before relying on them.
  An offline host or job that never starts cannot notify: independently
  check stale receipts in the Board.
- SUPABASE_CLI: absolute executable path. Never print or export its token.
- RESEND_API_KEY: optional receiving access for invoice downloads.
- FINANCE_PUBLIC_KEY_FILE: absolute path to the **public** RSA SPKI PEM
  corresponding to the owner's offline PKCS8 key (3072+ bits recommended).
  FINANCE_PUBLIC_KEY_SHA256: pin the independently verified SHA-256 hex
  digest of the exact public PEM bytes. A password is not an RSA key.
- FINANCE_PUBLISH_RECEIPT defaults off. Enable with `yes` only after the
  recovery events migration and owner approval on a trusted host with the
  Board's existing server credentials. Only then is SUPABASE_SERVICE_ROLE_KEY
  needed for the aggregate status insert. No client credentials or public
  endpoints can post receipts. Offline tests need no write permission.
  Apply both recovery migrations before publishing status. The service key
  never belongs on the offline restore computer.

Run from the checkout with the config supplied by the operator:

```sh
node --env-file="$CONFIG" --import tsx scripts/finance-recovery/run.ts drill
node --env-file="$CONFIG" --import tsx scripts/finance-recovery/run.ts backup
```

Drill generates a throwaway key in memory, round trips the encrypted file
and leaves only the receipt. Backup keeps a new UUID.jwe file (RSA-OAEP-256,
A256GCM, gzipped JSON) and UUID.json receipt. Backup checks ciphertext on
disk and a restore of the source data, **not** possession of the private key.
Retain trusted checksums separately. No automatic deletion. Do not treat
a receipt stored beside its archive as proof of provenance.

For the single safety copy **before** applying any of these migrations,
use `backup --before-upgrade` with the same key controls. This explicitly
requires the old inventory, never publishes its receipt and is not a
nightly command. Do not start the migration if the copy was not preserved
and verified. After upgrading, use the normal command. It requires all
release tables and the key and report fields. A half-applied migration,
unassignable weekly balance snapshot or unreviewed connection column
stops acceptance. Older archives can still be opened offline. Perform a
new restore with the upgraded inventory even when the key is unchanged.

Exit 0 = checked; 1 = failed; 2 = partial or attention required. A successful
first backup still requires matching offline recovery proof. Investigate failure stage in
the receipt. Check local disk, access, CLI identity and network before
retrying. Do not substitute another practice if access fails. The admin
status under Financial > Recovery flags failures, missing documents, captures
over 24 hours old and recovery tests over 90 days old. Unpublished receipts
do not appear there. Alerts are in-app and optionally local, not external messages.

## Local copy checks

After each backup the runner checks private file access for all retained
archives and rehashes the latest and most recently restore-tested copies.
On the backup host use the following to also rehash every historical copy,
before retirement, after storage changes and at least quarterly. It needs
only the local folder, runs offline, and never requests a private key:

```sh
FINANCE_RECOVERY_DIR="$DIRECTORY" node --import tsx scripts/finance-recovery/health.ts
```

After an offline test, verify its aggregate JSON receipt against the printed
SHA-256 using an independent channel before transferring just that receipt
to the backup directory. Preserve the exact UUID.json filename and private
0600 permissions. The check pairs it with the corresponding backup receipt.
This also works in local-only mode with publishing disabled. A missing copy,
checksum mismatch, orphan file, suspicious link, interrupted drill or
unreadable receipt blocks a healthy status. Investigate and recover the
originals; never delete unmatched files or rewrite receipts to make it pass.
The local report cannot detect removal of both a file and all its evidence.
Keep independent receipt digests and inventory records. Local hashes cannot
prove private key custody, a second location, or document completeness.

## Optional original supplier email

When the provider cannot return an old attachment, the owner may supply a
reviewed original raw message from the practice's mailbox. This also works
with `drill` and `backup --before-upgrade` **without** a schema change. Do not
use forwarded copies, mail from another practice or recreated invoices.
Use a different owner-only directory outside Git on encrypted local storage.
Place the selected original messages as 0600 regular .eml files there,
with a 0600 `original-mail.json` (example only):

```json
{
  "version": 1,
  "practice": "4410400a-84eb-4984-a7f9-68661bdb5213",
  "messages": [{
    "name": "supplier-001.eml",
    "sha256": "replace-with-the-verified-file-digest"
  }]
}
```

Set FINANCE_MAIL_DIR to the canonical absolute directory and
FINANCE_MAIL_INDEX_SHA256 to the independently reviewed digest of the
exact index bytes. Omit both when not in use. The runner does not search
mail, request access, call links, run attachments, or save the raw message
in the archive. It requires one original Message-ID, a single matching
sender and the complete attachment set for the same practice event. Every
PDF or PNG must match uniquely by original filename, type and length, pass
format checks and agree with any existing stored checksum. Ambiguity or a
changed pinned file fails the run. Unprovided originals still count as
missing when they cannot be fetched. For newly recovered attachments the
archive retains hashes of the approved message and index alongside each file.

The trusted export and owner review matter: header and size matches do
not authenticate a sender or prove original bytes in the absence of a
provider checksum. Keep independent message and receipt digests. This is
not a provider authentication mechanism or a database write. Do not use
the generic workpaper list to clear an invoice exception.

## Optional external workpapers

No desktop or mail search. Only with owner approval, place reviewed practice
files in a separate owner-only folder on an encrypted local volume. Pin
FINANCE_EVIDENCE_DIR to its canonical absolute path (0700, outside Git),
and FINANCE_EVIDENCE_INDEX_SHA256 to the independently verified SHA-256 of
the exact UTF-8 evidence.json in that folder. Omit both to disable. Never
include household or unrelated documents. Review content before selection;
the schema can verify declared scope, not the person named inside a PDF.

```json
{
  "version": 1,
  "practice": "4410400a-84eb-4984-a7f9-68661bdb5213",
  "files": [{
    "name": "register.pdf",
    "source": "payroll",
    "period": "2026-12",
    "reference": "December register",
    "sha256": "replace-with-the-verified-file-digest"
  }]
}
```

Allowed sources: payroll, bank, lender, tax, accountant, asset, opening,
supplier. Regular owner-only files (0600), no links or subdirectories. PDF,
PNG, UTF-8 CSV or XLSX only. Max 25 MiB each and 100 MiB combined; total
expanded archive payload including base64 must fit 512 MiB. A broken pin,
missing file or invalid packet fails the backup. Unlisted files are ignored.
After adding evidence, recheck the full list and update its pin. Archive
old sets separately; never silently drop files to pass a limit. Extraction
writes the approved list, workpapers.json mapping and generated names.
This does not verify payroll remittance, certify invoices, fill missing
supplier originals, or replace the complete QuickBooks retirement archive.

## Activation and drills

1. Initially run a temporary drill. Inspect the receipt, status and inventory.
2. After key confirmation create a retained backup, then restore **that file**
   on a disconnected test machine with no production credentials. Use a secret
   manager to pipe the PKCS8 PEM to stdin (never an argument, log or chat):
   `FINANCE_EXPECTED_SHA256="$TRUSTED_DIGEST" node --import tsx scripts/finance-recovery/run.ts restore "$ARCHIVE"`.
   Set FINANCE_RECOVERY_DIR separately for the receipt. Keep the private
   key off the backup host. Validate the second copy independently once authorized.
   Restore and drill never publish. To attest a restore, transfer its small
   aggregate JSON receipt only; verify its printed digest independently on
   the trusted online host. After approval, run
   `FINANCE_RECEIPT_SHA256="$PIN" node --env-file="$CONFIG" --import tsx scripts/finance-recovery/publish-restore.ts "$RECEIPT"`.
   The restored archive, captured date, counts, public-key thumbprint and
   accounting report digest must match a verified backup on record. Re-test
   after any key change. Fingerprints displayed on receipts are SHA-256 over
   DER SPKI, not the deployment pin over the exact PEM file. The dashboard
   reads 180 recent runs and fails closed if a matching pair ages out.
3. After a successful retained-key test, configure the example launchd plist
   under scripts/finance-recovery on an always-available Mac. Substitute
   absolute checkout, node, config and private directory paths, XML-escaped.
   Validate with plutil and load as the designated user. Calendar interval
   is 02:15 machine-local (use Phoenix); sleep, logout, revoked permissions
   or loss of connectivity can delay or prevent runs. Confirm the next two
   automatic receipts and a simulated failed run in staging. Create additional
   backups before close or schema changes. Target 24h maximum exposure.
4. Repeat the offline restore at least quarterly and after key rotation.
   Never retire a key while any retained file requires it.
5. Incident: isolate affected writers, retain evidence, select last known
   good copy and compare the separate digest before decryption. Do not point
   the runner at production for a restore. It always destroys its isolated
   in-memory database on exit. For actual recovery, rebuild an isolated
   deployment from reviewed schema with all external effects disabled, map
   verified parent IDs, load validated backup data in FK order, restore files
   and review grants/policies and triggers. Reconcile account activity and
   statement fingerprints, document any post-snapshot deltas, verify access
   boundaries, and obtain owner approval before any switch or bank reconnection.
   Target four hours; the memory drill alone does not prove production RTO.

## Offline incident extraction

An alternative [detached reader](finance-offline-reader.md) needs no Git
checkout, npm packages, working database or network on the recovery host.
Prepare and verify that reader **before** an incident. The detached test
does not replace the retained archive and owner-held key drill.

Normally use the memory-only restore above. Only with explicit approval on a
disconnected, encrypted recovery volume, use the following to recover a
**durable plaintext** working set. Neither command connects to Supabase.
Use a trusted checkout matching the receipt, with dependencies installed
before going offline. Keep write credentials and live sync off the machine.
The archive is an absolute, canonical, owner-only regular file. DEST must
not exist; its parent must already be 0700 outside any Git worktree. Provide
the key via a password-manager pipe into the first command, never in an
argument, environment variable, terminal prompt, chat or file beside the archive.

```sh
FINANCE_EXPECTED_SHA256="$TRUSTED_DIGEST" node --import tsx scripts/finance-recovery/offline.ts extract "$ARCHIVE" "$DEST" --private-plaintext
FINANCE_INVENTORY_SHA256="$TRUSTED_INVENTORY" node --import tsx scripts/finance-recovery/offline.ts verify "$DEST"
```

The first command performs the full isolated restore *before* creating DEST.
Each rows-*.json file retains the database's original scoped JSON bytes.
catalog.json holds type definitions, status sidecar, constraints, security
metadata, routines and the original row manifest. Never execute SQL from
this file. documents.json maps generated filenames to original IDs; missing
files have no filename. Treat all recovered documents as untrusted content.
Annual reports-*.zip bundles contain CSVs from completed months with a
validated opening source; those reports are not close approvals.

Save the printed inventory_sha256 independently. Pass that digest as
TRUSTED_INVENTORY in a separate verification process. Verification accepts
no added, missing or altered files and rebuilds the database from the
extracted tables to repeat the accounting comparisons. The original
archive checksum is the trust anchor. A new inventory checksum is not a
replacement for it. A missing inventory, nonzero exit, mismatched digest
or incomplete evidence means stop and investigate. Keep the whole
directory private, including on error. Do not publish it, run it against
production or reconnect bank credentials. An approved recovery operator
can use these verified rows for a separate clean rebuild as described above.

## Pre-migration rehearsal

Run `node --import tsx scripts/finance-recovery/release-check.ts` first.
This uses read-only catalog queries. A first rollout expects
`not installed` and `matchers: true` (exit 2). `incomplete` (exit 2) lists missing or invalid
controls; stop and investigate instead of applying a partial set twice.
Exit 1 means the check itself failed. Repeat after the migrations:
require `installed` and `matchers: true` (exit 0) before relying on the practice writes.
The catalog checks cover the new tables, key columns, enabled triggers,
role grants and RPC signatures. The two existing bank functions replaced
by the release are checked by body hash, signature, search path and permissions.
These checks do not prove other routine bodies or the deployed UI match
this checkout. Compare deployed revisions separately.

From the reviewed release checkout on an authorized read-only host use
`node --import tsx scripts/finance-recovery/rehearse.ts` before the first
rollout only. It reads a scoped snapshot and runs only the explicit project
migration list in memory. It rolls the transaction back and checks that
the previous controls and two bank routines are intact, then commits the
same transaction only to that disposable copy. It verifies the new release inventory, confirms
a temporarily disabled feed guard is detected inside a rollback, attempts a
protected edit in a transaction that always rolls back, checks role,
actor, stale preview, approval, replay and rewrite denials and posts then
reverses a synthetic journal **inside a rollback-only transaction**. Only
explicitly reviewed defaults for the test inserts are installed in that
transaction, never captured schema expressions. Both persisted previews,
evidence, totals and attributed history must match. It captures the new
schema, checks every original table's digest, restores a second time and
compares the accounting outputs. It does not deploy, replay the original
Auth system, restore the application runtime or prove access to missing
attachments. Review the reported missing count even on an exit of 0.
