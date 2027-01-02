import assert from "node:assert/strict";
import test from "node:test";
import { basicBooks, simpleReadings } from "./testing/close-books";
import { practiceClose, type Resolution } from "./practice-close";
import { matchesBankLine } from "./finance-bank-proof";
import { migration, owner, pid, practiceDb, uid } from "./testing/practice-db";

function example() {
  const input = basicBooks();
  input.transactions[0].is_removed = true;
  const run = (resolutions: Resolution[] = []) =>
    practiceClose("2026-12", input, { readings: simpleReadings, resolutions, controls: [] });
  const statement: Resolution = {
    id: uid(401),
    issue_key: run().accounts[0].key,
    kind: "statement",
    period: "2026-12",
    opening_cents: 10000,
    closing_cents: 10400,
    created_at: "2027-01-02T10:00:00Z",
    created_by: owner,
    evidence: "Bank source A",
  };
  const line: Resolution = {
    ...statement,
    id: uid(402),
    issue_key: run([statement]).exceptions[0].key,
    kind: "statement_line",
    opening_cents: null,
    closing_cents: null,
    statement_id: statement.id,
    bank_date: "2026-12-03",
    bank_amount_cents: -400,
    bank_item_id: uid(13),
    evidence: "Bank source A line 1",
  };
  return { input, run, statement, line };
}

