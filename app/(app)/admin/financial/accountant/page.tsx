import { FileSpreadsheet, FileText, FileArchive, ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { FinancialWorkspaceShell } from "@/components/financial/financial-workspace-shell";
import { requireFinanceAdmin } from "@/lib/finance-admin";
import { loadReports } from "@/lib/finance-package-data";
import { lastClosedMonth } from "@/lib/practice-close";
import { reportDates } from "@/lib/finance-package";
import { signState } from "@/lib/finance-evidence-tables";
import { action, field, secondary, money } from "@/lib/finance-display";
import { AssetForm } from "./asset-form";

export default async function AccountantPage({
  searchParams,
}: {
  searchParams: Promise<{ start?: string; end?: string }>;
}) {
  await requireFinanceAdmin();
  const latest = lastClosedMonth(),
    params = await searchParams;
  const end = params.end ?? latest,
    start = params.start ?? (typeof end === "string" ? end : latest).slice(0, 4) + "-01";
  let valid = true;
  try {
    reportDates(start, end);
  } catch {
    valid = false;
  }
  const p = valid ? await loadReports(start, end).catch(() => null) : null;
  return (
    <FinancialWorkspaceShell active="accountant">
      <div className="space-y-6">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="text-xl font-semibold">Accountant reports</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Southern Smiles &middot; USD &middot; As recorded
            </p>
          </div>
          <form className="flex flex-wrap items-end gap-3 text-sm">
            <label>
              From
              <input
                aria-label="From month"
                type="month"
                name="start"
                min="2026-01"
                max={latest}
                className={field + " mt-1 block w-44"}
                defaultValue={start}
                required
              />
            </label>
            <label>
              Through
              <input
                aria-label="Through month"
                type="month"
                name="end"
                min="2026-01"
                max={latest}
                className={field + " mt-1 block w-44"}
                defaultValue={end}
                required
              />
            </label>
            <button className={secondary}>Update</button>
          </form>
        </header>
        {!p ? (
          <p role="alert" className="border-l-2 border-amber-600 px-3 py-1 text-sm">
            {valid
              ? "Reports unavailable. Ledger or evidence checks could not be completed."
              : "Select completed months in one calendar year, starting in 2026."}
          </p>
        ) : (
          <>
            <section className="flex flex-wrap items-center justify-between gap-4 border-y py-4">
              <div>
                <h3 className="font-semibold">
                  {p.dates.from} to {p.dates.through}
                </h3>
                <p className="text-sm text-muted-foreground">
                  Working papers &middot; Revision {p.revision} &middot; {p.tables.length} data tables
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    ["xlsx", FileSpreadsheet, "Excel"],
                    ["zip", FileArchive, "CSV archive"],
                    ["pdf", FileText, "PDF summary"],
                  ] as const
                ).map(([format, Icon, label]) => (
                  <a
                    key={format}
                    download
                    href={
                      "/admin/financial/accountant/download?" +
                      new URLSearchParams({ start, end, format, digest: p.digest })
                    }
                    className={format === "xlsx" ? action : secondary}
                  >
                    <Icon aria-hidden className="size-4" />
                    {label}
                  </a>
                ))}
              </div>
            </section>
            <dl className="grid gap-x-6 gap-y-4 border-b pb-5 sm:grid-cols-2 lg:grid-cols-4">
              {(
                [
                  ["Net income", p.profit.net],
                  ["Assets", p.balance.assets],
                  ["Liabilities", p.balance.liabilities],
                  ["Equity", p.balance.equity],
                ] as const
              ).map(([label, cents]) => (
                <div key={label}>
                  <dt className="text-sm text-muted-foreground">{label}</dt>
                  <dd className="mt-1 break-words text-xl font-semibold tabular-nums">{money(cents)}</dd>
                </div>
              ))}
            </dl>
            <div className="grid gap-8 lg:grid-cols-2">
              <section>
                <h3 className="font-semibold">Month-end status</h3>
                <p className="mt-1 text-sm text-muted-foreground">
                  {p.signed} of {p.reviews.length} Board months signed &middot; {p.imported.length} imported
                </p>
                <ul className="mt-3 divide-y border-y text-sm">
                  {p.reviews.map((v) => (
                    <li key={v.result.period}>
                      <Link
                        href={"/admin/financial/close?month=" + v.result.period}
                        prefetch={false}
                        className="flex flex-wrap items-center justify-between gap-2 py-3 hover:underline"
                      >
                        <span>{v.result.period}</span>
                        <span className="text-muted-foreground">
                          {v.result.matched} / {v.result.settled} matched
                        </span>
                        <span className="inline-flex items-center gap-1.5 font-medium">
                          {signState(v)} <ArrowUpRight className="size-4" aria-hidden />
                        </span>
                      </Link>
                    </li>
                  ))}
                  {!p.reviews.length && (
                    <li className="py-3">Imported history only. No independent Board close.</li>
                  )}
                </ul>
                <p className="mt-3 text-sm text-muted-foreground">
                  {p.unposted} unposted adjustments &middot; {p.cash.unclassified} cash entries awaiting
                  classification
                </p>
              </section>
              <section>
                <h3 className="font-semibold">Cash flow</h3>
                <dl className="mt-3 divide-y border-y text-sm tabular-nums">
                  {[
                    { name: "Opening deposits", total: p.cash.opening },
                    ...p.cash.categories,
                    { name: "Closing deposits", total: p.cash.closing },
                  ].map((r) => (
                    <div
                      className="flex flex-wrap justify-between gap-1 py-2 last:font-semibold"
                      key={r.name}
                    >
                      <dt>{r.name}</dt>
                      <dd>{money(r.total)}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            </div>
            <section className="space-y-4">
              <header className="flex flex-wrap justify-between gap-3">
                <div>
                  <h3 className="font-semibold">Fixed assets and depreciation</h3>
                  <p className="text-sm text-muted-foreground">
                    {p.register.status} &middot; {p.register.latest.length} assets &middot; {p.register.stale}{" "}
                    stale
                  </p>
                </div>
                <Link href="/admin/financial/adjustments" className={secondary}>
                  Adjustments <ArrowUpRight className="size-4" aria-hidden />
                </Link>
              </header>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm tabular-nums">
                  <thead>
                    <tr className="text-muted-foreground">
                      <th className="pb-2 font-medium">Measure</th>
                      <th className="pb-2 text-right font-medium">Book</th>
                      <th className="pb-2 text-right font-medium">Register</th>
                    </tr>
                  </thead>
                  <tbody>
                    {p.register.totals.map((t) => (
                      <tr key={t.name} className="border-t">
                        <td className="py-2 pr-3">{t.name}</td>
                        <td className="py-2 pl-3 text-right">{money(t.ledger)}</td>
                        <td className="py-2 pl-3 text-right">
                          {p.register.latest.length ? money(t.listed) : "Missing"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {p.register.latest.map((a) => (
                <details key={a.id} className="break-words text-sm">
                  <summary className="cursor-pointer font-medium">
                    {a.asset_code} &middot; {a.asset_name} &middot;{" "}
                    {a.disposed_on ? "Disposed" : "As of " + a.as_of}
                  </summary>
                  {p.register.versions
                    .filter((v) => v.asset_code === a.asset_code)
                    .map((v) => (
                      <p key={v.id} className="mt-2">
                        {v.as_of} &middot; {v.reference} &middot; {v.method} &middot; {money(v.cost_cents)}{" "}
                        cost &middot; {money(v.accumulated_cents)} accumulated
                      </p>
                    ))}
                </details>
              ))}
              <AssetForm accounts={p.accounts} dates={p.dates} revision={p.revision} />
            </section>
            <details className="text-sm">
              <summary className="cursor-pointer font-medium">Contents and limitations</summary>
              <dl className="mt-2 divide-y">
                {p.notes.map(([name, detail]) => (
                  <div key={name} className="grid gap-2 py-2 md:grid-cols-[11rem_1fr]">
                    <dt className="font-medium">{name}</dt>
                    <dd className="break-all text-muted-foreground">{detail}</dd>
                  </div>
                ))}
              </dl>
              <ul className="my-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                {p.tables.map((t) => (
                  <li key={t.name}>
                    {t.name} ({t.rows.length})
                  </li>
                ))}
              </ul>
            </details>
          </>
        )}
      </div>
    </FinancialWorkspaceShell>
  );
}
