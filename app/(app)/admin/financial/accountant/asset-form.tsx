"use client";
import { useActionState } from "react";
import { Plus } from "lucide-react";
import { action, field } from "@/lib/finance-display";
import { saveAsset } from "./actions";

export function AssetForm({
  accounts,
  revision,
  dates,
}: {
  accounts: { key: string; name: string; source: string }[];
  revision: number;
  dates: { start: string; end: string; through: string };
}) {
  const [message, submit, busy] = useActionState(saveAsset, "");
  const input = field + " mt-1 w-full min-w-0 font-normal";
  return (
    <details className="border-y py-3">
      <summary className="cursor-pointer text-sm font-medium">New asset or updated valuation</summary>
      <form action={submit} className="mt-4 grid gap-4 text-sm font-medium sm:grid-cols-2 xl:grid-cols-4">
        <input type="hidden" name="revision" value={revision} />
        <input type="hidden" name="start" value={dates.start} />
        <input type="hidden" name="end" value={dates.end} />
        <label className="min-w-0">
          Asset code
          <input
            name="asset_code"
            className={input}
            pattern={"[A-Za-z0-9][A-Za-z0-9._\\/\\-]{0,63}"}
            maxLength={64}
            required
          />
        </label>
        <label className="min-w-0">
          Asset name
          <input name="asset_name" className={input} required minLength={2} maxLength={140} />
        </label>
        <label className="min-w-0 sm:col-span-2">
          Cost account
          <select name="ledger_key" className={input} required defaultValue="">
            <option disabled value="">
              Select an account
            </option>
            {accounts.map((a) => (
              <option key={a.key} value={a.key}>
                {a.name} ({a.source})
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-0">
          Valuation date
          <input
            type="date"
            name="as_of"
            max={dates.through}
            className={input}
            defaultValue={dates.through}
            required
          />
        </label>
        <label className="min-w-0">
          In service
          <input type="date" name="in_service" max={dates.through} className={input} required />
        </label>
        <label className="min-w-0">
          Disposal date (optional)
          <input type="date" name="disposed_on" max={dates.through} className={input} />
        </label>
        <label className="min-w-0">
          Method
          <input name="method" className={input} required minLength={2} maxLength={100} />
        </label>
        {(
          [
            ["cost", "Cost"],
            ["accumulated", "Accumulated depreciation"],
            ["ytd", "Year-to-date expense"],
          ] as const
        ).map(([key, label]) => (
          <label key={key} className="min-w-0">
            {label} ($)
            <input
              type="number"
              name={key}
              min={key === "cost" ? "0.01" : "0"}
              step="0.01"
              inputMode="decimal"
              required
              className={input}
            />
          </label>
        ))}
        <label className="min-w-0">
          Schedule reference
          <input name="reference" className={input} required minLength={5} maxLength={240} />
        </label>
        <div className="col-span-full flex flex-wrap items-center gap-3">
          <button type="submit" disabled={busy} className={action}>
            <Plus className="size-4" aria-hidden />
            Save register version
          </button>
          <span role="status" className="font-normal">
            {message}
          </span>
        </div>
      </form>
    </details>
  );
}
