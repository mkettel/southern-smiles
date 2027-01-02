import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { z } from "zod";
import * as integrity from "./finance-integrity";
import * as chart from "./accountant-package";
import { pid, uid } from "./testing/practice-db";
import { sampleData } from "./testing/finance-reports";
import { practiceReports } from "./practice-reports";
import type { AdminDb } from "./finance-data";

// Exercise the real server helpers with only the Next import boundary and
// Supabase transport replaced. Never load a live environment in this test.
function moduleUnderTest() {
  const exports = {} as typeof import("./finance-data");
  const source = readFileSync(new URL("./finance-data.ts", import.meta.url), "utf8");
  const transpiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const mocks: Record<string, unknown> = {
    "server-only": {},
    react: { cache: (v: unknown) => v },
    zod: { z },
    "./finance-admin": {},
    "./finance-integrity": integrity,
    "./accountant-package": chart,
    "./owner-bank-stats": { OWNER_BANK_PRACTICE: pid },
  };
  runInNewContext(transpiled.outputText, {
    exports,
    require: (name: string) => {
      if (!(name in mocks)) throw Error("Unexpected import");
      return mocks[name];
    },
  });
  return exports;
}
const reader = moduleUnderTest();
function database(tables: Record<string, object[]>, revisions: number[] = []) {
  const seen: string[] = [];
  const db = {
    from(table: string) {
      let scope: string | undefined,
        select = "";
      const keys: string[] = [];
      return {
        select(fields: string) {
          select = fields;
          return this;
        },
        eq(col: string, id: string) {
          assert.equal(col, "practice_id");
          assert.equal(id, pid);
          scope = id;
          if (table === "accounting_change_history") return { count: revisions.shift() ?? null, error: null };
          return this;
        },
        order(key: string) {
          keys.push(key);
          return this;
        },
        range(start: number, end: number) {
          assert.equal(scope, pid);
          assert.equal(end - start, 749);
          seen.push(table + ":" + keys.join(",") + ":" + start);
          const rows = tables[table];
          if (!rows) return { error: "missing", count: null, data: null };
          const data = rows
            .slice(start, start + 1)
            .map((r) =>
              select === "*"
                ? r
                : Object.fromEntries(Object.entries(r).filter(([k]) => select.split(",").includes(k))),
            );
          return { data, count: rows.length, error: null };
        },
      };
    },
  };
  return { api: db as unknown as AdminDb, seen };
}
test("complete table reads survive a reduced API cap, fail on repeated, missing or unavailable rows", async () => {
  const short = z.object({ amount: z.number() });
  const item = { id: uid(1), amount: 22 };
  const invalid: Record<string, object[]>[] = [{ feed: [item, item] }, { feed: [{ amount: 2 }] }, {}];
  for (const table of invalid) {
    await assert.rejects(reader.practiceRows(database(table).api, "feed", "amount", short), /records|record/);
  }
  const { api } = database({ feed: [item, { ...item, id: uid(2) }] });
  const rows = await reader.practiceRows(api, "feed", "amount", short);
  assert.deepEqual(Array.from(rows), [{ amount: 22 }, { amount: 22 }]);
});
test("a tied signature timestamp uses the period as a stable second key", async () => {
  const signed_at = "2027-01-03T07:05:08Z";
  const { api, seen } = database({
    versions: [
      { period: "2026-10", signed_at },
      { period: "2026-11", signed_at },
    ],
  });
  assert.equal(
    (
      await reader.practiceRows(
        api,
        "versions",
        "signed_at",
        z.object({ signed_at: z.string() }),
        "signed_at",
      )
    ).length,
    2,
  );
  assert(seen.every((key) => key.includes("signed_at,period")));
});
test("a stable retry is accepted but instability, missing audit or repeated change refuses reports", async () => {
  let reads = 0;
  const read = async () => ++reads;
  const stable = await reader.consistentRead(database({}, [1, 2, 2, 2]).api, read);
  assert.equal(stable.value, 2);
  assert.equal(stable.revision, 2);
  await assert.rejects(reader.consistentRead(database({}, [2, 3, 3, 4]).api, read), /Books changed/);
  await assert.rejects(reader.consistentRead(database({}).api, read), /tracking unavailable/);
});
test("practice reports read scoped typed accounts without loading bank transactions or losing metadata", async () => {
  const {
    input: { ledger, sources },
  } = sampleData();
  const { api, seen } = database({
    accounting_journal_entries: ledger.entries,
    accounting_journal_lines: ledger.lines,
    accounting_source_baselines: sources,
    financial_accounts: ledger.financialAccounts,
    bookkeeping_accounts: ledger.bookkeepingAccounts.map((a) => ({
      ...a,
      practice_id: pid,
      account_number: "100",
      detail_type: "test",
      external_source: "manual",
    })),
  });
  const actual = await reader.practiceBooks(api);
  const result = practiceReports(actual, new Date("2027-01-02T08:00:00Z"));
  assert(!seen.some((s) => s.startsWith("financial_transactions:")));
  assert.equal(result.periods[1].netIncomeCents, -125);
  assert.equal(result.periods[1].categories.find((c) => c.id === uid(24))?.detailType, "test");
});
