import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { migration, owner, pid, practiceDb, uid } from "./testing/practice-db";

export const adjustMigration = "20270102064350_practice_adjustments";
test("manual correction: owner, ticket, source file, stale replay, posting, history and one opposite reversal", async () => {
  const db = await practiceDb();
  try {
    await db.exec(migration(adjustMigration));
    await db.exec("set role service_role");
    const revision = async () =>
      (await db.query<{ n: number }>("select count(*)::int n from accounting_change_history")).rows[0].n;
    const act = async (id: number, action: string, payload: object, actor = owner, n?: number) =>
      db.query("select finance_adjustment_transition($1,$2,$3,$4,$5,$6)", [
        pid,
        actor,
        n ?? (await revision()),
        uid(id),
        action,
        JSON.stringify(payload),
      ]);
    const pdf = Buffer.from("%PDF-1.7\n%%EOF");
    const document = {
      filename: "test.pdf",
      sha256: createHash("sha256").update(pdf).digest("hex"),
      pdf_base64: pdf.toString("base64"),
    };
    const debit = { account: uid(7), debit: 1000, credit: 0 },
      credit = { account: uid(6), credit: 1000, debit: 0 };
    const draft = {
      category: "depreciation",
      reason: "Example depreciation",
      reference: "Test-2026-1",
      effective_date: "2026-11-10",
      lines: [debit, credit],
      document,
    };
    for (const actor of [uid(3), uid(4), uid(5)])
      await assert.rejects(act(40, "draft", draft, actor), /administrator/);
    await assert.rejects(
      act(40, "draft", { ...draft, document: { ...document, sha256: "0".repeat(64) } }),
      /Invalid document/,
    );
    await assert.rejects(act(40, "draft", { ...draft, effective_date: "2026-08-01" }), /imported history/);
    await assert.rejects(act(40, "draft", { ...draft, effective_date: "2099-01-01" }), /Board date/);
    await assert.rejects(
      act(40, "draft", { ...draft, lines: [debit, { ...credit, credit: 999 }] }),
      /Unbalanced/,
    );
    for (const account of [uid(8), uid(9)])
      await assert.rejects(
        act(40, "draft", { ...draft, lines: [debit, { ...credit, account }] }),
        /Invalid account/,
      );
    assert.equal((await db.query("select * from accounting_adjustments")).rows.length, 0);
    const old = await revision();
    await act(40, "draft", draft);
    assert.equal((await db.query("select * from accounting_adjustment_files")).rows.length, 1);
    await assert.rejects(act(41, "draft", draft), /duplicate key/);
    const approve = { note: "Verified with schedule", fingerprint: "a".repeat(64) };
    const post = (id: number) => ({
      ...approve,
      snapshot: {
        before: { net: 0 },
        after: { net: -1000 },
        adjustmentId: uid(id),
        fingerprint: approve.fingerprint,
      },
    });
    await assert.rejects(act(40, "approve", approve, owner, old), /Books changed/);
    await assert.rejects(act(40, "post", post(40)), /Approved/);
    await act(40, "approve", approve);
    await assert.rejects(act(40, "post", { ...post(40), fingerprint: "b".repeat(64) }), /Approved/);
    await assert.rejects(act(40, "post", approve), /Approved/);
    await act(40, "post", post(40));
    await assert.rejects(act(40, "post", post(40)), /Invalid transition/);
    await assert.rejects(db.exec("update accounting_journal_lines set memo='Change'"), /immutable/);
    await assert.rejects(db.exec("delete from accounting_journal_entries"), /immutable/);
    await assert.rejects(db.exec("update accounting_adjustments set status='posting'"), /permission denied/);
    await assert.rejects(db.exec("delete from accounting_adjustment_files"), /permission denied/);
    const reversal = {
      ...draft,
      category: "reversal",
      reverses_id: uid(40),
      reference: "Reverse test-2026-1",
      effective_date: "2026-12-01",
    };
    await assert.rejects(act(42, "draft", reversal), /Incorrect reversal/);
    const reverseDraft = {
      ...reversal,
      lines: draft.lines.map((l) => ({ ...l, credit: l.debit, debit: l.credit })),
    };
    await act(42, "draft", reverseDraft);
    await act(42, "approve", approve);
    await act(42, "post", post(42));
    await assert.rejects(
      act(43, "draft", { ...reverseDraft, reference: "Second reversal" }),
      /duplicate key/,
    );
    assert.deepEqual(
      (
        await db.query(
          "select sum(debit_cents-credit_cents)::int net from accounting_journal_lines group by bookkeeping_account_id",
        )
      ).rows,
      [{ net: 0 }, { net: 0 }],
    );
    assert.equal(
      (await db.query("select id from accounting_adjustment_events where snapshot is not null")).rows.length,
      2,
    );
    assert.equal(
      (
        await db.query(
          "select id from financial_close_versions v join accounting_adjustments a on a.practice_id=v.practice_id where v.fingerprint='abc'",
        )
      ).rows.length,
      2,
    );
    await db.exec("set role authenticated");
    await assert.rejects(act(90, "draft", draft, owner, 0), /permission denied/);
  } finally {
    await db.close();
  }
});
