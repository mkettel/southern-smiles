# Practice-only historical archive

This is a local evidence tool, not a QuickBooks connector. It cannot sign in,
post a transaction, issue a payment, send files or change the subscription.
A green check is **never** a cancellation instruction. Keep old exports and
earlier versions, even if superseded. Never put records or credentials in Git.

## Collect only with the owner's access

Use the existing project runtime (Node with tsx) and a local Python 3.12
environment with the packages in scripts/finance-retirement/requirements.txt.
The supplied workspace runtime already includes them. Do not open active
content, enable macros or use outside document-conversion services. Work in
a new, owner-only directory on private, encrypted, non-synced local storage
outside the repository. No destination has been provisioned by this tool.

1. Confirm the practice company from an independent identifier. Inventory the
   earliest available history, most recent transaction, inactive accounts,
   account-by-statement reconciliation list, all attachment IDs, company lists,
   custom reports and audit history. Keep screen totals, date ranges, accounting
   basis and evidence of the last page with the source. Check filtered, archived,
   voided and deleted activity as well as active items. Include later corrections
   and refresh the exports after the December close. Do not change any record.
2. Set ROOT to a **new** private absolute directory. Use the oldest available
   year and the last year with data (not just the recent visible range):
   `python3 -B scripts/finance-retirement/inventory.py init "$ROOT" --first "$FIRST" --last "$LAST"`.
   Store originals inside the matching records/all or records/YYYY subfolders.
   Preserve native exports. Break large reports into contiguous, documented
   periods without gaps or overlaps. Keep source IDs; the content hash is not
   a substitute for an attachment identifier.
3. Run `python3 -B scripts/finance-retirement/inventory.py scan "$ROOT"`. A
   review-*.json records hashes, sizes, errors, units, counts and coverage.
   Exit 2 means incomplete; 1 means verification failed. Preview and compare
   the originals, footer totals and source counts. In scope.json fill company
   name exactly as shown on the trial, reference, reviewer, first/last-year
   evidence, cutoff date and final-close refresh flag. Each group needs
   independent source evidence, expected files, expected source items and
   reviewed items. A report row count includes headings and totals and is NOT
   the count of business records. Count one unit per source item only once;
   mirrored formats may have zero additional items. Group states:
   - exported: list files per the example below. Only mark reviewed after
     checking metadata, date range, controls and readability against source.
   - none: zero counts and evidence the category does not apply, not a substitute
     for a missing required report. Pending and unavailable block completion.
   - unavailable: record the limitation and what must be requested; no bypass.
4. Verify each statement against the reconciliation index and each attachment
   against its index. Explain shared content using duplicate_reason. Use
   additional-records for nonstandard reports, preserving original names. If
   a source is unparseable, keep the original and escalate rather than replacing
   it with a guessed conversion. Preserve private scan notes separately.
5. After final refresh:
   `python3 -B scripts/finance-retirement/inventory.py freeze "$ROOT"`.
   It only creates manifest.json when there are no known coverage gaps. Recheck
   with `python3 -B scripts/finance-retirement/inventory.py verify "$ROOT"`.
   Keep the manifest SHA-256 separately. For later changes create a new version.
   Readability checks include every PDF page (bounded render), workbook and
   CSV rows, images and ZIP members. Encrypted, unusual formats, malformed,
   header-only CSV, nested ZIP and large files (>256 MiB) require review.
   No tool can prove that an omitted source record was never available.

Example file item (use actual values and relative path; placeholders fail):

```json
{"path":"2026/journal/part-01.csv","source_id":"unique source ID and range","items":0,"unit":"rows","count":0,"sha256":"from scan","reviewed":false}
```

## Compare before handoff

Use a final flat three-column CSV trial balance with explicit company, December
31, 2026 date, basis, debit and credit columns and control total. Confirm basis
comparability with the CPA. The command rejects different layouts or duplicate
labels rather than silently dropping rows. Use the reviewed relative path:

`python3 -B scripts/finance-retirement/compare.py "$ROOT" 2026/trial-balance/final.csv --basis Cash`

This invokes the read-only pinned practice capture (same CLI requirements as
financial-recovery.md). A private cutover-*.json shows every Board key, raw
2026 closing amount, presentation trial, January opening and mismatches in
signed integer cents (debits positive). New January activity is not an opening.
Only exact, unique names auto-match. For reviewed groupings, pass --crosswalk
with a private file containing practice, trial_sha256 and accounts keyed by
Board key, each with target (exact trial label) and evidence. All members of
a group must be explicitly mapped and have the same statement class. Resolve
even offsetting gaps. Do not add a balancing plug. Keep comparisons and mapping
files as independent workpapers; only files under records plus scope and
manifest are in the sealed archive. Never store credentials or keys there.

## Seal, restore and verify

Only after key custody is established: use the same independently pinned
FINANCE_PUBLIC_KEY_FILE and FINANCE_PUBLIC_KEY_SHA256 as Board recovery.
Use new private directories on approved local storage. Keep SHA-256 values in
a separately trusted place. The index is encrypted last; partial sets are not
verified. No private keys on disk, in arguments or chat.

```sh
node --import tsx scripts/finance-retirement/vault.ts seal "$ROOT" "$SEALED" "$MANIFEST_SHA256"
# On a disconnected recovery machine, pipe the owner's PKCS8 from their manager to stdin:
node --import tsx scripts/finance-retirement/vault.ts restore "$SEALED" "$NEW" "$INDEX_SHA256"
python3 -B scripts/finance-retirement/inventory.py verify "$NEW"
```

Verify the held digest and inspect restored originals and financial totals.
A failed restore might leave partial plaintext; isolate the directory. Never
overwrite the source. Before any cancellation, separately confirm full coverage,
secure archival custody and independent recovery, resolved account differences,
CPA requirements and access to tax and payroll history. Owner approval required.

Tests: `python3 -B -m unittest discover -s scripts/finance-retirement` and
`node --import tsx --test lib/finance-cutover.test.ts`. These use fictional
data and ephemeral keys, with no financial account sign-in.
