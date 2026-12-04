# Owner bank balance stats

Scope: Southern Smiles only. Profit is not changed.

- Cash in Bank: current balances of Income 2625, Monthly Bills 9777, Specialists Fund 6356, Equipment 9664 and Business Profit 6791.
- Total Reserves: Business Profit 6791 only, intentionally also part of Cash in Bank.
- Accounts are pinned by immutable account IDs, not editable nicknames or fuzzy matching.
- Friday 15:45 America/Phoenix = `45 22 * * 5` UTC. Existing morning financial sync remains unchanged.
- The dedicated authenticated cron requests Plaid balances using accountsBalanceGet, refreshes the existing connection, then records both stats in one database transaction. It rejects inactive, missing, null, non-USD or not-refreshed accounts. Negative balances are retained.
- Daily financial-account snapshots continue in the existing financial balance history. These two Owner stats use weekly snapshots, never summed daily values, starting the week of November 30. Older stat entries are untouched.
- Existing weekly entries at initial activation are retained as manual overrides. Any weekly value edit becomes an override, including legacy editors. Future snapshots update calculated_value but preserve the reported override. Reset to calculated restores the latest stored snapshot for that week without refreshing or backdating today's balances.
- Private source snapshot storage and privileged RPCs are service-role-only. Reset additionally checks the actor's active practice membership and role assignment.

## Release order

1. Review/merge this PR and verify the Vercel deployment. The new endpoint fails closed until the migration is applied.
2. Apply `20261204184648_owner_bank_stat_snapshots.sql`. This changes only the two target stat configurations and adds integration objects; it does not write stat values.
3. Invoke the production cron endpoint with the existing CRON_SECRET (never print the secret) and inspect the two weekly entries and the private snapshot. Invoke again to verify repeatability.
4. Confirm the production cron appears at Friday 22:45 UTC. Check responses/logs on failures; a failed run must not be reported as a fresh stat value.

## Verification

`npm test`, `npx tsc --noEmit`, scoped ESLint.

Database behavior: execute `BEGIN;`, migration, `scripts/test-owner-bank-sync.sql`, `ROLLBACK;` together against the configured practice. The fixtures temporarily modify rows inside the transaction only. Never commit the test script. It checks account sums, reserves, idempotence, overrides, reset, stale/missing accounts, negative balances, initial manual preservation and RPC permissions.

The live schedule and first live snapshot must be verified after deployment; unit tests alone do not establish that production is running.
