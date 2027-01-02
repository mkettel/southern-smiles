"use server";
import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireFinanceAdmin } from "@/lib/finance-admin";
import { loadPracticeLedger } from "@/lib/finance-data";
import {
  draftSchema,
  parseLines,
  previewAdjustment,
  reverseLines,
  savedAdjustment,
  evidencePdf,
} from "@/lib/finance-adjustments";
const path = "/admin/financial/adjustments";
const refresh = "The books changed. Refresh and review the latest preview.";
export async function changeAdjustment(_prior: string, form: FormData): Promise<string> {
  const { userId, practiceId, supabase } = await requireFinanceAdmin();
  const command = z.enum(["draft", "reverse", "approve", "post", "dismiss"]).safeParse(form.get("command"));
  if (!command.success) return "Unknown adjustment action.";
  const action = command.data;
  const sourceId = z.uuid().safeParse(form.get("target"));
  if (action !== "draft" && !sourceId.success) return "Adjustment not found.";
  const id = action === "draft" || action === "reverse" ? randomUUID() : sourceId.data!;
  const current = await loadPracticeLedger().catch(() => null);
  if (!current || String(current.revision) !== form.get("revision")) return refresh;
  const { ledger, sources } = current.value;
  let existing = null;
  if (action !== "draft") {
    const row = await supabase
      .from("accounting_adjustments")
      .select("*")
      .eq("practice_id", practiceId)
      .eq("id", sourceId.data!)
      .maybeSingle();
    const parsed = savedAdjustment.safeParse(row.data);
    if (row.error || !parsed.success) return refresh;
    existing = parsed.data;
  }
  const note = String(form.get("note") ?? "").trim();
  let payload: Record<string, unknown>;
  if (action === "draft" || action === "reverse") {
    const reverse = action === "reverse";
    if (reverse && (!existing || existing.status !== "posted" || existing.reverses_id))
      return "Only a posted original can be reversed.";
    if (!reverse && form.get("category") === "reversal") return "Select the posted entry to reverse.";
    let lines;
    try {
      lines = reverse ? reverseLines(existing!) : parseLines(form);
    } catch {
      return "Enter unsigned dollar amounts with at most two decimals.";
    }
    const result = draftSchema.safeParse({
      id,
      practice_id: practiceId,
      category: reverse ? "reversal" : form.get("category"),
      reference: form.get("reference"),
      reason: form.get("reason"),
      effective_date: form.get("effective_date"),
      reverses_id: reverse ? existing!.id : null,
      lines,
    });
    if (!result.success)
      return "Check the date, reference, reason and at least two lines. Use one debit or credit per line.";
    if (reverse && result.data.effective_date < existing!.effective_date)
      return "Reversal cannot predate the original.";
    const file = form.get("document");
    let document = null;
    if (file instanceof File && file.size) {
      if (file.size > 4194304) return "PDF exceeds 4 MB.";
      try {
        document = evidencePdf(file.name, Buffer.from(await file.arrayBuffer()));
      } catch {
        return "Check the attachment. Use a PDF up to 4 MB.";
      }
    }
    try {
      previewAdjustment(ledger, sources, result.data);
    } catch {
      return "No draft saved. Verify the date, active accounts, unique lines and balanced totals.";
    }
    payload = { ...result.data, document };
  } else {
    if (!existing || !["draft", "approved"].includes(existing.status)) return refresh;
    if (note.length < 3 || note.length > 500) return "Add a review note (3 to 500 characters).";
    payload = { note };
    if (action === "post" && form.get("confirm") !== "post") return "Confirm posting to the practice ledger.";
    if (action !== "dismiss") {
      let snapshot;
      try {
        snapshot = previewAdjustment(ledger, sources, existing);
      } catch {
        return "The preview could not be verified. Nothing was posted.";
      }
      if (form.get("fingerprint") !== snapshot.fingerprint) return refresh;
      if (
        action === "post" &&
        (existing.status !== "approved" || existing.approved_fingerprint !== snapshot.fingerprint)
      )
        return "Approve the latest preview first.";
      payload.fingerprint = snapshot.fingerprint;
      if (action === "post") payload.snapshot = snapshot;
    }
  }
  try {
    const { error, data } = await supabase.rpc("finance_adjustment_transition", {
      p_practice: practiceId,
      p_actor: userId,
      p_revision: current.revision,
      p_id: id,
      p_action: action === "reverse" ? "draft" : action,
      p_payload: payload,
    });
    if (error?.code === "P7002") return refresh;
    if (error?.code === "23505") return "Reference or reversal already exists. Check the register.";
    if (error || data !== id)
      return "Could not verify the change. Refresh and check the register before retrying.";
  } catch {
    return "Response unavailable. Refresh and check the register before retrying.";
  }
  revalidatePath("/admin/financial", "layout");
  redirect(path + "?id=" + id);
}
