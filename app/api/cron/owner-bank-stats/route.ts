import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { syncFinancialConnection } from "@/lib/financial-sync";
import { createAdminClient } from "@/lib/supabase/admin";
import { OWNER_BANK_CONNECTION, OWNER_BANK_PRACTICE } from "@/lib/owner-bank-stats";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "Cron is not configured" }, { status: 503 });
  const provided = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const supabase = createAdminClient();
  const started = new Date().toISOString();
  try {
    await syncFinancialConnection({ supabase, practiceId: OWNER_BANK_PRACTICE,
      connectionId: OWNER_BANK_CONNECTION, actorId: null, refreshBalances: true });
    const { error } = await supabase.rpc("sync_owner_bank_stats", { p_refresh_started: started });
    if (error) throw error;
    revalidatePath("/stats");
    revalidatePath("/dashboard");
    return NextResponse.json({ synced: true, refreshedAt: started });
  } catch {
    // Do not expose bank payloads or credentials in cron responses.
    return NextResponse.json({ synced: false, error: "Bank refresh or snapshot failed; owner stats were not refreshed" }, { status: 502 });
  }
}
