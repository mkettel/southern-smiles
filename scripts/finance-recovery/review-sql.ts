import { projectMigrations } from "./migrations";
import { releaseCheckSql, matcherCheckSql } from "./release-check";
import { privateFolder, writeMember } from "./local-files";
import { practice, sha } from "./source";

// Explicit list. Only reviewed project files run on the throwaway database.
// Never execute a function, expression or SQL statement supplied by an archive.
export const release = [
  "20270102062711_financial_recovery_events.sql",
  "20270102063427_practice_ledger_guardrails.sql",
  "20270102064350_practice_adjustments.sql",
  "20270102065102_practice_close_evidence.sql",
  "20270102065953_payroll_evidence.sql",
  "20270102070855_practice_lender_evidence.sql",
  "20270102071546_practice_asset_workpapers.sql",
  "20270102073740_practice_invoice_files.sql",
  "20270102074306_practice_recovery_key.sql",
  "20270102081651_practice_bank_line_evidence.sql",
  "20270102082412_practice_feed_guard.sql",
];

export function reviewBundle() {
  const project = projectMigrations();
  const files = release.map((name) => {
    const next = project.find((f) => f.name === name);
    if (!next) throw Error("Unpinned migration");
    return next;
  });
  const pre = `-- Practice finance: schema rehearsal. No credentials, approval or remote execution.
begin;
set local lock_timeout='5s';
set local statement_timeout='90s';
do $before$
begin
  if not exists(select from public.practices where id='${practice}' and slug='ssmiles')
    or exists(select from (${releaseCheckSql}) c where present)
    or not (select matches from (${matcherCheckSql("prior")}) c)
    then raise exception 'Unexpected practice / prior release / bank matcher state'; end if;
end
$before$;`;
  const post = `do $after$
begin
 if exists(select from (${releaseCheckSql}) c where not present or not valid)
   or not (select matches from (${matcherCheckSql("upgraded")}) c)
   then raise exception 'Incomplete release or unexpected grants'; end if;
end
$after$;`;
  const transaction =
    [pre, ...files.map((f) => "-- " + f.name + " sha256 " + f.sha256 + "\n" + f.sql), post].join("\n\n") +
    "\n";
  return {
    transaction,
    files: files.map((f) => ({ name: f.name, sha256: f.sha256 })),
    digest: sha(transaction),
  };
}

// No database connection, write switch or deployment command. Only the trusted
// local in-memory rehearsal can commit this transaction.
export function writeReview(destination: string) {
  const bundle = reviewBundle();
  const dir = privateFolder(destination, true);
  const file = writeMember(dir, "review-only.sql", bundle.transaction + "rollback;\n");
  const index = writeMember(
    dir,
    "manifest.json",
    JSON.stringify(
      { version: 1, review: file, transaction_sha256: bundle.digest, migrations: bundle.files },
      null,
      2,
    ),
  );
  return {
    count: bundle.files.length,
    manifest: index.sha256,
    review: file.sha256,
    transaction: bundle.digest,
  };
}
if (process.argv[1]?.endsWith("/review-sql.ts")) {
  try {
    if (!process.argv[2] || process.argv[3]) throw Error("Choose one review folder");
    console.log(JSON.stringify(writeReview(process.argv[2])));
  } catch {
    console.error("Could not stage the reviewed migration set. Do not use any partial output.");
    process.exitCode = 1;
  }
}
