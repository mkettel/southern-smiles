import test from "node:test";
import assert from "node:assert/strict";
import { basicBooks, account, entry, line } from "./testing/close-books";
import { migration, owner, uid, pid, practiceDb } from "./testing/practice-db";
import { payrollCheck, payrollSchema } from "./finance-payroll";
import { holdAdpFunding } from "./adp-close";

function sample() {
  const input = basicBooks();
  const { ledger: l } = input;
  const liability = "Other Current Liabilities";
  l.bookkeepingAccounts.push(
    account(21, "Payroll expenses:Wages", "Expenses"),
    account(22, "Payroll expenses:Taxes", "Expenses"),
    account(23, "Direct Deposit Payable", liability),
    account(24, "Payroll Taxes", liability),
    account(25, "Payroll Liabilities:401(k) Contribution", liability),
    account(26, "Payroll expenses:Employee Benefits", "Expenses"),
    account(27, "Worker's Comp", "Expenses"),
    account(28, "Payroll Service Fees", "Expenses"),
  );
  l.entries.push(entry(20, "2026-12-28"));
  l.lines.push(
    line(71, 20, uid(21), 10000),
    line(72, 20, uid(22), 1000),
    line(73, 20, uid(23), -7500),
    line(74, 20, uid(24), -3000),
    line(75, 20, uid(25), -1000),
    line(76, 20, uid(26), 500),
  );
  // This check was paid at net. A second, non-cash entry records withholding and employer tax.
  l.entries.push(entry(29, "2026-12-30"));
  l.lines.push(line(77, 29, uid(21), 200), line(78, 29, uid(22), 100), line(79, 29, uid(24), -300));
  const pay = (n: number, d: string, name: string, amount_cents: number, b: number) => {
    input.transactions.push({
      ...input.transactions[0],
      id: uid(n),
      name,
      transaction_date: d,
      amount_cents,
      provider_transaction_id: String(n),
      bookkeeping_account_id: uid(b),
    });
    input.links.push({
      ...input.links[0],
      id: uid(100 + n),
      financial_transaction_id: uid(n),
      journal_entry_id: uid(200 + n),
    });
    l.entries.push({ ...entry(200 + n, d), source_transaction_id: uid(n), source_type: "bank_transaction" });
    l.lines.push(
      line(300 + n, 200 + n, uid(b), amount_cents),
      line(400 + n, 200 + n, uid(10), -amount_cents, true),
    );
  };
  pay(30, "2026-12-28", "ADP EEPAY/GARNWC", 7500, 23);
  pay(31, "2026-12-28", "ADP TAX", 3000, 24);
  pay(32, "2026-12-28", "ADP EEPAY/GARNWC", 130, 27);
  pay(33, "2026-12-28", "ADP PAYROLL FEES", 500, 28);
  pay(34, "2026-12-30", "Check", 800, 21);
  pay(35, "2027-01-09", "ADP TAX", 300, 24);
  pay(36, "2027-01-09", "Insurance", 1000, 25);
  return input;
}
const month = "2026-12";
const receipt = (r: ReturnType<typeof payrollCheck>) =>
  payrollSchema.parse({
    id: uid(41),
    practice_id: pid,
    period: r.period,
    created_by: owner,
    created_at: "2027-01-02T15:00:00Z",
    reference: "Test report " + r.period,
    notes: "Manual check verified; tax still on books",
    report_digest: null,
    bank_fingerprint: r.bankFingerprint,
    totals: r.totals,
  });
