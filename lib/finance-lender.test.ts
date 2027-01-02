import test from "node:test";
import assert from "node:assert/strict";
import { basicBooks, account, entry, line, sourceAccount } from "./testing/close-books";
import type { QuickBooksBaseline } from "./quickbooks-baseline";
import { uid, pid, owner, practiceDb, migration } from "./testing/practice-db";
import { lenderChecks } from "./finance-lender";
import { type LoansInput, type LenderReview } from "./finance-lender-source";
import { suggestedLoanPayment } from "./financial-loans";

const period = "2026-12",
  date = period + "-17";
function fixture(principal = 9000, cost = 1000) {
  const i = basicBooks(),
    l = i.ledger;
  l.bookkeepingAccounts.push(
    account(20, "Loan - fixture", "Long Term Liabilities"),
    account(21, "Interest Expense", "Expenses"),
  );
  l.entries.push(entry(30, "2026-09-02"), {
    ...entry(31, date),
    source_transaction_id: uid(32),
    source_type: "transfer",
  });
  l.lines.push(
    line(41, 30, uid(20), -100000),
    line(42, 30, uid(10), 100000, true),
    line(43, 31, uid(20), principal),
    line(44, 31, uid(10), -(principal + cost), true),
  );
  if (cost) l.lines.push(line(45, 31, uid(21), cost));
  i.transactions.push({
    ...i.transactions[0],
    id: uid(32),
    transaction_date: date,
    provider_transaction_id: "mock",
    amount_cents: principal + cost,
    name: "Test payment",
    bookkeeping_account_id: uid(20),
  });
  i.links.push({ ...i.links[0], financial_transaction_id: uid(32), id: uid(33), journal_entry_id: uid(31) });
  const src: LoansInput = {
    loans: [
      {
        id: uid(40),
        practice_id: pid,
        name: "Fixture",
        lender_name: "Fixture",
        bookkeeping_account_id: uid(20),
        linked_financial_account_id: null,
        is_personal: false,
        original_principal_cents: 100000,
        annual_interest_rate: null,
        originated_on: "2026-09-01",
        account_reference: null,
        loan_type: "term_loan",
        status: "active",
        terms_status: "verified",
        scheduled_payment_cents: 10000,
        interest_method: "fixed_fee",
        payment_frequency: "monthly",
        balance_anchor_cents: 100000,
        balance_anchor_date: "2026-09-02",
        balance_as_of_date: date,
        current_balance_cents: 100000 - principal,
      },
    ],
    payments: [
      {
        id: uid(50),
        practice_id: pid,
        loan_id: uid(40),
        payment_date: date,
        financial_transaction_id: uid(32),
        journal_entry_id: uid(31),
        total_cents: principal + cost,
        principal_cents: principal,
        fee_cents: cost,
        interest_cents: 0,
        balance_after_cents: 100000 - principal,
        source: "bookkeeping",
        activity_kind: "payment",
      },
    ],
    scheduled: [],
    reviews: [],
  };
  const check = (p = period) => lenderChecks(i, src, p).groups[0];
  const review = (): LenderReview => ({
    id: uid(51),
    practice_id: pid,
    bookkeeping_account_id: uid(20),
    period,
    as_of: "2026-12-31",
    kind: "statement",
    principal_cents: 100000 - principal,
    ytd_cost_cents: cost,
    payment_cents: null,
    basis: check().basis,
    notes: "Fixture note",
    reference: "Lender statement",
    created_at: "2027-01-01T18:00:00Z",
    created_by: owner,
  });
  return { i, l, src, check, review };
}

