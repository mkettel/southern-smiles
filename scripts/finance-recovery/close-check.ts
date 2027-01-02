import { capture, type Source } from "./source";
import { readFinanceInput } from "./audit";
import { practiceClose, readingSchema } from "../../lib/practice-close";

export function checkClose(source: Source, period: string) {
  const input = readFinanceInput(source.data);
  const readings = readingSchema.array().parse(JSON.parse(source.data.financial_balance_snapshots));
  const result = practiceClose(period, input, { readings, resolutions: [], controls: [] });
  return {
    period,
    settled: result.settled,
    matched: result.matched,
    pairs: result.pairs.length,
    unpaired: result.pairs.filter((p) => !p.ok).length,
    possibleOverlap: result.overlap.map((o) => [o.oldDate, o.newDate, o.cents]),
    exceptions: result.exceptions.map((e) => e.problem),
    accounts: result.accounts.length,
    verified: result.accounts.filter((a) => a.status === "verified").length,
    open: result.accounts
      .filter((a) => a.status === "open")
      .map((a) => ({
        kind: a.kind,
        opening: a.startGap,
        closing: a.endGap,
        feedMinusBooks: a.movement - a.bookMovement,
        issues: a.issues,
        timing: a.timing,
      })),
  };
}
if (process.argv[1]?.endsWith("/close-check.ts")) {
  try {
    const source = capture();
    console.log(
      JSON.stringify(["2026-09", "2026-10", "2026-11", "2026-12"].map((p) => checkClose(source, p))),
    );
  } catch (e) {
    console.error("No verified comparison", e instanceof Error ? e.name : "Error");
    process.exitCode = 1;
  }
}
