import { test } from "node:test";
import assert from "node:assert/strict";
import { inspectLedger, type FinanceInput } from "./finance-integrity";

function books(): FinanceInput {
  const practice_id = "office";
  const bank = {
    id: "bank",
    practice_id,
    name: "Checking",
    nickname: null,
    mask: "1234",
    account_type: "depository",
    included_in_bookkeeping: true,
    is_active: true,
  };
  const base = { practice_id, memo: null };
  const common = { ...base, journal_entry_id: "je" };
  return {
    sources: [],
    accounts: [bank],
    transactions: [
      {
        practice_id,
        id: "tx",
        connection_id: "c",
        account_id: "bank",
        transaction_date: "2026-12-31",
        provider_transaction_id: "ref",
        name: "Online sale",
        review_status: "reviewed",
        pending: false,
        is_removed: false,
        amount_cents: -345,
        review_note: null,
        bookkeeping_account_id: "revenue",
        currency_code: "USD",
      },
    ],
    links: [{ id: "link", practice_id, financial_transaction_id: "tx", journal_entry_id: "je" }],
    ledger: {
      practiceId: practice_id,
      financialAccounts: [bank],
      bookkeepingAccounts: [{ id: "revenue", name: "Sales", account_type: "Income", is_active: true }],
      entries: [
        {
          ...base,
          id: "je",
          source_transaction_id: "tx",
          source_type: "bank_transaction",
          status: "posted",
          entry_date: "2026-12-31",
          description: "Collection",
        },
      ],
      lines: [
        {
          ...common,
          id: "debit",
          debit_cents: 345,
          credit_cents: 0,
          financial_account_id: "bank",
          bookkeeping_account_id: null,
        },
        {
          ...common,
          id: "credit",
          debit_cents: 0,
          credit_cents: 345,
          financial_account_id: null,
          bookkeeping_account_id: "revenue",
        },
      ],
    },
  };
}
const audit = (input: FinanceInput) => inspectLedger(input, "2026-12-01", "2027-01-31");
test("cash must match in cents, direction, journal and tenant", () => {
  const data = books();
  const clean = audit(data);
  assert.equal(clean.matched, 1);
  assert.equal(clean.rollover?.carried, 345);
  assert.deepEqual(clean.findings, []);
  data.transactions[0].amount_cents = 345;
  assert.ok(audit(data).findings.some((f) => f.kind === "wrongAmount"));
  data.links[0].practice_id = "household";
  assert.throws(() => audit(data), /Foreign/);
});
test("never assign a line twice or silently discard a bank removal", () => {
  const data = books();
  data.transactions.push({ ...data.transactions[0], id: "copy" });
  data.links.push({ ...data.links[0], id: "two", financial_transaction_id: "copy" });
  const duplicate = audit(data);
  assert.deepEqual(duplicate.findings.map((f) => f.kind).sort(), ["duplicateId", "lookalike", "reused"]);
  assert.equal(duplicate.matched, 1);
  data.transactions[0].is_removed = true;
  assert.deepEqual(
    audit(data).findings.map((f) => f.kind),
    ["removed"],
  );
});
test("an excluded void stays outside income but remains visible for review", () => {
  const data = books();
  data.transactions[0].review_status = "excluded";
  data.ledger.entries[0].status = "voided";
  const result = audit(data);
  assert.equal(result.report.profit.net, 0);
  assert.deepEqual(
    result.findings.map((f) => f.kind),
    ["excluded"],
  );
});
test("a reviewed item without a valid posting cannot pass", () => {
  const data = books();
  data.links[0].journal_entry_id = "missing";
  assert.deepEqual(
    audit(data)
      .findings.map((f) => f.kind)
      .sort(),
    ["brokenLink", "missingSource", "notPosted", "unmatched"],
  );
});
test("pending settlement, missing account and posted-on-different-month exceptions", () => {
  const data = books();
  data.transactions[0].transaction_date = "2027-01-01";
  assert.deepEqual(
    audit(data).findings.map((f) => f.kind),
    ["dateShift"],
  );
  data.transactions[0].pending = true;
  assert.deepEqual(
    audit(data).findings.map((f) => f.kind),
    ["pendingPosted"],
  );
  data.transactions[0].account_id = null;
  assert.ok(audit(data).findings.some((f) => f.kind === "missingAccount"));
});
