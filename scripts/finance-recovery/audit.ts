import { capture, type Source } from "./source";
import { readLedger } from "./restore";
import { bankSchema, feedSchema, inspectLedger, linkSchema } from "../../lib/finance-integrity";
import { cashFlowToday } from "../../lib/financial-cash-flow";

export function readFinanceInput(data: Source["data"]) {
  return {
    ledger: readLedger(data),
    sources: JSON.parse(data.accounting_source_baselines),
    transactions: feedSchema.array().parse(JSON.parse(data.financial_transactions)),
    accounts: bankSchema.array().parse(JSON.parse(data.financial_accounts)),
    links: linkSchema.array().parse(JSON.parse(data.accounting_transaction_links)),
  };
}
export function audit(source: Source) {
  const input = readFinanceInput(source.data);
  const today = cashFlowToday(new Date(source.captured));
  const { settled, matched, posted, voided, rollover, findings, report } = inspectLedger(
    input,
    "2026-01-01",
    today,
  );
  const counts: Record<string, number> = {};
  for (const item of findings) {
    const key = item.date.slice(0, 7) + " " + item.kind;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return {
    through: today,
    settled,
    matched,
    posted,
    voided,
    rolloverAccounts: rollover?.accounts,
    baselineThrough: report.baseline?.through,
    replaced: report.replaced,
    variance: report.balance.difference,
    counts,
  };
}
if (process.argv[1]?.endsWith("/audit.ts")) {
  try {
    console.log(JSON.stringify(audit(capture()), null, 2));
  } catch (e) {
    console.error("Audit could not be verified", e instanceof Error ? e.name : "Error");
    process.exitCode = 1;
  }
}
