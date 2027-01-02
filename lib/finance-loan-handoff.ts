import { feedForChart } from "./finance-boundary";
import type { FinanceInput } from "./finance-integrity";
import type { LoanPayment } from "./finance-lender-source";
import { accountClass, sumCents as sum, type Ledger } from "./finance-statements";

export function isFinancingCost(type: string, name: string) {
  return (
    accountClass(type) === "expense" &&
    /\binterest\b|financ(?:e|ing) (?:fee|cost|charge)|loan fees/i.test(name)
  );
}
type Split = { cash: number; principal: number; cost: number };
type Item = { date: string; bankId: string; entryId: string; imported: Split };
type Scheduled = { effective: string; recorded: Split };
const totals = (rows: Split[]) => ({
  cash: sum(rows.map((r) => r.cash)),
  principal: sum(rows.map((r) => r.principal)),
  cost: sum(rows.map((r) => r.cost)),
});
const difference = (a: Split, b: Split) => ({
  cash: sum([a.cash, -b.cash]),
  principal: sum([a.principal, -b.principal]),
  cost: sum([a.cost, -b.cost]),
});

// A read-only comparison. Never include either side again in earnings, cash,
// loan principal or the current-period posting controls. Original bank dates,
// not scheduled or lender-effective dates, identify candidate withdrawals.
export function loanHandoff(
  input: FinanceInput,
  ledger: Ledger,
  range: { from: string; through: string },
  historicalId: string,
  payments: LoanPayment[],
  all: LoanPayment[],
) {
  const inRange = (date: string) => date >= range.from && date <= range.through;
  const accounts = new Map(ledger.bookkeepingAccounts.map((a) => [a.id, a]));
  const entries = new Map(
    ledger.entries.filter((e) => e.status === "posted" && inRange(e.entry_date)).map((e) => [e.id, e]),
  );
  const imported = new Map<string, Item[]>(),
    recorded = new Map<string, Scheduled[]>();
  const lines = new Map<string, Ledger["lines"]>();
  for (const l of ledger.lines) {
    if (!entries.has(l.journal_entry_id)) continue;
    const bundle = lines.get(l.journal_entry_id) ?? [];
    bundle.push(l);
    lines.set(l.journal_entry_id, bundle);
  }
  let importCount = 0,
    trackerCount = 0;
  const key = (date: string, bank: string) => date + ":" + bank;
  for (const [entryId, bundle] of lines) {
    if (!bundle.some((l) => l.bookkeeping_account_id === historicalId && l.debit_cents > 0)) continue;
    importCount++;
    let principal = 0,
      cost = 0,
      cash = 0,
      bankId = "";
    let unsupported = false;
    for (const l of bundle) {
      const book = accounts.get(l.bookkeeping_account_id ?? "");
      const debit = l.debit_cents - l.credit_cents;
      if (!book) {
        unsupported = true;
        break;
      }
      if (book.id === historicalId && debit > 0) principal = sum([principal, debit]);
      else if (isFinancingCost(book.account_type, book.name) && debit > 0) cost = sum([cost, debit]);
      else if (!bankId && book.account_type.toLowerCase() === "bank" && debit < 0) {
        bankId = feedForChart(input, book.name, book.account_type)?.id ?? "";
        if (!bankId) {
          unsupported = true;
          break;
        }
        cash = -debit;
      } else {
        unsupported = true;
        break;
      }
    }
    if (unsupported || !bankId || !cash || cash !== sum([principal, cost])) continue;
    const date = entries.get(entryId)!.entry_date;
    const k = key(date, bankId);
    imported.set(k, [
      ...(imported.get(k) ?? []),
      { date, bankId, entryId, imported: { cash, principal, cost } },
    ]);
  }
  const feeds = new Map(input.transactions.map((t) => [t.id, t]));
  const allocations = new Map<string, number>();
  for (const p of all) {
    const id = p.financial_transaction_id;
    if (id) allocations.set(id, (allocations.get(id) ?? 0) + 1);
  }
  for (const p of payments) {
    if (p.activity_kind !== "payment") continue;
    const t = feeds.get(p.financial_transaction_id ?? "");
    if (!inRange(t?.transaction_date ?? p.payment_date)) continue;
    trackerCount++;
    if (
      !t ||
      !t.account_id ||
      t.pending ||
      t.is_removed ||
      t.currency_code !== "USD" ||
      allocations.get(t.id) !== 1 ||
      p.total_cents <= 0 ||
      p.total_cents !== t.amount_cents ||
      p.total_cents !== sum([p.principal_cents, p.fee_cents, p.interest_cents])
    )
      continue;
    const k = key(t.transaction_date, t.account_id);
    recorded.set(k, [
      ...(recorded.get(k) ?? []),
      {
        effective: p.payment_date,
        recorded: {
          cash: t.amount_cents,
          principal: p.principal_cents,
          cost: sum([p.fee_cents, p.interest_cents]),
        },
      },
    ]);
  }
  const pairs = [...imported]
    .flatMap(([key, items]) => {
      const hits = recorded.get(key);
      if (items.length !== 1 || hits?.length !== 1) return [];
      const delta = difference(hits[0].recorded, items[0].imported);
      return [{ ...items[0], ...hits[0], delta }];
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.entryId.localeCompare(b.entryId));
  if (!importCount && !trackerCount) return null;
  const left = totals(pairs.map((p) => p.imported)),
    right = totals(pairs.map((p) => p.recorded));
  return {
    through: range.through,
    matched: pairs.length,
    unpairedImports: importCount - pairs.length,
    unpairedTracker: trackerCount - pairs.length,
    imported: left,
    recorded: right,
    delta: difference(right, left),
    differences: pairs.filter((p) => p.delta.cash || p.delta.principal || p.delta.cost),
  };
}
