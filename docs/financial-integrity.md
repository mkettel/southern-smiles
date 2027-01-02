# Practice ledger controls

Apply the practice_ledger_guardrails migration through reviewed migrations before exposing
Ledger checks to Southern Smiles admins. It installs no opening balances, edits no data,
and creates no sign-off. The migration requires the existing close, baseline, journal, card
matching and loan migrations. The changes are limited to the practice ledger. Test both
the household Transactions and Add expense flows separately. No household audit records
are copied into the practice.

## What the checks establish

- Every posted raw journal must balance in integer cents. A second pass validates the
  independent imported opening entry, approved coverage and source totals, substitutes
  the historical ledger through its cutoff, and includes later Board journals once.
  The source and current account IDs are deliberately distinct. Combine accounts only
  after accepting a crosswalk; an equal name is not proof of identity.
- The statement uses debit-positive balances. Equity includes posted equity, prior
  unclosed earnings, and calendar-year current income less expenses. The rollover
  check compares prior closing vs January opening for every account and carried
  earnings vs prior accumulated profit. This is an arithmetic control, not lender
  confirmation or acceptance of the final source balances.
- Bank exceptions cover post-handoff transactions. A settlement needs an exact posted
  journal link and an unused line on the same account with the correct amount and
  sign. A removed bank item is not a reversal. Same-day equal charges may be real;
  do not delete or reclassify to make an alert disappear. Review voided exclusions
  and date shifts using statements and comparison records. Check cutover dates
  explicitly. Run the same aggregate checks on a read-only snapshot with
  `npx tsx scripts/finance-recovery/audit.ts` using the recovery runbook credentials.
- Practice ledger readers filter bank activity and readings to included accounts.
  Excluded banks appear as unnamed structural references. Fetch specific historical
  transactions only when needed by the journal. Unassigned activity blocks a read.
  The audit log records bank inclusion changes; excluded details are omitted.
  Changes to excluded transactions referenced by the ledger still invalidate a
  review using the record ID without copying unrelated amounts or descriptions.

## Changes and locks

- The active source and any signed month are protected, including both old and new
  dates. Late feed activity is retained for review; category, card and loan matchers
  skip the protected posting, not the feed. Closed-period corrections require new
  controlled journals, never editing or deleting the original or opening source.
- Service-side actions and the database enforce the practice boundary. Audit events
  store the old and new values (sign-off contents remain in the original signed
  versions), transaction reference, and the actor when available. For unattended or
  legacy operations where there is no user claim, the DB principal is recorded,
  not an inferred human. Audit coverage begins at migration, not retroactively.
  Service clients cannot change or delete prior events. Privileged infrastructure
  operators are not cryptographically prevented from changing the database; keep
  the independent encrypted history.
- Admin statement reads page with exact counts and check for a concurrent change on
  both sides of the read. The practice lock is only held for atomic writes. If a
  read cannot be validated the page stays unavailable; do not infer a zero balance.
  Review change history for late imports and inspect independent statement endpoints
  in Monthly close. A new signed version must never erase an earlier one.
