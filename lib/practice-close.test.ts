import test from "node:test";
import assert from "node:assert/strict";
import { migration, owner, pid, practiceDb, uid } from "./testing/practice-db";
import {
  basicBooks,
  reading,
  simpleReadings,
  sourceAccount,
  entry,
  linked,
  line,
} from "./testing/close-books";
import { practiceClose, lastClosedMonth, type Resolution } from "./practice-close";
import { cutoverCandidates, feedForChart } from "./finance-boundary";
import type { QuickBooksBaseline } from "./quickbooks-baseline";
const close = (readings = simpleReadings, resolutions: Resolution[] = [], input = basicBooks()) =>
  practiceClose("2026-12", input, { readings, resolutions, controls: [] });
test("an equal variance on both boundaries still blocks, and later matching is not a statement", () => {
  const clean = close();
  assert.equal(clean.ready, true);
  assert.equal(clean.fingerprint, close([...simpleReadings, reading("2027-01-05", 10400)]).fingerprint);
  const result = close([
    reading("2026-12-01", 9900),
    reading("2027-01-01", 10300),
    reading("2027-01-05", 10400),
  ]);
  assert.equal(result.ready, false);
  const bank = result.accounts[0];
  assert.equal(bank.timing, 0);
  assert.equal(bank.startGap, -100);
  assert.equal(bank.endGap, -100);
  assert.equal(bank.movement, bank.bookMovement);
  assert.equal(lastClosedMonth("2027-01-01"), "2026-12");
});
test("all pending items may explain the change in balance, never settle cash or clear the opening", () => {
  const input = basicBooks();
  const reads = [reading("2026-12-01", 9900), reading("2027-01-01", 10200)];
  const pending = (n: number, cents: number) => ({
    ...input.transactions[0],
    id: uid(n),
    provider_transaction_id: "hold" + n,
    transaction_date: "2026-12-30",
    amount_cents: cents,
    pending: true,
  });
  input.transactions.push(pending(20, 300), pending(21, -200));
  const review = close(reads, [], input);
  const bank = review.accounts[0];
  assert.deepEqual(bank.pendingMatch, { count: 2, change: -100 });
  assert.equal(bank.startGap, -100);
  assert.equal(bank.endGap, -200);
  assert.equal(bank.movement, 400);
  assert.equal(bank.bookMovement, 400);
  assert.equal(review.ready, false);
  assert.equal(bank.status, "open");
  assert.equal(review.exceptions.filter((x) => x.problem === "pending").length, 2);
  assert.equal(close([], [], input).accounts[0].pendingMatch, null);
  const proof: Resolution = {
    kind: "statement",
    issue_key: bank.key,
    period: "2026-12",
    id: "decision",
    evidence: "Verified statement reference",
    created_at: "2027-01-01",
    created_by: owner,
    opening_cents: 9900,
    closing_cents: 10200,
  };
  const statement = close(reads, [proof], input);
  assert.equal(statement.accounts[0].pendingMatch, null);
  assert.equal(statement.ready, false);
  input.transactions.push(pending(22, 1));
  assert.equal(close(reads, [], input).accounts[0].pendingMatch, null);
  input.transactions[3].is_removed = true;
  assert.deepEqual(close(reads, [], input).accounts[0].pendingMatch, bank.pendingMatch);
  input.transactions[2].currency_code = "EUR";
  assert.equal(close(reads, [], input).accounts[0].pendingMatch, null);
  input.transactions[2].currency_code = "USD";
  input.transactions[2].transaction_date = "2026-12-24";
  assert.equal(close(reads, [], input).accounts[0].pendingMatch, null);
});
test("an independent statement substitutes missing observations only when the figures match", () => {
  const a = close([]).accounts[0];
  const proof: Resolution = {
    kind: "statement",
    period: "2026-12",
    issue_key: a.key,
    id: "decision",
    evidence: "Bank closing statement",
    created_at: "2027-01-01",
    created_by: owner,
    opening_cents: 10000,
    closing_cents: 10400,
  };
  assert.equal(close([], [proof]).ready, true);
  assert.equal(close([], [{ ...proof, closing_cents: 10401 }]).ready, false);
  assert.equal(close([], [{ ...proof, period: "2026-11" }]).ready, false);
  const data = basicBooks();
  data.transactions[0].is_removed = true;
  assert.equal(close([], [proof], data).ready, false);
  data.transactions[0].is_removed = false;
  data.transactions[0].amount_cents = -500;
  data.ledger.lines[0].debit_cents = 500;
  data.ledger.lines[1].credit_cents = 500;
  assert.equal(close([], [proof], data).accounts[0].resolution, null);
});
test("a baseline match needs a unique mask and compatible type; offline and unsupported accounts are visible", () => {
  const data = basicBooks();
  assert.equal(feedForChart(data, "Savings (1000)", "Credit Card"), null);
  const other = linked(44, "1000", "depository");
  data.accounts.push(other);
  data.ledger.financialAccounts.push(other);
  assert.equal(feedForChart(data, "Savings (1000)", "Bank"), null);
  const r = close(simpleReadings, [], data);
  assert.equal(r.ready, false);
  assert.equal(r.accounts.filter((a) => a.kind === "offline").length, 1);
});
test("source and Board pair overlap requires same two accounts, signs, amount and narrow date", () => {
  const data = basicBooks(),
    card = linked(11, "2000", "credit");
  data.accounts.push(card);
  data.ledger.financialAccounts.push(card);
  const source = data.sources[0].document as QuickBooksBaseline;
  source.entries.push(entry(60, "2026-08-31"));
  source.bookkeepingAccounts.push(sourceAccount("Card - 2000", "Credit Card", "card"));
  source.lines.push(line(61, 60, "qb:cash", -600), line(62, 60, "qb:card", 600));
  source.expectedEntryCount++;
  source.expectedLineCount += 2;
  source.closingBalances["qb:card"] = 600;
  source.closingBalances["qb:cash"] = 9400;
  for (const n of [70, 80]) {
    data.ledger.entries.push(entry(n, n === 70 ? "2026-09-01" : "2026-09-14"));
    data.ledger.lines.push(line(n + 1, n, uid(10), -600, true), line(n + 2, n, uid(11), 600, true));
  }
  const result = cutoverCandidates(data);
  assert.equal(result.length, 1);
  assert.equal(result[0].newId, uid(70));
  data.ledger.lines[2].credit_cents = 601;
  data.ledger.lines[3].debit_cents = 601;
  assert.equal(cutoverCandidates(data).length, 0);
});
test("a pending, duplicate or lone internal transfer cannot be signed", () => {
  const data = basicBooks();
  data.ledger.entries[0].transfer_kind = "internal";
  assert.equal(close(simpleReadings, [], data).pairs[0].ok, false);
  data.transactions.push({ ...data.transactions[0], id: uid(99), pending: true });
  assert.ok(close(simpleReadings, [], data).exceptions.some((e) => e.problem === "pending"));
});
test("only the service transition may save a complete signature once and only at the inspected revision", async () => {
  const db = await practiceDb();
  try {
    await db.exec(migration("20270102064350_practice_adjustments"));
    await db.exec(migration("20270102065102_practice_close_evidence"));
    await db.exec("set role service_role");
    const revision = async () =>
      (await db.query<{ n: number }>("select count(*)::int n from accounting_change_history")).rows[0].n;
    const old = await revision();
    const r = close(),
      key = r.fingerprint;
    const command = (payload: unknown, mode = "sign", n = old, actor = owner) =>
      db.query("select finance_save_close($1,$2,$3,'2026-12',$4,$5)", [
        pid,
        actor,
        n,
        mode,
        JSON.stringify(payload),
      ]);
    const body = { key, evidence: "Reviewed December", snapshot: { ...r, revision: old } };
    await assert.rejects(command(body, "sign", old, uid(3)), /administrator/);
    await assert.rejects(
      command({ ...body, snapshot: { ...body.snapshot, blockers: ["open"] } }),
      /Incomplete/,
    );
    await assert.rejects(
      db.exec(
        `insert into financial_close_versions values ('${pid}','2026-12','fake','{}','signed','${owner}')`,
      ),
      /Verified/,
    );
    await command(
      {
        key: r.accounts[0].key,
        kind: "statement",
        opening: 10000,
        closing: 10400,
        evidence: "December statement",
      },
      "resolve",
    );
    await assert.rejects(command(body), /Books changed/);
    const current = await revision();
    await command({ ...body, snapshot: { ...body.snapshot, revision: current } }, "sign", current);
    const now = await revision();
    await assert.rejects(
      command({ ...body, snapshot: { ...body.snapshot, revision: now } }, "sign", now),
      /already signed/,
    );
    assert.equal((await db.query("select period from financial_close_versions")).rows.length, 2);
  } finally {
    await db.close();
  }
});
