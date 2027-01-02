import type { PayrollCheck } from "@/lib/finance-payroll";
import { payKeys, payrollFields } from "@/lib/finance-payroll-fields";
import { money, stamp } from "@/lib/finance-display";
import { PayrollForm, PayrollProposal } from "./payroll-form";
export function PayrollSection({
  pay,
  revision,
  closed,
}: {
  pay: PayrollCheck;
  revision: number;
  closed: boolean;
}) {
  return (
    <details className="border-t pt-4" open={pay.control.status === "open"}>
      <summary className="cursor-pointer font-semibold">
        Payroll ·{" "}
        {pay.control.status === "verified"
          ? "Matched"
          : pay.control.status === "open"
            ? "Review required"
            : "Balances carried"}{" "}
        · {money(pay.outstanding)} on the books
      </summary>
      <div className="mt-3 space-y-4">
        {pay.errors.length > 0 && (
          <ul className="text-amber-800 dark:text-amber-300">
            {pay.errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        )}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[30rem] text-right tabular-nums [&_td]:py-1">
            <thead>
              <tr>
                <th className="text-left">Liability</th>
                <th>Opening</th>
                <th>Accrued</th>
                <th>Cleared</th>
                <th>Closing</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(pay.liabilities).map(([k, t]) => (
                <tr key={k}>
                  <td className="text-left">
                    {k === "direct" ? "Direct deposits" : k === "taxes" ? "Payroll taxes" : "Benefits"}
                  </td>
                  <td>{money(t.opening)}</td>
                  <td>{money(t.added)}</td>
                  <td>{money(t.released)}</td>
                  <td>{money(t.closing)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {pay.carried.map((a, i) => (
          <p className="break-words" key={i}>
            {a.source} · {a.account} · {money(a.balance)}
          </p>
        ))}
        <p className="text-muted-foreground">
          Bank funding does not confirm tax remittance. Open balances remain on the ledger.
        </p>
        <details>
          <summary className="cursor-pointer">Bank movements ({pay.cash.length})</summary>
          {pay.cash.map((t) => (
            <div className="flex flex-wrap justify-between gap-x-2 py-1" key={t.id}>
              <span>
                {t.date} · {payrollFields[t.kind]}
              </span>
              <span className="tabular-nums">{money(t.cents)}</span>
            </div>
          ))}
        </details>
        {pay.receipts.map((r, i) => (
          <details key={r.id}>
            <summary className="cursor-pointer break-words">
              {i ? "Previous review" : "Latest review"} · {r.reference} · {stamp(r.created_at)}
            </summary>
            <p className="my-2 break-words">{r.notes}</p>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[25rem] text-right tabular-nums [&_td]:py-1">
                <thead>
                  <tr>
                    <th className="text-left">Component</th>
                    <th>Evidence</th>
                    <th>Current books</th>
                    <th>Difference</th>
                  </tr>
                </thead>
                <tbody>
                  {payKeys.map((k) => (
                    <tr key={k}>
                      <td className="text-left">{payrollFields[k]}</td>
                      <td>{money(r.totals[k])}</td>
                      <td>{money(pay.totals[k])}</td>
                      <td>{money(pay.totals[k] - r.totals[k])}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        ))}
        {!closed && pay.proposal && <PayrollProposal proposal={pay.proposal} revision={revision} />}
        {!closed && (
          <details>
            <summary className="cursor-pointer font-medium">New payroll comparison</summary>
            <div className="mt-4 max-w-3xl">
              <PayrollForm
                key={revision}
                books={pay.totals}
                period={pay.period}
                revision={revision}
                hash={pay.bankFingerprint}
              />
            </div>
          </details>
        )}
      </div>
    </details>
  );
}
