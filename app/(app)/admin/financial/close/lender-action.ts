"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireFinanceAdmin } from "@/lib/finance-admin";
import { loadPracticeClose } from "@/lib/practice-close-data";
import { boundaries } from "@/lib/monthly-close";
import { cashFlowToday } from "@/lib/financial-cash-flow";
import { parseCents } from "@/lib/adjustment-fields";

export async function recordLender(_previous: string, form: FormData) {
  const { supabase, userId, practiceId } = await requireFinanceAdmin();
  const period = String(form.get("period")),
    kind = form.get("kind");
  const today = cashFlowToday(new Date());
  const account = String(form.get("account"));
  if (
    !/^20\d\d-(0[1-9]|1[012])$/.test(period) ||
    period < "2026-09" ||
    period > today.slice(0, 7) ||
    (kind !== "statement" && kind !== "amendment")
  )
    return "Check the review month.";
  const as_of = kind === "statement" ? boundaries(period).closing : String(form.get("as_of"));
  if (
    !z.iso.date().safeParse(as_of).success ||
    !as_of.startsWith(period + "-") ||
    as_of > today ||
    (kind === "statement" && period === today.slice(0, 7))
  )
    return "Check the effective date and month.";
  const reference = String(form.get("reference") ?? "").trim(),
    notes = String(form.get("notes") ?? "").trim();
  if (
    reference.length < 5 ||
    reference.length > 240 ||
    notes.length < 5 ||
    notes.length > 500 ||
    form.get("confirm") !== "yes"
  )
    return "Check the source reference, notes and confirmation.";
  const data = await loadPracticeClose(period).catch(() => null);
  const g = data?.lenders.groups.find((a) => a.id === account);
  const stale = "Records changed. Refresh before recording evidence.";
  if (!g || !data || String(data.revision) !== form.get("revision") || g.basis !== form.get("basis"))
    return stale;
  const amount = (k: string) => {
    const value = String(form.get(k) ?? "").trim();
    return value ? parseCents(value) : null;
  };
  let principal = null,
    cost = null,
    payment = null;
  try {
    if (kind === "statement") {
      principal = amount("principal");
      cost = amount("cost");
      if (principal === null) return "Enter the independently reported closing principal.";
    } else {
      payment = amount("payment");
      if (payment === 0) return "Leave the installment blank for deferred or unknown terms.";
    }
  } catch {
    return "Use unsigned dollar amounts with up to two decimals.";
  }
  const { data: receipt, error } = await supabase.rpc("finance_lender_review", {
    p_practice: practiceId,
    p_actor: userId,
    p_revision: data.revision,
    p_period: period,
    p_payload: { account, kind, as_of, reference, notes, principal, cost, payment, basis: g.basis },
  });
  if (error?.code === "23505")
    return "Evidence already on file. Use a distinct source revision for a correction.";
  if (error?.code === "P7002") return stale;
  if (error || !receipt) return "Could not verify the save. Refresh before retrying.";
  revalidatePath("/admin/financial/close");
  revalidatePath("/admin/financial/loans");
  revalidatePath("/admin/financial-transactions");
  return "Evidence recorded";
}
