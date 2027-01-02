"use client";
import { useActionState } from "react";
import { recordLender } from "./lender-action";
import { field, action } from "@/lib/finance-display";

export function LenderForm({
  revision,
  basis,
  account,
  period,
  amendment = false,
}: {
  revision: number;
  basis: string;
  account: string;
  period: string;
  amendment?: boolean;
}) {
  const [message, submit, busy] = useActionState(recordLender, "");
  const last = new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(-2)), 0))
    .toISOString()
    .slice(0, 10);
  const cls = field + " mt-1 block w-full";
  return (
    <details className="my-2 max-w-2xl">
      <summary className="cursor-pointer font-medium">
        {amendment ? "Record revised agreement" : "Add lender statement"}
      </summary>
      <form action={submit} className="mt-3 space-y-3">
        <input type="hidden" name="kind" value={amendment ? "amendment" : "statement"} />
        <input type="hidden" name="period" value={period} />
        <input type="hidden" name="account" value={account} />
        <input type="hidden" name="basis" value={basis} />
        <input type="hidden" name="revision" value={revision} />
        <div className="grid gap-3 sm:grid-cols-2">
          {amendment ? (
            <>
              <label>
                Effective date
                <input className={cls} type="date" min={period + "-01"} max={last} name="as_of" required />
              </label>
              <label>
                Revised installment, if known
                <input className={cls} inputMode="decimal" placeholder="USD" name="payment" />
              </label>
            </>
          ) : (
            <>
              <label>
                Principal as of {last}
                <input
                  required
                  className={cls}
                  name="principal"
                  inputMode="decimal"
                  placeholder="Excluding future fees"
                />
              </label>
              <label>
                Year-to-date interest and fees
                <input
                  className={cls}
                  name="cost"
                  inputMode="decimal"
                  placeholder={
                    period.endsWith("-12") ? "Required for annual verification" : "USD, if available"
                  }
                />
              </label>
            </>
          )}
        </div>
        <label className="block">
          Source reference
          <input className={cls} name="reference" minLength={5} maxLength={240} required />
        </label>
        <label className="block">
          {amendment ? "Changes, rate, payment frequency and deferrals" : "Review notes"}
          <textarea className={cls + " min-h-16 py-2"} required name="notes" minLength={5} maxLength={500} />
        </label>
        <label className="flex gap-2">
          <input type="checkbox" name="confirm" value="yes" required />
          <span>
            {amendment
              ? "Suspend automatic allocations under the former schedule."
              : "I checked the lender record independently of the ledger."}
          </span>
        </label>
        <button className={action} disabled={busy}>
          Record evidence
        </button>
        {message && <p role="status">{message}</p>}
      </form>
    </details>
  );
}
