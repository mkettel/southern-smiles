import { capture } from "./source";
import { readFinanceInput } from "./audit";
import { parseLoans } from "../../lib/finance-lender-source";
import { readingSchema, resolutionSchema } from "../../lib/practice-close";
import { status, owner, version } from "../../lib/practice-evidence";
import { payrollSchema } from "../../lib/finance-payroll";
import { buildReports, docSchema, reportDates, type PackageInput } from "../../lib/finance-package";
import { savedAdjustment } from "../../lib/finance-adjustments";
import { assetRecord } from "../../lib/finance-assets";
import { excelFile, csvBundle } from "../../lib/finance-download";
import { summaryPdf } from "../../lib/finance-pdf";
import { unzipSync } from "fflate";

export function packageInput(data: Record<string, string>): PackageInput {
  const rows = (key: string) => JSON.parse(data[key] ?? "[]");
  return {
    input: readFinanceInput(data),
    assets: assetRecord.array().parse(rows("accounting_fixed_assets")),
    adjustments: savedAdjustment.array().parse(rows("accounting_adjustments")),
    docs: docSchema.array().parse(rows("accounting_adjustment_files")),
    evidence: {
      readings: readingSchema.array().parse(rows("financial_balance_snapshots")),
      resolutions: resolutionSchema.array().parse(rows("accounting_close_resolutions")),
      versions: version.array().parse(rows("financial_close_versions")),
      accounts: owner.array().parse(rows("financial_accounts")),
      connections: status.array().parse(rows("financial_connections")),
      loanHistory: parseLoans(data),
      payrollHistory: payrollSchema.array().parse(rows("accounting_payroll_runs")),
    },
  };
}
export async function packageCheck(data: Record<string, string>, start: string, end: string) {
  const p = buildReports(
    packageInput(data),
    reportDates(start, end),
    JSON.parse(data.accounting_change_history ?? "[]").length,
  );
  const xlsx = await excelFile(p),
    csv = csvBundle(p),
    pdf = await summaryPdf(p);
  const sheets = Object.keys(unzipSync(xlsx)).filter((k) => k.startsWith("xl/worksheets/sheet")).length;
  const files = Object.keys(unzipSync(csv)).filter((k) => k.endsWith(".csv")).length;
  if (sheets !== p.tables.length || files !== sheets || !pdf.toString("ascii", 0, 5).startsWith("%PDF-"))
    throw Error("Incomplete export");
  return {
    start,
    end,
    sha256: p.digest,
    bytes: [xlsx.length, csv.length, pdf.length],
    sheets,
    files,
    counts: p.tables.map((t) => [t.name, t.rows.length]),
    assets: p.register.status,
    unallocatedCash: p.cash.unclassified,
    cashDifference: p.cash.opening + p.cash.movement - p.cash.closing,
    sheetDifference: p.balance.difference,
    months: p.reviews.length,
    verified: p.signed,
  };
}
if (process.argv[1]?.endsWith("/package-check.ts")) {
  const [start, end] = process.argv.slice(2);
  reportDates(start, end);
  Promise.resolve()
    .then(() => packageCheck(capture().data, start, end))
    .then((summary) => console.log(JSON.stringify(summary)))
    .catch((e) => {
      console.error("No verified package", e instanceof Error ? e.name : "Error");
      process.exitCode = 1;
    });
}
