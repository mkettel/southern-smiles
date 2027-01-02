import Link from "next/link";
import type { LoanCheck, LoanGroup } from "@/lib/finance-lender";
import { money, stamp } from "@/lib/finance-display";
import { LenderForm } from "./lender-form";
import { HandoffBreakdown } from "./handoff-breakdown";

function Detail({ g, revision }: { g: LoanGroup; revision: number }) {
  const ctx = { account: g.id, basis: g.basis, period: g.period, revision };
  return (
    <details className="border-b py-3">
      <summary className="cursor-pointer">
        <span className="ml-1 inline-flex max-w-full flex-wrap gap-x-3">
          <span className="font-medium">{g.label}</span>
          <span className="tabular-nums">{money(g.ending)}</span>
          <span className={g.issues.length ? "text-amber-800 dark:text-amber-300" : "text-muted-foreground"}>
            {g.issues[0] ?? g.control.status}
          </span>
        </span>
      </summary>
      <div className="ml-2 mt-3 space-y-3 sm:ml-5">
        {g.combined && <p>Combined liability · individual draw allocation unconfirmed</p>}
        {g.isPersonal && <p>Personal loan paid by the practice · confirm classification with CPA</p>}
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
          {(
            [
              ["Ledger opening", g.opening],
              ["Tracker opening", g.openingTracker],
              ["Opening gap", g.openingGap],
              ["Change in gap", g.gapChange],
              ["Ledger closing", g.ending],
              ["Tracker closing", g.tracker],
              ["Closing gap", g.gap],
              ["Lender closing", g.independent],
              ["Period costs", g.monthlyCost],
              ["Ledger costs YTD", g.ytdCost],
              ["Lender costs YTD", g.reportedCost],
              ["Ledger less lender costs", g.costGap],
              ["Ledger less lender principal", g.lenderGap],
              ["Tracker less lender principal", g.trackerLenderGap],
            ] as const
          ).map(([key, value]) => (
            <div key={key}>
              <dt className="text-muted-foreground">{key}</dt>
              <dd className="font-medium tabular-nums">{money(value)}</dd>
            </div>
          ))}
        </dl>
        {(!!g.gap || !!g.openingGap) && (
          <p className="text-muted-foreground">
            Gap = ledger less tracker.{" "}
            {g.gapChange === 0
              ? "The opening and closing differences are equal."
              : g.gapChange === null
                ? "No comparable pair of tracker balances."
                : "The difference changed this month."}
          </p>
        )}
        {g.issues.length > 0 && <p className="text-amber-800 dark:text-amber-300">{g.issues.join(" · ")}</p>}
        {g.handoff && <HandoffBreakdown comparison={g.handoff} />}
        {g.movements.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[38rem] text-right tabular-nums [&_td]:px-1 [&_td]:py-1">
              <thead>
                <tr>
                  <th className="text-left">Date</th>
                  <th>Payment</th>
                  <th>Principal</th>
                  <th>Interest</th>
                  <th>Fees</th>
                  <th className="pl-3 text-left">Basis</th>
                </tr>
              </thead>
              <tbody>
                {g.movements.map((m, i) => (
                  <tr key={m.entryId + i}>
                    <td className="whitespace-nowrap text-left">{m.date}</td>
                    <td>{money(m.cash)}</td>
                    <td>{money(m.principal)}</td>
                    <td>{money(m.interest)}</td>
                    <td>{money(m.fees)}</td>
                    <td className="text-left">
                      {m.basis}
                      {m.provisional ? " · provisional" : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {g.statement && (
          <p className="break-words">
            {g.statement.reference} · {stamp(g.statement.created_at)} · {g.statement.notes}
          </p>
        )}
        {g.amendments.map((a) => (
          <p key={a.id} className="break-words">
            Revised {a.as_of} · {a.reference}
            {a.payment_cents ? " · " + money(a.payment_cents) : ""} · {a.notes}
          </p>
        ))}
        <LenderForm {...ctx} />
        <LenderForm {...ctx} amendment />
        {g.gap ||
        (g.independent !== null && g.ending !== g.independent) ||
        (g.reportedCost !== null && g.reportedCost !== g.ytdCost) ? (
          <Link className="underline" href="/admin/financial/adjustments">
            Review adjustments
          </Link>
        ) : null}
      </div>
    </details>
  );
}
export function LenderSection({ data, revision }: { data: LoanCheck; revision: number }) {
  const open = data.groups.filter((r) => r.issues.length);
  const other = data.groups.filter((r) => !r.issues.length);
  return (
    <section className="scroll-mt-24 space-y-2 border-t pt-4" id="lenders">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Loan exceptions ({open.length})</h3>
        <Link href="/admin/financial/loans" className="underline">
          Loan register
        </Link>
      </div>
      {data.globalIssues.map((s, i) => (
        <p key={i} className="text-amber-800 dark:text-amber-300">
          {s}
        </p>
      ))}
      <p className="text-muted-foreground">
        {data.period.endsWith("-12")
          ? "Year-end · principal, interest and fees"
          : Number(data.period.slice(-2)) % 3 === 0
            ? "Quarter-end · lender principal"
            : "Monthly · actual payments and provisional allocations"}
      </p>
      {open.map((g) => (
        <Detail g={g} key={g.id} revision={revision} />
      ))}
      {other.length > 0 && (
        <details>
          <summary className="cursor-pointer">Matched or provisional ({other.length})</summary>
          {other.map((g) => (
            <Detail g={g} key={g.id} revision={revision} />
          ))}
        </details>
      )}
    </section>
  );
}
