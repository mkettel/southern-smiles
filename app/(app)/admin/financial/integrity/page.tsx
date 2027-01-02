import Link from "next/link";
import { notFound } from "next/navigation";
import { reviewHref } from "@/lib/close-review";
import { lastClosedMonth } from "@/lib/practice-close";
import { z } from "zod";
import { FinancialWorkspaceShell } from "@/components/financial/financial-workspace-shell";
import { requireFinanceAdmin } from "@/lib/finance-admin";
import { loadPracticeLedger } from "@/lib/finance-data";
import { inspectLedger, issueLabels } from "@/lib/finance-integrity";
import { money, stamp, field, action, secondary } from "@/lib/finance-display";
import { cashFlowToday } from "@/lib/financial-cash-flow";

export default async function IntegrityPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; through?: string; page?: string; event?: string }>;
}) {
  const { supabase, practiceId } = await requireFinanceAdmin();
  const today = cashFlowToday(new Date());
  const { from = "2026-01-01", through = today, page = "1", event } = await searchParams;
  if (
    !z.iso.date().safeParse(from).success ||
    !z.iso.date().safeParse(through).success ||
    from < "2026-01-01" ||
    from > through ||
    through > today ||
    !/^[1-9]\d{0,5}$/.test(page) ||
    (event && !z.uuid().safeParse(event).success)
  )
    notFound();
  const start = (Number(page) - 1) * 25;
  const base = `?from=${from}&through=${through}`;
  const audit = await loadPracticeLedger()
    .then(({ value, revision }) => ({ ...inspectLedger(value, from, through), value, revision }))
    .catch(() => null);
  const history = await supabase
    .from("accounting_change_history")
    .select("id,changed_at,operation,relation_name,record_key,actor_id,db_actor,transaction_ref", {
      count: "exact",
    })
    .eq("practice_id", practiceId)
    .order("changed_at", { ascending: false })
    .order("id")
    .range(start, start + 24);
  const detail = event
    ? await supabase
        .from("accounting_change_history")
        .select("prior,result")
        .eq("practice_id", practiceId)
        .eq("id", event)
        .maybeSingle()
    : null;
  const tx = new Map(audit?.value.transactions.map((t) => [t.id, t]));
  const banks = new Map(audit?.value.accounts.map((a) => [a.id, a]));
  return (
    <FinancialWorkspaceShell active="integrity">
      <section className="space-y-6 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">Ledger checks</h2>
          <form className="flex flex-wrap items-center gap-2">
            <input
              className={field}
              type="date"
              name="from"
              aria-label="From"
              min="2026-01-01"
              max={today}
              defaultValue={from}
              required
            />
            <input
              className={field}
              type="date"
              name="through"
              aria-label="Through"
              min="2026-01-01"
              max={today}
              defaultValue={through}
              required
            />
            <button className={action}>Run checks</button>
          </form>
        </div>
        {!audit ? (
          <p role="alert" className="border-l-2 border-amber-500 pl-3">
            Checks unavailable. The ledger, source history or change log could not be validated. Sign-off is
            not verified.
          </p>
        ) : (
          <>
            <dl className="grid gap-4 border-y py-4 sm:grid-cols-2 lg:grid-cols-4">
              {[
                ["Balanced Board journals · all dates", audit.posted.toLocaleString()],
                ["Matched settled items", audit.matched + " of " + audit.settled],
                ["Balance sheet difference", money(audit.report.balance.difference)],
                [
                  "January carryforward",
                  audit.rollover ? audit.rollover.accounts + " accounts matched" : "Opening baseline year",
                ],
              ].map(([k, v]) => (
                <div key={k}>
                  <dt className="text-muted-foreground">{k}</dt>
                  <dd className="mt-1 text-base font-semibold tabular-nums">{v}</dd>
                </div>
              ))}
            </dl>
            <p className="text-muted-foreground">
              Revision {audit.revision} · {audit.voided} voided journals ·{" "}
              {audit.report.baseline
                ? `Historical source through ${audit.report.baseline.through}; ${audit.report.replaced} earlier Board entries excluded from totals.`
                : "No historical source applied."}
            </p>
            <details>
              <summary className="cursor-pointer font-semibold">Statement totals at {through}</summary>
              <dl className="mt-3 max-w-xl divide-y tabular-nums">
                {Object.entries({
                  Assets: audit.report.balance.assets,
                  Liabilities: audit.report.balance.liabilities,
                  "Posted equity": audit.report.balance.postedEquity,
                  "Prior unclosed earnings": audit.report.balance.carriedEarnings,
                  "Year-to-date earnings": audit.report.balance.currentEarnings,
                  "Total equity": audit.report.balance.equity,
                  "Selected period net income": audit.report.profit.net,
                }).map(([label, n]) => (
                  <div key={label} className="flex flex-wrap justify-between gap-2 py-2">
                    <dt>{label}</dt>
                    <dd>{money(n)}</dd>
                  </div>
                ))}
              </dl>
            </details>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold">Bank exceptions ({audit.findings.length})</h3>
              <Link href="/admin/financial-transactions" className={secondary}>
                Bookkeeping
              </Link>
            </div>
            <ul className="divide-y">
              {audit.findings.map((f) => {
                const account = banks.get(f.bankId ?? ""),
                  row = tx.get(f.recordId);
                return (
                  <li key={f.key} className="py-3">
                    <details>
                      <summary className="cursor-pointer">
                        <span className="ml-1 inline-flex max-w-full flex-wrap items-baseline gap-x-3 gap-y-1">
                          <span className="tabular-nums">{f.date}</span>
                          <span className="font-medium">{issueLabels[f.kind]}</span>
                          <span className="text-muted-foreground">
                            {account?.nickname || account?.name}
                            {account?.mask ? " · " + account.mask : ""}
                          </span>
                          {f.amount !== null && (
                            <span className="tabular-nums">
                              {money(Math.abs(f.amount))} {f.amount < 0 ? "in" : "out"}
                            </span>
                          )}
                        </span>
                      </summary>
                      <div className="mt-2 space-y-1 break-words pl-5 text-muted-foreground">
                        {row && (
                          <p>
                            {row.name} · {row.review_status}
                          </p>
                        )}
                        {row?.review_note && <p>{row.review_note}</p>}
                        {row &&
                          !row.is_removed &&
                          account?.is_active &&
                          account.included_in_bookkeeping &&
                          f.date >= "2026-09-01" &&
                          f.date.slice(0, 7) <= lastClosedMonth() && (
                            <Link
                              className="inline-block py-1 text-foreground underline"
                              prefetch={false}
                              href={reviewHref(f.date.slice(0, 7), row.id)}
                            >
                              View transaction
                            </Link>
                          )}
                        <p className="break-all">Source: {f.recordId}</p>
                        {f.entryId && <p className="break-all">Journal: {f.entryId}</p>}
                      </div>
                    </details>
                  </li>
                );
              })}
            </ul>
            {!audit.findings.length && (
              <p>
                No exceptions detected for this range. Independent bank balances are checked in Monthly close.
              </p>
            )}
          </>
        )}
        <h3 id="history" className="font-semibold">
          Change log · all dates
        </h3>
        {history.error ? (
          <p role="alert">Change history unavailable</p>
        ) : (
          <>
            {!history.data.length && <p>No events on this page.</p>}
            <ul className="divide-y">
              {history.data.map((h) => (
                <li key={h.id} className="py-3">
                  <Link
                    href={base + "&page=" + page + (event === h.id ? "" : "&event=" + h.id) + "#row-" + h.id}
                    id={"row-" + h.id}
                    className="flex scroll-mt-28 flex-wrap gap-x-3 gap-y-1 hover:underline"
                  >
                    <span className="text-muted-foreground">{stamp(h.changed_at)}</span>
                    <span className="break-all font-medium">
                      {h.operation} · {h.relation_name}
                    </span>
                    <span className="break-all">
                      #{h.transaction_ref} · {h.actor_id ?? h.db_actor}
                    </span>
                  </Link>
                  {event === h.id && (
                    <div className="my-2 space-y-2">
                      <p className="break-all">{h.record_key}</p>
                      {detail?.data ? (
                        <div className="grid gap-3 lg:grid-cols-2">
                          {(["prior", "result"] as const).map((k) => (
                            <div key={k} className="min-w-0">
                              <p className="font-semibold">{k === "prior" ? "Before" : "After"}</p>
                              <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all bg-muted p-3 text-xs">
                                {JSON.stringify(detail.data?.[k], null, 2)}
                              </pre>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p>Event details unavailable.</p>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-3">
              {start > 0 && (
                <Link className={secondary} href={base + "&page=" + (Number(page) - 1) + "#history"}>
                  Newer
                </Link>
              )}
              {(history.count ?? 0) > start + 25 && (
                <Link className={secondary} href={base + "&page=" + (Number(page) + 1) + "#history"}>
                  Older
                </Link>
              )}
            </div>
          </>
        )}
      </section>
    </FinancialWorkspaceShell>
  );
}
