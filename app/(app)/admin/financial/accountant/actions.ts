"use server";
import { revalidatePath } from "next/cache";
import { requireFinanceAdmin } from "@/lib/finance-admin";
import { parseAsset } from "@/lib/finance-assets";
import { reportDates } from "@/lib/finance-package";
import { z } from "zod";

export async function saveAsset(_previous: string, form: FormData) {
  const { practiceId, supabase, userId } = await requireFinanceAdmin();
  const revision = z
    .string()
    .regex(/^\d+$/)
    .transform(Number)
    .pipe(z.number().int().nonnegative())
    .safeParse(form.get("revision"));
  if (!revision.success) return "Refresh the accountant page.";
  let record;
  try {
    record = parseAsset(form);
    const through = reportDates(String(form.get("start")), String(form.get("end"))).through;
    if (record.as_of > through) return "The asset date is after this report.";
  } catch {
    return "Check the asset code, service dates, cost, accumulated depreciation and YTD expense.";
  }
  const { data, error } = await supabase.rpc("finance_record_asset", {
    p_practice: practiceId,
    p_actor: userId,
    p_revision: revision.data,
    p_payload: record,
  });
  if (error || !data)
    return error?.code === "P7002"
      ? "The books changed. Refresh before saving."
      : error?.code === "23505"
        ? "This reference is already on file for that date."
        : "Could not confirm the asset record. Refresh before retrying.";
  revalidatePath("/admin/financial/accountant");
  return "Asset version saved. No journal posted.";
}
