"use client";
import { useActionState, useState, useRef } from "react";
import { Plus, Trash2 } from "lucide-react";
import { changeAdjustment } from "./actions";
import { categories, parseCents } from "@/lib/adjustment-fields";
import { action, secondary, field, money } from "@/lib/finance-display";

const empty = (id: number) => ({ id, account: "", debit: "", credit: "" });
export function DraftForm({
  revision,
  today,
  minimum,
  accounts,
  reverse,
}: {
  revision: number;
  today: string;
  minimum: string;
  accounts: { id: string; label: string }[];
  reverse?: { id: string; reference: string; date: string };
}) {
  const [error, run, saving] = useActionState(changeAdjustment, "");
  const [lines, setLines] = useState([empty(1), empty(2)]);
  const key = useRef(3);
  const [values, change] = useState({
    category: "manual",
    reference: reverse ? ("Reversal " + reverse.reference).slice(0, 120) : "",
    date: today,
    reason: "",
  });
  const sum = (k: "debit" | "credit") => lines.reduce((total, row) => total + parseCents(row[k]), 0);
  let debit = 0,
    credit = 0,
    valid = true;
  try {
    debit = sum("debit");
    credit = sum("credit");
  } catch {
    valid = false;
  }
  const update = (id: number, k: string, value: string) =>
    setLines((prev) => prev.map((row) => (row.id === id ? { ...row, [k]: value } : row)));
  return (
    <form action={run} className="space-y-4 text-sm">
      <input type="hidden" name="revision" value={revision} />
      <input type="hidden" name="command" value={reverse ? "reverse" : "draft"} />
      {reverse && <input type="hidden" name="target" value={reverse.id} />}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <label className="grid min-w-0 gap-1">
          Effective date
          <input
            type="date"
            name="effective_date"
            value={values.date}
            onChange={(e) => change({ ...values, date: e.target.value })}
            min={reverse?.date ?? minimum}
            max={today}
            required
            className={field}
          />
        </label>
        {!reverse && (
          <label className="grid min-w-0 gap-1">
            Adjustment type
            <select
              name="category"
              className={field}
              value={values.category}
              onChange={(e) => change({ ...values, category: e.target.value })}
            >
              {Object.entries(categories)
                .filter(([key]) => key !== "reversal")
                .map(([key, name]) => (
                  <option key={key} value={key}>
                    {name}
                  </option>
                ))}
            </select>
          </label>
        )}
        <label className="grid min-w-0 gap-1">
          Document or entry reference
          <input
            name="reference"
            required
            minLength={3}
            maxLength={120}
            value={values.reference}
            onChange={(e) => change({ ...values, reference: e.target.value })}
            className={field}
          />
        </label>
      </div>
      <label className="grid gap-1">
        Reason
        <textarea
          name="reason"
          required
          minLength={5}
          maxLength={500}
          rows={2}
          value={values.reason}
          onChange={(e) => change({ ...values, reason: e.target.value })}
          className="rounded-md border p-2"
        />
      </label>
      {!reverse && (
        <>
          {lines.map((line, i) => (
            <fieldset
              className="grid min-w-0 grid-cols-[1fr_1fr_auto] items-end gap-2 md:grid-cols-[minmax(0,1fr)_8rem_8rem_auto]"
              key={line.id}
            >
              <legend className="sr-only">Line {i + 1}</legend>
              <label className="col-span-3 grid min-w-0 gap-1 md:col-span-1">
                Account
                <select
                  name="account"
                  required
                  className={field + " w-full min-w-0"}
                  value={line.account}
                  onChange={(e) => update(line.id, "account", e.target.value)}
                >
                  <option value="">Select account</option>
                  {accounts.map((a) => (
                    <option
                      value={a.id}
                      key={a.id}
                      disabled={lines.some((r) => r.id !== line.id && r.account === a.id)}
                    >
                      {a.label}
                    </option>
                  ))}
                </select>
              </label>
              {(["debit", "credit"] as const).map((k) => (
                <label key={k} className="grid min-w-0 gap-1 capitalize">
                  {k}
                  <input
                    name={k}
                    inputMode="decimal"
                    maxLength={15}
                    placeholder="0.00"
                    className={field + " w-full text-right tabular-nums"}
                    value={line[k]}
                    onChange={(e) => update(line.id, k, e.target.value)}
                  />
                </label>
              ))}
              <button
                type="button"
                className={secondary + " w-9 px-0"}
                disabled={lines.length === 2}
                aria-label={"Remove line " + (i + 1)}
                title="Remove line"
                onClick={() => setLines(lines.filter((r) => r.id !== line.id))}
              >
                <Trash2 className="size-4" />
              </button>
            </fieldset>
          ))}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              disabled={lines.length >= 32}
              className={secondary}
              onClick={() => setLines([...lines, empty(key.current++)])}
            >
              <Plus className="size-4" />
              Line
            </button>
            <p aria-live="polite" className="flex flex-wrap gap-x-4 tabular-nums">
              {valid ? (
                <>
                  <span>Debits {money(debit)}</span>
                  <span>Credits {money(credit)}</span>
                  <strong className={debit === credit ? "" : "text-amber-700"}>
                    Difference {money(debit - credit)}
                  </strong>
                </>
              ) : (
                "Check the amounts"
              )}
            </p>
          </div>
        </>
      )}
      <label className="grid min-w-0 gap-2">
        Supporting PDF (optional, 4 MB maximum)
        <input
          className="max-w-full text-xs file:mr-2 file:rounded-md file:border file:px-3 file:py-2"
          type="file"
          name="document"
          accept="application/pdf"
        />
      </label>
      {error && (
        <p role="alert" className="text-destructive">
          {error} Recheck the attachment before retrying.
        </p>
      )}
      <button className={action} disabled={saving || (!reverse && (!valid || debit !== credit || !debit))}>
        {saving ? "Saving..." : reverse ? "Draft reversal" : "Save draft and preview"}
      </button>
    </form>
  );
}
export function ReviewForm({
  id,
  revision,
  hash,
  ready,
}: {
  id: string;
  revision: number;
  hash?: string;
  ready: boolean;
}) {
  const [error, run, pending] = useActionState(changeAdjustment, "");
  return (
    <form action={run} className="space-y-3 border-t pt-4">
      <input type="hidden" name="revision" value={revision} />
      <input type="hidden" name="target" value={id} />
      <input type="hidden" name="fingerprint" value={hash ?? ""} />
      <label className="grid gap-1">
        Review note
        <input required name="note" minLength={3} maxLength={500} className={field} />
      </label>
      {ready && (
        <label className="flex items-center gap-2">
          <input type="checkbox" name="confirm" value="post" />
          Post this version to the practice ledger
        </label>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        {hash && (
          <button className={action} disabled={pending} name="command" value={ready ? "post" : "approve"}>
            {ready ? "Post approved journal" : "Approve preview"}
          </button>
        )}
        <button className={secondary} disabled={pending} name="command" value="dismiss">
          Dismiss draft
        </button>
      </div>
    </form>
  );
}
