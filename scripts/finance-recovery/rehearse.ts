import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import {
  capture,
  tableList,
  verifySource,
  inventory,
  payloadSql,
  anchorSql,
  parseAnchor,
  requireReleaseScope,
  type Source,
} from "./source";
import { restore, reportFingerprints } from "./restore";
import { prepare, verifyArchive } from "./archive";
import { exerciseRelease } from "./exercise";
import { releaseCheckSql, releaseStatus } from "./release-check";
import { cashFlowToday } from "../../lib/financial-cash-flow";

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

async function readback(db: PGlite, original: Source): Promise<Source> {
  const inv = await db.query<{ names: string }>(inventory);
  const names = tableList(JSON.parse(inv.rows[0].names));
  const [anchor] = (await db.query<Record<string, unknown>>(anchorSql(names))).rows;
  const meta = parseAnchor(names, anchor);
  const data: Source["data"] = {};
  for (const name of names) {
    const { rows } = await db.query<{ body: string }>(
      `select convert_from(payload,'UTF8') as body from (${payloadSql(name)}) x`,
    );
    data[name] = rows[0].body;
  }
  const migrated = {
    ...meta,
    data,
    captured: original.captured,
    connectionStates: original.connectionStates,
  };
  verifySource(migrated);
  requireReleaseScope(migrated.catalog);
  for (const part of original.manifest)
    if (!migrated.manifest.some((m) => m.name === part.name && m.n === part.n && m.hash === part.hash))
      throw Error("Original changed");
  return migrated;
}

type Stage = (stage: string) => void;
async function inspectRelease(source: Source, db: PGlite, progress: Stage) {
  progress("sandbox roles");
  await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
   alter table public.practices add column slug text default 'ssmiles';
   alter table public.profiles add column role text,add column is_active boolean default false;
   grant select on all tables in schema public to service_role;
   grant update on public.accounting_journal_entries to service_role;`);
  for (const file of release) {
    progress(file);
    await db.exec(readFileSync(new URL("../../supabase/migrations/" + file, import.meta.url), "utf8"));
  }
  progress("release inventory");
  const checks = releaseStatus((await db.query(releaseCheckSql)).rows);
  if (checks.status !== "installed") {
    progress("release inventory: " + [...checks.missing, ...checks.invalid].join(", "));
    throw Error("Missing release controls");
  }
  progress("disabled guard detection");
  await db.exec("begin");
  try {
    await db.exec("alter table public.financial_connections disable trigger practice_feed_gate");
    const broken = releaseStatus((await db.query(releaseCheckSql)).rows);
    if (
      broken.status !== "incomplete" ||
      broken.invalid[0] !== "trigger:financial_connections.practice_feed_gate"
    )
      throw Error("Disabled trigger not detected");
  } finally {
    await db.exec("rollback");
  }
  progress("closed period lock");
  // This connection only exists inside PGlite. Even a successful update is rolled back.
  await db.exec("begin;set local role service_role");
  let blocked = false;
  try {
    await db.exec(`update public.accounting_journal_entries set description='Isolation probe' where id=(
     select id from public.accounting_journal_entries where status='posted' and public.period_is_protected(practice_id,entry_date)
     order by entry_date desc,id limit 1)`);
  } catch (e) {
    if ((e as { code?: string }).code !== "P7001") throw e;
    blocked = true;
  } finally {
    await db.exec("rollback");
  }
  if (!blocked) throw Error("Protected edit did not fail");
  await exerciseRelease(
    db,
    JSON.parse(source.data.accounting_source_baselines),
    cashFlowToday(new Date(source.captured)),
    progress,
  );
  progress("new schema capture");
  return readback(db, source);
}

export async function rehearse(source: Source, progress: Stage = () => {}) {
  requireReleaseScope(source.catalog, true);
  const baseline = reportFingerprints(source.data, source.captured, source.connectionStates);
  let migrated: Source | undefined;
  progress("initial restore");
  const before = await restore(source, async (db) => {
    migrated = await inspectRelease(source, db, progress);
  });
  if (!migrated) throw Error("No post-migration data");
  progress("new archive inventory");
  const archive = await prepare(migrated);
  verifyArchive(archive);
  progress("post-migration restore");
  const after = await restore(migrated);
  if (
    JSON.stringify(baseline) !==
    JSON.stringify(reportFingerprints(migrated.data, source.captured, source.connectionStates))
  )
    throw Error("Reports changed");
  return {
    migrations: release.length,
    catalog: "installed; disabled trigger detected inside rollback",
    tablesBefore: before.tables,
    tablesAfter: after.tables,
    rows: after.rows,
    foreignKeys: after.foreignKeys,
    protectedEdit: "blocked",
    adjustmentCycle: "approved, reproduced and reversed inside rollback",
    denied: ["non-service role", "invalid actor", "stale revision", "early post", "replay", "rewrite"],
    unchangedReports: true,
    posted: after.postedEntries,
    packages: after.packages,
    unavailableOriginals: archive.missing.length,
  };
}

if (process.argv[1]?.endsWith("/rehearse.ts")) {
  let step = "source";
  Promise.resolve()
    .then(() =>
      rehearse(capture(), (s) => {
        step = s;
      }),
    )
    .then((result) => console.log(JSON.stringify(result)))
    .catch((error) => {
      const info = String(error?.message ?? "");
      const state = info.match(/\b[A-Z0-9]{5}\b/)?.[0];
      const reason = /^Isolated restore failed at (columns|constraint|readback|load): [a-z0-9_]+/.exec(
        info,
      )?.[0];
      console.error(
        "Release rehearsal failed at " +
          step +
          (state ? " (" + state + ")" : "") +
          (reason ? ": " + reason : ""),
      );
      process.exitCode = 1;
    });
}