test("independent dated line and statement required; preserve removed feed and original ledger", () => {
  const { input, run, statement, line } = example();
  const before = structuredClone(input);
  const first = run();
  assert.equal(first.exceptions[0].kind, null);
  assert.equal(first.ready, false);
  assert.equal(run([statement]).exceptions[0].kind, "statement_line");
  assert.equal(run([line]).ready, false);
  const confirmed = run([statement, line]);
  assert.equal(confirmed.ready, true);
  assert.deepEqual(first.statement, confirmed.statement);
  assert.deepEqual(input, before);
  assert.equal(confirmed.accounts[0].movement, 0);
  assert.equal(confirmed.accounts[0].statementActivity, 400);
  assert.equal(confirmed.matched, 0);
  assert.equal(confirmed.settled, 0);
  assert.equal(run([{ ...statement, closing_cents: 10401 }, line]).ready, false);
  for (const override of [
    { statement_id: uid(98) },
    { bank_date: "2026-12-04" },
    { bank_amount_cents: 400 },
    { bank_item_id: uid(15) },
  ])
    assert.equal(run([statement, { ...line, ...override }]).ready, false);
  const newer = { ...statement, id: uid(409), created_at: "2027-01-04T10:00:00Z" };
  assert.equal(run([statement, line, newer]).ready, false);
  input.transactions[0].provider_transaction_id = "replacement";
  assert.equal(run([statement, line]).ready, false);
});
test("no removed-line evidence can clear a transfer, near repeat, unclear ownership or non-identical cash posting", () => {
  for (const mode of [
    "transfer",
    "other",
    "pending",
    "currency",
    "multiple",
    "wrongCash",
    "differentSource",
  ]) {
    const { input, run, statement, line } = example();
    const t = input.transactions[0];
    if (mode === "transfer") input.ledger.entries[0].source_type = "transfer";
    if (mode === "other")
      input.transactions.push({ ...t, id: uid(97), is_removed: false, transaction_date: "2026-12-10" });
    if (mode === "pending") t.pending = true;
    if (mode === "currency") t.currency_code = "CAD";
    if (mode === "multiple") input.links.push({ ...input.links[0], id: uid(17) });
    if (mode === "wrongCash") t.amount_cents = -401;
    if (mode === "differentSource") input.ledger.entries[0].source_transaction_id = null;
    const data = run([line, statement]);
    assert.equal(data.ready, false, mode);
    assert(!data.exceptions.some((e) => e.kind === "statement_line"), mode);
    assert.equal(data.accounts[0].statementActivity, 0);
  }
});
test("owner independently enters the exact settlement date, direction and amount", () => {
  const form = new FormData();
  form.set("line_amount", "4");
  form.set("bank_date", "2026-12-03");
  form.set("direction", "credit");
  const matches = (amount = -400) => matchesBankLine(form, "2026-12-03", amount);
  assert(!matches());
  form.set("confirm", "observed");
  assert(matches());
  assert(!matches(400));
  form.set("direction", "charge");
  assert(matches(400));
  form.set("line_amount", "4.000");
  assert(!matches(400));
  form.set("line_amount", "4.00");
  form.set("bank_date", "2026-12-01");
  assert(!matches(400));
});
test("database checks practice, service, source, statement, duplicates, matching cash and revision separately", async () => {
  const db = await practiceDb();
  try {
    await db.exec(migration("20270102064350_practice_adjustments"));
    await db.exec(migration("20270102065102_practice_close_evidence"));
    await db.exec(migration("20270102081651_practice_bank_line_evidence"));
    const { statement, line } = example();
    await db.exec(`begin;
     insert into financial_transactions(id,practice_id,account_id,name,amount_cents,transaction_date,is_removed,review_status)
       values ('${uid(13)}','${pid}','${uid(10)}','Test deposit',-400,'2026-12-03',true,'reviewed');
     insert into accounting_journal_entries(id,practice_id,entry_date,description,source_type,source_transaction_id)
       values('${uid(12)}','${pid}','2026-12-03','Fixture','bank_transaction','${uid(13)}');
     insert into accounting_journal_lines(practice_id,journal_entry_id,financial_account_id,bookkeeping_account_id,debit_cents,credit_cents) values
       ('${pid}','${uid(12)}','${uid(10)}',null,400,0), ('${pid}','${uid(12)}',null,'${uid(7)}',0,400);
     insert into accounting_transaction_links(id,practice_id,financial_transaction_id,journal_entry_id)
       values('${uid(16)}','${pid}','${uid(13)}','${uid(12)}');
     commit;set role service_role;`);
    const rev = "(select count(*) from accounting_change_history)";
    const balance = () =>
      db.query("select finance_save_close($1,$2," + rev + ",'2026-12','resolve',$3)", [
        pid,
        owner,
        JSON.stringify({
          kind: "statement",
          key: statement.issue_key,
          opening: 10000,
          closing: 10400,
          evidence: statement.evidence,
        }),
      ]);
    await balance();
    const id = (
      await db.query<{ id: string }>("select id from accounting_close_resolutions where kind='statement'")
    ).rows[0].id;
    const body = {
      key: line.issue_key,
      bank_item_id: line.bank_item_id,
      bank_date: line.bank_date,
      bank_amount_cents: -400,
      statement_id: id,
      statement_key: statement.issue_key,
      evidence: "Test line receipt",
    };
    const check = (change: Record<string, unknown> = {}, actor = owner, expected = rev) =>
      db.query("select finance_bank_line($1,$2," + expected + ",'2026-12',$3)", [
        pid,
        actor,
        JSON.stringify({ ...body, ...change }),
      ]);
    await assert.rejects(check({}, uid(3)), /administrator/);
    await assert.rejects(check({}, owner, "0"), /Books changed/);
    for (const change of [
      { bank_amount_cents: 400 },
      { bank_date: "2026-12-02" },
      { statement_id: uid(91) },
      { statement_key: "x".repeat(64) },
    ])
      await assert.rejects(check(change), /statement/);
    await db.exec(`reset role;insert into financial_transactions(id,practice_id,account_id,name,amount_cents,transaction_date)
     values ('${uid(19)}','${pid}','${uid(10)}','Other deposit',-400,'2026-12-10');set role service_role;`);
    await assert.rejects(check(), /ambiguous/);
    await db.exec(
      `reset role;update financial_transactions set transaction_date='2026-12-12' where id='${uid(19)}';set role service_role;`,
    );
    await check();
    await assert.rejects(check(), /unique/);
    await balance();
    await assert.rejects(check(), /statement required/);
    await db.exec("set role authenticated");
    await assert.rejects(check({}, owner, "0"), /permission/);
    await db.exec("reset role");
    const r = await db.query<{ n: number }>("select count(*)::int n from accounting_journal_entries");
    assert.equal(r.rows[0].n, 1);
  } finally {
    await db.close();
  }
});
