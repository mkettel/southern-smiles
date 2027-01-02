import "server-only";
import { cache } from "react";
import { z } from "zod";
import { OWNER_BANK_PRACTICE } from "./owner-bank-stats";
import { requireFinanceAdmin } from "./finance-admin";
import { practiceLedger, practiceRows, consistentRead, type AdminDb } from "./finance-data";
import { practiceClose, readingSchema, resolutionSchema, type Control } from "./practice-close";
import { boundaries } from "./monthly-close";
import { closeTasks } from "./loan-close";
import { fingerprint } from "./finance-integrity";

const review = z.object({
  task: z.string(),
  period: z.string(),
  evidence: z.string(),
  checked_by: z.string(),
  checked_at: z.string(),
});
const version = z.object({
  period: z.string(),
  fingerprint: z.string(),
  signed_at: z.string(),
  notes: z.string(),
  signed_by: z.string(),
});
const status = z.object({
  id: z.string(),
  status: z.string(),
  transactions_status: z.string().nullable(),
  transactions_last_synced_at: z.string().nullable(),
});
const owner = z.object({
  id: z.string(),
  connection_id: z.string().nullable(),
  is_active: z.boolean(),
  included_in_bookkeeping: z.boolean(),
});
async function closingRecords(db: AdminDb, period: string) {
  const dates = boundaries(period);
  const [input, resolutions, connections, accounts, refs, bounds, signatures] = await Promise.all([
    practiceLedger(db),
    practiceRows(db, "accounting_close_resolutions", "*", resolutionSchema),
    practiceRows(
      db,
      "financial_connections",
      "id,status,transactions_status,transactions_last_synced_at",
      status,
    ),
    practiceRows(db, "financial_accounts", "id,connection_id,is_active,included_in_bookkeeping", owner),
    db
      .from("loan_close_reviews")
      .select("period,task,checked_at,checked_by,evidence", { count: "exact" })
      .eq("practice_id", OWNER_BANK_PRACTICE)
      .eq("period", period)
      .order("task"),
    db
      .from("financial_balance_snapshots")
      .select("account_id,synced_at,balance_cents", { count: "exact" })
      .eq("practice_id", OWNER_BANK_PRACTICE)
      .gte("synced_at", dates.opening + "T19:00:00Z")
      .lte("synced_at", dates.follow + "T19:00:00Z")
      .order("id"),
    db
      .from("financial_close_versions")
      .select("period,fingerprint,signed_at,notes,signed_by", { count: "exact" })
      .eq("practice_id", OWNER_BANK_PRACTICE)
      .eq("period", period)
      .order("signed_at", { ascending: false }),
  ]);
  for (const r of [refs, bounds, signatures])
    if (r.error || r.count !== r.data?.length) throw Error("Incomplete close evidence");
  const reviews = review.array().parse(refs.data);
  const readings = readingSchema.array().parse(bounds.data);
  const versions = version.array().parse(signatures.data);
  const controls: Control[] = [];
  const live = accounts.filter((a) => a.included_in_bookkeeping && a.is_active);
  const synced = live.filter((a) =>
    connections.some(
      (c) =>
        c.id === a.connection_id &&
        c.status === "active" &&
        c.transactions_status === "ready" &&
        c.transactions_last_synced_at &&
        Date.parse(c.transactions_last_synced_at) >= Date.parse(dates.next + "T07:00:00Z"),
    ),
  );
  controls.push({
    key: "sync",
    title: "Bank feeds",
    status: synced.length === live.length && live.length ? "verified" : "open",
    detail: synced.length + " of " + live.length + " active accounts refreshed since month-end",
    evidence: fingerprint(synced.map((a) => [a.id, a.connection_id])),
  });
  for (const [key, title] of closeTasks(period)) {
    const r = reviews.find((r) => r.task === key);
    controls.push({
      key,
      title,
      status: r ? "verified" : "open",
      detail: r?.evidence ?? "Review not recorded",
      evidence: fingerprint(r ?? null),
    });
  }
  // Do not represent a pasted report or an empty import as confirmed liability evidence.
  if (
    input.transactions.some(
      (t) =>
        t.transaction_date.startsWith(period + "-") &&
        /\bADP\b/i.test(t.name) &&
        !t.is_removed &&
        input.accounts.some((a) => a.included_in_bookkeeping && a.id === t.account_id),
    )
  )
    controls.push({
      key: "payroll",
      title: "Payroll funding",
      status: "open",
      detail: "Payroll liability and bank verification required",
      evidence: "",
    });
  const result = practiceClose(period, input, { readings, resolutions, controls });
  const closed = result.ready && versions[0]?.fingerprint === result.fingerprint;
  return { result, reviews, versions, closed };
}
export const loadPracticeClose = cache(async (period: string) => {
  const { supabase } = await requireFinanceAdmin();
  const { value, revision } = await consistentRead(supabase, () => closingRecords(supabase, period));
  return { ...value, revision };
});
