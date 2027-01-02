import { fingerprint, type FinanceInput, type Finding } from "./finance-integrity";
import { parseCents } from "./adjustment-fields";

// A removed feed record is only a candidate, never proof. Even a perfect
// match still requires a separate statement and an explicit line attestation.
export function bankLineKey(input: FinanceInput, period: string, finding: Finding, statementId: string) {
  if (
    finding.kind !== "removed" ||
    !finding.date.startsWith(period + "-") ||
    !finding.amount ||
    !finding.bankId
  )
    return null;
  const row = input.transactions.find((t) => t.id === finding.recordId);
  const entry = input.ledger.entries.find((e) => e.id === finding.entryId);
  if (
    !row ||
    row.account_id !== finding.bankId ||
    row.amount_cents !== finding.amount ||
    row.transaction_date !== finding.date ||
    !row.is_removed ||
    row.currency_code !== "USD" ||
    row.pending ||
    row.review_status !== "reviewed" ||
    !entry ||
    entry.status !== "posted" ||
    entry.source_type !== "bank_transaction" ||
    entry.source_transaction_id !== row.id ||
    !entry.entry_date.startsWith(period + "-")
  )
    return null;
  if (
    input.transactions.some(
      (t) =>
        t.id !== row.id &&
        t.account_id === row.account_id &&
        t.amount_cents === row.amount_cents &&
        Math.abs(Date.parse(t.transaction_date) - Date.parse(row.transaction_date)) <= 7 * 86400000,
    )
  )
    return null;
  const links = input.links.filter(
    (l) => l.journal_entry_id === entry.id || l.financial_transaction_id === row.id,
  );
  const cash = input.ledger.lines.filter((l) => l.journal_entry_id === entry.id && l.financial_account_id);
  if (
    links.length !== 1 ||
    links[0].financial_transaction_id !== row.id ||
    links[0].journal_entry_id !== entry.id ||
    cash.length !== 1 ||
    cash[0].financial_account_id !== row.account_id ||
    cash[0].credit_cents - cash[0].debit_cents !== row.amount_cents
  )
    return null;
  return fingerprint(["statement_line", statementId, finding.key, row, entry, links[0], cash[0]]);
}

export function matchesBankLine(form: FormData, date: string, amount: number | null) {
  const direction = form.get("direction");
  if (
    !amount ||
    form.get("confirm") !== "observed" ||
    form.get("bank_date") !== date ||
    (direction !== "charge" && direction !== "credit")
  )
    return false;
  try {
    return (direction === "charge" ? 1 : -1) * parseCents(String(form.get("line_amount") ?? "")) === amount;
  } catch {
    return false;
  }
}
