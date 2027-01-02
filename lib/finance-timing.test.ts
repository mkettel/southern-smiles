import assert from "node:assert/strict";
import test from "node:test";
import { owner } from "./testing/practice-db";
import { basicBooks, reading } from "./testing/close-books";
import { practiceClose, type Resolution } from "./practice-close";
import type { QuickBooksBaseline } from "./quickbooks-baseline";

function crossing(card = false, laterJournal = false) {
  const input = basicBooks();
  if (card) {
    input.accounts[0].account_type = "credit";
    const source = input.sources[0].document as QuickBooksBaseline;
    const account = source.bookkeepingAccounts[0];
    account.name = "Practice card 1000";
    account.account_type = "Credit Card";
    source.lines = source.lines.map((r) => ({
      ...r,
      debit_cents: r.credit_cents,
      credit_cents: r.debit_cents,
    }));
    source.closingBalances = { "qb:cash": -10000, "qb:equity": 10000 };
  }
  const earlier = "2026-12-31",
    later = "2027-01-02";
  input.ledger.entries[0].entry_date = laterJournal ? later : earlier;
  input.transactions[0].transaction_date = laterJournal ? earlier : later;
  const change = card ? -400 : 400;
  const readings = [
    reading("2026-12-01", 10000),
    reading("2027-01-01", 10000 + (laterJournal ? change : 0)),
    reading("2027-02-01", 10000 + change),
  ];
  const run = (period: string, resolutions: Resolution[] = []) =>
    practiceClose(period, input, { resolutions, readings, controls: [] });
  const earlierClose = run("2026-12");
  const review: Resolution = {
    id: "timing-decision",
    period: "2026-12",
    issue_key: earlierClose.exceptions[0].key,
    kind: "boundary",
    evidence: "Independent statement reference",
    created_at: "2027-01-04T07:00:00Z",
    created_by: owner,
    opening_cents: null,
    closing_cents: null,
  };
  return { input, readings, run, review, change, earlierClose };
}
test("one exact timing decision reconciles adjacent checking and card months in either order and never moves income", () => {
  for (const card of [false, true])
    for (const laterJournal of [false, true]) {
      const { run, review, change, earlierClose } = crossing(card, laterJournal);
      const carry = laterJournal ? change : -change;
      assert.equal(earlierClose.ready, false);
      assert.equal(earlierClose.accounts[0].endGap, carry);
      assert.equal(earlierClose.exceptions[0].kind, "boundary");
      const next = run("2027-01");
      assert.equal(next.ready, false);
      assert.equal(next.accounts[0].startGap, carry);
      assert.equal(next.exceptions[0].key, review.issue_key);
      const dec = run("2026-12", [review]);
      const jan = run("2027-01", [review]);
      assert.equal(dec.ready, true);
      assert.equal(jan.ready, true);
      assert.deepEqual(dec.statement, earlierClose.statement);
      assert.deepEqual(jan.statement, next.statement);
      assert.equal(dec.statement.profit.net + jan.statement.profit.net, 400);
      assert.deepEqual(dec.accounts[0].cutoff, { opening: 0, activity: carry, closing: carry, items: 1 });
      assert.deepEqual(jan.accounts[0].cutoff, { opening: carry, activity: -carry, closing: 0, items: 1 });
      assert.equal(jan.accounts[0].startGap, 0);
      assert.equal(dec.accounts[0].endGap, 0);
    }
});
test("timing evidence never masks a bad endpoint, stale link, unrelated period, or unmatched posting", () => {
  const { input, readings, run, review } = crossing();
  const december = () => run("2026-12", [review]);
  assert.equal(run("2026-12", [{ ...review, period: "2026-11" }]).ready, false);
  readings[1].balance_cents += 1;
  assert.equal(december().accounts[0].endGap, 1);
  assert.equal(december().ready, false);
  readings[1].balance_cents -= 1;
  input.transactions[0].provider_transaction_id = "new-transaction";
  assert.equal(december().accounts[0].cutoff.items, 0);
  assert.equal(december().ready, false);
  input.transactions[0].amount_cents -= 1;
  assert(december().exceptions.some((e) => e.problem === "wrongAmount"));
  assert(!december().exceptions.some((e) => e.kind === "boundary"));
});
test("unsupported time ranges, pending amounts, removals, excluded and cross-currency items never qualify", () => {
  for (const change of [
    { transaction_date: "2027-01-08" },
    { pending: true },
    { is_removed: true },
    { currency_code: "CAD" },
    { review_status: "excluded" },
  ]) {
    const { input, run, review } = crossing();
    Object.assign(input.transactions[0], change);
    const r = run("2026-12", [review]);
    assert.equal(r.ready, false);
    assert.equal(r.accounts[0].cutoff.items, 0);
    assert(!r.exceptions.some((e) => e.kind === "boundary"));
  }
});
