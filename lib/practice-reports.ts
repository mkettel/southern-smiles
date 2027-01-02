import { buildAccountantPackage } from "./accountant-package";
import {
  accountClass,
  effectiveLedger,
  statements,
  type Ledger,
  type SourceBaseline,
} from "./finance-statements";
import { cashFlowToday } from "./financial-cash-flow";
import { buildFinancialReportsData, type FinancialReportsData } from "./financial-reports";
import { OWNER_BANK_PRACTICE } from "./owner-bank-stats";
import type { BookkeepingAccount } from "./financial-transactions";

type ChartDetail = {
  id: string;
  account_number?: string | null;
  detail_type?: string | null;
  external_source?: "quickbooks" | "manual";
  practice_id?: string;
};
type Books = { ledger: Ledger; sources: SourceBaseline[] };

// The financial module may display aggregates to authorized members. Never
// send raw journals, memos, imported documents or bank identifiers to the UI.
export function practiceReports({ ledger, sources }: Books, now: Date): FinancialReportsData {
  if (ledger.practiceId !== OWNER_BANK_PRACTICE) throw Error("Practice only");
  const chart = ledger.bookkeepingAccounts as ChartDetail[];
  if (
    [...chart, ...(ledger.financialAccounts as ChartDetail[])].some(
      (a) => a.practice_id !== undefined && a.practice_id !== ledger.practiceId,
    )
  )
    throw Error("Invalid account scope");
  buildAccountantPackage({ ...ledger, from: "0001-01-01", through: "9999-12-31" });
  const source = effectiveLedger(ledger, sources);
  if (!source.baseline) throw Error("Practice opening source unavailable");
  const { from, through } = source.baseline;
  const today = cashFlowToday(now);
  const all = statements(source, from, today);
  const details = new Map(chart.map((a) => [a.id, a]));
  const accounts: BookkeepingAccount[] = source.ledger.bookkeepingAccounts.map((a) => {
    const detail = details.get(a.id);
    return {
      id: a.id,
      name: a.name,
      accountType: a.account_type,
      accountNumber: detail?.account_number ?? null,
      detailType: detail?.detail_type ?? null,
      externalSource: detail?.external_source ?? (a.id.startsWith("qb:") ? "quickbooks" : "manual"),
    };
  });
  const transactions = all.extract.journal.flatMap((line) => {
    const type = accountClass(line.account_type);
    if (type !== "income" && type !== "expense") return [];
    if (!line.account_key.startsWith("bookkeeping:")) throw Error("Unexpected bank classification");
    return [
      {
        transaction_date: line.date,
        amount_cents: line.debit_cents - line.credit_cents,
        bookkeeping_account_id: line.account_key.slice("bookkeeping:".length),
      },
    ];
  });
  const reports = buildFinancialReportsData({ now, accounts, transactions, historyStart: from });
  const total = reports.periods.find((p) => p.key === "all_time");
  if (
    !total ||
    total.revenueCents !== all.profit.revenue ||
    total.expenseCents !== all.profit.expenses ||
    total.netIncomeCents !== all.profit.net
  )
    throw Error("Dashboard does not agree with ledger totals");
  return { ...reports, baselinePeriod: { from, through } };
}
