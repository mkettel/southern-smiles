import { capture, type Source } from "./source";
import { readFinanceInput } from "./snapshot-input";
export { readFinanceInput } from "./snapshot-input";
import { inspectLedger } from "../../lib/finance-integrity";
import { cashFlowToday } from "../../lib/financial-cash-flow";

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
