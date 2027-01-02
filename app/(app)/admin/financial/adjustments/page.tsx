import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { FileDown, Plus } from "lucide-react";
import { FinancialWorkspaceShell } from "@/components/financial/financial-workspace-shell";
import { requireFinanceAdmin } from "@/lib/finance-admin";
import { loadPracticeLedger, practiceRows } from "@/lib/finance-data";
import { cashFlowToday } from "@/lib/financial-cash-flow";
import { categories } from "@/lib/adjustment-fields";
import {
  adjustmentOpening,
  previewAdjustment,
  savedAdjustment,
  snapshotSchema,
  type AdjustmentSnapshot,
} from "@/lib/finance-adjustments";
import { action, money, stamp } from "@/lib/finance-display";
import { DraftForm, ReviewForm } from "./forms";

const path = "/admin/financial/adjustments";

function Comparison({ version, archived }: { version: AdjustmentSnapshot; archived: boolean }) {
  const { before, after } = version;
  const opening = adjustmentOpening(version);
  const old = new Map(before.trial.map((a) => [a.account_key, a.closing_net_cents]));
  const items: [string, number, number][] = [
    ["Revenue", before.profit.revenue, after.profit.revenue],
    ["Expenses", before.profit.expenses, after.profit.expenses],
    ["Net income", before.profit.net, after.profit.net],
    ["Assets", before.balance.assets, after.balance.assets],
    ["Liabilities", before.balance.liabilities, after.balance.liabilities],
    ["Equity", before.balance.equity, after.balance.equity],
  ];
  const impacts = after.trial.filter((a) => (old.get(a.account_key) ?? 0) !== a.closing_net_cents);
  const tableClass = "block w-full text-right tabular-nums @lg:table @lg:[&_td]:pl-3";
  function row(key: string, label: string, b: number, a: number) {
    return (
      <tr className="block border-t py-2 @lg:table-row" key={key}>
        <th
          scope="row"
          className="block break-words text-left font-medium @lg:table-cell @lg:py-2 @lg:pr-4 @lg:font-normal"
        >
          {label}
        </th>
        {(
          [
            ["Before", b],
            ["After", a],
            ["Change", a - b],
          ] as const
        ).map(([name, value]) => (
          <td key={name} className="flex flex-wrap justify-between gap-x-2 last:font-medium @lg:table-cell">
            <span className="font-normal text-muted-foreground @lg:hidden" aria-hidden="true">
              {name}
            </span>
            <span>{money(value)}</span>
          </td>
        ))}
      </tr>
    );
  }
  return (
    <section className="space-y-2">
      <h3 className="font-semibold">{archived ? "Statement version at posting" : "Statement preview"}</h3>
      <p className="text-muted-foreground">
        {before.from} to {before.through} · As recorded
      </p>
      <div className="@container overflow-x-auto">
        <table className={tableClass}>
          <thead className="sr-only @lg:not-sr-only">
            <tr>
              <th className="py-2 text-left">Statements</th>
              <th>Before</th>
              <th>After</th>
              <th>Change</th>
            </tr>
          </thead>
          <tbody className="block @lg:table-row-group">
            {items.map(([label, b, a]) => row(label, label, b, a))}
          </tbody>
          <tbody className="block @lg:table-row-group">
            <tr className="block @lg:table-row">
              <th className="block pb-2 pt-4 text-left @lg:table-cell" colSpan={4}>
                Account impact · debit positive
              </th>
            </tr>
            {impacts.map((a) =>
              row(a.account_key, a.account_name, old.get(a.account_key) ?? 0, a.closing_net_cents),
            )}
          </tbody>
          {opening && (
            <tbody className="block @lg:table-row-group">
              <tr className="block @lg:table-row">
                <th className="block pb-2 pt-4 text-left @lg:table-cell" colSpan={4}>
                  Opening balances · {opening.date} · before January activity
                </th>
              </tr>
              {row("carry", "Earnings carried forward", opening.before.earnings, opening.after.earnings)}
              {row(
                "new",
                "New year net income",
                opening.before.currentEarnings,
                opening.after.currentEarnings,
              )}
              {row("equity", "Opening equity", opening.before.equity, opening.after.equity)}
              <tr className="block @lg:table-row">
                <th className="block pb-2 pt-4 text-left @lg:table-cell" colSpan={4}>
                  Opening accounts · debit positive
                </th>
              </tr>
              {impacts.map((a) =>
                row(
                  a.account_key,
                  a.account_name,
                  opening.before.accounts.get(a.account_key) ?? 0,
                  opening.after.accounts.get(a.account_key) ?? 0,
                ),
              )}
            </tbody>
          )}
        </table>
      </div>
      {archived && (
        <details>
          <summary className="cursor-pointer">Full trial balance at posting</summary>
          <div className="mt-2 @container overflow-x-auto">
            <table className={tableClass}>
              <thead className="sr-only @lg:not-sr-only">
                <tr>
                  <th className="text-left">Account</th>
                  <th>Before</th>
                  <th>After</th>
                  <th>Change</th>
                </tr>
              </thead>
              <tbody className="block @lg:table-row-group">
                {after.trial.map((a) =>
                  row(a.account_key, a.account_name, old.get(a.account_key) ?? 0, a.closing_net_cents),
                )}
              </tbody>
            </table>
          </div>
          <p className="mt-3 break-all text-xs text-muted-foreground">Version: {version.fingerprint}</p>
        </details>
      )}
    </section>
  );
}

