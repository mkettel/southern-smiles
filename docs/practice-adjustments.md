# Accountant adjustments

Requires the review and migration sequence documented in financial-integrity.md, then
practice_adjustments. The service role can read the register but cannot directly edit
workflow tables. The private transition function checks the practice, active admin,
state, ledger revision, dates, account and balanced cents. The server recomputes the
preview from the ledger; it never accepts statement figures from the browser.

1. In Financial > Adjustments, use a unique document reference and an effective date
   after the historical source cutoff. List bookkeeping chart accounts once each.
   Posting changes the ledger only. No transfer, payment, payroll submission, automatic
   reconciliation or import of a synthetic bank transaction takes place.
2. Keep sensitive supporting evidence inside the practice. A reference is required.
   One PDF up to 4 MiB is optional; its SHA-256 is checked at upload, download and
   recovery. PDFs are attachments, never rendered as trusted Web content. Keep the
   source document independently. Validate the contents before approval.
3. Save a draft. Compare period income, balance sheet and account-level changes.
   For a full calendar year, check the following January 1 opening column as
   well. It shows the impact before new-year transactions, with income and
   expense accounts reset to zero and earnings carried once in equity. It
   projects the saved statement version, not a new January transaction.
   Approve with a review note. Posting is a separate affirmative confirmation.
   A changed preview needs fresh approval. The same practice admin can complete both
   steps; this is not mandatory dual control. Dismiss and replace incorrect drafts.
4. A posting writes its journal, lines, audit events, approved version and after/before
   trial and statement summaries atomically. Its signed month, if applicable, retains
   the original signature. Review updated statements and sign a new version at close.
   For a mistake, draft the exact opposite entries on an appropriate date. Approve
   and post separately; at most one active reversal can exist per original. Never
   delete the original or re-use the same document reference for an unrelated event.

For evidentiary comparison, the stored version hashes stable journal dimensions (not
database-generated line identifiers). Reporting is on the as-recorded basis. For
historical corrections within imported coverage, seek the CPA's effective-date
instruction rather than replacing the opening source. A loan or payroll reallocation
journal is not a lender confirmation or proof of tax remittance.
