# Southern Smiles finance release

Review this as one coordinated application and database release. Review slices
are not independent deployment instructions. Do not merge a dependency twice,
switch the household ledger, change a historical posting or infer approval
from a passing preview. The current deployment stays in service until the
operator and owner approve the rollout.

## Before approving a production window

1. Pin the reviewed Git revision and intended application build. Compare it with
   the deployed version, including upstream work since the last review. Use a
   clean dependency install, type checks, the library and retirement tests,
   a Next production build and an authenticated staging smoke test. Confirm
   service-role writes are available only behind active practice admin checks.
2. On the approved host with read-only access follow [recovery](financial-recovery.md).
   Validate the **exact** practice, project, pinned files, source snapshot and
   live catalog. Migration names or registry timestamps are not reliable proof
   of installation. Do not run a blanket database push, mark versions as
   applied, replay old data changes or automatically resolve a registry conflict.
   Review each difference with the operator before a production migration.
3. Confirm the owner's key, private storage, an independent checksum and
   a retained `backup --before-upgrade`. Restore the retained copy offline
   with the owner's key. Verify every table digest, relationship, document,
   posted entry and report fingerprint. A temporary-key test does not count.
   Stop on missing or changed evidence. If only external invoice originals are
   missing, use the existing approved receiving access or verified raw supplier
   email exports first. Do not assume a future web deployment will recover expired files.
4. Keep bank links, mail delivery, scheduled jobs and external effects disabled
   in any staging recovery. Do not copy secrets or live household rows. On
   the pre-upgrade database the read-only `release-check.ts` must return
   `not installed` and `matchers: true`. A partial install, unexpected matcher
   or check failure is a stop, not permission to retry the batch.

## Reviewed SQL

Run from the checkout using Node with the project's locked dependencies:

```sh
node --import tsx scripts/finance-recovery/release-check.ts
node --import tsx scripts/finance-recovery/rehearse.ts
node --import tsx scripts/finance-recovery/review-sql.ts "$NEW_PRIVATE_DIRECTORY"
```

The last command is offline. It writes a review-only transaction ending in
**ROLLBACK** and a checksum manifest into a new private directory. Its parent
must already be owner-only outside Git. Review as text. The transaction
digest must equal the rehearsal's digest. This is not an installer. Never
feed an archive, an edited worksheet or unchecked SQL into a production
editor. The rehearsal commits only to disposable local PostgreSQL. It also
tests rollback, guard failures, historical protection, an approval/reversal
cycle with synthetic evidence and a second isolated restore.

The dependency order is explicit in [review-sql.ts](../scripts/finance-recovery/review-sql.ts):

| Step | Migration | Purpose |
| --- | --- | --- |
| 1 | 20270102062711 | Aggregate recovery history |
| 2 | 20270102063427 | Practice ledger protections, history and bank matchers |
| 3 | 20270102064350 | Adjustments, versions and revision checks |
| 4 | 20270102065102 | Monthly controls and evidence |
| 5 | 20270102065953 | Payroll evidence and settlement protections |
| 6 | 20270102070855 | Lender evidence and changes in terms |
| 7 | 20270102071546 | Fixed asset workpapers |
| 8 | 20270102073740 | Immutable supplier originals |
| 9 | 20270102074306 | Recovery key and report fingerprints |
| 10 | 20270102081651 | Bank dates and independent statement evidence |
| 11 | 20270102082412 | Bank feed ownership and change guard |

## Authorized release and verification

- Stop practice financial writes and concurrent syncs under an approved
  change window. Protect other tenants on the shared project. Recheck for
  source drift and retain a current verified safety copy. Have the operator
  apply only the reviewed schema changes in order under transactional
  protection through the normal change process. Record the exact digests,
  actual deployment and operator decision. Do not use registry repair as
  a substitute for review.
- Require `release-check.ts` to report `installed` **and** `matchers: true`.
  Then deploy the matching reviewed application through the protected branch
  workflow. Confirm the live revision and the signed-in practice pages.
  Check Recovery, Monthly close, Adjustments, Loans, Reports and Accountant.
  Inspect the signed-in role boundaries, unauthenticated denial and household
  isolation. Do not make a test journal in the real books.
- Compare the original scoped row hashes and pre/post report totals at the
  same cutoff, separating any approved concurrent changes. Validate the
  approved invoice-preservation batch, backup, offline restore, notifications
  and independently checked receipt separately. Only activate nightly operation with owner
  approval after proving the retained files; confirm two actual scheduled runs.
  A successful build, balanced statements or a green staging database alone
  cannot certify the books.
- On failure keep writers paused. Before commit roll back the transaction;
  after commit retain evidence, isolate the affected version, review application
  compatibility and use a separately approved forward repair. Never drop
  history, delete files, reissue checks, reset the database or silently revert
  journal entries. A production restore is a separate owner-authorized event.

## Normal owner review

The time target is 10-15 minutes once statements and reports are available.
Do not sign to meet a time target. The first catch-up will take longer.

1. **Recovery:** verify a current retained copy, complete documents and recent
   restore. Keep a separate trusted receipt hash.
2. **[Monthly close](practice-close.md):** pick the completed Arizona month.
   Resolve only open checks. Use independent statements for missing or
   inconsistent observations. Verify both legs of transfers and any pending
   settlement. A zero arithmetic difference is not proof of completeness.
3. **[Payroll](practice-payroll-review.md) and [loans](lender-controls.md):**
   obtain reports in the signed-in browser. Match cash once, keep unsettled
   liabilities open and confirm lender balances quarterly and at year end.
4. **[Adjustments](practice-adjustments.md):** preserve original evidence.
   Review balanced changes, preview, approve, post and recheck. Reverse by
   a linked entry, not a history edit. Sign when blockers are clear.
5. **[Accountant](accountant-reports.md):** review exports and any provisional
   items before sharing through the approved channel. Check [integrity](financial-integrity.md)
   after any revisions. [QuickBooks retirement](quickbooks-retirement.md) has
   separate history, balance, recovery and explicit cancellation gates.
