import { z } from "zod";
import { OWNER_BANK_PRACTICE } from "./owner-bank-stats";
import { fingerprint, inspectLedger, type FinanceInput } from "./finance-integrity";
import { effectiveLedger, statements, accountClass, sumCents } from "./finance-statements";
import { boundaries } from "./monthly-close";
import { lastClosedMonth } from "./practice-close";
import { compareMonth, type EvidenceRecords } from "./practice-evidence";
import { cashStatement, isTaxHolding } from "./finance-cash-statement";
import { money } from "./finance-display";
import { assetWorkpaper, isContra, type AssetRecord } from "./finance-assets";
import { table, financialTables, workpaperTables } from "./finance-report-tables";
import { controlTables, type MonthEvidence } from "./finance-evidence-tables";
import { savedAdjustment, type SavedAdjustment } from "./finance-adjustments";

export const docSchema = z.object({
  practice_id: z.literal(OWNER_BANK_PRACTICE),
  adjustment_id: z.uuid(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export type PackageInput = {
  input: FinanceInput;
  evidence: EvidenceRecords;
  assets: AssetRecord[];
  adjustments: SavedAdjustment[];
  docs: z.infer<typeof docSchema>[];
};
export function reportDates(start: string, end: string, latest = lastClosedMonth()) {
  const from = boundaries(start).first,
    through = boundaries(end).closing;
  if (start < "2026-01" || start > end || end > latest || start.slice(0, 4) !== end.slice(0, 4))
    throw Error("Select completed months within one calendar year");
  return { start, end, from, through };
}
export function buildReports(
  { input, evidence, assets, adjustments, docs }: PackageInput,
  dates: ReturnType<typeof reportDates>,
  revision: number,
) {
  const { from, through, start, end } = dates;
  if (input.ledger.practiceId !== OWNER_BANK_PRACTICE || !Number.isSafeInteger(revision) || revision < 0)
    throw Error("Practice books required");
  if (!input.sources.some((b) => b.is_active)) throw Error("No validated opening source");
  const { report } = inspectLedger(input, from, through);
  const source = effectiveLedger(input.ledger, input.sources);
  const january = from.slice(0, 4) + "-01-01";
  const annual = from === january ? report : statements(source, january, through);
  const history = savedAdjustment.array().parse(adjustments);
  if (history.some((a) => a.practice_id !== OWNER_BANK_PRACTICE)) throw Error("Invalid adjustment scope");
  const period = history.filter((a) => a.effective_date >= from && a.effective_date <= through);
  const references = new Map(
    docSchema
      .array()
      .parse(docs)
      .map((d) => [d.adjustment_id, d.sha256]),
  );
  for (const a of period) {
    if (a.status !== "posted") continue;
    const actual = report.extract.journal.filter((l) => l.entry_id === a.journal_entry_id);
    const expected = a.lines.map((l) => ["bookkeeping:" + l.account, l.debit, l.credit].join("/")).sort();
    if (
      a.id !== a.journal_entry_id ||
      actual.some((l) => l.date !== a.effective_date) ||
      fingerprint(expected) !==
        fingerprint(actual.map((l) => [l.account_key, l.debit_cents, l.credit_cents].join("/")).sort())
    )
      throw Error("Adjustment does not match posted journal");
  }
  const imported: string[] = [],
    reviews: MonthEvidence[] = [];
  for (let p = start; p <= end; p = boundaries(p).next.slice(0, 7)) {
    if (p + "-01" <= source.baseline!.through) imported.push(p);
    else reviews.push(compareMonth(input, p, evidence));
  }
  const { loanHistory } = evidence;
  for (const rows of [loanHistory.loans, loanHistory.reviews, loanHistory.scheduled, loanHistory.payments])
    if (rows.some((r) => r.practice_id !== OWNER_BANK_PRACTICE)) throw Error("Invalid loan evidence");
  const debt = loanHistory.loans.flatMap((l) => [
    "bookkeeping:" + l.bookkeeping_account_id,
    ...(l.linked_financial_account_id ? ["financial:" + l.linked_financial_account_id] : []),
  ]);
  const cash = cashStatement(report.extract, debt);
  const dep = sumCents(
    annual.extract.account_activity
      .filter((a) => accountClass(a.account_type) === "expense" && /depreciation/i.test(a.account_name))
      .map((a) => a.period_debit_cents - a.period_credit_cents),
  );
  const register = assetWorkpaper(assets, report, dep);
  const accounts = source.ledger.bookkeepingAccounts
    .filter((a) => a.account_type === "Fixed Assets" && !isContra(a.name))
    .map((a) => ({
      key: "bookkeeping:" + a.id,
      name: a.name,
      source: a.id.startsWith("qb:") ? "Imported" : "Board",
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
  const signed = reviews.filter((m) => m.closed).length,
    unposted = period.filter((a) => a.status === "draft" || a.status === "approved").length;
  const holding = sumCents(
    report.extract.account_activity.filter(isTaxHolding).map((a) => a.closing_net_cents),
  );
  const notes = [
    ["Entity", "Southern Smiles | Private CPA working papers. No tax filing or basis conversion."],
    ["Period", from + " to " + through + " | USD | As recorded | Revision " + revision],
    [
      "Source",
      source.baseline!.from +
        " to " +
        source.baseline!.through +
        " imported, then posted Board entries. Opening included once.",
    ],
    ["Source SHA256", source.baseline!.source],
    [
      "Close",
      signed +
        " of " +
        reviews.length +
        " Board months signed with matching evidence; " +
        imported.length +
        " imported months without Board sign-off.",
    ],
    [
      "Journal scope",
      report.extract.excluded_nonposted_entries +
        " nonposted journals excluded. " +
        unposted +
        " draft or approved adjustments not yet posted.",
    ],
    [
      "Trial balance",
      "Prior P&L carried to equity for presentation. Unclosed trial and general ledger keep original accounts. DR positive.",
    ],
    [
      "Cash flow",
      "Deposits only; account-based classification. Card repayments are operating unless mapped to debt. No noncash purchases.",
    ],
    [
      "Tax clearing",
      "QuickBooks holding transfers: operating funding only. Closing asset " +
        money(holding) +
        ". Verify separately; do not net with payroll liabilities.",
    ],
    [
      "Review",
      cash.unclassified +
        " cash entries require classification. Account names and unverified allocations need CPA review.",
    ],
    [
      "Loan schedule",
      "Future source schedule, not projected payments. See activity for actuals and provisional allocations. Modified schedules superseded.",
    ],
    [
      "Assets",
      register.status +
        ". Book amounts as posted. Register based on latest source per code through period end. " +
        register.stale +
        " stale.",
    ],
    [
      "Evidence",
      "Payroll and debt controls cover Board months only. Blank = not supplied or not applicable. Bank funding is not tax remittance proof.",
    ],
    [
      "Privacy",
      "Transaction descriptions, notes and original PDFs omitted. Share only via approved secure channel.",
    ],
    [
      "Accounting review",
      "Confirm handoff, year-end entries, owner allocations and reporting basis with CPA. Not a certification of completeness.",
    ],
  ];
  const tables = [
    table("Scope", ["Item", "Detail"], notes),
    ...financialTables(report, cash, annual),
    ...workpaperTables(report, register, period, references),
    ...controlTables(reviews, imported, loanHistory, through),
  ];
  if (new Set(tables.map((t) => t.name)).size !== tables.length) throw Error("Repeated worksheet");
  const digest = fingerprint({ schema: 1, revision, dates, tables });
  return {
    dates,
    revision,
    digest,
    tables,
    accounts,
    register,
    profit: report.profit,
    balance: report.balance,
    cash,
    notes,
    reviews,
    signed,
    imported,
    unposted,
  };
}
export type Reports = ReturnType<typeof buildReports>;
