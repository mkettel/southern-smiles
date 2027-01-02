import { requireFinanceAdmin } from "@/lib/finance-admin";
import { loadReports } from "@/lib/finance-package-data";
import { reportDates } from "@/lib/finance-package";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};
const problem = (message: string, status: number) => new Response(message, { status, headers });
export async function GET(request: Request) {
  await requireFinanceAdmin();
  const params = new URL(request.url).searchParams;
  const start = params.get("start") ?? "",
    end = params.get("end") ?? "",
    format = params.get("format"),
    digest = params.get("digest") ?? "";
  if ((format !== "xlsx" && format !== "pdf" && format !== "zip") || !/^([a-f0-9]{64})$/.test(digest))
    return problem("Invalid download.", 400);
  try {
    reportDates(start, end);
  } catch {
    return problem("Invalid report period.", 400);
  }
  const p = await loadReports(start, end).catch(() => null);
  if (!p) return problem("Unable to verify the practice books. Refresh the accountant page.", 503);
  if (p.digest !== digest)
    return problem("The report changed. Refresh the accountant page before downloading.", 409);
  try {
    const mime = {
      xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      zip: "application/zip",
      pdf: "application/pdf",
    };
    const file =
      format === "pdf"
        ? await (await import("@/lib/finance-pdf")).summaryPdf(p)
        : format === "xlsx"
          ? await (await import("@/lib/finance-download")).excelFile(p)
          : (await import("@/lib/finance-download")).csvBundle(p);
    if (file.byteLength > 4400000) return problem("Report is too large. Select a shorter period.", 413);
    const filename =
      ["southern-smiles", start, end, "r" + p.revision, digest.slice(0, 10)].join("_") + "." + format;
    return new Response(new Uint8Array(file), {
      headers: {
        ...headers,
        "Content-Type": mime[format],
        "Content-Disposition": 'attachment; filename="' + filename + '"',
      },
    });
  } catch {
    return problem("No file generated. Try a shorter period or a different file type.", 500);
  }
}
