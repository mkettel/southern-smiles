# Southern Smiles month-end review

Financial > Monthly close defaults to the last completed Arizona month. Review the
exceptions first. Do not copy a bookkeeper's result merely because it differs.

1. Match all independent accounts, including accounts that are not linked. Bank
   readings are the nearest observation within 12 hours of the midnight boundary
   in Phoenix, not statements. Credit balances are positive debt. A later match
   suggests timing, not a waiver. If a reading is absent or off, enter the actual
   opening and closing balances and a statement reference. Do not enter an expected
   amount. Account differences must still be zero; a new note cannot clear them.
   For bank readings only, a pending match identifies when all outstanding,
   unlinked USD items for the period are in the final seven days and together
   equal the unexplained balance change. It never uses a subset, modifies a
   statement or settles a transaction. A prior opening gap stays separate.
2. Inspect pending settlements, unposted, removed, foreign-currency or mismatched
   transactions in Bookkeeping. Existing named-card and reciprocal-reference rules
   still handle uniquely supported transfers during bank sync. Match each settled
   item to a unique posted cash line including direction and amount. Both sides of
   card/internal transfers must exist. Identical-looking charges, exclusions and
   date shifts need a reference. A source correction or a ledger change is required
   for substantive errors. Reviewed exclusions do not replace bank evidence.
3. Check handoff payments on both accounts. The mask and type identify candidate
   accounts, not proof of ownership. Ambiguity, an unmapped balance or a missing
   source keeps the balance open. A possible two-sided duplicate in the first five
   days needs a documented cross-check. Use a separately approved adjustment for
   genuine overlaps; preserve feed records. Record the finding once per matching
   source and pair. Confirm any later manual corrections with independent records.
4. Review funding, lender evidence and the statement totals. A zero balance-sheet
   difference proves arithmetic, not completeness. Record qualified loan splits
   as provisional. Never mark a tax as paid based only on a payroll preview.
5. Sign only after the open checks clear. A signed version stores statement totals,
   trial balance, bank evidence, match results, review references, owner and digests.
   The database requires the same inspected revision. Older signatures are retained;
   earlier-format signatures do not certify these additional checks. Later ledger
   changes are reviewed as a new version, never by reopening the original journal.

## When the bank and ledger use different dates

Open the transaction exception and compare the **journal date** with the **bank date**.
For a unique, settled USD cash line within seven days, record the source reference
once in either affected month. Check the verified timing row in both months. The
closing difference attributed to timing carries into the next opening and reverses
on settlement. Neither the original dates nor the income or expense move. A changed
source, conflicting match, missing statement balance or remaining difference still
requires review. Never use a timing decision to hide a handoff overlap.

If the provider removed a posted item, check the original statement and possible
replacements. Record that account's opening and closing balances first. Only an
unambiguous single-account bank posting with no same-amount item within seven
days can accept statement-line evidence. Enter the exact statement date, direction,
amount and reference, and attest only after checking for duplicates. Statement-only
activity is separate from the feed; it does not restore a removed row, re-post any
cash or certify the whole account. Changing the statement invalidates that proof.
A missing transfer side, possible replacement or lender payment needs separate
reconciliation; do not recreate a bank transaction to get a match.

## Deployment and verification

Apply the full reviewed migration set, including bank line evidence, before the
dependent application. New practice signatures use the private transaction and public scoped
RPC. The practice action verifies the authenticated owner and recomputes all evidence.
The browser cannot supply totals, a ledger patch or a substitute signature.
If a sync completes or a connection loses readiness during review, refresh
and check the exceptions again. An in-flight sign-off must use the same
evidence revision. Only connection ID, status, transaction readiness and the
last transaction sync time enter connection history, never provider secrets.
Other practices keep their existing workflow. Households have no Monthly close tab.
Never mark a month ready on missing migrations. The follow-up payroll/loan controls
are required for payroll periods. During rollout any ADP period without those
controls remains blocked. No signed record is backfilled or re-signed by this code.

Read-only comparison of bank and journal checks (without human decisions or payroll
clearance): `npx tsx scripts/finance-recovery/close-check.ts`. Financial evidence
belongs in the secured practice, not in repository fixtures.
