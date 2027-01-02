import { payrollFields, payKeys } from "./finance-payroll-fields";
import type { compareMonth } from "./practice-evidence";
import { table } from "./finance-report-tables";
import type { LoansInput } from "./finance-lender-source";
export type MonthEvidence = ReturnType<typeof compareMonth>;
export const signState = (v: MonthEvidence) =>
  v.closed
    ? "Signed"
    : v.versions.length
      ? "Recheck signature"
      : v.result.ready
        ? "Awaiting signature"
        : "Open";
export function controlTables(
  reviews: MonthEvidence[],
  imported: string[],
  loans: LoansInput,
  through: string,
) {
  const groups = reviews.flatMap((v) => v.lenders.groups);
  const projections = loans.scheduled
    .filter((s) => s.due_date > through)
    .sort((a, b) => a.due_date.localeCompare(b.due_date) || a.id.localeCompare(b.id))
    .flatMap((s) => {
      const loan = loans.loans.find((l) => l.id === s.loan_id);
      if (!loan || (loan.originated_on && loan.originated_on > through) || loan.status !== "active")
        return [];
      const modified = loans.reviews.some(
        (r) =>
          r.kind === "amendment" &&
          r.as_of <= through &&
          r.bookkeeping_account_id === loan.bookkeeping_account_id,
      );
      return [
        [
          loan.name,
          s.due_date,
          s.payment_cents,
          s.principal_cents,
          s.interest_cents,
          s.fee_cents,
          s.balance_after_cents,
          modified ? "Superseded - do not use" : "Original schedule only",
          loan.id,
        ],
      ];
    });
  return [
    table(
      "Monthly close",
      [
        "Month",
        "Status",
        "Feed matched",
        "Settled",
        "Transfer pairs",
        "Last signature",
        "Current SHA256",
        "Signed SHA256",
      ],
      [
        ...imported.map((p) => [p, "Imported - no Board close", null, null, null, null, null, null]),
        ...reviews.map((v) => [
          v.result.period,
          signState(v),
          String(v.result.matched),
          String(v.result.settled),
          String(v.result.pairs.filter((p) => p.ok).length) + " / " + v.result.pairs.length,
          v.versions[0]?.signed_at ?? null,
          v.result.fingerprint,
          v.versions[0]?.fingerprint ?? null,
        ]),
      ],
    ),
    table(
      "Controls",
      ["Month", "Control", "Status", "Detail", "Fingerprint"],
      reviews.flatMap(({ result: r }) =>
        r.controls.map((c) => [r.period, c.title, c.status, c.detail, c.evidence]),
      ),
    ),
    table(
      "Bank tie out",
      [
        "Month",
        "Account",
        "Status",
        "Opening",
        "Book opening",
        "Opening after timing: gap",
        "Feed change",
        "Book change",
        "Closing",
        "Book closing",
        "Closing after timing: gap",
        "Follow-up gap",
        "Source",
        "Issues",
        "Opening timing",
        "Activity timing",
        "Closing timing",
        "Statement-only change",
        "Pending items matching unexplained change",
        "Net pending clue (not settled)",
      ],
      reviews.flatMap(({ result: r }) =>
        r.accounts.map((a) => [
          r.period,
          a.label,
          a.status,
          a.opening,
          a.expectedStart,
          a.startGap,
          a.kind === "offline" ? null : a.movement,
          a.bookMovement,
          a.closing,
          a.expectedEnd,
          a.endGap,
          a.timing,
          a.resolution?.id ?? (a.start && a.end ? "Snapshots" : "Incomplete"),
          a.issues.join("; "),
          a.cutoff.opening,
          a.cutoff.activity,
          a.cutoff.closing,
          a.statementActivity,
          a.pendingMatch ? String(a.pendingMatch.count) : null,
          a.pendingMatch?.change ?? null,
        ]),
      ),
      [3, 4, 5, 6, 7, 8, 9, 10, 11, 14, 15, 16, 17, 19],
    ),
    table(
      "Exceptions",
      ["Month", "Date", "Control", "Amount", "Record", "Journal", "Resolution ID"],
      reviews.flatMap(({ result: r }) => [
        ...r.exceptions.map((e) => [
          r.period,
          e.date,
          e.problem === "dateShift" ? e.label + " (journal " + e.postedOn + ")" : e.label,
          e.amount,
          e.recordId,
          e.entryId,
          e.resolution?.id ?? null,
        ]),
        ...r.overlap.map((e) => [
          r.period,
          e.newDate,
          "Possible handoff duplication",
          e.cents,
          e.oldId,
          e.newId,
          e.resolution?.id ?? null,
        ]),
        ...r.pairs
          .filter((p) => !p.ok)
          .map((p) => [r.period, p.date, "Incomplete transfer", p.amount, null, p.id, null]),
      ]),
      [3],
    ),
    table(
      "Payroll",
      [
        "Month",
        "Component",
        "Board",
        "Independent",
        "Board less independent",
        "Status",
        "Review ID",
        "Report SHA256",
      ],
      reviews.flatMap(({ payroll: p }) =>
        payKeys.map((k) => [
          p.period,
          payrollFields[k],
          p.totals[k],
          p.review?.totals[k] ?? null,
          p.review ? p.totals[k] - p.review.totals[k] : null,
          p.control.status,
          p.review?.id ?? null,
          p.review?.report_digest ?? null,
        ]),
      ),
      [2, 3, 4],
    ),
    table(
      "Payroll liabilities",
      ["Month", "Item", "Opening", "Accrued", "Released", "Closing"],
      reviews.flatMap(({ payroll: p }) =>
        Object.entries(p.liabilities).map(([k, l]) => [
          p.period,
          k,
          l.opening,
          l.added,
          l.released,
          l.closing,
        ]),
      ),
      [2, 3, 4, 5],
    ),
    table(
      "Payroll funding",
      ["Date", "Component", "Bank outflow", "Journal", "Source ID"],
      reviews.flatMap(({ payroll: p }) =>
        p.cash.map((c) => [c.date, payrollFields[c.kind], c.cents, c.entry, c.id]),
      ),
      [2],
    ),
    table(
      "Loan balances",
      [
        "Month",
        "Account",
        "Status",
        "Opening",
        "Closing",
        "Tracker",
        "Book less tracker",
        "Lender",
        "Period costs",
        "Book YTD costs",
        "Lender YTD costs",
        "Source ID",
        "Review",
        "Ownership flag",
        "Tracker opening",
        "Opening book less tracker",
        "Change in book-tracker gap",
        "Book less lender principal",
        "Tracker less lender principal",
        "Book less lender costs YTD",
      ],
      groups.map((g) => [
        g.period,
        g.label,
        g.control.status,
        g.opening,
        g.ending,
        g.tracker,
        g.gap,
        g.independent,
        g.monthlyCost,
        g.ytdCost,
        g.reportedCost,
        g.statement?.id ?? null,
        g.control.detail,
        g.isPersonal ? "Personal debt in practice ledger - review" : null,
        g.openingTracker,
        g.openingGap,
        g.gapChange,
        g.lenderGap,
        g.trackerLenderGap,
        g.costGap,
      ]),
      [3, 4, 5, 6, 7, 8, 9, 10, 14, 15, 16, 17, 18, 19],
    ),
    table(
      "Loan activity",
      [
        "Date",
        "Account",
        "Cash outflow",
        "Principal reduction",
        "Interest",
        "Fees",
        "Allocation",
        "Evidence",
        "Journal",
      ],
      groups.flatMap((g) =>
        g.movements.map((m) => [
          m.date,
          g.label,
          m.cash,
          m.principal,
          m.interest,
          m.fees,
          m.provisional ? "Provisional" : "Recorded",
          m.basis,
          m.entryId,
        ]),
      ),
      [2, 3, 4, 5],
    ),
    table(
      "Loan schedule",
      ["Loan", "Due", "Payment", "Principal", "Interest", "Fees", "Balance", "Planning only", "Loan ID"],
      projections,
      [2, 3, 4, 5, 6],
    ),
  ];
}
