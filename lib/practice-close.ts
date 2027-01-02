import { z } from "zod";
import { boundaries } from "./monthly-close";
import { cashFlowToday } from "./financial-cash-flow";
import { fingerprint, inspectLedger, issueLabels, type FinanceInput } from "./finance-integrity";
import { sumCents } from "./finance-statements";
import { versionOf } from "./finance-adjustments";
import { cutoverCandidates, feedForChart } from "./finance-boundary";
import { bankLineKey } from "./finance-bank-proof";

export const readingSchema = z.object({
  account_id: z.string(),
  synced_at: z.string().datetime({ offset: true }),
  balance_cents: z.number().int(),
});
export const resolutionSchema = z.object({
  id: z.string(),
  period: z.string(),
  issue_key: z.string(),
  kind: z.enum(["distinct", "exclusion", "boundary", "statement", "offline", "handoff", "statement_line"]),
  statement_id: z.string().nullish(),
  bank_item_id: z.string().nullish(),
  bank_date: z.iso.date().nullish(),
  bank_amount_cents: z.number().int().nullish(),
  evidence: z.string(),
  opening_cents: z.number().int().nullable(),
  closing_cents: z.number().int().nullable(),
  created_at: z.string(),
  created_by: z.string(),
});
export type Resolution = z.infer<typeof resolutionSchema>;
export type Reading = z.infer<typeof readingSchema>;
export type Control = {
  key: string;
  title: string;
  detail: string;
  status: "verified" | "open" | "provisional";
  evidence: string;
};
export type BankProof = {
  id: string;
  key: string;
  label: string;
  kind: "statement" | "offline";
  source: string[];
  status: "verified" | "open";
  start: Reading | null;
  end: Reading | null;
  expectedStart: number | null;
  expectedEnd: number | null;
  opening: number | null;
  closing: number | null;
  startGap: number | null;
  endGap: number | null;
  movement: number;
  statementActivity: number;
  bookMovement: number;
  cutoff: { opening: number; activity: number; closing: number; items: number };
  timing: number | null;
  pendingMatch: { count: number; change: number } | null;
  count: number;
  resolution: Resolution | null;
  issues: string[];
};
export function lastClosedMonth(today = cashFlowToday(new Date())) {
  return boundaries(today.slice(0, 7)).opening.slice(0, 7);
}
export function nearestBalance(readings: Reading[], id: string, date: string) {
  const midnight = Date.parse(date + "T07:00:00Z");
  const distance = (r: Reading) => Math.abs(Date.parse(r.synced_at) - midnight);
  const selected = readings
    .filter((r) => r.account_id === id && distance(r) <= 43200000)
    .sort((a, b) => distance(a) - distance(b) || a.synced_at.localeCompare(b.synced_at));
  if (
    !selected.length ||
    selected.some(
      (r) => r.synced_at === selected[0].synced_at && r.balance_cents !== selected[0].balance_cents,
    )
  )
    return null;
  return selected[0];
}
const sum = (items: number[]) => sumCents(items);
const difference = (a: number | null, b: number | null) => (a === null || b === null ? null : sum([a, -b]));
type Evidence = { readings: Reading[]; resolutions: Resolution[]; controls: Control[] };
export function practiceClose(period: string, input: FinanceInput, evidence: Evidence) {
  const { first, closing, next, follow } = boundaries(period);
  const checked = inspectLedger(input, first, closing),
    statement = versionOf(checked.report);
  const blockers: string[] = [];
  if (!checked.report.baseline || first <= checked.report.baseline.through)
    blockers.push("Independent opening source required");
  const decisions = new Map<string, Resolution>();
  for (const r of [...evidence.resolutions]
    .filter((r) => r.period === period)
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)))
    decisions.set(r.issue_key, r);
  const get = (key: string, kind: Resolution["kind"]) =>
    decisions.get(key)?.kind === kind ? decisions.get(key)! : null;
  const month = (d: string) => d >= first && d <= closing;
  const feeds = new Map(input.transactions.map((t) => [t.id, t]));
  const entries = new Map(input.ledger.entries.map((e) => [e.id, e]));
  const statementItems = new Map<
    string,
    { key: string; kind: "statement_line"; resolution: Resolution | null }
  >();
  const findings = checked.findings.map((f) => {
    const row = feeds.get(f.recordId);
    const postedOn = entries.get(f.entryId ?? "")?.entry_date ?? null;
    // A reviewed cross-month timing item needs a unique settled match and
    // both dates after import. A prior-month waiver is never a general rule.
    const eligible =
      f.kind === "dateShift" &&
      postedOn &&
      row &&
      row.review_status === "reviewed" &&
      row.currency_code === "USD" &&
      postedOn > (statement.baseline?.through ?? "") &&
      f.date > (statement.baseline?.through ?? "") &&
      Math.abs(Date.parse(f.date) - Date.parse(postedOn)) <= 7 * 86400000 &&
      !checked.findings.some((other) => other.key !== f.key && other.recordId === f.recordId) &&
      input.links.filter((l) => l.financial_transaction_id === row.id).length === 1 &&
      input.ledger.lines.filter(
        (l) =>
          l.journal_entry_id === f.entryId &&
          l.financial_account_id === row.account_id &&
          l.credit_cents - l.debit_cents === row.amount_cents,
      ).length === 1;
    const kind =
      f.kind === "lookalike"
        ? "distinct"
        : f.kind === "excluded"
          ? "exclusion"
          : eligible
            ? "boundary"
            : null;
    const label = issueLabels[f.kind];
    const resolution =
      kind === "boundary" && postedOn
        ? (evidence.resolutions
            .filter(
              (r) =>
                r.kind === "boundary" &&
                r.issue_key === f.key &&
                (r.period === postedOn.slice(0, 7) || r.period === f.date.slice(0, 7)),
            )
            .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id))[0] ?? null)
        : kind
          ? get(f.key, kind)
          : null;
    return { ...f, postedOn, label, kind, problem: f.kind, description: row?.name ?? null, resolution };
  });
  const pairs = input.ledger.entries
    .filter(
      (e) =>
        e.status === "posted" &&
        month(e.entry_date) &&
        ["internal", "credit_card_payment"].includes(e.transfer_kind ?? ""),
    )
    .map((e) => {
      const lines = input.ledger.lines.filter((l) => l.journal_entry_id === e.id);
      const links = input.links.filter((l) => l.journal_entry_id === e.id);
      const rows = links.map((l) => feeds.get(l.financial_transaction_id));
      const ok =
        lines.length === 2 &&
        lines.every((l) => l.financial_account_id) &&
        rows.length === 2 &&
        rows.every(
          (r) =>
            r &&
            !r.pending &&
            !r.is_removed &&
            r.review_status === "reviewed" &&
            r.currency_code === "USD" &&
            lines.some(
              (l) =>
                l.financial_account_id === r.account_id && l.credit_cents - l.debit_cents === r.amount_cents,
            ),
        ) &&
        rows[0]!.account_id !== rows[1]!.account_id &&
        rows[0]!.amount_cents === -rows[1]!.amount_cents;
      if (!ok) blockers.push("Incomplete transfer or card pair");
      return {
        id: e.id,
        date: e.entry_date,
        ok,
        amount: lines[0] ? Math.abs(lines[0].debit_cents - lines[0].credit_cents) : null,
      };
    });
  const activity = statement.trial;
  const bankRows = activity.filter(
    (a) =>
      a.account_key.startsWith("bookkeeping:") &&
      ["bank", "credit card"].includes(a.account_type.toLowerCase()),
  );
  const sourceByBank = new Map<string, typeof bankRows>();
  const offline: typeof bankRows = [];
  for (const b of bankRows) {
    const account = feedForChart(input, b.account_name, b.account_type);
    if (!account) {
      offline.push(b);
      continue;
    }
    const id = account.id,
      group = sourceByBank.get(id) ?? [];
    group.push(b);
    sourceByBank.set(id, group);
  }
  const accounts: BankProof[] = [];
  const rows = input.transactions.filter((t) => !t.is_removed && month(t.transaction_date));
  function compare(
    id: string,
    label: string,
    sign: number,
    balances: typeof activity,
    known: boolean,
    kind: BankProof["kind"],
  ) {
    const subset = rows.filter((t) => t.account_id === id);
    const start = nearestBalance(evidence.readings, id, first),
      end = nearestBalance(evidence.readings, id, next);
    const source = balances.map((a) => a.account_key);
    const expectedStart = known ? sum(balances.map((a) => sign * a.opening_net_cents)) : null;
    const expectedEnd = known ? sum(balances.map((a) => sign * a.closing_net_cents)) : null;
    const key = fingerprint([period, id, kind, sign, source, expectedStart, expectedEnd]);
    const resolution = get(key, kind);
    const opening = resolution?.opening_cents ?? start?.balance_cents ?? null;
    const closingBalance = resolution?.closing_cents ?? end?.balance_cents ?? null;
    const movement = sum(subset.filter((t) => !t.pending).map((t) => -sign * t.amount_cents));
    let statementActivity = 0;
    if (
      known &&
      resolution?.kind === "statement" &&
      resolution.opening_cents !== null &&
      resolution.closing_cents !== null
    ) {
      for (const f of checked.findings) {
        if (f.bankId !== id || f.kind !== "removed") continue;
        const itemKey = bankLineKey(input, period, f, resolution.id);
        if (!itemKey) continue;
        const item = get(itemKey, "statement_line");
        const confirmed =
          item &&
          item.statement_id === resolution.id &&
          item.bank_item_id === f.recordId &&
          item.bank_date === f.date &&
          item.bank_amount_cents === f.amount
            ? item
            : null;
        statementItems.set(f.key, { key: itemKey, kind: "statement_line", resolution: confirmed });
        if (confirmed && f.amount !== null) statementActivity = sum([statementActivity, -sign * f.amount]);
      }
    }
    const bookMovement = sum(balances.map((a) => sign * (a.period_debit_cents - a.period_credit_cents)));
    // Compare on the bank's settlement date without shifting posted activity
    // between accounting periods. Closing carry is next month's opening carry.
    const items = findings.filter((e) => e.bankId === id && e.resolution?.kind === "boundary");
    const carry = (day: string) =>
      sum(
        items.map((e) => {
          if (!e.postedOn || e.amount === null) throw Error("Incomplete timing item");
          return -sign * e.amount * (Number(e.date < day) - Number(e.postedOn < day));
        }),
      );
    const before = carry(first),
      after = carry(next);
    const cutoff = { opening: before, activity: sum([after, -before]), closing: after, items: items.length };
    const startGap = difference(
        opening,
        expectedStart === null ? null : sum([expectedStart, cutoff.opening]),
      ),
      endGap = difference(closingBalance, expectedEnd === null ? null : sum([expectedEnd, cutoff.closing]));
    const issues: string[] = [];
    if (!known) issues.push("Missing or ambiguous opening account");
    if (!sign) issues.push("Unsupported account type");
    if (opening === null || closingBalance === null) issues.push("Independent balances needed");
    if (startGap) issues.push("Opening difference");
    if (endGap) issues.push("Closing difference");
    if (kind === "statement" && sum([movement, statementActivity]) !== sum([bookMovement, cutoff.activity]))
      issues.push("Bank and journal movement differ");
    const unexplained =
      kind === "statement" && opening !== null && closingBalance !== null
        ? sum([closingBalance, -opening, -movement, -statementActivity])
        : null;
    if (unexplained) issues.push("Bank activity does not explain balance change");
    // A bank may reflect holds before activity settles. Compare the whole
    // outstanding set, never a subset selected to manufacture a match.
    const pending = subset.filter((t) => t.pending);
    const pendingMatch =
      !resolution &&
      sign &&
      unexplained &&
      pending.length &&
      pending.every(
        (t) =>
          t.currency_code === "USD" &&
          t.amount_cents !== 0 &&
          Date.parse(closing) - Date.parse(t.transaction_date) < 7 * 86400000 &&
          !input.links.some((l) => l.financial_transaction_id === t.id),
      ) &&
      sum(pending.map((t) => -sign * t.amount_cents)) === unexplained
        ? { count: pending.length, change: unexplained }
        : null;
    const later = nearestBalance(evidence.readings, id, follow);
    const followRows = input.transactions.filter(
      (t) =>
        t.account_id === id && !t.is_removed && t.transaction_date >= next && t.transaction_date < follow,
    );
    // A later observation is a clue about timing, never a replacement statement.
    const timing =
      endGap && later && expectedEnd !== null && followRows.every((t) => !t.pending)
        ? difference(
            later.balance_cents,
            sum([expectedEnd, cutoff.closing, -sign * sum(followRows.map((t) => t.amount_cents))]),
          )
        : null;
    if (issues.length) blockers.push(label + ": " + issues.join(", "));
    accounts.push({
      id,
      key,
      label,
      kind,
      source,
      status: issues.length ? "open" : "verified",
      start,
      end,
      opening,
      closing: closingBalance,
      expectedStart,
      expectedEnd,
      startGap,
      endGap,
      movement,
      statementActivity,
      bookMovement,
      cutoff,
      count: subset.length,
      resolution,
      issues,
      timing,
      pendingMatch,
    });
  }
  for (const a of [...input.accounts].sort((a, b) => a.id.localeCompare(b.id))) {
    const linked = activity.filter((l) => l.account_key === "financial:" + a.id);
    const group = sourceByBank.get(a.id) ?? [];
    if (!a.included_in_bookkeeping) {
      if (
        linked.some(
          (l) => l.closing_net_cents || l.opening_net_cents || l.period_credit_cents || l.period_debit_cents,
        )
      )
        blockers.push("Ledger activity on an excluded account");
      continue;
    }
    if (!a.is_active && !linked.length && !group.length && !rows.some((r) => r.account_id === a.id)) continue;
    const bases = group.filter((b) => b.account_key.startsWith("bookkeeping:qb:"));
    const sign = a.account_type === "credit" ? -1 : a.account_type === "depository" ? 1 : 0;
    compare(
      a.id,
      (a.nickname || a.name) +
        (a.mask && !(a.nickname || a.name).trim().endsWith(a.mask) ? " · " + a.mask : ""),
      sign,
      [...group, ...linked],
      bases.length === 1 && !!sign,
      "statement",
    );
  }
  if (!accounts.length) blockers.push("No linked accounts");
  for (const a of offline.filter(
    (b) => b.opening_net_cents || b.closing_net_cents || b.period_debit_cents || b.period_credit_cents,
  )) {
    compare(
      a.account_key,
      a.account_name,
      a.account_type.toLowerCase() === "bank" ? 1 : -1,
      [a],
      true,
      "offline",
    );
  }
  const exceptions = findings.map((f) => {
    const item = statementItems.get(f.key);
    const result = item ? { ...f, ...item } : f;
    if (!result.resolution) blockers.push(result.label);
    return result;
  });
  for (const control of evidence.controls) if (control.status === "open") blockers.push(control.title);
  const relevantLinks = input.links.filter(
    (l) =>
      month(feeds.get(l.financial_transaction_id)?.transaction_date ?? "") ||
      month(entries.get(l.journal_entry_id)?.entry_date ?? ""),
  );
  const ordered = <T extends { id: string }>(list: T[]) => [...list].sort((a, b) => a.id.localeCompare(b.id));
  const controls = [...evidence.controls].sort((a, b) => a.key.localeCompare(b.key));
  const overlap = cutoverCandidates(input)
    .filter((item) => item.newDate <= closing)
    .map((item) => {
      const key = fingerprint(["handoff", input.ledger.practiceId, statement.baseline?.source, item]);
      const resolution =
        evidence.resolutions.find((r) => r.kind === "handoff" && r.period <= period && r.issue_key === key) ??
        null;
      if (!resolution) blockers.push("Review potential handoff duplication");
      return { ...item, key, resolution };
    });
  const snapshot = {
    schema: "practice-close-v2",
    period,
    ready: !blockers.length,
    blockers: blocks(blockers),
    accounts,
    statement,
    overlap,
    settled: checked.settled,
    matched: checked.matched,
    pairs,
    exceptions,
    controls,
    bankHash: fingerprint([
      ordered(
        rows.filter((t) => input.accounts.some((a) => a.id === t.account_id && a.included_in_bookkeeping)),
      ),
      ordered(relevantLinks),
    ]),
    ledgerHash: fingerprint(
      ordered(
        input.ledger.lines.filter((l) => {
          const e = entries.get(l.journal_entry_id);
          return e && e.status === "posted" && e.entry_date <= closing;
        }),
      ),
    ),
  };
  // An otherwise irrelevant follow-up reading or a later sign-off must not
  // change a matching month. The revision is a write precondition, not a version.
  return { ...snapshot, fingerprint: fingerprint(snapshot) };
}
function blocks(items: string[]) {
  return [...new Set(items)].sort();
}
export type CloseResult = ReturnType<typeof practiceClose>;
