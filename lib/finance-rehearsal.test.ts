import assert from "node:assert/strict";
import test from "node:test";
import { exerciseRelease } from "../scripts/finance-recovery/exercise";
import { practiceDb, migration } from "./testing/practice-db";

test("the release gate rejects replays, reproduces both approved previews and leaves no changes", async () => {
  const db = await practiceDb();
  try {
    await db.exec(migration("20270102064350_practice_adjustments"));
    await db.exec(migration("20270102065102_practice_close_evidence"));
    await db.exec(migration("20270102065953_payroll_evidence"));
    await db.exec("grant update on accounting_journal_entries to service_role");
    await db.exec("alter table financial_accounts add column nickname text");
    const before = await db.query("select count(*) n from accounting_change_history");
    const stages: string[] = [];
    await exerciseRelease(db, [], "2027-01-02", (s) => stages.push(s));
    assert(stages.some((s) => s.includes("reversal")));
    assert.deepEqual((await db.query("select count(*) n from accounting_change_history")).rows, before.rows);
    for (const table of [
      "accounting_journal_entries",
      "accounting_adjustments",
      "accounting_adjustment_files",
      "accounting_adjustment_events",
    ])
      assert.equal((await db.query("select * from " + table)).rows.length, 0);
    await assert.rejects(
      exerciseRelease(db, [], "2027-01-02", (s) => {
        if (s.includes("reversal")) throw Error("Simulated failure");
      }),
      /Simulated failure/,
    );
    assert.deepEqual((await db.query("select count(*) n from accounting_change_history")).rows, before.rows);
    assert.equal((await db.query("select * from accounting_journal_lines")).rows.length, 0);
  } finally {
    await db.close();
  }
});
