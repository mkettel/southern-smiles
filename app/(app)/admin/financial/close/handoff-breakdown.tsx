import type { LoanGroup } from "@/lib/finance-lender";
import { money } from "@/lib/finance-display";

type Comparison = NonNullable<LoanGroup["handoff"]>;
const amounts = [
  ["cash", "Cash paid"],
  ["principal", "Principal"],
  ["cost", "Interest + fees"],
] as const;

export function HandoffBreakdown({ comparison: h }: { comparison: Comparison }) {
  return (
    <details className="min-w-0 border-y py-2">
      <summary className="cursor-pointer font-medium">
        Imported payments through {h.through} ({h.matched} paired)
      </summary>
      {!!(h.unpairedImports || h.unpairedTracker) && (
        <p className="mt-2 text-amber-800 dark:text-amber-300">
          Excluded from comparison: {h.unpairedImports} imported, {h.unpairedTracker} tracker records without
          a unique pair.
        </p>
      )}
      {h.matched > 0 && (
        <>
          <div className="@container my-2">
            <table className="block w-full text-right tabular-nums @lg:table [&_td]:p-1 [&_th]:p-1">
              <caption className="sr-only">Paired withdrawals only, recorded less imported</caption>
              <thead className="sr-only @lg:not-sr-only">
                <tr>
                  <th scope="col" className="text-left">
                    Paired only
                  </th>
                  {amounts.map(([field, title]) => (
                    <th key={field} scope="col">
                      {title}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="block @lg:table-row-group">
                {(
                  [
                    ["Import", h.imported],
                    ["Bank / tracker", h.recorded],
                    ["Difference", h.delta],
                  ] as const
                ).map(([label, row]) => (
                  <tr
                    key={label}
                    className="block border-t py-1 last:font-semibold @lg:table-row @lg:border-0 @lg:last:border-t"
                  >
                    <th className="block text-left font-medium @lg:table-cell" scope="row">
                      {label}
                    </th>
                    {amounts.map(([field, title]) => (
                      <td key={field} className="flex flex-wrap justify-between gap-x-2 @lg:table-cell">
                        <span className="font-normal text-muted-foreground @lg:hidden" aria-hidden="true">
                          {title}
                        </span>
                        <span className="ml-auto break-all">{money(row[field])}</span>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">
            Bank debits and tracker splits, not a lender confirmation or an adjustment.
          </p>
          {h.differences.length > 0 && (
            <details className="mt-2">
              <summary className="cursor-pointer">Payment differences ({h.differences.length})</summary>
              <ul className="divide-y">
                {h.differences.map((d) => (
                  <li key={d.entryId} className="py-2">
                    <p className="break-words font-medium">
                      {d.date} &middot; {d.entryId}
                    </p>
                    {d.date !== d.effective && (
                      <p className="text-xs text-muted-foreground">Effective {d.effective}</p>
                    )}
                    <p className="tabular-nums">
                      Cash {money(d.imported.cash)} imported, {money(d.recorded.cash)} at bank
                    </p>
                    <p className="tabular-nums">
                      Principal difference {money(d.delta.principal)} &middot; Cost difference{" "}
                      {money(d.delta.cost)}
                    </p>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </details>
  );
}
