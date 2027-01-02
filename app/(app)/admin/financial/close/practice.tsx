import Link from "next/link";
import { notFound } from "next/navigation";
import { CircleCheck, CircleAlert, LockKeyhole } from "lucide-react";
import { FinancialWorkspaceShell } from "@/components/financial/financial-workspace-shell";
import { LenderSection } from "./lenders";
import { lastClosedMonth, type BankProof } from "@/lib/practice-close";
import { loadPracticeClose } from "@/lib/practice-close-data";
import { money, stamp, action, field } from "@/lib/finance-display";
import { boundaries } from "@/lib/monthly-close";
import { EvidenceForm } from "./evidence-form";
import { PayrollSection } from "./payroll";
import { reviewHref } from "@/lib/close-review";
type Context = { period: string; revision: number; version: string };

function AccountRow({ a, context, closed }: { a: BankProof; context: Context; closed: boolean }) {
  const ok = a.status === "verified";
  return (
    <details className="border-b py-3">
      <summary className="cursor-pointer">
        <span className="ml-1 inline-flex max-w-[calc(100%-1.5rem)] flex-wrap items-center gap-x-3 gap-y-1 align-top">
          <span className="font-medium">{a.label}</span>
          <span className="text-muted-foreground">
            {a.kind === "offline" ? "Offline" : a.count + (a.count === 1 ? " transaction" : " transactions")}
          </span>
          <span className="flex flex-wrap items-center gap-1.5 tabular-nums">
            {ok ? (
              <>
                <CircleCheck aria-hidden className="size-4 text-emerald-600" />
                Matched
              </>
            ) : (
              <>
                <CircleAlert aria-hidden className="size-4 text-amber-600" />
                {a.endGap ? "Closing difference " + money(a.endGap) : a.issues[0]}
              </>
            )}
          </span>
        </span>
      </summary>
      <div className="mt-4 space-y-3 pl-2 sm:pl-5">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[30rem] text-right tabular-nums [&_td]:py-1">
            <thead>
              <tr>
                <th className="text-left">Source</th>
                <th>Opening</th>
                <th>Activity</th>
                <th>Closing</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="text-left">{a.resolution ? "Statement / feed" : "Bank feed"}</td>
                <td>{money(a.opening)}</td>
                <td>{a.kind === "offline" ? "No feed" : money(a.movement)}</td>
                <td>{money(a.closing)}</td>
              </tr>
              {a.statementActivity !== 0 && (
                <tr>
                  <td className="text-left">Statement only</td>
                  <td />
                  <td>{money(a.statementActivity)}</td>
                  <td />
                </tr>
              )}
              <tr>
                <td className="text-left">Ledger</td>
                <td>{money(a.expectedStart)}</td>
                <td>{money(a.bookMovement)}</td>
                <td>{money(a.expectedEnd)}</td>
              </tr>
              {a.cutoff.items > 0 && (
                <tr>
                  <td className="text-left">Verified timing ({a.cutoff.items})</td>
                  <td>{money(a.cutoff.opening)}</td>
                  <td>{money(a.cutoff.activity)}</td>
                  <td>{money(a.cutoff.closing)}</td>
                </tr>
              )}
              <tr className="border-t font-medium">
                <td className="text-left">Remaining difference</td>
                <td>{money(a.startGap)}</td>
                <td>
                  {a.kind === "offline"
                    ? "No feed"
                    : money(a.movement + a.statementActivity - a.bookMovement - a.cutoff.activity)}
                </td>
                <td>{money(a.endGap)}</td>
              </tr>
            </tbody>
          </table>
        </div>
        {a.resolution && (
          <p className="break-words">
            Statement: {a.resolution.evidence} · {stamp(a.resolution.created_at)}
          </p>
        )}
        {(a.start || a.end) && (
          <p className="text-xs text-muted-foreground">
            Bank readings:{" "}
            {a.start ? stamp(a.start.synced_at) + " · " + money(a.start.balance_cents) : "Missing"} /{" "}
            {a.end ? stamp(a.end.synced_at) + " · " + money(a.end.balance_cents) : "Missing"}
          </p>
        )}
        {a.pendingMatch && (
          <p>
            {a.pendingMatch.count} pending {a.pendingMatch.count === 1 ? "item nets" : "items net"} to{" "}
            {money(a.pendingMatch.change)}, matching the unexplained change between readings. Settlement
            unconfirmed.
          </p>
        )}
        {a.timing === 0 && <p>Difference clears at the follow-up reading. Verify the cutoff.</p>}
        {!ok && <p className="text-amber-800 dark:text-amber-300">{a.issues.join(" · ")}</p>}
        {!closed && (
          <details>
            <summary className="cursor-pointer font-medium">Statement balances</summary>
            <EvidenceForm {...context} mode="balances" issue={a.key} label="Record balances" />
          </details>
        )}
      </div>
    </details>
  );
}
export async function PracticeClosePage({ selected }: { selected?: string }) {
  const last = lastClosedMonth(),
    period = selected ?? last;
  if (!/^20\d\d-(0[1-9]|1[012])$/.test(period) || period < "2026-09" || period > last) notFound();
  const data = await loadPracticeClose(period).catch(() => null);
  const { first, closing } = boundaries(period);
  if (!data)
    return (
      <FinancialWorkspaceShell active="close">
        <p role="alert">
          Monthly checks unavailable. Ledger, evidence or history could not be verified. Signing is disabled.
        </p>
      </FinancialWorkspaceShell>
    );
  const { result: r, versions, closed, reviews, revision } = data;
  const context = { revision, period, version: r.fingerprint };
  const open = r.accounts.filter((a) => a.status === "open");
  const exceptions = r.exceptions.filter((e) => !e.resolution);
  const missing = r.pairs.filter((p) => !p.ok);
  const waiting = exceptions.filter((e) => e.problem === "pending");
  const ownerItems = exceptions.filter((e) => e.problem !== "pending");
  const checks = [
    ["handoff", "Handoff", r.overlap.filter((o) => !o.resolution).length],
    ["balances", "Balances", open.length],
    ["activity", "Transactions", ownerItems.length + missing.length],
    ["pending", "Awaiting settlement", waiting.length],
    ["support", "Bank feeds", r.controls.filter((c) => c.key === "sync" && c.status === "open").length],
    ["payroll", "Payroll", data.payroll.control.status === "open" ? 1 : 0],
    ["lenders", "Loans", r.controls.filter((c) => c.key.startsWith("lender:") && c.status === "open").length],
  ] as const;
  return (
    <FinancialWorkspaceShell active="close">
      <section className="space-y-6 text-sm">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Monthly close</h2>
            <p className="mt-1 flex items-center gap-1.5 text-muted-foreground">
              {closed ? (
                <>
                  <LockKeyhole aria-hidden className="size-4" />
                  Signed
                </>
              ) : r.ready ? (
                "Ready for signature"
              ) : versions.length ? (
                "Prior signature on file · review current evidence"
              ) : (
                "Open · review required"
              )}
            </p>
          </div>
          <form className="flex flex-wrap gap-2">
            <input
              aria-label="Closing month"
              type="month"
              className={field}
              defaultValue={period}
              name="month"
              min="2026-09"
              max={last}
              required
            />
            <button className={action}>Compare</button>
          </form>
        </header>
        {checks.some(([, , count]) => count > 0) && (
          <nav
            aria-label="Outstanding checks"
            className="flex flex-wrap items-center gap-x-4 gap-y-2 border-l-2 border-amber-500 pl-3"
          >
            <strong>Open checks</strong>
            {checks
              .filter(([, , count]) => count > 0)
              .map(([id, label, count]) => (
                <a key={id} href={"#" + id} className="font-medium underline underline-offset-4">
                  {label} ({count})
                </a>
              ))}
          </nav>
        )}
        <dl className="grid grid-cols-2 gap-4 border-y py-4 xl:grid-cols-4">
          {[
            ["Matched balances", r.accounts.length - open.length + " of " + r.accounts.length],
            ["Settled bank items", r.matched + " of " + r.settled + " matched"],
            [
              "Transfers and card payments",
              r.pairs.length ? r.pairs.length - missing.length + " of " + r.pairs.length + " paired" : "None",
            ],
            ["Balance sheet difference", money(r.statement.balance.difference)],
          ].map(([label, value]) => (
            <div key={label}>
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="mt-1 font-semibold tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        {r.overlap.some((o) => !o.resolution) && (
          <div id="handoff" className="scroll-mt-24 space-y-1 border-l-2 border-amber-500 pl-3">
            <h3 className="font-semibold">Possible overlap at handoff</h3>
            {r.overlap
              .filter((o) => !o.resolution)
              .map((o) => (
                <details key={o.oldId + o.newId}>
                  <summary className="cursor-pointer">
                    {money(o.cents)} · {o.fromMask} to {o.toMask} · {o.oldDate} and {o.newDate}
                  </summary>
                  <p className="mt-2 break-all text-muted-foreground">
                    Historical journal {o.oldId} · Board journal {o.newId}
                  </p>
                  <EvidenceForm {...context} issue={o.key} label="Record cross-check" mode="decision" />
                </details>
              ))}
          </div>
        )}
        <div>
          <h3 id="balances" className="scroll-mt-24 font-semibold">
            Balances to review ({open.length})
          </h3>
          {r.overlap
            .filter((o) => o.resolution)
            .map((o) => (
              <details key={o.key}>
                <summary className="cursor-pointer">Handoff reviewed · {money(o.cents)}</summary>
                <p className="break-words">{o.resolution?.evidence}</p>
              </details>
            ))}
          <p className="mt-1 text-muted-foreground">
            Closest readings within 12 hours of midnight, Arizona time. Card balances show debt. Difference is
            bank minus ledger after verified timing.
          </p>
          {open.map((a) => (
            <AccountRow key={a.id} a={a} context={context} closed={closed} />
          ))}
          {r.accounts.length > open.length && (
            <details className="mt-3">
              <summary className="cursor-pointer font-medium">
                Matched accounts ({r.accounts.length - open.length})
              </summary>
              {r.accounts
                .filter((a) => a.status === "verified")
                .map((a) => (
                  <AccountRow key={a.id} a={a} context={context} closed={closed} />
                ))}
            </details>
          )}
        </div>
        <div id="activity" className="scroll-mt-24 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">Transaction exceptions ({ownerItems.length + missing.length})</h3>
            <Link href={reviewHref(period)} prefetch={false} className="underline">
              Bookkeeping
            </Link>
          </div>
          {missing.map((m) => (
            <p key={m.id} className="break-all">
              {m.date} · {money(m.amount)} · Incomplete payment pair · {m.id}
            </p>
          ))}
          <ul className="divide-y">
            {ownerItems.map((e) => (
              <li key={e.key} className="py-2">
                <details>
                  <summary className="cursor-pointer">
                    <span className="ml-1 inline-flex max-w-[calc(100%-1.5rem)] flex-wrap gap-x-3 gap-y-1 align-top">
                      <span>{e.date}</span>
                      <span className="font-medium">{e.label}</span>
                      {e.amount !== null && <span className="tabular-nums">{money(Math.abs(e.amount))}</span>}
                      <span className="min-w-0 break-all text-muted-foreground">{e.description}</span>
                    </span>
                  </summary>
                  <p className="mt-2 break-all text-muted-foreground">
                    {r.accounts.find((a) => a.id === e.bankId)?.label} · {e.recordId}
                  </p>
                  {e.problem === "dateShift" && (
                    <p className="mt-1">
                      Journal {e.postedOn} · Bank {e.date}
                      {e.kind ? "" : " · Needs reconciliation"}
                    </p>
                  )}
                  {e.problem === "removed" && (
                    <p className="mt-1">
                      {e.amount ? (e.amount < 0 ? "Credit · " : "Charge · ") : ""}
                      {e.kind === "statement_line"
                        ? "Statement line unconfirmed"
                        : r.accounts.find((a) => a.id === e.bankId)?.resolution
                          ? "No unique match. Review the original posting and any replacement."
                          : "Statement balances not recorded"}
                    </p>
                  )}
                  {e.description &&
                    !["removed", "missingAccount", "excludedPosted"].includes(e.problem) &&
                    e.date.startsWith(period) && (
                      <Link
                        className="my-2 inline-block underline"
                        prefetch={false}
                        href={reviewHref(period, e.recordId)}
                      >
                        View transaction
                      </Link>
                    )}
                  {e.kind && !closed && (
                    <EvidenceForm
                      {...context}
                      mode={e.kind === "statement_line" ? "statement_line" : "decision"}
                      issue={e.key}
                      label={
                        e.kind === "statement_line"
                          ? "Confirm statement line"
                          : e.kind === "distinct"
                            ? "Confirm distinct charges"
                            : e.kind === "exclusion"
                              ? "Verify exclusion"
                              : "Verify timing for both months"
                      }
                    />
                  )}
                </details>
              </li>
            ))}
          </ul>
          {waiting.length > 0 && (
            <section id="pending" className="scroll-mt-24">
              <details>
                <summary className="cursor-pointer font-medium">
                  Awaiting bank settlement ({waiting.length}) · sign-off on hold
                </summary>
                <ul className="mt-2 divide-y">
                  {waiting.map((e) => (
                    <li key={e.key} className="flex flex-wrap items-center gap-x-3 py-2">
                      <span>{e.date}</span>
                      <span className="min-w-0 break-all">{e.description}</span>
                      <span className="tabular-nums">
                        {money(e.amount === null ? null : Math.abs(e.amount))}
                      </span>
                      {e.date.startsWith(period) && (
                        <Link className="underline" prefetch={false} href={reviewHref(period, e.recordId)}>
                          View transaction
                        </Link>
                      )}
                    </li>
                  ))}
                </ul>
              </details>
            </section>
          )}
          {r.exceptions.some((e) => e.resolution) && (
            <details>
              <summary className="cursor-pointer">Reviewed exceptions</summary>
              {r.exceptions
                .filter((e) => e.resolution)
                .map((e) => (
                  <p className="mt-2 break-words" key={e.key}>
                    {e.date} · {e.label} {e.problem === "dateShift" && "(journal " + e.postedOn + ")"} ·{" "}
                    {e.resolution?.evidence}
                  </p>
                ))}
            </details>
          )}
        </div>
        <div id="support" className="scroll-mt-24 space-y-2">
          <h3 className="font-semibold">Ledger and supporting records</h3>
          <p>
            Net income {money(r.statement.profit.net)} · Assets {money(r.statement.balance.assets)} ·
            Liabilities {money(r.statement.balance.liabilities)} · Equity {money(r.statement.balance.equity)}
          </p>
          <Link
            className="inline-block underline"
            href={"/admin/financial/integrity?from=" + first + "&through=" + closing}
          >
            View ledger checks
          </Link>
          {r.controls
            .filter((c) => c.key !== "payroll" && !c.key.startsWith("lender:"))
            .map((c) => (
              <p key={c.key} className="break-words">
                <strong>{c.title}</strong> · {c.detail}
              </p>
            ))}
        </div>
        <div id="payroll" className="scroll-mt-24">
          <PayrollSection pay={data.payroll} revision={revision} closed={closed} />
        </div>
        <LenderSection data={data.lenders} revision={revision} />
        {reviews.length > 0 && (
          <details>
            <summary className="cursor-pointer">Prior checklist notes</summary>
            {reviews.map((r) => (
              <p className="break-words" key={r.task}>
                {r.task} · {r.evidence} · {stamp(r.checked_at)}
              </p>
            ))}
          </details>
        )}
        <section className="space-y-3 border-t pt-5">
          <h3 className="font-semibold">Close history</h3>
          {versions.length === 0 && <p>No signature on file.</p>}
          {versions.map((v) => (
            <details key={v.signed_at}>
              <summary className="cursor-pointer">
                {stamp(v.signed_at)} ·{" "}
                {v.fingerprint === r.fingerprint ? "Current version" : "Previous version"}
              </summary>
              <p className="mt-1 break-words">{v.notes}</p>
              <p className="break-all text-xs text-muted-foreground">{v.fingerprint}</p>
            </details>
          ))}
          {r.ready && !closed && (
            <EvidenceForm {...context} mode="sign" issue={r.fingerprint} label="Sign close" />
          )}
          {!r.ready && (
            <details>
              <summary className="cursor-pointer font-medium">
                Sign-off blocked · {r.blockers.length} checks
              </summary>
              <ul className="mt-2 space-y-1">
                {r.blockers.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            </details>
          )}
        </section>
      </section>
    </FinancialWorkspaceShell>
  );
}
