import { capture } from "./source";
import { buildReports, reportDates } from "../../lib/finance-package";
import { packageInput } from "./snapshot-input";
export { packageInput } from "./snapshot-input";
import { excelFile, csvBundle } from "../../lib/finance-download";
import { summaryPdf } from "../../lib/finance-pdf";
import { unzipSync } from "fflate";

export async function packageCheck(
  data: Record<string, string>,
  start: string,
  end: string,
  states?: import("./source").Source["connectionStates"],
) {
  const p = buildReports(
    packageInput(data, states),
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
    .then(() => {
      const s = capture();
      return packageCheck(s.data, start, end, s.connectionStates);
    })
    .then((summary) => console.log(JSON.stringify(summary)))
    .catch((e) => {
      console.error("No verified package", e instanceof Error ? e.name : "Error");
      process.exitCode = 1;
    });
}
