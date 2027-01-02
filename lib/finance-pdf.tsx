import { Document, Page, Text, View, renderToBuffer } from "@react-pdf/renderer";
import type { Reports } from "./finance-package";
import { money } from "./finance-display";
import type { Table } from "./finance-report-tables";

const ink = "#162E34",
  green = "#065E58",
  pale = "#E1F2ED";
const pages: [string, number[], number[]][] = [
  ["Scope", [0, 1], [23, 77]],
  ["Profit and loss", [0, 1, 2], [23, 53, 24]],
  ["Balance sheet", [0, 1, 2], [23, 53, 24]],
  ["Cash flow", [0, 1], [65, 35]],
  ["Trial balance", [0, 2, 3, 4, 5, 6, 7], [28, 12, 12, 12, 12, 12, 12]],
  ["Monthly close", [0, 1, 2, 3, 4], [16, 34, 18, 14, 18]],
  ["Payroll", [0, 1, 2, 3, 4, 5], [11, 31, 15, 16, 16, 11]],
  ["Loan balances", [0, 1, 2, 4, 7, 9, 10], [10, 25, 11, 14, 14, 13, 13]],
  ["Asset tie out", [0, 1, 2, 3], [40, 20, 20, 20]],
];
function printable(s: string) {
  // Built-in WinAnsi fonts. The export still includes exact Unicode in the data files.
  return s.replace(/[^\u0020-\u007e\u00a0-\u00ff]/gu, "?").replace(/(\S{24})(?=\S)/g, "$1 ");
}
function ReportPage({ t, cols, widths, p }: { t: Table; cols: number[]; widths: number[]; p: Reports }) {
  const wide = cols.length > 5;
  const row = (r: Table["rows"][number], i: number) => {
    const header = i < 0,
      emphasized = t.emphasis.includes(i);
    return (
      <View
        key={i}
        wrap={false}
        style={{
          flexDirection: "row",
          alignItems: "center",
          backgroundColor: header ? green : emphasized ? pale : i % 2 ? "#F3F7F7" : "white",
          paddingVertical: 5,
        }}
      >
        {cols.map((c, n) => {
          const v = r[c];
          return (
            <Text
              key={c}
              style={{
                width: widths[n] + "%",
                paddingHorizontal: 5,
                textAlign: t.money.includes(c) ? "right" : "left",
                color: header ? "#FFFFFF" : emphasized ? green : ink,
                fontFamily: header || emphasized ? "Helvetica-Bold" : "Helvetica",
                fontSize: wide ? 8 : 9,
                lineHeight: 1.35,
              }}
            >
              {typeof v === "number" ? money(v) : printable(v ?? "")}
            </Text>
          );
        })}
      </View>
    );
  };
  return (
    <Page
      size="LETTER"
      orientation={wide ? "landscape" : "portrait"}
      style={{
        fontFamily: "Helvetica",
        paddingTop: 34,
        paddingBottom: 50,
        paddingHorizontal: 34,
        color: ink,
      }}
      wrap
    >
      <View fixed>
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            color: green,
            fontFamily: "Helvetica-Bold",
            fontSize: 10,
          }}
        >
          <Text>SOUTHERN SMILES</Text>
          <Text>PRIVATE / ACCOUNTANT REVIEW</Text>
        </View>
        <Text style={{ fontFamily: "Helvetica-Bold", fontSize: 21, marginTop: 15, marginBottom: 5 }}>
          {t.name}
        </Text>
        <Text style={{ fontSize: 9, color: "#435F65", marginBottom: 14 }}>
          {p.dates.from} to {p.dates.through} USD As recorded {p.signed} of {p.reviews.length} Board months
          verified and signed {p.imported.length} imported
        </Text>
        {row(t.columns, -1)}
      </View>
      {t.rows.map(row)}
      {!t.rows.length && (
        <Text style={{ fontSize: 10, marginTop: 10 }}>
          No Board records for this section in the selected period.
        </Text>
      )}
      {t.name === "Cash flow" && (
        <Text style={{ fontSize: 9, lineHeight: 1.5, marginTop: 15 }}>
          Deposit accounts only. Internal transfers excluded. Card settlement is operating unless linked to
          financing. Review includes {p.cash.unclassified} entries awaiting classification, even when they net
          to zero.
        </Text>
      )}
      {t.name === "Asset tie out" && (
        <Text style={{ fontSize: 9, marginTop: 12 }}>
          {p.register.status}. Amounts do not post depreciation.
        </Text>
      )}
      <View
        fixed
        style={{
          position: "absolute",
          bottom: 23,
          left: 34,
          right: 34,
          borderTopWidth: 1,
          borderTopColor: "#CDDADC",
          paddingTop: 7,
          flexDirection: "row",
          justifyContent: "space-between",
          fontSize: 8,
          color: "#435F65",
        }}
      >
        <Text>
          Working papers / Revision {p.revision} / {p.digest.slice(0, 16)} / See the data files for full
          detail
        </Text>
        <Text render={({ pageNumber, totalPages }) => pageNumber + " / " + totalPages} />
      </View>
    </Page>
  );
}
export function summaryPdf(p: Reports) {
  return renderToBuffer(
    <Document
      title={"Southern Smiles | " + p.dates.from + " to " + p.dates.through}
      author="Southern Smiles"
      subject="Private financial working papers"
    >
      {pages.map(([name, cols, widths]) => (
        <ReportPage key={name} p={p} t={p.tables.find((t) => t.name === name)!} cols={cols} widths={widths} />
      ))}
    </Document>,
  );
}
