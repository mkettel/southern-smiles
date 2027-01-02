import {
  buildAccountantPackage,
  packageInputSchema,
  type AccountantPackageInput,
} from "./accountant-package";
import { validateQuickBooksBaseline } from "./quickbooks-baseline";

export type Ledger = Omit<AccountantPackageInput, "from" | "through">;
export type SourceBaseline = {
  document: unknown;
  source_sha256: string;
  is_active: boolean;
  practice_id: string;
};
export type StatementClass = "asset" | "liability" | "equity" | "income" | "expense";

export function accountClass(type: string): StatementClass {
  switch (type.trim().toLowerCase()) {
    case "bank":
    case "depository":
    case "accounts receivable (a/r)":
    case "other current assets":
    case "fixed assets":
    case "other assets":
    case "assets":
      return "asset";
    case "credit":
    case "credit card":
    case "long term liabilities":
    case "other current liabilities":
    case "accounts payable (a/p)":
    case "loan":
    case "liabilities":
      return "liability";
    case "equity":
      return "equity";
    case "income":
    case "other income":
    case "revenue":
      return "income";
    case "expenses":
    case "expense":
    case "cost of goods sold":
    case "cogs":
    case "other expense":
      return "expense";
    default:
      throw Error("Unmapped account type: " + type);
  }
}

export function sumCents(values: number[]) {
  let n = 0;
  for (const value of values) {
    n += value;
    if (!Number.isSafeInteger(value) || !Number.isSafeInteger(n)) throw Error("Unsafe monetary total");
  }
  return n;
}

export function effectiveLedger(raw: Ledger, sources: SourceBaseline[]) {
  const active = sources.filter((s) => s.is_active);
  if (active.length > 1 || sources.some((s) => s.practice_id !== raw.practiceId))
    throw Error("Invalid ledger authorities");
  const board = packageInputSchema.omit({ from: true, through: true }).parse(raw);
  for (const row of [...board.entries, ...board.lines])
    if (row.practice_id !== raw.practiceId) throw Error("Cross-practice ledger");
  if (!active.length) return { ledger: board, baseline: null, replaced: 0 };
  const { baseline: b } = validateQuickBooksBaseline(active[0].document, raw.practiceId);
  if (b.sourceSha256 !== active[0].source_sha256) throw Error("Baseline source identity mismatch");
  // The opening entry already includes all earlier history. Preserve that entry,
  // then use the imported journals through the handoff and Board entries after.
  const covered = new Set(board.entries.filter((e) => e.entry_date <= b.through).map((e) => e.id));
  const ledger: Ledger = {
    ...board,
    entries: [...b.entries, ...board.entries.filter((e) => !covered.has(e.id))],
    lines: [...b.lines, ...board.lines.filter((l) => !covered.has(l.journal_entry_id))],
    bookkeepingAccounts: [...b.bookkeepingAccounts, ...board.bookkeepingAccounts],
  };
  return {
    ledger,
    baseline: { from: b.from, through: b.through, source: b.sourceSha256 },
    replaced: covered.size,
  };
}

export function statements(source: ReturnType<typeof effectiveLedger>, from: string, through: string) {
  if (source.baseline && from < source.baseline.from)
    throw Error("Report predates the opening trial balance");
  const extract = buildAccountantPackage({ ...source.ledger, from, through });
  const opening = through.slice(0, 4) + "-01-01";
  const ytd =
    from === opening ? extract : buildAccountantPackage({ ...source.ledger, from: opening, through });
  function activity(kind: StatementClass, pack = extract) {
    return sumCents(
      pack.account_activity
        .filter((a) => accountClass(a.account_type) === kind)
        .map((a) => a.period_debit_cents - a.period_credit_cents),
    );
  }
  function closing(kind: StatementClass) {
    return sumCents(
      extract.account_activity
        .filter((a) => accountClass(a.account_type) === kind)
        .map((a) => a.closing_net_cents),
    );
  }
  const revenue = -activity("income") || 0,
    expenses = activity("expense");
  const currentEarnings = -sumCents([activity("income", ytd), activity("expense", ytd)]) || 0;
  const carriedEarnings = -sumCents([closing("income"), closing("expense"), currentEarnings]) || 0;
  const assets = closing("asset"),
    liabilities = -closing("liability") || 0,
    postedEquity = -closing("equity") || 0;
  const equity = sumCents([postedEquity, carriedEarnings, currentEarnings]);
  const difference = sumCents([assets, -liabilities, -equity]);
  if (difference !== 0) throw Error("Balance sheet out of balance");
  return {
    from,
    through,
    baseline: source.baseline,
    replaced: source.replaced,
    profit: { revenue, expenses, net: sumCents([revenue, -expenses]) },
    balance: { assets, liabilities, postedEquity, carriedEarnings, currentEarnings, equity, difference },
    extract,
  };
}
