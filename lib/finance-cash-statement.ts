import { accountClass, sumCents as sum, type statements } from "./finance-statements";
type Extract = ReturnType<typeof statements>["extract"];
type Line = Extract["journal"][number];
function cash(type: string) {
  return ["bank", "depository"].includes(type.toLowerCase());
}
const sections = ["Operating", "Investing", "Financing", "Review"] as const;
type Section = (typeof sections)[number];
export const isTaxHolding = (l: Pick<Line, "account_name" | "account_type">) =>
  l.account_name === "QuickBooks Tax Holding Account" &&
  l.account_type.toLowerCase() === "other current assets";

function section(l: Line): Section {
  const type = l.account_type.toLowerCase(),
    kind = accountClass(type);
  if (/uncategori[sz]ed|unapplied|ask my accountant|suspense/i.test(l.account_name)) return "Review";
  if (
    kind === "equity" ||
    type === "long term liabilities" ||
    type === "loan" ||
    (kind === "liability" && /\b(?:loan|notes? payable|line of credit|LOC|term debt)\b/i.test(l.account_name))
  )
    return "Financing";
  if (type === "fixed assets") return "Investing";
  if (
    isTaxHolding(l) ||
    ["income", "expense"].includes(kind) ||
    ["credit", "credit card", "accounts payable (a/p)", "accounts receivable (a/r)"].includes(type) ||
    /\b(?:payroll|payable|benefits|prepaid|direct deposit|taxes|inventory|receivable)\b/i.test(l.account_name)
  )
    return "Operating";
  return "Review";
}

// A pure transfer nets to zero. For a mixed entry where cash and a noncash
// exchange cannot be separated, show only the cash delta for manual review.
export function cashStatement(extract: Extract, debtKeys: string[]) {
  const deposit = extract.account_activity.filter((a) => cash(a.account_type));
  const opening = sum(deposit.map((a) => a.opening_net_cents));
  const closing = sum(deposit.map((a) => a.closing_net_cents));
  const journal = new Map<string, Line[]>();
  for (const l of extract.journal) {
    const group = journal.get(l.entry_id) ?? [];
    group.push(l);
    journal.set(l.entry_id, group);
  }
  const activity: { date: string; id: string; label: string; section: Section; amount: number }[] = [];
  for (const [id, group] of journal) {
    const delta = sum(group.filter((l) => cash(l.account_type)).map((l) => l.debit_cents - l.credit_cents));
    if (!delta) continue;
    const others = group.filter((l) => !cash(l.account_type));
    const kinds = others.map((l) => (debtKeys.includes(l.account_key) ? "Financing" : section(l)));
    const mixed =
      new Set(kinds).size > 1 &&
      others.some((l) => Math.sign(l.credit_cents - l.debit_cents) !== Math.sign(delta));
    if (mixed) {
      activity.push({
        date: group[0].date,
        id,
        label: "Mixed noncash offsets",
        section: "Review",
        amount: delta,
      });
      continue;
    }
    others.forEach((l, i) =>
      activity.push({
        date: l.date,
        id,
        label: l.account_name,
        section: kinds[i],
        amount: l.credit_cents - l.debit_cents,
      }),
    );
  }
  const categories = sections.map((name) => ({
    name,
    total: sum(activity.filter((r) => r.section === name).map((r) => r.amount)),
  }));
  const movement = sum(categories.map((s) => s.total));
  if (sum([opening, movement, -closing])) throw Error("Cash statement does not tie");
  return {
    opening,
    closing,
    movement,
    categories,
    activity,
    unclassified: new Set(activity.filter((l) => l.section === "Review").map((l) => l.id)).size,
  };
}
