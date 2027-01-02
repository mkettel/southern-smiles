import assert from "node:assert/strict";
import test from "node:test";
import { effectiveLedger, statements, type Ledger } from "./finance-statements";
const acct = (id: string, account_type: string) => ({ id, name: id, account_type, is_active: true });
const entry = (id: string, entry_date: string) => ({
  id,
  entry_date,
  practice_id: "p",
  status: "posted" as const,
  description: id,
  memo: null,
  source_type: "manual",
  source_transaction_id: null,
});
const line = (id: string, journal_entry_id: string, bookkeeping_account_id: string, n: number) => ({
  id,
  journal_entry_id,
  practice_id: "p",
  bookkeeping_account_id,
  financial_account_id: null,
  debit_cents: Math.max(n, 0),
  credit_cents: Math.max(-n, 0),
  memo: null,
});
export function sampleBooks(): Ledger {
  return {
    practiceId: "p",
    financialAccounts: [],
    bookkeepingAccounts: [
      acct("bank", "Bank"),
      acct("income", "Income"),
      acct("cost", "Expenses"),
      acct("asset", "Fixed Assets"),
    ],
    entries: [entry("a", "2025-02-01"), entry("b", "2026-12-31"), entry("c", "2027-01-01")],
    lines: [
      line("a1", "a", "bank", 111),
      line("a2", "a", "income", -111),
      line("b1", "b", "bank", 10000),
      line("b2", "b", "income", -10000),
      line("c1", "c", "bank", -500),
      line("c2", "c", "cost", 500),
    ],
  };
}
const source = {
  practice_id: "p",
  is_active: true,
  source_sha256: "a".repeat(64),
  document: {
    version: 1,
    practiceId: "p",
    from: "2026-01-01",
    through: "2026-08-31",
    openingDate: "2025-12-31",
    sourceSha256: "a".repeat(64),
    expectedEntryCount: 2,
    expectedLineCount: 4,
    entries: [entry("opening", "2025-12-31"), entry("sale", "2026-06-30")],
    lines: [
      line("o1", "opening", "qb:cash", 200),
      line("o2", "opening", "qb:equity", -200),
      line("s1", "sale", "qb:cash", 400),
      line("s2", "sale", "qb:revenue", -400),
    ],
    bookkeepingAccounts: [acct("qb:cash", "Bank"), acct("qb:equity", "Equity"), acct("qb:revenue", "Income")],
    financialAccounts: [],
    closingBalances: { "qb:cash": 600, "qb:equity": -200, "qb:revenue": -400 },
  },
};
test("one opening, one baseline, no older Board duplication; earnings roll exactly once", () => {
  const ledger = sampleBooks(),
    input = effectiveLedger(ledger, [source]);
  const dec = statements(input, "2026-12-01", "2026-12-31"),
    jan = statements(input, "2027-01-01", "2027-01-31");
  assert.equal(dec.profit.net, 10000);
  assert.equal(dec.balance.currentEarnings, 10400);
  assert.equal(dec.balance.assets, 10600);
  assert.equal(jan.balance.carriedEarnings, 10400);
  assert.equal(jan.balance.currentEarnings, -500);
  assert.equal(jan.balance.assets, 10100);
  assert.equal(jan.balance.equity, 10100);
  assert.equal(jan.balance.difference, 0);
  assert.equal(ledger.entries.length, 3);
  for (const row of dec.extract.account_activity)
    assert.equal(
      row.closing_net_cents,
      jan.extract.account_activity.find((a) => a.account_key === row.account_key)?.opening_net_cents,
    );
});
test("stale, ambiguous, missing, or foreign baseline evidence fails closed", () => {
  assert.throws(() => effectiveLedger(sampleBooks(), [source, source]), /authorities/);
  assert.throws(
    () => effectiveLedger(sampleBooks(), [{ ...source, source_sha256: "b".repeat(64) }]),
    /identity/,
  );
  assert.throws(() => effectiveLedger(sampleBooks(), [{ ...source, practice_id: "other" }]), /authorities/);
  assert.throws(
    () => statements(effectiveLedger(sampleBooks(), [source]), "2025-12-01", "2026-01-01"),
    /predates/,
  );
  assert.equal(statements(effectiveLedger(sampleBooks(), []), "2026-01-01", "2026-12-31").baseline, null);
});
test("unknown account types and altered posted amounts block publication", () => {
  const bad = sampleBooks();
  bad.bookkeepingAccounts[0].account_type = "Unrecognized";
  assert.throws(() => statements(effectiveLedger(bad, []), "2026-12-01", "2026-12-31"), /Unmapped/);
  const changed = sampleBooks();
  changed.lines[2].debit_cents = 999;
  assert.throws(() => statements(effectiveLedger(changed, []), "2026-12-01", "2026-12-31"), /Unbalanced/);
});
