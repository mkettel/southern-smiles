# Practice accountant reports

Requires the recovery and ledger stack through the lender evidence migration,
then `20270102071546_practice_asset_workpapers.sql`. No data is seeded and no
remote delivery is configured. An active Southern Smiles administrator with the
financial module opens **Financial / Accountant**. A household workspace or a
user with only bank-feed rights cannot request the package.

1. Select complete months in a single calendar year (Phoenix), beginning no
   earlier than the validated opening source. For a year-end package use
   January through December. Check source period, review exceptions, adjustments
   and stale signatures. Imported periods are not Board-signed months.
2. Excel and the CSV ZIP contain the same 24 tables; both are for private
   working use. The CSV manifest contains file sizes, rows, SHA-256 checksums
   and the logical report digest. Signed numeric amounts are USD, not cents.
   Identifiers are text. Blank is unavailable or not applicable, never assumed
   zero. Import CSV identifier columns as text. Text beginning with spreadsheet
   control characters is protected with a leading apostrophe.
3. PDF is the shorter statement and control summary. It excludes transaction
   detail and uses built-in fonts; use the data files for full Unicode labels.
   A download recalculates the report and checks its digest against the page.
   Refresh if the evidence or revision changed. Use shorter periods if a single
   file exceeds 4.4 MB. All three downloads are private, unencrypted files;
   keep them on protected storage. No auto-email or upload.
4. Confirm the CPA's preferred basis, account groupings, opening trial balance,
   adjustment import format, ancillary documents and secure delivery process
   before treating these as a final handoff. The package is as recorded and
   does not perform a cash or tax basis conversion. Descriptions, memos, original
   attachments and raw bank narratives are omitted. Review names and source
   references before sharing. Tax filings and payment confirmation are separate.

## Controls and limitations

- Earlier source accounts and new Board account IDs are preserved separately
  even if the names match. No line is deduplicated by account display name.
  General ledger running balance is debit less credit. Unclosed trial reproduces
  it. Trial balance presents prior-year P&L as unclosed earned equity, leaving
  YTD activity on income and expense accounts. This never writes a closing journal.
- Cash flow is a management view of deposit accounts as posted. Mixed noncash
  offsets without a safe category stay in Review. Expense, ordinary card
  settlement and the payroll tax holding asset are operating by default;
  principal, owner capital and debt-linked lines are financing; fixed assets
  are investing. Confirm classifications, especially financed purchases.
  Closing cash reconciles to deposit ledger balances, not bank statements.
- Independent bank balances, payroll and lender evidence are the same checks
  as Monthly Close. A prior signature with different evidence needs review.
  Provisional splits remain marked even when the month is signed. Never
  interpret a payroll funding withdrawal as proof of tax remittance. Loan
  schedules list future dates from original schedules on currently active
  records, not a forecast, actuals, or a payoff quote.
- Enter fixed asset source schedules by stable code, one reference per
  valuation. An updated valuation is a new version with a new reference.
  Supply gross cost, method, in-service date, accumulated and YTD depreciation
  (including any year-of-disposal expense). The latest version through the
  report date is used per code. Disposals are excluded from active cost and
  accumulated totals. Values are not automatically depreciated or posted.
  Review unmapped or duplicate codes and account names; post supported
  corrections separately via Adjustments. Cost accounts use type Fixed Assets,
  with accumulated / depreciation / amortization labels excluded. Book
  depreciation uses expense accounts containing depreciation.
- If a ledger, document reference, access or revision check fails, no file
  should be distributed. Do not bypass the close checks by labeling a draft final.

## Verification

Run `node --import tsx --test lib/finance-package.test.ts`. The practice-only
`scripts/finance-recovery/package-check.ts YYYY-MM YYYY-MM` uses the recovery
CLI's read-only source. It renders all three formats in memory and reports
counts, lengths and controls, never file contents. No local financial export
or network delivery is made by that script.
