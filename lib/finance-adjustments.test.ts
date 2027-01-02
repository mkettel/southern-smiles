import test from "node:test";
import assert from "node:assert/strict";
import { parseCents } from "./adjustment-fields";
import { uid, pid, owner, practiceDb, migration } from "./testing/practice-db";
import {
  previewAdjustment,
  versionOf,
  reverseLines,
  parseLines,
  evidencePdf,
  type Draft,
} from "./finance-adjustments";
import { statements, effectiveLedger, type Ledger } from "./finance-statements";

test("money is exact; no rounded, negative, partial, mixed lines or disguised files", () => {
  assert.equal(parseCents("100.10"), 10010);
  assert.equal(parseCents("0.1"), 10);
  for (const invalid of ["Infinity", "10.000", "-10", "$10.00", "2e2", "1000bad"])
    assert.throws(() => parseCents(invalid));
  const form = new FormData();
  form.append("account", uid(6));
  assert.throws(() => parseLines(form));
  assert.throws(() => evidencePdf("not.pdf", Buffer.from("<script>bad</script>")));
});
test("posted journal reproduces the projection and a next-year reversal rolls earnings once", async () => {
  const db = await practiceDb();
  try {
    await db.exec(migration("20270102064350_practice_adjustments"));
    await db.exec("set role service_role");
    const ledger = async (): Promise<Ledger> => ({
      practiceId: pid,
      financialAccounts: [],
      bookkeepingAccounts: (
        await db.query<Ledger["bookkeepingAccounts"][number]>(
          "select * from bookkeeping_accounts where practice_id=$1",
          [pid],
        )
      ).rows,
      entries: (
        await db.query<Ledger["entries"][number]>(
          "select *,entry_date::text as entry_date from accounting_journal_entries",
        )
      ).rows,
      lines: (await db.query<Ledger["lines"][number]>("select * from accounting_journal_lines")).rows,
    });
    const run = async (d: Draft) => {
      const preview = previewAdjustment(await ledger(), [], d, "2027-01-01");
      for (const [command, payload] of [
        ["draft", d],
        ["approve", { fingerprint: preview.fingerprint, note: "Approved" }],
        ["post", { fingerprint: preview.fingerprint, note: "Verified", snapshot: preview }],
      ] as const)
        await db.query(
          "select finance_adjustment_transition($1,$2,(select count(*) from accounting_change_history),$3,$4,$5)",
          [pid, owner, d.id, command, JSON.stringify(payload)],
        );
      const read = versionOf(
        statements(effectiveLedger(await ledger(), []), preview.after.from, preview.after.through),
      );
      assert.deepEqual(read, preview.after);
      return read;
    };
    const draft: Draft = {
      practice_id: pid,
      id: uid(44),
      category: "depreciation",
      reference: "Demo-2026",
      effective_date: "2026-12-31",
      reason: "Synthetic adjustment",
      reverses_id: null,
      lines: [
        { account: uid(7), debit: 950, credit: 0 },
        { account: uid(6), debit: 0, credit: 950 },
      ],
    };
    const original = await run(draft);
    assert.equal(original.profit.net, -950);
    const reversed = await run({
      ...draft,
      id: uid(45),
      category: "reversal",
      reference: "Demo-2027",
      reverses_id: draft.id,
      lines: reverseLines(draft),
      effective_date: "2027-01-01",
    });
    assert.equal(reversed.balance.carriedEarnings, -950);
    assert.equal(reversed.profit.net, 950);
    assert.equal(reversed.balance.equity, 0);
    assert.deepEqual(
      versionOf(statements(effectiveLedger(await ledger(), []), "2026-01-01", "2026-12-31")),
      original,
    );
  } finally {
    await db.close();
  }
});
