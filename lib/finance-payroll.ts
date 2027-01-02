import { z } from "zod";
import { buildAccountantPackage } from "./accountant-package";
import { isAdpTaxFunding } from "./adp-close";
import { boundaries } from "./monthly-close";
import { OWNER_BANK_PRACTICE } from "./owner-bank-stats";
import { fingerprint, validateScope, type FinanceInput } from "./finance-integrity";
import { accountClass, effectiveLedger, sumCents as sum } from "./finance-statements";
import { payKeys, payrollFields, type PayrollTotals, type PayrollKey } from "./finance-payroll-fields";
import type { Control } from "./practice-close";

const cents = z.number().int().nonnegative().max(99999999999999);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const payrollTotalsSchema = z.strictObject(
  Object.fromEntries(payKeys.map((k) => [k, cents])) as Record<PayrollKey, typeof cents>,
);
export const payrollSchema = z.object({
  id: z.uuid(),
  practice_id: z.literal(OWNER_BANK_PRACTICE),
  period: z.string(),
  reference: z.string().trim().min(5).max(240),
  report_digest: digest.nullable(),
  totals: payrollTotalsSchema,
  bank_fingerprint: digest,
  notes: z.string().trim().min(5).max(500),
  created_at: z.string(),
  created_by: z.uuid(),
});
export type PayrollReview = z.infer<typeof payrollSchema>;
type Role =
  | "gross"
  | "employer"
  | "benefits"
  | "taxDue"
  | "benefitsDue"
  | "netDue"
  | "fees"
  | "premium"
  | "unknown";
