import { capture, type Source } from "./source";
import { readFinanceInput } from "./snapshot-input";
import { cashFlowToday, cashFlowMonthEnd } from "../../lib/financial-cash-flow";
import { buildFinancialReportsData } from "../../lib/financial-reports";
import { applyQuickBooksBaseline } from "../../lib/quickbooks-baseline";
import { effectiveLedger, statements } from "../../lib/finance-statements";
import { practiceReports } from "../../lib/practice-reports";
import type { FinanceInput } from "../../lib/finance-integrity";

// Diagnostics only. Recreate the pre-transition dashboard from the same
// complete snapshot, not the unposted bank fallback or any external service.
export function compareReports(source: Pick<Source, "data" | "captured">) {
  const input: FinanceInput = readFinanceInput(source.data);
  const { ledger, sources } = input;
  const cutoff = new Date(source.captured);
  const current = practiceReports(input, cutoff);
  const book = effectiveLedger(ledger, sources);
  const byId = new Map(ledger.entries.map((e) => [e.id, e]));
  const rows = ledger.lines.flatMap((line) => {
    const header = byId.get(line.journal_entry_id);
    if (!line.bookkeeping_account_id || header?.status !== "posted") return [];
    return [
      {
        transaction_date: header.entry_date,
        bookkeeping_account_id: line.bookkeeping_account_id,
        amount_cents: line.debit_cents - line.credit_cents,
      },
    ];
  });
  const accounts = ledger.bookkeepingAccounts.map((a) => ({
    id: a.id,
    name: a.name,
    accountNumber: null,
    accountType: a.account_type,
    detailType: null,
    externalSource: "manual" as const,
  }));
  const baseline = sources.find((s) => s.is_active);
  if (!baseline) throw Error("A historical comparison needs an active baseline");
  const oldInput = applyQuickBooksBaseline(baseline.document, ledger.practiceId, accounts, rows);
  const prior = buildFinancialReportsData({ ...oldInput, now: cutoff });
  const today = cashFlowToday(cutoff);
  const results = current.periods
    .filter((p) => p.key.startsWith("month:"))
    .map((p) => {
      const period = p.key.slice(6);
      const end = period === today.slice(0, 7) ? today : cashFlowMonthEnd(period);
      const { profit, balance } = statements(book, period + "-01", end);
      const old = prior.periods.find((v) => v.key === p.key);
      return {
        period,
        balanced: balance.difference === 0,
        priorMatch:
          !!old &&
          old.revenueCents === profit.revenue &&
          old.expenseCents === profit.expenses &&
          old.netIncomeCents === profit.net,
        matches:
          profit.revenue === p.revenueCents &&
          profit.expenses === p.expenseCents &&
          profit.net === p.netIncomeCents,
      };
    });
  return {
    through: today,
    months: results.length,
    oldDifferences: results.filter((r) => !r.priorMatch).map((r) => r.period),
    newDifferences: results.filter((r) => !r.matches || !r.balanced).map((r) => r.period),
  };
}
if (process.argv[1]?.endsWith("/report-parity.ts")) {
  try {
    const result = compareReports(capture());
    console.log(JSON.stringify(result));
    if (!result.months || result.newDifferences.length) process.exitCode = 1;
  } catch {
    console.error("Unable to verify report parity; no rows logged.");
    process.exitCode = 1;
  }
}
