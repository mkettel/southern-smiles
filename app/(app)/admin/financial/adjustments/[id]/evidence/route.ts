import { createHash } from "node:crypto";
import { z } from "zod";
import { financeAdmin } from "@/lib/finance-admin";
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await financeAdmin(),
    { id } = await params;
  if (!admin || !z.uuid().safeParse(id).success) return new Response(null, { status: 404 });
  const { data, error } = await admin.supabase
    .from("accounting_adjustment_files")
    .select("pdf_base64,sha256")
    .eq("practice_id", admin.practiceId)
    .eq("adjustment_id", id)
    .maybeSingle();
  if (error || !data) return new Response(null, { status: 404 });
  const bytes = Buffer.from(data.pdf_base64, "base64");
  if (createHash("sha256").update(bytes).digest("hex") !== data.sha256)
    return new Response(null, { status: 409 });
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Cache-Control": "private, no-store",
      "Content-Disposition": 'attachment; filename="adjustment-' + id + '.pdf"',
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox",
    },
  });
}
