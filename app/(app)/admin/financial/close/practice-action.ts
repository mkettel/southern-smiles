"use server";
import { revalidatePath } from "next/cache";
import { parseCents } from "@/lib/adjustment-fields";
import { requireFinanceAdmin } from "@/lib/finance-admin";
import { loadPracticeClose } from "@/lib/practice-close-data";
import { lastClosedMonth } from "@/lib/practice-close";
import { matchesBankLine } from "@/lib/finance-bank-proof";
function signedAmount(value: FormDataEntryValue | null) {
  const raw = String(value ?? "").trim();
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(raw)) throw Error("Invalid amount");
  return (raw.startsWith("-") ? -1 : 1) * parseCents(raw.replace(/^-/, ""));
}
export async function saveCloseEvidence(_previous: string, form: FormData): Promise<string> {
  const { supabase, practiceId, userId } = await requireFinanceAdmin();
  const period = String(form.get("period")),
    action = form.get("action"),
    key = String(form.get("key")),
    evidence = String(form.get("evidence") ?? "").trim();
  const stale = "Refresh the close and review the latest figures.";
  if (!/^20\d{2}-(0[1-9]|1[012])$/.test(period) || period < "2026-09" || period > lastClosedMonth())
    return "Select a completed Board month.";
  if (evidence.length < 8 || evidence.length > 500)
    return "Add an evidence reference of 8 to 500 characters.";
  const data = await loadPracticeClose(period).catch(() => null);
  if (
    !data ||
    String(data.revision) !== form.get("revision") ||
    data.closed ||
    data.result.fingerprint !== form.get("version")
  )
    return stale;
  const { result, revision } = data;
  const payload: Record<string, unknown> = { key, evidence };
  let line = false;
  if (action === "sign") {
    if (!result.ready || result.fingerprint !== key || form.get("confirm") !== "signed")
      return "Check the evidence and confirm signing.";
    payload.snapshot = { ...result, revision };
  } else if (action === "resolve") {
    const account = result.accounts.find((a) => a.key === key);
    const exception = result.exceptions.find((e) => e.key === key && e.kind && !e.resolution);
    if (account) {
      try {
        payload.opening = signedAmount(form.get("opening"));
        payload.closing = signedAmount(form.get("closing"));
      } catch {
        return "Provide both reported balances in dollars, with up to two decimals.";
      }
      payload.kind = account.kind;
    } else if (exception?.kind === "statement_line") {
      const bank = result.accounts.find((a) => a.id === exception.bankId);
      if (
        !bank ||
        bank.resolution?.kind !== "statement" ||
        !matchesBankLine(form, exception.date, exception.amount)
      )
        return "Check the statement line date, direction and amount.";
      Object.assign(payload, {
        statement_id: bank.resolution.id,
        statement_key: bank.key,
        bank_item_id: exception.recordId,
        bank_date: exception.date,
        bank_amount_cents: exception.amount,
      });
      line = true;
    } else if (exception) payload.kind = exception.kind;
    else if (result.overlap.some((o) => o.key === key && !o.resolution)) payload.kind = "handoff";
    else return stale;
  } else return stale;
  const { data: receipt, error } = await supabase.rpc(line ? "finance_bank_line" : "finance_save_close", {
    p_practice: practiceId,
    p_actor: userId,
    p_period: period,
    p_revision: revision,
    ...(line ? {} : { p_action: action }),
    p_payload: payload,
  });
  if (error || receipt !== key)
    return error?.code === "P7002" ? stale : "Could not verify save. Refresh before retrying.";
  revalidatePath("/admin/financial/close");
  return action === "sign" ? "Signed" : "Evidence recorded";
}
