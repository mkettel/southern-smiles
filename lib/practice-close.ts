import { z } from "zod";
import { boundaries } from "./monthly-close";
import { cashFlowToday } from "./financial-cash-flow";
import { fingerprint, inspectLedger, issueLabels, type FinanceInput } from "./finance-integrity";
import { sumCents } from "./finance-statements";
import { versionOf } from "./finance-adjustments";
import { cutoverCandidates, feedForChart } from "./finance-boundary";

export const readingSchema = z.object({
  account_id: z.string(),
  synced_at: z.string().datetime({ offset: true }),
  balance_cents: z.number().int(),
});
export const resolutionSchema = z.object({
  id: z.string(),
  period: z.string(),
  issue_key: z.string(),
  kind: z.enum(["distinct", "exclusion", "boundary", "statement", "offline", "handoff"]),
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
  bookMovement: number;
  timing: number | null;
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
  const exceptions = checked.findings.map((f) => {
    const kind =
      f.kind === "lookalike"
        ? "distinct"
        : f.kind === "excluded"
          ? "exclusion"
          : f.kind === "dateShift"
            ? "boundary"
            : null;
    const row = feeds.get(f.recordId);
    const label = issueLabels[f.kind];
    const resolution = kind ? get(f.key, kind) : null;
    if (!resolution) blockers.push(label);
    return { ...f, label, kind, problem: f.kind, description: row?.name ?? null, resolution };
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
    const expectedStart = known ? sign * sum(balances.map((a) => a.opening_net_cents)) : null;
    const expectedEnd = known ? sign * sum(balances.map((a) => a.closing_net_cents)) : null;
    const key = fingerprint([period, id, kind, sign, source, expectedStart, expectedEnd]);
    const resolution = get(key, kind);
    const opening = resolution?.opening_cents ?? start?.balance_cents ?? null;
    const closingBalance = resolution?.closing_cents ?? end?.balance_cents ?? null;
    const movement = -sign * sum(subset.filter((t) => !t.pending).map((t) => t.amount_cents));
    const bookMovement = sign * sum(balances.map((a) => a.period_debit_cents - a.period_credit_cents));
    const startGap = difference(opening, expectedStart),
      endGap = difference(closingBalance, expectedEnd);
    const issues: string[] = [];
    if (!known) issues.push("Missing or ambiguous opening account");
    if (!sign) issues.push("Unsupported account type");
    if (opening === null || closingBalance === null) issues.push("Independent balances needed");
    if (startGap) issues.push("Opening difference");
    if (endGap) issues.push("Closing difference");
    if (kind === "statement" && movement !== bookMovement) issues.push("Bank and journal movement differ");
    if (
      kind === "statement" &&
      opening !== null &&
      closingBalance !== null &&
      sum([opening, movement]) !== closingBalance
    )
      issues.push("Feed does not explain balance change");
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
            sum([expectedEnd, -sign * sum(followRows.map((t) => t.amount_cents))]),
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
      bookMovement,
      count: subset.length,
      resolution,
      issues,
      timing,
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
