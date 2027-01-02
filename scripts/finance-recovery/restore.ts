import { PGlite } from "@electric-sql/pglite";
import { buildAccountantPackage } from "../../lib/accountant-package";
import { effectiveLedger, statements } from "../../lib/finance-statements";
import { cashFlowToday } from "../../lib/financial-cash-flow";
import { payloadSql, sha, verifySource, type Source } from "./source";

import { readLedger, packageInput } from "./snapshot-input";
import { buildReports, reportDates, type Reports } from "../../lib/finance-package";
import { lastClosedMonth } from "../../lib/practice-close";
export { readLedger } from "./snapshot-input";

export function reportFingerprints(
  data: Source["data"],
  captured: string,
  states?: Source["connectionStates"],
  onPackage?: (pack: Reports) => void,
) {
  const raw = readLedger(data);
  const full = buildAccountantPackage({ ...raw, from: "0001-01-01", through: "9999-12-31" });
  const effective = effectiveLedger(raw, JSON.parse(data.accounting_source_baselines));
  const today = cashFlowToday(new Date(captured));
  const first = effective.baseline?.from ?? raw.entries.map((e) => e.entry_date).sort()[0] ?? today;
  const periods: Record<string, string> = {},
    packages: Record<string, { worksheets: number; digest: string }> = {};
  const latest = lastClosedMonth(today);
  const reports = effective.baseline ? packageInput(data, states) : null;
  const hash = (value: unknown) => sha(JSON.stringify(value));
  for (let year = Number(first.slice(0, 4)); year <= Number(today.slice(0, 4)); year++) {
    const from = year === Number(first.slice(0, 4)) ? first : year + "-01-01";
    const through = year === Number(today.slice(0, 4)) ? today : year + "-12-31";
    const start = from.slice(0, 7);
    if (reports && start >= "2026-01" && start <= latest) {
      const end = year === Number(latest.slice(0, 4)) ? latest : year + "-12";
      const pack = buildReports(
        reports,
        reportDates(start, end, latest),
        JSON.parse(data.accounting_change_history ?? "[]").length,
      );
      packages[year] = { worksheets: pack.tables.length, digest: pack.digest };
      onPackage?.(pack);
    }
    const s = statements(effective, from, through);
    periods[year] = hash({
      trial: s.extract.account_activity,
      ledger: s.extract.journal,
      profit: s.profit,
      balance: s.balance,
    });
  }
  return {
    rawLedger: hash(full.journal),
    postedEntries: new Set(full.journal.map((l) => l.entry_id)).size,
    periods,
    packages,
    signoffs: sha(data.financial_close_versions),
    loanHistory: sha(data.financial_loan_payments),
  };
}

// Only reconstruct typed relations in memory. No production connection, trigger
// bodies, grants, auth sessions, remote extensions or network services here.
const columnType =
  /^(?:uuid|text|bigint|boolean|date|integer|timestamp with time zone|jsonb|numeric(?:\(\d+,\d+\))?)$/;
const keyPattern = /^(?:PRIMARY KEY|UNIQUE) \([a-z0-9_, ]+\)$/;
const fkPattern =
  /^FOREIGN KEY \([a-z0-9_, ]+\) REFERENCES (?:public\.)?[a-z_]+\([a-z0-9_, ]+\)(?: ON DELETE (?:SET NULL|CASCADE|RESTRICT))?$/;
export async function restore(source: Source, inspect?: (db: PGlite) => Promise<void>) {
  verifySource(source);
  const original = reportFingerprints(source.data, source.captured, source.connectionStates);
  const db = new PGlite();
  let phase = "initialization";
  let foreignKeys = 0;
  try {
    await db.exec(
      "SET TIME ZONE 'UTC'; CREATE TABLE practices(id uuid PRIMARY KEY); CREATE TABLE profiles(id uuid PRIMARY KEY, practice_id uuid REFERENCES practices(id));",
    );
    const tables = ["practices", "profiles", ...source.catalog.map((t) => t.name)];
    for (const t of source.catalog) {
      phase = "columns: " + t.name;
      const columns = t.columns.map((c) => {
        if (!columnType.test(c.type)) throw Error("Review new field type");
        return '"' + c.name + '" ' + c.type + (c.required ? " NOT NULL" : "");
      });
      await db.exec(`CREATE TABLE public.${t.name} (${columns.join(",")})`);
    }
    for (const name of tables) {
      phase = "load: " + name;
      await db.query(
        `INSERT INTO public.${name} SELECT * FROM jsonb_populate_recordset(null::public.${name},$1::jsonb)`,
        [source.data[name]],
      );
    }
    for (const kind of ["p", "u", "f"]) {
      for (const t of source.catalog) {
        for (const c of t.constraints.filter((c) => c.kind === kind)) {
          phase = "constraint: " + c.name;
          if (!(kind === "f" ? fkPattern : keyPattern).test(c.definition))
            throw Error("Unrecognized constraint");
          await db.exec(`ALTER TABLE public.${t.name} ADD CONSTRAINT "${c.name}" ${c.definition}`);
          if (kind === "f") foreignKeys++;
        }
      }
    }
    const restored: Source["data"] = {};
    for (const name of tables) {
      phase = "readback: " + name;
      // Verify already-redacted historical rows byte-for-byte. Running a new
      // capture projection here could silently hide an altered status or
      // make an older, valid archive impossible to restore.
      const query =
        name === "financial_connections"
          ? "select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]')::text as body from public.financial_connections t"
          : `SELECT convert_from(payload,'UTF8') AS body FROM (${payloadSql(name)}) data`;
      const { rows } = await db.query<{ body: string }>(query);
      restored[name] = rows[0].body;
      if (sha(restored[name]) !== sha(source.data[name])) throw Error("Round trip mismatch");
    }
    phase = "report comparisons";
    const reproduced = reportFingerprints(restored, source.captured, source.connectionStates);
    if (JSON.stringify(original) !== JSON.stringify(reproduced)) throw Error("Changed report");
    if (inspect) {
      phase = "isolated checks";
      await inspect(db);
    }
    return {
      tables: tables.length,
      rows: source.manifest.reduce((sum, t) => sum + t.n, 0),
      foreignKeys,
      ...reproduced,
    };
  } catch (e) {
    const code = (e as { code?: string }).code;
    throw Error(`Isolated restore failed at ${phase}${code ? " (" + code + ")" : ""}`);
  } finally {
    await db.close();
  }
}
