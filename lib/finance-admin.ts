import "server-only";
import { cache } from "react";
import { notFound } from "next/navigation";
import { requireMemberModuleAccess } from "@/actions/member-module-access";
import { getWorkspaceAccess } from "@/actions/workspace-access";
import { getProfile } from "@/actions/auth";
import { OWNER_BANK_PRACTICE } from "./owner-bank-stats";
import { recoveryEvent, recoveryHealth } from "./finance-recovery";

export const financeAdmin = cache(async () => {
  const profile = await getProfile();
  if (!profile?.is_active || profile.role !== "admin" || profile.practice_id !== OWNER_BANK_PRACTICE)
    return null;
  if ((await getWorkspaceAccess()).workspaceType !== "dental_practice") return null;
  const context = await requireMemberModuleAccess("financial");
  if (context.userId !== profile.id || context.practiceId !== OWNER_BANK_PRACTICE) return null;
  return context;
});

export async function requireFinanceAdmin() {
  const ctx = await financeAdmin();
  if (!ctx) notFound();
  return ctx;
}

export const readRecovery = cache(async () => {
  const { supabase, practiceId } = await requireFinanceAdmin();
  const { data, error } = await supabase
    .from("financial_recovery_events")
    .select(
      "kind,outcome,step,captured_at,finished_at,archive_sha256,key_sha256,report_sha256,table_count,row_count,documents,missing_documents,elapsed_ms",
    )
    .eq("practice_id", practiceId)
    .order("finished_at", { ascending: false })
    .limit(180);
  const events = recoveryEvent.array().safeParse(data);
  if (error || !events.success) return null;
  return recoveryHealth(events.data);
});
