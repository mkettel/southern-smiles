import "server-only";
import { cache } from "react";
import { z } from "zod";
import { OWNER_BANK_PRACTICE } from "./owner-bank-stats";
import { requireFinanceAdmin } from "./finance-admin";
import { practiceLedger, practiceRows, consistentRead, includedBanks, type AdminDb } from "./finance-data";
import { readingSchema, resolutionSchema } from "./practice-close";
import { boundaries } from "./monthly-close";
import { reviewRows } from "./close-review";
import { loadLenderInput } from "./finance-lender-data";
import { payrollSchema } from "./finance-payroll";
import { version, status, owner, compareMonth } from "./practice-evidence";

const review = z.object({
  task: z.string(),
  period: z.string(),
  evidence: z.string(),
  checked_by: z.string(),
  checked_at: z.string(),
});
async function closingRecords(db: AdminDb, period: string) {
  const dates = boundaries(period);
  const input = await practiceLedger(db);
  const banks = includedBanks(input);
  const [resolutions, connections, accounts, refs, bounds, signatures, payrollHistory, loanHistory] =
    await Promise.all([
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
      !banks.ids.length
        ? []
        : reviewRows((start, end) =>
            db
              .from("financial_balance_snapshots")
              .select("id,account_id,synced_at,balance_cents", { count: "exact" })
              .eq("practice_id", OWNER_BANK_PRACTICE)
              .in("account_id", banks.ids)
              .gte("synced_at", dates.opening + "T19:00:00Z")
              .lte("synced_at", dates.follow + "T19:00:00Z")
              .order("id")
              .range(start, end),
          ),
      db
        .from("financial_close_versions")
        .select("period,fingerprint,signed_at,notes,signed_by", { count: "exact" })
        .eq("practice_id", OWNER_BANK_PRACTICE)
        .eq("period", period)
        .order("signed_at", { ascending: false }),
      practiceRows(db, "accounting_payroll_runs", "*", payrollSchema),
      loadLenderInput(db),
    ]);
  for (const r of [refs, signatures])
    if (r.error || r.count !== r.data?.length) throw Error("Incomplete close evidence");
  const reviews = review.array().parse(refs.data);
  const readings = readingSchema.array().parse(bounds);
  const versions = version.array().parse(signatures.data);
  return {
    reviews,
    ...compareMonth(input, period, {
      resolutions,
      connections,
      accounts,
      payrollHistory,
      loanHistory,
      readings,
      versions,
    }),
  };
}
export const loadPracticeClose = cache(async (period: string) => {
  const { supabase } = await requireFinanceAdmin();
  const { value, revision } = await consistentRead(supabase, () => closingRecords(supabase, period));
  return { ...value, revision };
});
