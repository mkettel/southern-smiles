"use client";
import { useActionState } from "react";
import { action, field } from "@/lib/finance-display";
import { saveCloseEvidence } from "./practice-action";
export function EvidenceForm({
  period,
  revision,
  version,
  issue,
  mode,
  label,
}: {
  period: string;
  revision: number;
  version: string;
  issue: string;
  mode: "sign" | "balances" | "decision" | "statement_line";
  label: string;
}) {
  const [message, run, saving] = useActionState(saveCloseEvidence, "");
  return (
    <form action={run} className="mt-3 flex flex-wrap items-end gap-3 text-sm">
      <input type="hidden" name="period" value={period} />
      <input type="hidden" name="revision" value={revision} />
      <input type="hidden" name="version" value={version} />
      <input type="hidden" name="key" value={issue} />
      <input type="hidden" name="action" value={mode === "sign" ? "sign" : "resolve"} />
      {mode === "statement_line" && (
        <>
          <label className="grid min-w-0 max-w-full gap-1">
            Statement date of item
            <input className={field + " min-w-0 max-w-full"} type="date" name="bank_date" required />
          </label>
          <label className="grid min-w-0 max-w-full gap-1">
            Bank activity
            <select className={field + " max-w-full"} name="direction" defaultValue="" required>
              <option disabled value="">
                Select direction
              </option>
              <option value="charge">Charge or withdrawal</option>
              <option value="credit">Credit or deposit</option>
            </select>
          </label>
          <label className="grid gap-1">
            Statement amount ($)
            <input className={field + " w-32"} name="line_amount" required inputMode="decimal" />
          </label>
          <label className="flex w-full items-start gap-2">
            <input className="mt-1" type="checkbox" name="confirm" value="observed" required />I verified this
            line on the bank statement and found no duplicate.
          </label>
        </>
      )}
      {mode === "balances" && (
        <>
          <label className="grid gap-1">
            Opening ($)
            <input name="opening" className={field + " w-36"} inputMode="decimal" required />
          </label>
          <label className="grid gap-1">
            Closing ($)
            <input name="closing" className={field + " w-36"} inputMode="decimal" required />
          </label>
        </>
      )}
      <label className="grid min-w-[min(100%,14rem)] flex-1 gap-1">
        {mode === "sign" ? "Sign-off note" : "Evidence or statement reference"}
        <input className={field + " w-full min-w-0"} name="evidence" minLength={8} maxLength={500} required />
      </label>
      {mode === "sign" && (
        <label className="flex h-9 items-center gap-2">
          <input type="checkbox" required name="confirm" value="signed" />
          Confirm {period}
        </label>
      )}
      <button className={action} disabled={saving}>
        {saving ? "Saving..." : label}
      </button>
      {message && (
        <p role="status" className="w-full">
          {message}
        </p>
      )}
    </form>
  );
}
