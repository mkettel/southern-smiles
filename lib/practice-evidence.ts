import { z } from "zod";
import { fingerprint, type FinanceInput } from "./finance-integrity";
import { practiceClose, type Control, type Reading, type Resolution } from "./practice-close";
import { payrollCheck, type PayrollReview } from "./finance-payroll";
import { lenderChecks } from "./finance-lender";
import type { LoansInput } from "./finance-lender-source";
import { boundaries } from "./monthly-close";
export const version = z.object({
  period: z.string(),
  fingerprint: z.string(),
  signed_at: z.string(),
  notes: z.string(),
  signed_by: z.string(),
});
export const status = z.object({
  id: z.string(),
  status: z.string(),
  transactions_status: z.string().nullable(),
  transactions_last_synced_at: z.string().nullable(),
});
export const owner = z.object({
  id: z.string(),
  connection_id: z.string().nullable(),
  is_active: z.boolean(),
  included_in_bookkeeping: z.boolean(),
});

export type EvidenceRecords = {
  connections: z.infer<typeof status>[];
  accounts: z.infer<typeof owner>[];
  payrollHistory: PayrollReview[];
  loanHistory: LoansInput;
  readings: Reading[];
  resolutions: Resolution[];
  versions: z.infer<typeof version>[];
};
export function compareMonth(input: FinanceInput, period: string, records: EvidenceRecords) {
  const dates = boundaries(period);
  const { connections, accounts, payrollHistory, loanHistory, resolutions } = records;
  const readings = records.readings.filter(
    (r) =>
      Date.parse(r.synced_at) >= Date.parse(dates.opening + "T19:00:00Z") &&
      Date.parse(r.synced_at) <= Date.parse(dates.follow + "T19:00:00Z"),
  );
  const versions = records.versions
    .filter((r) => r.period === period)
    .sort((a, b) => b.signed_at.localeCompare(a.signed_at));
  const controls: Control[] = [];
  const live = accounts.filter((a) => a.included_in_bookkeeping && a.is_active);
  const synced = live.filter((a) =>
    connections.some(
      (c) =>
        c.id === a.connection_id &&
        c.status === "active" &&
        c.transactions_status === "ready" &&
        c.transactions_last_synced_at &&
        Date.parse(c.transactions_last_synced_at) >= Date.parse(dates.next + "T07:00:00Z"),
    ),
  );
  controls.push({
    key: "sync",
    title: "Bank feeds",
    status: synced.length === live.length && live.length ? "verified" : "open",
    detail: synced.length + " of " + live.length + " active accounts refreshed since month-end",
    evidence: fingerprint(synced.map((a) => [a.id, a.connection_id])),
  });
  const lenders = lenderChecks(input, loanHistory, period);
  controls.push(...lenders.controls);
  const payroll = payrollCheck(input, period, payrollHistory);
  controls.push(payroll.control);
  const result = practiceClose(period, input, { readings, resolutions, controls });

  const closed = result.ready && versions[0]?.fingerprint === result.fingerprint;
  return { result, versions, closed, payroll, lenders };
}