function historical() {
  const { i, src, check } = fixture();
  const b = i.sources[0].document as QuickBooksBaseline;
  b.bookkeepingAccounts.push(
    sourceAccount("Loan - fixture", "Long Term Liabilities", "legacy"),
    sourceAccount("Interest Expense", "Expenses", "expense"),
  );
  b.entries.push(entry(71, "2026-06-10"));
  b.lines.push(
    line(72, 71, "qb:cash", -9800),
    line(73, 71, "qb:legacy", 8500),
    line(74, 71, "qb:expense", 1300),
  );
  b.closingBalances = { "qb:cash": 200, "qb:legacy": 8500, "qb:expense": 1300, "qb:equity": -10000 };
  b.expectedLineCount = b.lines.length;
  b.expectedEntryCount = b.entries.length;
  src.loans[0].originated_on = "2026-01-01";
  i.transactions.push({
    ...i.transactions[1],
    id: uid(75),
    provider_transaction_id: "prior",
    transaction_date: "2026-06-10",
    amount_cents: 10000,
  });
  src.payments.push({
    ...src.payments[0],
    id: uid(76),
    financial_transaction_id: uid(75),
    journal_entry_id: null,
    payment_date: "2026-06-09",
    total_cents: 10000,
    principal_cents: 8100,
    interest_cents: 1900,
    fee_cents: 0,
  });
  return { i, b, src, check };
}
test("imported payment differences use settled cash, not the lender-effective day, without altering current activity", () => {
  const { i, src, check } = historical();
  const version = JSON.stringify({ i, src });
  const g = check(),
    prior = g.handoff!;
  assert.equal(prior.matched, 1);
  assert.equal(prior.differences[0].date, "2026-06-10");
  assert.equal(prior.differences[0].effective, "2026-06-09");
  assert.deepEqual(prior.imported, { cash: 9800, principal: 8500, cost: 1300 });
  assert.deepEqual(prior.recorded, { cash: 10000, principal: 8100, cost: 1900 });
  assert.deepEqual(prior.delta, { cash: 200, principal: -400, cost: 600 });
  assert.equal(g.movements.length, 1);
  assert.equal(g.monthlyCost, 1000);
  assert.equal(g.ytdCost, 2300);
  assert.equal(g.control.status, "open");
  assert.equal(JSON.stringify({ i, src }), version);
  assert.deepEqual(check("2027-01").handoff, prior);
  src.loans[0].originated_on = "2026-09-01";
  assert.equal(check().handoff, null);
});
test("shared, pending, removed or inconsistent earlier items never explain a gap", () => {
  for (const update of [
    { pending: true },
    { is_removed: true },
    { currency_code: "CAD" },
    { amount_cents: 9900 },
    { account_id: null },
    { transaction_date: "2026-06-09" },
  ]) {
    const { i, check } = historical();
    Object.assign(i.transactions[2], update);
    const h = check().handoff!;
    assert.equal(h.matched, 0);
    assert.equal(h.unpairedImports, 1);
    assert.equal(h.unpairedTracker, 1);
  }
  const { src, check } = historical();
  src.payments.push({ ...src.payments[1], id: uid(77) });
  assert.equal(check().handoff!.matched, 0);
  assert.equal(check().handoff!.unpairedTracker, 2);
  const other = historical();
  other.b.entries.push(entry(78, "2026-06-10"));
  other.b.lines.push(line(79, 78, "qb:cash", -100), line(80, 78, "qb:legacy", 100));
  other.b.expectedEntryCount++;
  other.b.expectedLineCount += 2;
  other.b.closingBalances["qb:cash"] -= 100;
  other.b.closingBalances["qb:legacy"] += 100;
  assert.equal(other.check().handoff!.unpairedImports, 2);
  assert.equal(other.check().handoff!.matched, 0);
});

