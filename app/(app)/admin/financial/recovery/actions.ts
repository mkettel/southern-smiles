"use server";
import { requireFinanceAdmin } from "@/lib/finance-admin";
import { originalsInventory, saveOriginals } from "@/lib/finance-invoice-store";

export async function preserveBatch(cursor: string) {
  const { supabase, userId } = await requireFinanceAdmin();
  if (typeof cursor !== "string" || cursor.length > 1040) throw Error("Invalid cursor");
  const { pending } = await originalsInventory(supabase);
  const batch = pending.filter((r) => r.key > cursor).slice(0, 3);
  if (!batch.length) return null;
  const { saved, missing } = await saveOriginals(supabase, batch, userId);
  return { saved, missing, cursor: batch[batch.length - 1].key };
}