test("reconciles net checks, employer costs, service fees, insurance and deductions; rolls settlement across years", () => {
  const input = sample();
  const r = payrollCheck(input, month, []);
  assert.deepEqual(r.errors, ["No independent payroll evidence"]);
  assert.deepEqual(r.totals, {
    gross: 11000,
    withheld: 2200,
    employer: 1100,
    employeeBenefits: 500,
    employerBenefits: 500,
    direct: 7500,
    paper: 800,
    directPaid: 7500,
    taxesPaid: 3000,
    comp: 130,
    benefitsPaid: 0,
    fees: 500,
    taxesDue: 300,
    netDue: 0,
    benefitsDue: 1000,
  });
  const saved = receipt(r);
  assert.equal(payrollCheck(input, month, [saved]).control.status, "provisional");
  const jan = payrollCheck(input, "2027-01", [saved]);
  assert.equal(jan.liabilities.taxes.opening, 300);
  assert.equal(jan.totals.taxesPaid, 300);
  assert.equal(jan.outstanding, 0);
  assert.equal(jan.totals.gross + jan.totals.employer, 0);
  assert.equal(payrollCheck(input, jan.period, [saved, receipt(jan)]).control.status, "verified");
});
test("combined ADP funding settles the opening and new payable without expensing prior taxes", () => {
  const input = sample();
  const debit = input.transactions.find((t) => t.id === uid(35))!;
  Object.assign(debit, { name: "ACH", counterparty_name: "ADP Payroll Taxes", amount_cents: 600 });
  input.ledger.lines.find((l) => l.id === uid(335))!.debit_cents = 600;
  input.ledger.lines.find((l) => l.id === uid(435))!.credit_cents = 600;
  input.ledger.entries.push(entry(40, "2027-01-08"));
  input.ledger.lines.push(
    line(41, 40, uid(21), 1200),
    line(42, 40, uid(22), 100),
    line(43, 40, uid(24), -300),
    line(44, 40, uid(23), -1000),
  );
  const r = payrollCheck(input, "2027-01", []);
  assert.deepEqual(r.errors, ["No independent payroll evidence"]);
  assert.deepEqual(r.liabilities.taxes, { opening: 300, added: 300, released: 600, closing: 0 });
  assert.equal(r.totals.employer, 100);
  assert.equal(r.totals.withheld, 200);
  assert.equal(r.totals.netDue, 1000);
  assert.equal(payrollCheck(input, r.period, [receipt(r)]).control.status, "provisional");
  input.ledger.lines.push(line(45, 235, uid(22), 100), line(46, 235, uid(21), -100));
  const altered = payrollCheck(input, r.period, [receipt(r)]);
  assert.equal(altered.control.status, "open");
  assert.equal(altered.totals.taxesPaid, 0);
  assert.equal(altered.proposal, null);
  for (const name of ["ACH ADP TAX", "ADP EEPAY/GARNWC", "ADP payroll taxes"])
    assert.ok(holdAdpFunding(name));
  for (const name of ["ADP PAYROLL FEES", "ADP TAXI", "NOTADP TAX"])
    assert.equal(holdAdpFunding(name), false);
});
test("no silent match on different source, stale funding, period duplicates, improper tax or missing check", () => {
  const input = sample();
  const r = payrollCheck(input, month, []);
  const saved = receipt(r);
  const altered = { ...saved, totals: { ...saved.totals, gross: 12000 } };
  assert.equal(payrollCheck(input, month, [altered]).control.status, "open");
  assert.throws(() => payrollCheck(input, month, [{ ...saved, practice_id: uid(1) as typeof pid }]));
  for (const row of [30, 31, 32, 33, 34]) {
    const changed = sample();
    changed.transactions.find((t) => t.id === uid(row))!.pending = true;
    assert.ok(payrollCheck(changed, month, [saved]).errors.some((s) => s.includes("changed after review")));
  }
  input.ledger.lines.find((l) => l.id === uid(335))!.bookkeeping_account_id = uid(22);
  assert.match(payrollCheck(input, "2027-01", []).control.detail, /Verify payroll account/);
});
test("historical payroll funding and missing manual-check tax accrual create only the non-cash difference", () => {
  const input = sample();
  input.transactions.find((t) => t.id === uid(30))!.name = "Intuit deposit";
  const evidence = receipt(payrollCheck(input, month, []));
  assert.equal(payrollCheck(input, month, [evidence]).proposal, null);
  input.ledger.entries = input.ledger.entries.filter((e) => e.id !== uid(29));
  input.ledger.lines = input.ledger.lines.filter((l) => l.journal_entry_id !== uid(29));
  const changed = payrollCheck(input, month, [evidence]);
  assert.equal(changed.proposal, null);
  evidence.bank_fingerprint = changed.bankFingerprint;
  const draft = payrollCheck(input, month, [evidence]).proposal;
  assert.deepEqual(
    draft?.lines.map((l) => l.debit - l.credit),
    [200, 100, -300],
  );
  evidence.totals.taxesDue += 1;
  assert.equal(payrollCheck(input, month, [evidence]).proposal, null);
});
test("payroll evidence is scoped and versioned, SQL rejects expensing carryover ADP taxes", async () => {
  const db = await practiceDb();
  try {
    await db.exec(
      migration("20270102064350_practice_adjustments") + migration("20270102065953_payroll_evidence"),
    );
    const r = receipt(payrollCheck(sample(), month, []));
    const record = (actor = owner, p = month, t: object = r.totals) =>
      db.query(
        "select finance_payroll_review($1,$2,(select count(*) from accounting_change_history),$3,$4)",
        [pid, actor, p, JSON.stringify({ ...r, totals: t })],
      );
    await assert.rejects(record(uid(3)), /administrator/);
    await assert.rejects(record(owner, month, { gross: 200 }), /Invalid payroll/);
    await record();
    await assert.rejects(record(), /duplicate key/);
    await assert.rejects(record(owner, "2026-10"), /previously used/);
    await db.query(
      "insert into bookkeeping_accounts values ($1,$2,'Payroll Taxes','Other Current Liabilities',true)",
      [uid(24), pid],
    );
    await db.query(
      "insert into financial_transactions(id,practice_id,account_id,name,amount_cents,transaction_date) values ($1,$2,$3,'ADP TAX',300,'2027-01-06')",
      [uid(85), pid, uid(10)],
    );
    const post = (b: number) =>
      db.query("select post_categorized_financial_transaction($1,$2,$3,'Tax review',$4)", [
        pid,
        uid(85),
        uid(b),
        owner,
      ]);
    const refused = { code: "P7003" };
    await assert.rejects(post(7), refused);
    await assert.rejects(
      db.exec(`
        insert into accounting_journal_entries (id,practice_id,source_type,source_transaction_id,entry_date,description)
        values ('${uid(90)}','${pid}','bank_transaction','${uid(85)}','2027-01-06','No link');
        insert into accounting_journal_lines (practice_id,journal_entry_id,bookkeeping_account_id,financial_account_id,debit_cents,credit_cents)
        values ('${pid}','${uid(90)}','${uid(7)}',null,300,0), ('${pid}','${uid(90)}',null,'${uid(10)}',0,300);
      `),
      refused,
    );
    await db.exec("update financial_transactions set name='ADP Payroll Taxes'");
    await assert.rejects(post(7), refused);
    await db.exec(
      "alter table financial_transactions add column merchant_name text; update financial_transactions set name='Settlement',merchant_name='ADP TAX'",
    );
    await assert.rejects(post(7), refused);
    await post(24);
    for (const sql of [
      "delete from accounting_transaction_links",
      "update accounting_journal_entries set source_transaction_id=null",
      "update accounting_journal_entries set entry_date='2027-01-07'",
      `update accounting_journal_lines set financial_account_id='${uid(11)}' where financial_account_id is not null`,
      `update accounting_journal_lines set bookkeeping_account_id='${uid(7)}' where bookkeeping_account_id is not null`,
      `insert into accounting_journal_lines (practice_id,journal_entry_id,bookkeeping_account_id,debit_cents,credit_cents)
       select practice_id,id,'${uid(7)}'::uuid,1,0 from accounting_journal_entries
       union all select practice_id,id,'${uid(6)}'::uuid,0,1 from accounting_journal_entries`,
    ])
      await assert.rejects(db.exec(sql), refused, sql);
    assert.deepEqual((await db.query("select count(*)::int n from accounting_transaction_links")).rows, [
      { n: 1 },
    ]);
    assert.deepEqual((await db.query("select count(*)::int n from accounting_journal_entries")).rows, [
      { n: 1 },
    ]);
  } finally {
    await db.close();
  }
});
