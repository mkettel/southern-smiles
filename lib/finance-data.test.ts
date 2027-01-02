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
      const filters: ((row: object) => boolean)[] = [];
      return {
        select(fields: string) {
          select = fields;
          return this;
        },
        eq(col: string, id: string | boolean) {
          if (col === "included_in_bookkeeping") {
            filters.push((row) => Reflect.get(row, col) === id);
            return this;
          }
          assert.equal(col, "practice_id");
          assert.equal(id, pid);
          scope = id;
          if (table === "accounting_change_history") return { count: revisions.shift() ?? null, error: null };
          return this;
        },
        in(col: string, ids: string[]) {
          assert(col === "id" || col === "account_id");
          filters.push((row) => ids.includes(Reflect.get(row, col)));
          return this;
        },
        is(col: string, value: null) {
          assert.equal(scope, pid);
          assert.equal(col, "account_id");
          assert.equal(select, "id");
          return {
            count: tables[table]?.filter((row) => Reflect.get(row, col) === value).length ?? null,
            error: null,
          };
        },
        order(key: string) {
          keys.push(key);
          return this;
        },
        range(start: number, end: number) {
          assert.equal(scope, pid);
          assert.equal(end - start, 749);
          seen.push(table + ":" + keys.join(",") + ":" + start);
          const rows = tables[table]?.filter((row) => filters.every((f) => f(row)));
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
test("only linked history survives bank exclusion; unassigned items block reads", async () => {
  const { input } = sampleData();
  const excluded = {
    ...input.accounts[0],
    id: uid(81),
    included_in_bookkeeping: false,
    name: "Hidden account",
    mask: "4357",
  };
  const linked = {
    ...input.transactions[0],
    id: uid(82),
    account_id: excluded.id,
    name: "Prior ledger item",
  };
  const ignored = { ...linked, id: uid(83), name: "Hidden purchase" };
  const tables = {
    accounting_journal_entries: input.ledger.entries,
    accounting_journal_lines: input.ledger.lines,
    accounting_source_baselines: input.sources,
    financial_accounts: [...input.accounts, excluded],
    financial_transactions: [...input.transactions, linked, ignored],
    accounting_transaction_links: [
      ...input.links,
      { ...input.links[0], id: uid(84), financial_transaction_id: linked.id },
    ],
    bookkeeping_accounts: input.ledger.bookkeepingAccounts.map((a) => ({
      ...a,
      practice_id: pid,
      account_number: null,
      detail_type: null,
      external_source: "manual",
    })),
  };
  const result = await reader.practiceLedger(database(tables).api);
  assert.deepEqual(
    Array.from(result.transactions, (t) => t.name),
    ["Sale", "Prior ledger item"],
  );
  assert.equal(result.accounts[1].mask, null);
  assert.equal(result.accounts[1].is_active, false);
  assert(!JSON.stringify(result).includes("Hidden"));
  assert.deepEqual(Array.from(reader.includedBanks(result).ids), [uid(10)]);
  await assert.rejects(
    reader.practiceLedger(
      database({ ...tables, financial_transactions: [{ ...ignored, account_id: null }] }).api,
    ),
    /Unassigned/,
  );
});