test("a prior balance gap does not become another expense or another monthly difference", () => {
  const { src, check, review } = fixture();
  src.loans[0].balance_anchor_cents += 250;
  src.payments[0].balance_after_cents! += 250;
  const before = check();
  assert.equal(before.openingTracker, 100250);
  assert.equal(before.openingGap, -250);
  assert.equal(before.gap, -250);
  assert.equal(before.gapChange, 0);
  assert.equal(before.lenderGap, null);
  assert.equal(before.trackerLenderGap, null);
  assert.equal(before.costGap, null);
  assert.ok(before.issues.includes("Tracker differs from ledger"));
  assert.equal(before.monthlyCost, 1000);
  src.reviews.push({ ...review(), principal_cents: 91500, ytd_cost_cents: 1130 });
  const g = check();
  assert.equal(g.lenderGap, -500);
  assert.equal(g.trackerLenderGap, -250);
  assert.equal(g.costGap, -130);
  assert.equal(g.control.status, "open");
  src.loans[0].balance_anchor_cents += 70;
  assert.equal(check().gapChange, 70);
  assert.ok(check().issues.includes("Ledger changed after review"));
  const jan = check("2027-01");
  assert.equal(jan.openingGap, g.gap);
  assert.equal(jan.gapChange, 0);
  assert.equal(jan.monthlyCost, 0);
});
test("no inferred opening for a new loan, missing latest balance or conflicting same-day principal", () => {
  const { src, check } = fixture();
  assert.equal(check("2026-09").openingTracker, null);
  assert.equal(check("2026-09").gapChange, null);
  src.payments[0].balance_after_cents = null;
  assert.equal(check().tracker, null);
  src.payments[0].balance_after_cents = 91000;
  src.payments.push({ ...src.payments[0], id: uid(56), balance_after_cents: 90000 });
  assert.equal(check().tracker, null);
  src.payments.reverse();
  assert.equal(check().tracker, null);
  assert.equal(check("2027-01").openingTracker, null);
  assert.equal(check("2027-01").gapChange, null);
});
test("independent year-end evidence is required, content bound and mismatch sensitive", () => {
  const { check, review, src, i } = fixture();
  assert.equal(check("2026-11").control.status, "provisional");
  assert.deepEqual(check().issues, ["Quarter-end balance needed", "Annual interest and fees needed"]);
  assert.equal(check().monthlyCost, 1000);
  src.reviews.push(review());
  assert.equal(check().control.status, "verified");
  src.reviews[0].ytd_cost_cents = 999;
  assert.ok(check().issues.includes("Lender financing costs differ"));
  src.reviews[0].principal_cents = 80000;
  assert.ok(check().issues.includes("Lender principal differs"));
  i.transactions[1].amount_cents++;
  assert.match(check().control.detail, /Bank, principal/);
  src.payments[0].balance_after_cents = 95000;
  assert.match(check().control.detail, /changed after review/);
  src.payments[0].practice_id = uid(1) as typeof pid;
  assert.throws(() => check(), /scope/);
});
test("Amex combined repayment stays on a single liability without invented per-draw payments", () => {
  const { i, l, src, check } = fixture(66547, 0);
  l.bookkeepingAccounts[1].name = "Loan - Amex LOC";
  i.transactions[1].name = "American Express";
  l.entries[2].source_type = "bank_transaction";
  src.loans[0].lender_name = "American Express";
  src.loans[0].balance_anchor_cents = 50000;
  src.loans.push({ ...src.loans[0], id: uid(55) });
  src.payments = [];
  const g = check();
  assert.equal(g.tracker, 33453);
  assert.equal(g.openingTracker, 100000);
  assert.equal(g.gapChange, 0);
  assert.equal(check("2027-01").openingTracker, 33453);
  assert.equal(check("2027-01").tracker, 33453);
  assert.equal(check("2027-01").opening, 33453);
  assert.equal(check("2027-01").ytdCost, 0);
  assert.equal(g.gap, 0);
  assert.equal(g.movements.length, 1);
  assert.equal(g.movements[0].provisional, true);
  assert.equal(g.movements[0].fees, 0);
  assert.match(g.movements[0].basis, /Combined/);
  i.transactions[1].name = "Other";
  assert.match(check().control.detail, /Unallocated/);
});
test("wrong Fundbox tier is not reused for a fixed-size debit; deferred schedule cannot suggest negative principal", () => {
  const { src, check } = fixture(42922, 3951);
  Object.assign(src.loans[0], {
    name: "Fundbox advance",
    lender_name: "Fundbox",
    original_principal_cents: 1900000,
  });
  assert.match(check().movements[0].basis, /Recorded Fundbox tier/);
  Object.assign(src.payments[0], { fee_cents: 22392, principal_cents: 24481 });
  assert.match(check().control.detail, /Check Fundbox tier/);
  assert.equal(
    suggestedLoanPayment(
      {
        schedule: [
          { dueDate: date, paymentCents: 100, principalCents: -50, interestCents: 150, feeCents: 0 },
        ],
      },
      100,
      date,
    ).basis,
    "unavailable",
  );
});
test("unlinked payments cannot pass and amendments supersede schedule evidence", () => {
  const { i, src, review, check } = fixture();
  src.reviews.push({
    ...review(),
    kind: "amendment",
    principal_cents: null,
    ytd_cost_cents: null,
    as_of: "2026-12-03",
  });
  assert.equal(check().movements[0].basis, "Modified agreement");
  i.links.pop();
  assert.match(check().control.detail, /Verify bank/);
  src.payments[0].journal_entry_id = null;
  assert.equal(lenderChecks(i, src, period).globalIssues.length, 1);
});
test("scoped lender history is append-only and pauses unattended posting from amendment date", async () => {
  const db = await practiceDb();
  try {
    await db.exec("alter table financial_loan_payments add column created_by uuid;");
    await db.exec(
      migration("20270102064350_practice_adjustments") + migration("20270102070855_practice_lender_evidence"),
    );
    const record = (kind: string, as_of: string, account = uid(6)) =>
      db.query("select finance_lender_review($1,$2,(select count(*) from accounting_change_history),$3,$4)", [
        pid,
        owner,
        period,
        JSON.stringify({
          kind,
          account,
          as_of,
          principal: kind === "statement" ? 10000 : null,
          basis: "c".repeat(64),
          notes: "Independent review",
          reference: "Evidence December",
        }),
      ]);
    await assert.rejects(record("statement", "2026-12-31", uid(8)), /practice debt/);
    await assert.rejects(record("statement", "2026-12-05"), /check constraint/);
    await record("statement", "2026-12-31");
    await record("amendment", "2026-12-15");
    const payment = (d: string, actor: string | null) =>
      db.query(
        "insert into financial_loan_payments(id,practice_id,loan_id,payment_date,created_by) values(gen_random_uuid(),$1,$2,$3,$4)",
        [pid, uid(35), d, actor],
      );
    await payment("2026-12-10", null);
    await assert.rejects(payment(date, null), /Revised agreement/);
    await payment(date, owner);
    await db.exec("set role service_role");
    await assert.rejects(db.exec("delete from accounting_lender_reviews"), /permission denied/);
  } finally {
    await db.close();
  }
});