export default async function AdjustmentPage({ searchParams }: { searchParams: Promise<{ id?: string }> }) {
  const { supabase, practiceId } = await requireFinanceAdmin();
  const { id } = await searchParams;
  if (id && !z.uuid().safeParse(id).success) notFound();
  const current = await loadPracticeLedger().catch(() => null);
  const all = await practiceRows(supabase, "accounting_adjustments", "*", savedAdjustment).catch(() => null);
  if (!current || !all)
    return (
      <FinancialWorkspaceShell active="adjustments">
        <p role="alert">Adjustment register unavailable. Check the financial migrations and ledger access.</p>
      </FinancialWorkspaceShell>
    );
  const sorted = all.sort((a, b) => b.created_at.localeCompare(a.created_at));
  const chosen = sorted.find((a) => a.id === id);
  if (id && !chosen) notFound();
  const { ledger, sources } = current.value;
  const today = cashFlowToday(new Date());
  const sourceDate = (sources.find((b) => b.is_active)?.document as { through?: string } | undefined)
    ?.through;
  const minimum = sourceDate
    ? new Date(Date.parse(sourceDate) + 86400000).toISOString().slice(0, 10)
    : "2026-01-01";
  const accounts = ledger.bookkeepingAccounts
    .filter((a) => a.is_active)
    .map((a) => ({ id: a.id, label: a.name + " · " + a.account_type }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const names = new Map(ledger.bookkeepingAccounts.map((a) => [a.id, a.name]));
  const events = chosen
    ? await supabase
        .from("accounting_adjustment_events")
        .select("action,reason,created_at,actor_id,snapshot,id")
        .eq("practice_id", practiceId)
        .eq("adjustment_id", chosen.id)
        .order("created_at", { ascending: false })
    : null;
  const evidence = chosen
    ? await supabase
        .from("accounting_adjustment_files")
        .select("filename,sha256")
        .eq("practice_id", practiceId)
        .eq("adjustment_id", chosen.id)
        .maybeSingle()
    : null;
  const signed = chosen
    ? await supabase
        .from("financial_close_versions")
        .select("period")
        .eq("practice_id", practiceId)
        .eq("period", chosen.effective_date.slice(0, 7))
        .limit(1)
    : null;
  const reversal = chosen ? all.find((a) => a.reverses_id === chosen.id && a.status !== "dismissed") : null;
  const edit = chosen && (chosen.status === "draft" || chosen.status === "approved");
  const posted = chosen?.status === "posted";
  let snapshot: AdjustmentSnapshot | undefined;
  try {
    if (chosen && edit) snapshot = snapshotSchema.parse(previewAdjustment(ledger, sources, chosen, today));
    else if (posted)
      snapshot = snapshotSchema.parse(events?.data?.find((e) => e.action === "post")?.snapshot);
  } catch {
    snapshot = undefined;
  }
  const blocked = !!(events?.error || evidence?.error || signed?.error);
  const ready =
    !!snapshot && chosen?.status === "approved" && chosen.approved_fingerprint === snapshot.fingerprint;
  const shared = { minimum, today, revision: current.revision, accounts };
  return (
    <FinancialWorkspaceShell active="adjustments">
      <div className="space-y-5 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Accountant adjustments</h2>
          {chosen && (
            <Link href={path} className={action}>
              <Plus className="size-4" />
              Draft adjustment
            </Link>
          )}
        </div>
        <div className="grid gap-6 border-t pt-5 lg:grid-cols-[minmax(0,1fr)_17rem]">
          <section className="min-w-0 space-y-5">
            {!chosen ? (
              <DraftForm {...shared} />
            ) : (
              <>
                <div className="space-y-2 break-words">
                  <p className="font-semibold">
                    {chosen.reference} · {categories[chosen.category]}
                  </p>
                  <p>{chosen.reason}</p>
                  <p className="text-muted-foreground">
                    {chosen.effective_date} · <span className="capitalize">{chosen.status}</span> ·{" "}
                    {stamp(chosen.created_at)}
                  </p>
                  {chosen.reverses_id && (
                    <Link className="underline" href={path + "?id=" + chosen.reverses_id}>
                      Original adjustment
                    </Link>
                  )}
                  {reversal && (
                    <Link className="underline" href={path + "?id=" + reversal.id}>
                      Reversal · {reversal.status}
                    </Link>
                  )}
                  {evidence?.data && (
                    <a
                      className="flex items-center gap-2 break-all underline"
                      href={path + "/" + chosen.id + "/evidence"}
                    >
                      <FileDown className="size-4 shrink-0" aria-hidden />
                      {evidence.data.filename}
                    </a>
                  )}
                  {signed?.data?.length && edit ? (
                    <p className="border-l-2 border-amber-600 pl-3">
                      Signed month. Posting adds a new journal and requires close review. The signed version
                      stays on file.
                    </p>
                  ) : null}
                  {blocked && <p role="alert">History or evidence unavailable. Changes disabled.</p>}
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[22rem] text-right tabular-nums">
                    <thead>
                      <tr>
                        <th className="py-2 text-left">Account</th>
                        <th>Debit</th>
                        <th>Credit</th>
                      </tr>
                    </thead>
                    <tbody>
                      {chosen.lines.map((l) => (
                        <tr className="border-t" key={l.account}>
                          <td className="py-2 text-left">{names.get(l.account) ?? "Unknown account"}</td>
                          <td>{l.debit ? money(l.debit) : null}</td>
                          <td>{l.credit ? money(l.credit) : null}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {snapshot ? (
                  <Comparison version={snapshot} archived={posted} />
                ) : (
                  chosen.status !== "dismissed" && (
                    <p role="alert">Statement version unavailable. Posting disabled.</p>
                  )
                )}
                {edit && !blocked && (
                  <>
                    {chosen.status === "approved" && !ready && (
                      <p role="alert">The statement changed after approval. Review the new preview.</p>
                    )}
                    <ReviewForm
                      key={chosen.id + current.revision}
                      id={chosen.id}
                      revision={current.revision}
                      hash={snapshot?.fingerprint}
                      ready={ready}
                    />
                  </>
                )}
                {posted && !chosen.reverses_id && !reversal && !blocked && (
                  <details className="space-y-4 border-t pt-4">
                    <summary className="cursor-pointer font-semibold">Draft reversal</summary>
                    <DraftForm
                      {...shared}
                      reverse={{ id: chosen.id, date: chosen.effective_date, reference: chosen.reference }}
                    />
                  </details>
                )}
                <h3 className="font-semibold">Review history</h3>
                <ul className="divide-y">
                  {events?.data?.map((e) => (
                    <li key={e.id} className="space-y-1 break-words py-2">
                      <p>
                        <span className="font-medium capitalize">{e.action}</span> · {stamp(e.created_at)}
                      </p>
                      <p>{e.reason}</p>
                      <p className="break-all text-xs text-muted-foreground">{e.actor_id}</p>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
          <nav className="min-w-0 space-y-3 lg:border-l lg:pl-5" aria-label="Adjustment register">
            <h3 className="font-semibold">Register ({sorted.length})</h3>
            {!sorted.length && <p className="text-muted-foreground">No drafts or postings.</p>}
            <div className="max-h-[42rem] divide-y overflow-y-auto">
              {sorted.map((a) => (
                <Link
                  key={a.id}
                  href={path + "?id=" + a.id}
                  aria-current={chosen?.id === a.id ? "page" : undefined}
                  className="block space-y-1 break-words px-2 py-3 hover:bg-accent aria-[current=page]:bg-muted"
                >
                  <p className="font-medium">{a.reference}</p>
                  <p className="text-xs text-muted-foreground">
                    {a.effective_date} · {a.status}
                  </p>
                </Link>
              ))}
            </div>
          </nav>
        </div>
      </div>
    </FinancialWorkspaceShell>
  );
}
