"use client";
import { useState, useActionState } from "react";
import { payGroups, payrollFields, type PayrollKey, type PayrollTotals } from "@/lib/finance-payroll-fields";
import { reconcileAdp } from "@/lib/adp-close";
import { action, field, secondary, money } from "@/lib/finance-display";
import { savePayrollReview } from "./payroll-action";
import { changeAdjustment } from "../adjustments/actions";
import type { PayrollCheck } from "@/lib/finance-payroll";
export function PayrollProposal({
  proposal,
  revision,
}: {
  proposal: NonNullable<PayrollCheck["proposal"]>;
  revision: number;
}) {
  const [status, submit, busy] = useActionState(changeAdjustment, "");
  return (
    <form action={submit} className="space-y-2">
      <h4 className="font-medium">Proposed accrual · no cash movement</h4>
      <input type="hidden" name="command" value="draft" />
      <input type="hidden" name="category" value="accrual" />
      <input type="hidden" name="revision" value={revision} />
      <input type="hidden" name="reference" value={proposal.reference} />
      <input type="hidden" name="reason" value={proposal.reason} />
      <input type="hidden" name="effective_date" value={proposal.effective_date} />
      {proposal.lines.map((l) => (
        <div key={l.account} className="flex flex-wrap justify-between gap-2">
          <input type="hidden" name="account" value={l.account} />
          <input type="hidden" name="debit" value={(l.debit / 100).toFixed(2)} />
          <input type="hidden" name="credit" value={(l.credit / 100).toFixed(2)} />
          <span>{l.name}</span>
          <span>
            {l.debit ? "Debit" : "Credit"} {money(l.debit || l.credit)}
          </span>
        </div>
      ))}
      <button className={secondary} disabled={busy}>
        Create accrual draft
      </button>
      {status && <p role="status">{status}</p>}
    </form>
  );
}
export function PayrollForm({
  period,
  revision,
  hash,
  books,
}: {
  period: string;
  revision: number;
  hash: string;
  books: PayrollTotals;
}) {
  const [message, submit, pending] = useActionState(savePayrollReview, "");
  const [raw, setRaw] = useState("");
  const [digest, setDigest] = useState("");
  const [feedback, setFeedback] = useState("");
  const [amounts, setAmounts] = useState<Partial<Record<PayrollKey, string>>>({});
  const [reading, setReading] = useState(false);
  async function readReport() {
    setReading(true);
    try {
      const text = raw.trim();
      const r = reconcileAdp(period, [], text);
      if (r.error || r.total === undefined) {
        setFeedback(r.error || "Check report dates and totals.");
        return;
      }
      const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
      setDigest(Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join(""));
      const display = (c: number) => (c / 100).toFixed(2);
      setAmounts((old) => ({
        ...old,
        directPaid: display(r.net),
        taxesPaid: display(r.taxes),
        comp: display(r.insurance),
      }));
      setFeedback(
        "Cash requirements " +
          money(r.total) +
          (r.taxSplit
            ? " · RUN withholding " +
              money(r.taxSplit.withheld) +
              " · RUN employer tax " +
              money(r.taxSplit.employer)
            : ""),
      );
      setRaw("");
    } catch {
      setFeedback("Could not read this report locally.");
    } finally {
      setReading(false);
    }
  }
  return (
    <div className="space-y-4">
      <details>
        <summary className="cursor-pointer">RUN Payroll Liability report</summary>
        <label className="mt-3 block text-muted-foreground">
          Aggregate cash requirements with From and To dates
          <textarea
            aria-label="RUN report excerpt"
            className={field + " mt-1 block min-h-20 w-full py-2"}
            value={raw}
            maxLength={200000}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => {
              setRaw(e.target.value);
              setDigest("");
              setFeedback("");
            }}
          />
        </label>
        <button
          type="button"
          className={secondary + " mt-2"}
          onClick={readReport}
          disabled={!raw.trim() || reading}
        >
          Read totals locally
        </button>
        {feedback && (
          <p role="status" className="mt-2">
            {feedback}
          </p>
        )}
      </details>
      <form action={submit} className="space-y-4">
        <input type="hidden" name="revision" value={revision} />
        <input type="hidden" name="period" value={period} />
        <input type="hidden" name="hash" value={hash} />
        <input type="hidden" name="digest" value={digest} />
        <label className="block">
          Monthly source reference
          <input
            type="text"
            className={field + " mt-1 block w-full"}
            required
            name="reference"
            maxLength={240}
            minLength={5}
            placeholder="Report name, month and run numbers"
          />
        </label>
        {payGroups.map(([title, keys]) => (
          <fieldset className="space-y-2" key={title}>
            <legend className="py-2 font-medium">{title}</legend>
            {keys.map((k) => (
              <label
                key={k}
                className="grid grid-cols-[1fr_minmax(6rem,9rem)] items-center gap-x-2 sm:grid-cols-[1fr_8rem_9rem]"
              >
                <span>{payrollFields[k]}</span>
                <span className="text-xs tabular-nums text-muted-foreground max-sm:col-start-1 sm:text-right">
                  Books {money(books[k])}
                </span>
                <input
                  type="text"
                  name={k}
                  className={
                    field +
                    " min-w-0 text-right tabular-nums max-sm:col-start-2 max-sm:row-span-2 max-sm:row-start-1"
                  }
                  placeholder="USD"
                  inputMode="decimal"
                  maxLength={15}
                  required
                  value={amounts[k] ?? ""}
                  onChange={(e) => setAmounts({ ...amounts, [k]: e.target.value })}
                />
              </label>
            ))}
          </fieldset>
        ))}
        <label className="block">
          Evidence for unpaid balances, manual checks and timing differences
          <textarea
            className={field + " mt-1 block min-h-16 w-full py-2"}
            required
            name="notes"
            minLength={5}
            maxLength={500}
          />
        </label>
        <label className="flex items-start gap-2">
          <input type="checkbox" name="confirmed" value="yes" required className="mt-1" />
          <span>
            I checked current-period earnings and closing balances against the source records. Prior-period
            checks are excluded from earnings and any related funding is included once.
          </span>
        </label>
        <button className={action} disabled={pending || reading || !!raw.trim()}>
          Record evidence
        </button>
        {message && <p role="status">{message}</p>}
      </form>
    </div>
  );
}