function payrollRole(name: string): Role | null {
  name = name.replace(/^\d{4}\s+/, "");
  if (
    /^(?:Payroll expenses:(?:Wages(?: & Salaries)?|(?:6110 )?Assistant Payroll|(?:6105 )?Admin (?:Staff )?Payroll|Officers' salaries.*)|Hygienist Payroll|Salary)$/i.test(
      name,
    )
  )
    return "gross";
  if (/^Payroll expenses:Taxes$/i.test(name)) return "employer";
  if (/^Payroll expenses:Employee Benefits$/i.test(name)) return "benefits";
  if (/^Payroll Taxes$|^Payroll Liabilities:.*(?:Tax|Unemployment)/i.test(name)) return "taxDue";
  if (/^Direct Deposit Payable$/i.test(name)) return "netDue";
  if (/^Payroll Liabilities:.*(?:Contribution|401|Benefit|Insurance)|^Benefits Payable$/i.test(name))
    return "benefitsDue";
  if (name === "Payroll Service Fees") return "fees";
  if (/^Worker'?s Comp$/i.test(name)) return "premium";
  if (/payroll|\b401\(?k/i.test(name)) return "unknown";
  return null;
}
export function payrollEquations(t: PayrollTotals) {
  return sum([t.withheld, t.employeeBenefits, t.direct, t.paper]) === t.gross;
}
export function payrollCheck(input: FinanceInput, period: string, history: PayrollReview[]) {
  validateScope(input);
  if (
    input.ledger.practiceId !== OWNER_BANK_PRACTICE ||
    history.some((r) => r.practice_id !== OWNER_BANK_PRACTICE)
  )
    throw Error("Practice only");
  const { first, closing } = boundaries(period);
  const { ledger } = effectiveLedger(input.ledger, input.sources);
  const { account_activity: activity, journal } = buildAccountantPackage({
    ...ledger,
    from: first,
    through: closing,
  });
  const errors = new Set<string>();
  const totals = Object.fromEntries(payKeys.map((k) => [k, 0])) as PayrollTotals;
  const add = (k: PayrollKey, n: number) => {
    totals[k] = sum([totals[k], n]);
  };
  const buckets = (kind: Role) => activity.filter((a) => payrollRole(a.account_name) === kind);
  const balance = (kind: Role) => ({
    opening: sum(buckets(kind).map((a) => -a.opening_net_cents)),
    added: sum(buckets(kind).map((a) => a.period_credit_cents)),
    released: sum(buckets(kind).map((a) => a.period_debit_cents)),
    closing: sum(buckets(kind).map((a) => -a.closing_net_cents)),
  });
  const liabilities = {
    taxes: balance("taxDue"),
    direct: balance("netDue"),
    benefits: balance("benefitsDue"),
  };
  const carried = activity
    .filter((a) => payrollRole(a.account_name)?.endsWith("Due") && a.closing_net_cents)
    .map((a) => ({
      account: a.account_name,
      source: a.account_key.startsWith("bookkeeping:qb:") ? "Handoff" : "Board",
      balance: -a.closing_net_cents,
    }));
  const expense = (role: Role) => sum(buckets(role).map((a) => a.period_debit_cents - a.period_credit_cents));
  for (const a of activity) {
    const role = payrollRole(a.account_name);
    if (!role || (!a.closing_net_cents && !a.period_debit_cents && !a.period_credit_cents)) continue;
    if (
      role === "unknown" ||
      accountClass(a.account_type) !== (role.endsWith("Due") ? "liability" : "expense")
    )
      errors.add("Unmapped payroll account: " + a.account_name);
    if (role.endsWith("Due") && a.closing_net_cents > 0) errors.add("Debit balance: " + a.account_name);
  }
  Object.assign(totals, {
    gross: expense("gross"),
    employer: expense("employer"),
    employerBenefits: expense("benefits"),
    direct: liabilities.direct.added,
    withheld: sum([liabilities.taxes.added, -expense("employer")]),
    employeeBenefits: sum([liabilities.benefits.added, -expense("benefits")]),
    taxesDue: liabilities.taxes.closing,
    netDue: liabilities.direct.closing,
    benefitsDue: liabilities.benefits.closing,
  });
  const entries = new Map<string, typeof journal>();
  for (const l of journal) {
    const group = entries.get(l.entry_id) ?? [];
    group.push(l);
    entries.set(l.entry_id, group);
  }
  const rails = new Map<string, string[]>();
  for (const l of input.links)
    if (entries.has(l.journal_entry_id)) {
      const ids = rails.get(l.financial_transaction_id) ?? [];
      ids.push(l.journal_entry_id);
      rails.set(l.financial_transaction_id, ids);
    }
  const seen = new Set<string>();
  const cash: { date: string; kind: PayrollKey; cents: number; id: string; entry: string }[] = [];
  for (const t of input.transactions) {
    if (
      t.is_removed ||
      !t.transaction_date.startsWith(period + "-") ||
      !input.accounts.some((a) => a.included_in_bookkeeping && a.id === t.account_id)
    )
      continue;
    const desc = [t.name, t.original_description, t.merchant_name, t.counterparty_name].join(" ");
    const adp = /\bADP\b/i.test(desc);
    const links = rails.get(t.id) ?? [];
    const lines = entries.get(links[0]) ?? [];
    if (
      !adp &&
      !lines.some((l) => {
        const role = payrollRole(l.account_name);
        return role && role !== "premium" && role !== "benefits";
      })
    )
      continue;
    const problems =
      t.pending ||
      t.amount_cents <= 0 ||
      t.currency_code !== "USD" ||
      /revers|refund|return/i.test(desc) ||
      links.length !== 1 ||
      seen.has(links[0]) ||
      lines.filter((l) => l.account_key === "financial:" + t.account_id && l.credit_cents === t.amount_cents)
        .length !== 1;
    if (problems) {
      errors.add("Unsettled, ambiguous or unlinked payroll movement on " + t.transaction_date);
      continue;
    }
    seen.add(links[0]);
    const matches = (role: Role) =>
      sum(
        lines.filter((l) => payrollRole(l.account_name) === role).map((l) => l.debit_cents - l.credit_cents),
      ) === t.amount_cents;
    let kind: PayrollKey | null = null;
    if (isAdpTaxFunding(desc)) {
      const clearance =
        lines.length === 2 &&
        lines[0].source_type === "bank_transaction" &&
        lines[0].source_transaction_id === t.id &&
        lines[0].date === t.transaction_date &&
        lines.some(
          (l) =>
            l.account_name === "Payroll Taxes" &&
            l.account_type === "Other Current Liabilities" &&
            l.debit_cents === t.amount_cents,
        );
      if (matches("taxDue") && (t.transaction_date < "2027-01-01" || clearance)) kind = "taxesPaid";
    } else if (/\bADP\s+PAYROLL FEES\b/i.test(desc)) kind = matches("fees") ? "fees" : null;
    else if (/\bADP\s+EEPAY\b/i.test(desc))
      kind = matches("netDue") ? "directPaid" : matches("premium") ? "comp" : null;
    else if (!adp && /\bINTUIT\b/i.test(desc) && matches("netDue")) kind = "directPaid";
    else if (!adp && /\bINTUIT\b/i.test(desc) && matches("fees")) kind = "fees";
    else if (matches("benefitsDue")) kind = "benefitsPaid";
    else if (!adp && matches("taxDue")) kind = "taxesPaid";
    else if (
      !adp &&
      lines.some((l) => payrollRole(l.account_name) === "gross" && l.debit_cents >= t.amount_cents)
    )
      kind = "paper";
    if (!kind) {
      errors.add("Verify payroll account and split on " + t.transaction_date);
      continue;
    }
    add(kind, t.amount_cents);
    cash.push({ date: t.transaction_date, kind, cents: t.amount_cents, id: t.id, entry: links[0] });
  }
  if (expense("fees") !== totals.fees) errors.add("Service fees differ from bank funding");
  if (liabilities.direct.released !== totals.directPaid)
    errors.add("Direct deposit clearance differs from withdrawals");
  if (liabilities.taxes.released !== totals.taxesPaid)
    errors.add("Payroll tax clearance differs from withdrawals");
  if (liabilities.benefits.released !== totals.benefitsPaid)
    errors.add("Benefits clearance differs from withdrawals");
  if (!payrollEquations(totals)) errors.add("Gross wages do not match net pay, withholding and deductions");
  if (payKeys.some((k) => totals[k] < 0)) errors.add("Negative payroll component needs verification");
  cash.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const bankFingerprint = fingerprint([
    period,
    totals,
    liabilities,
    carried,
    cash,
    journal
      .filter((l) => payrollRole(l.account_name))
      .map((l) => [l.entry_id, l.line_id, l.account_key, l.debit_cents, l.credit_cents, l.date]),
  ]);
  const receipts = history
    .filter((r) => r.period === period)
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
  const review = receipts[0] ?? null;
  if (!review) errors.add("No independent payroll evidence");
  else {
    if (review.bank_fingerprint !== bankFingerprint) errors.add("Payroll records changed after review");
    if (!payrollEquations(review.totals)) errors.add("Report gross differs from net plus deductions");
    for (const k of payKeys)
      if (review.totals[k] !== totals[k]) errors.add(payrollFields[k] + " differs from evidence");
  }
  const outstanding = sum([totals.taxesDue, totals.benefitsDue, totals.netDue]);
  // Only propose a non-cash accrual for the difference. Never infer a benefit
  // provider, clear money or post a second manual check from a payroll report.
  const proposal = () => {
    if (
      !review ||
      review.bank_fingerprint !== bankFingerprint ||
      !payrollEquations(review.totals) ||
      [...errors].some(
        (e) =>
          !e.endsWith("differs from evidence") &&
          !e.startsWith("Debit balance:") &&
          !e.startsWith("Negative payroll") &&
          !e.startsWith("Gross wages do not match"),
      )
    )
      return null;
    const r = review.totals;
    if (
      r.directPaid !== totals.directPaid ||
      r.paper !== totals.paper ||
      r.taxesPaid !== totals.taxesPaid ||
      r.benefitsPaid !== totals.benefitsPaid ||
      r.fees !== totals.fees ||
      r.comp !== totals.comp ||
      r.employeeBenefits !== totals.employeeBenefits ||
      r.employerBenefits !== totals.employerBenefits ||
      r.benefitsDue !== totals.benefitsDue
    )
      return null;
    const tax = sum([r.withheld, r.employer, -liabilities.taxes.added]);
    const direct = r.direct - totals.direct;
    if (r.taxesDue !== sum([totals.taxesDue, tax]) || r.netDue !== sum([totals.netDue, direct])) return null;
    const lines = [];
    for (const [name, debit, credit] of [
      ["Payroll expenses:Wages", r.gross - totals.gross, 0],
      ["Payroll expenses:Taxes", r.employer - totals.employer, 0],
      ["Payroll Taxes", 0, tax],
      ["Direct Deposit Payable", 0, direct],
    ] as const) {
      if (debit < 0 || credit < 0) return null;
      if (!debit && !credit) continue;
      const found = input.ledger.bookkeepingAccounts.filter((a) => a.is_active && a.name === name);
      if (found.length !== 1 || accountClass(found[0].account_type) !== (credit ? "liability" : "expense"))
        return null;
      lines.push({ account: found[0].id, name, debit, credit });
    }
    if (lines.length < 2 || sum(lines.map((l) => l.debit - l.credit)) !== 0) return null;
    return {
      lines,
      effective_date: closing,
      reference: "Payroll accrual " + period,
      reason: "Payroll review " + review.id + " · " + review.reference,
    };
  };
  const control: Control = {
    key: "payroll",
    title: "Payroll and liabilities",
    status: errors.size ? "open" : outstanding ? "provisional" : "verified",
    detail: errors.size
      ? [...errors].join(" · ")
      : outstanding
        ? "Funding reconciled with outstanding balances"
        : "Payroll and bank funding matched",
    evidence: fingerprint([bankFingerprint, review]),
  };
  return {
    period,
    bankFingerprint,
    control,
    totals,
    liabilities,
    carried,
    cash,
    receipts,
    review,
    errors: [...errors],
    outstanding,
    proposal: proposal(),
  };
}
export type PayrollCheck = ReturnType<typeof payrollCheck>;
