import { createHash } from "node:crypto";
import { strToU8, zipSync } from "fflate";
import writeXlsxFile, { type CellObject, type Row } from "write-excel-file/node";
import type { Reports } from "./finance-package";
import type { ReportCell, Table } from "./finance-report-tables";

const amount = "#,##0.00;[Red](#,##0.00);0.00";
const width = (t: Table, i: number) => {
  if (t.money.includes(i)) return 21;
  const label = t.columns[i];
  if (t.name === "Scope") return i ? 92 : 25;
  if (/detail|issues|review|evidence|reference/i.test(label)) return 48;
  if (/sha256|fingerprint/i.test(label)) return 68;
  if (/period|date|month|status|as of|disposed/i.test(label)) return 21;
  if (/account key/i.test(label)) return 55;
  if (/account|journal|source|asset|code|component|control|ID|classification|measure/i.test(label)) return 42;
  return Math.max(20, label.length + 3);
};
function cell(value: ReportCell, bold: boolean, shaded: boolean, header = false): CellObject {
  const style: CellObject = {
    textColor: header ? "#FFFFFF" : bold ? "#035953" : "#1B333A",
    backgroundColor: header ? "#075D58" : bold ? "#DBF1EB" : shaded ? "#F0F6F7" : "#FFFFFF",
    fontWeight: header || bold ? "bold" : undefined,
    fontSize: 10,
    alignVertical: "center",
    height: header ? 26 : undefined,
  };
  if (typeof value === "number")
    return { ...style, type: Number, value: value / 100, format: amount, align: "right" };
  return { ...style, type: String, value: value ?? "", wrap: true };
}
export async function excelFile(p: Reports) {
  const sheets = p.tables.map((t) => {
    if (t.rows.length >= 1048576) throw Error("Use a smaller report period");
    const header: Row = t.columns.map((v) => cell(v, false, false, true));
    const data: Row[] = [
      header,
      ...t.rows.map((r, i) => r.map((v) => cell(v, t.emphasis.includes(i), i % 2 === 1))),
    ];
    return {
      sheet: t.name,
      data,
      showGridLines: false,
      orientation: "landscape" as const,
      stickyRowsCount: 1,
      autoFilter:
        t.rows.length > 0 && t.emphasis.length === 0 && t.name !== "Scope"
          ? { from: { row: 1, column: 1 }, to: { row: data.length, column: t.columns.length } }
          : undefined,
      columns: t.columns.map((_, i) => ({ width: width(t, i) })),
    };
  });
  return writeXlsxFile(sheets).toBuffer();
}
// Quotes keep commas and line breaks in one cell, not formulas. Preserve signed
// money as numbers and escape Excel control prefixes on text before quoting.
function csvValue(v: ReportCell) {
  if (v === null) return '""';
  if (typeof v === "number") return (v / 100).toFixed(2);
  const safe =
    /^[\s\u0000-\u001f\u007f-\u009f\u200B-\u200F]*[=+@\-＝＋＠－]/u.test(v) || /^[\r\n\t]/.test(v)
      ? "'" + v
      : v;
  return '"' + safe.replaceAll('"', '""') + '"';
}
export function csvBundle(p: Reports) {
  const files: Record<string, Uint8Array> = {};
  const inventory = p.tables.map((t, i) => {
    const name = String(i + 1).padStart(2, "0") + "-" + t.name.toLowerCase().replaceAll(" ", "-") + ".csv";
    const bytes = strToU8(
      "\uFEFF" + [t.columns, ...t.rows].map((row) => row.map(csvValue).join(",")).join("\r\n") + "\r\n",
    );
    files[name] = bytes;
    return {
      name,
      records: t.rows.length,
      bytes: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  });
  files["manifest.json"] = strToU8(
    JSON.stringify(
      {
        schema: 1,
        practice: "Southern Smiles",
        basis: "as recorded",
        currency: "USD",
        ...p.dates,
        revision: p.revision,
        report_sha256: p.digest,
        inventory,
      },
      null,
      2,
    ),
  );
  return zipSync(files, { level: 6 });
}
