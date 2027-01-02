import { accountClass, sumCents, type statements } from "./finance-statements";
import type { cashStatement } from "./finance-cash-statement";
import type { assetWorkpaper } from "./finance-assets";
import { categories } from "./adjustment-fields";
import type { SavedAdjustment } from "./finance-adjustments";

export type ReportCell = string | number | null;
export type Table = {
  name: string;
  columns: string[];
  rows: ReportCell[][];
  money: number[];
  emphasis: number[];
};
export function table(
  name: string,
  columns: string[],
  rows: ReportCell[][],
  money: number[] = [],
  emphasis: number[] = [],
): Table {
  if (name.length > 31 || /[\\/:*?\[\]]/.test(name) || !columns.length) throw Error("Invalid worksheet");
  for (const row of rows) {
    if (row.length !== columns.length) throw Error("Incomplete row in " + name);
    row.forEach((v, i) => {
      if (v === null) return;
      if (
        money.includes(i)
          ? typeof v !== "number" || !Number.isSafeInteger(v) || Math.abs(v) > 999999999999999
          : typeof v !== "string" || v.length > 32767
      )
        throw Error("Unsafe cell in " + name);
    });
  }
  return { name, columns, rows, money, emphasis };
}
type Report = ReturnType<typeof statements>;
const debit = (v: number) => Math.max(0, v);
const credit = (v: number) => Math.max(0, -v);
export function financialTables(report: Report, cash: ReturnType<typeof cashStatement>, annual: Report) {
  const { profit, balance, extract } = report;
  const accounts = [...extract.account_activity].sort(
    (a, b) => a.account_name.localeCompare(b.account_name) || a.account_key.localeCompare(b.account_key),
  );
  const pl: ReportCell[][] = [],
    bs: ReportCell[][] = [],
    plTotals: number[] = [],
    bsTotals: number[] = [];
  for (const type of ["income", "expense"] as const) {
    const revenue = type === "income";
    for (const a of accounts.filter(
      (a) => accountClass(a.account_type) === type && (a.period_debit_cents || a.period_credit_cents),
    )) {
      pl.push([
        a.account_type,
        a.account_name,
        (revenue ? -1 : 1) * (a.period_debit_cents - a.period_credit_cents),
        a.account_key,
      ]);
    }
    plTotals.push(pl.length);
    pl.push(["Total", revenue ? "Revenue" : "Expenses", revenue ? profit.revenue : profit.expenses, null]);
  }
  plTotals.push(pl.length);
  pl.push(["Result", "Net income", profit.net, null]);
  for (const type of ["asset", "liability", "equity"] as const) {
    for (const a of accounts.filter((a) => accountClass(a.account_type) === type && a.closing_net_cents)) {
      bs.push([
        a.account_type,
        a.account_name,
        (type === "asset" ? 1 : -1) * a.closing_net_cents,
        a.account_key,
      ]);
    }
    if (type === "equity")
      bs.push(
        ["Equity", "Prior earnings not closed to equity", balance.carriedEarnings, null],
        ["Equity", "Current year earnings", balance.currentEarnings, null],
      );
    bsTotals.push(bs.length);
    bs.push([
      "Total",
      type === "asset" ? "Assets" : type === "liability" ? "Liabilities" : "Equity",
      type === "asset" ? balance.assets : type === "liability" ? balance.liabilities : balance.equity,
      null,
    ]);
  }
  bsTotals.push(bs.length, bs.length + 1);
  bs.push(
    ["Total", "Liabilities and equity", sumCents([balance.liabilities, balance.equity]), null],
    ["Control", "Difference", balance.difference, null],
  );
  const gl: ReportCell[][] = [],
    trial: ReportCell[][] = [],
    raw: ReportCell[][] = [];
  const byAccount = new Map<string, typeof extract.journal>();
  for (const l of extract.journal) {
    const group = byAccount.get(l.account_key) ?? [];
    group.push(l);
    byAccount.set(l.account_key, group);
  }
  // The source journals do not manufacture year-end closing entries. Show the
  // unclosed activity as well as a Jan 1 presentation roll into earned equity.
  const prior = balance.carriedEarnings;
  const yearOpening = new Map(
    annual.extract.account_activity.map((a) => [a.account_key, a.opening_net_cents]),
  );
  for (const a of accounts) {
    const key = a.account_key,
      name = a.account_name,
      kind = accountClass(a.account_type);
    const open = a.opening_net_cents,
      end = a.closing_net_cents;
    const amounts = (first: number, last: number) => [
      name,
      a.account_type,
      debit(first),
      credit(first),
      a.period_debit_cents,
      a.period_credit_cents,
      debit(last),
      credit(last),
      key,
    ];
    raw.push(amounts(open, end));
    const roll = kind === "income" || kind === "expense" ? (yearOpening.get(key) ?? 0) : 0;
    trial.push(amounts(open - roll, end - roll));
    let running = open;
    gl.push([name, null, "Opening", null, null, running, key, null]);
    for (const l of byAccount.get(key) ?? []) {
      running = sumCents([running, l.debit_cents, -l.credit_cents]);
      gl.push([name, l.date, l.entry_id, l.debit_cents, l.credit_cents, running, key, l.line_id]);
    }
    if (running !== end) throw Error("General ledger does not tie");
    gl.push([name, null, "Closing", null, null, running, key, null]);
  }
  if (prior)
    trial.push([
      "Unclosed prior earnings",
      "Equity",
      debit(-prior),
      credit(-prior),
      0,
      0,
      debit(-prior),
      credit(-prior),
      "Presentation only",
    ]);
  function tb(name: string, rows: ReportCell[][]) {
    const totals = [2, 3, 4, 5, 6, 7].map((i) => sumCents(rows.map((r) => r[i] as number)));
    if ([0, 2, 4].some((i) => totals[i] !== totals[i + 1])) throw Error("Trial balance does not tie");
    return table(
      name,
      [
        "Account",
        "Type",
        "Opening DR",
        "Opening CR",
        "Period DR",
        "Period CR",
        "Closing DR",
        "Closing CR",
        "Account key",
      ],
      [...rows, ["Totals", null, ...totals, null]],
      [2, 3, 4, 5, 6, 7],
      [rows.length],
    );
  }
  return [
    table("Profit and loss", ["Type", "Account", "Period", "Account key"], pl, [2], plTotals),
    table("Balance sheet", ["Type", "Account", "Closing", "Account key"], bs, [2], bsTotals),
    table(
      "Cash flow",
      ["Classification", "USD"],
      [
        ["Opening deposits", cash.opening],
        ...cash.categories.map((c) => [c.name, c.total]),
        ["Net change", cash.movement],
        ["Closing deposits", cash.closing],
      ],
      [1],
      [0, 5, 6],
    ),
    tb("Trial balance", trial),
    tb("Unclosed trial", raw),
    table(
      "General ledger",
      ["Account", "Date", "Journal", "Debit", "Credit", "Running DR less CR", "Account key", "Line ID"],
      gl,
      [3, 4, 5],
    ),
    table(
      "Journals",
      ["Date", "Journal", "Account", "Debit", "Credit", "Source", "Account key", "Line ID", "Source ID"],
      extract.journal.map((l) => [
        l.date,
        l.entry_id,
        l.account_name,
        l.debit_cents,
        l.credit_cents,
        l.source_type,
        l.account_key,
        l.line_id,
        l.source_transaction_id,
      ]),
      [3, 4],
    ),
    table(
      "Cash activity",
      ["Date", "Section", "Account", "Inflow less outflow", "Journal"],
      cash.activity.map((r) => [r.date, r.section, r.label, r.amount, r.id]),
      [3],
    ),
    table(
      "Owner equity",
      ["Date", "Account", "Movement", "Credit less debit", "Journal", "Account key"],
      extract.journal
        .filter((l) => accountClass(l.account_type) === "equity")
        .map((l) => [
          l.date,
          l.account_name,
          /contribut|paid.in|capital invest/i.test(l.account_name)
            ? "Contribution"
            : /distribut|draw/i.test(l.account_name)
              ? "Distribution"
              : "Other equity",
          l.credit_cents - l.debit_cents,
          l.entry_id,
          l.account_key,
        ]),
      [3],
    ),
  ];
}
export function workpaperTables(
  report: Report,
  assets: ReturnType<typeof assetWorkpaper>,
  adjustments: SavedAdjustment[],
  docs: Map<string, string>,
) {
  const { extract } = report;
  const activity = extract.journal.filter(
    (l) =>
      l.account_type.toLowerCase() === "fixed assets" || /depreciation|amortization/i.test(l.account_name),
  );
  const assetRows = assets.latest.map((a) => [
    a.asset_code,
    a.asset_name,
    a.as_of,
    a.in_service,
    a.disposed_on,
    a.cost_cents,
    a.accumulated_cents,
    a.cost_cents - a.accumulated_cents,
    a.ytd_expense_cents,
    a.method,
    a.reference,
    a.ledger_key,
    a.id,
  ]);
  const compare = [...assets.totals, ...assets.differences];
  return [
    table(
      "Adjustments",
      [
        "Effective",
        "Reference",
        "Category",
        "Status",
        "Total debit",
        "Approved",
        "Journal",
        "Reverses",
        "Document SHA256",
        "ID",
      ],
      adjustments.map((a) => [
        a.effective_date,
        a.reference,
        categories[a.category],
        a.status,
        sumCents(a.lines.map((l) => l.debit)),
        a.approved_at,
        a.journal_entry_id,
        a.reverses_id,
        docs.get(a.id) ?? null,
        a.id,
      ]),
      [4],
    ),
    table(
      "Asset register",
      [
        "Code",
        "Asset",
        "As of",
        "In service",
        "Disposed",
        "Cost",
        "Accumulated",
        "Net before disposal",
        "Source YTD",
        "Method",
        "Reference",
        "Account key",
        "Record",
      ],
      assetRows,
      [5, 6, 7, 8],
    ),
    table(
      "Asset tie out",
      ["Measure", "Ledger", "Register", "Ledger less register", "Account key"],
      compare.map((a) => [
        a.name,
        a.ledger,
        assets.latest.length ? a.listed : null,
        assets.latest.length ? sumCents([a.ledger, -a.listed]) : null,
        "key" in a ? String(a.key) : null,
      ]),
      [1, 2, 3],
      [0, 1, 2],
    ),
    table(
      "Asset activity",
      ["Date", "Account", "Debit", "Credit", "Journal", "Account key"],
      activity.map((l) => [l.date, l.account_name, l.debit_cents, l.credit_cents, l.entry_id, l.account_key]),
      [2, 3],
    ),
  ];
}
