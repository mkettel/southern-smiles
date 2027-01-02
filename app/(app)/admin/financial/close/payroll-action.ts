"use server";
import { revalidatePath } from "next/cache";
import { requireFinanceAdmin } from "@/lib/finance-admin";
import { loadPracticeClose } from "@/lib/practice-close-data";
import { lastClosedMonth } from "@/lib/practice-close";
import { payrollTotalsSchema, payrollEquations } from "@/lib/finance-payroll";
import { payKeys } from "@/lib/finance-payroll-fields";
import { parseCents } from "@/lib/adjustment-fields";

export async function savePayrollReview(_old: string, form: FormData): Promise<string> {
  const { supabase, practiceId, userId } = await requireFinanceAdmin();
  const period = String(form.get("period"));
  if (!/^20\d{2}-(0[1-9]|1[012])$/.test(period) || period < "2026-09" || period > lastClosedMonth())
    return "Select a completed Board month.";
  const reference = String(form.get("reference") ?? "").trim();
  const notes = String(form.get("notes") ?? "").trim();
  const digest = String(form.get("digest") ?? "") || null;
  if (
    reference.length < 5 ||
    reference.length > 240 ||
    notes.length < 5 ||
    notes.length > 500 ||
    (digest && !/^[0-9a-f]{64}$/.test(digest)) ||
    form.get("confirmed") !== "yes"
  )
    return "Check the report source, reconciliation note and confirmation.";
  const totals = payrollTotalsSchema.safeParse(
    Object.fromEntries(
      payKeys.map((k) => {
        const value = String(form.get(k) ?? "").trim();
        try {
          return [k, value ? parseCents(value) : null];
        } catch {
          return [k, null];
        }
      }),
    ),
  );
  if (!totals.success) return "Enter each verified amount, including zeros, with up to two decimals.";
  if (!payrollEquations(totals.data))
    return "Check gross against direct deposits, manual checks, employee deductions and withholding.";
  const stale = "Refresh the close and review the latest figures.";
  const current = await loadPracticeClose(period).catch(() => null);
  if (
    !current ||
    current.closed ||
    String(current.revision) !== form.get("revision") ||
    current.payroll.bankFingerprint !== form.get("hash")
  )
    return stale;
  const { data, error } = await supabase.rpc("finance_payroll_review", {
    p_practice: practiceId,
    p_actor: userId,
    p_revision: current.revision,
    p_period: period,
    p_payload: {
      reference,
      notes,
      totals: totals.data,
      report_digest: digest,
      bank_fingerprint: current.payroll.bankFingerprint,
    },
  });
  if (error?.code === "23505") return "This review already exists.";
  if (error?.code === "P7002") return stale;
  if (error || !data)
    return "Could not verify the review. Check the period and whether the report was already used.";
  revalidatePath("/admin/financial/close");
  return "Evidence recorded";
}
