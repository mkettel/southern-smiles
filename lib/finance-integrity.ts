import { createHash } from "node:crypto";
import { z } from "zod";
import { buildAccountantPackage, packageInputSchema } from "./accountant-package";
import {
  effectiveLedger,
  statements,
  sumCents,
  type Ledger,
  type SourceBaseline,
} from "./finance-statements";

const id = z.string().min(1);
const owned = z.object({ id, practice_id: id });
export const feedSchema = owned.extend({
  account_id: id.nullable(),
  provider_transaction_id: id,
  connection_id: id,
  transaction_date: z.iso.date(),
  amount_cents: z.number().int(),
  name: z.string(),
  original_description: z.string().nullable().optional(),
  merchant_name: z.string().nullable().optional(),
  counterparty_name: z.string().nullable().optional(),
  review_status: z.string(),
  review_note: z.string().nullable(),
  bookkeeping_account_id: id.nullable(),
  pending: z.boolean(),
  is_removed: z.boolean(),
  currency_code: z.string().nullable(),
});
export const linkSchema = owned.extend({ financial_transaction_id: id, journal_entry_id: id });
export const bankSchema = packageInputSchema.shape.financialAccounts.element.extend({
  practice_id: id,
  included_in_bookkeeping: z.boolean(),
  mask: z.string().nullable(),
  nickname: z.string().nullable(),
});
export type FeedItem = z.infer<typeof feedSchema>;
export type FinanceInput = {
  ledger: Ledger;
  sources: SourceBaseline[];
  transactions: FeedItem[];
  links: z.infer<typeof linkSchema>[];
  accounts: z.infer<typeof bankSchema>[];
};
// Postgres JSONB, the API and offline restore can order object keys differently.
// Preserve array order and exact values, but not object insertion order.
export const fingerprint = (value: unknown) =>
  createHash("sha256")
    .update(
      JSON.stringify(value, (_, v) => {
        if (v === null || typeof v !== "object" || Array.isArray(v)) return v;
        return Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((key) => [key, v[key]]),
        );
      }),
    )
    .digest("hex");
export const issueLabels = {
  brokenLink: "Link points to a missing record",
  missingAccount: "Missing bank account",
  missingSource: "Missing or conflicting source link",
  notPosted: "No posted journal",
  removed: "Bank removed a posted item",
  pending: "Waiting for bank settlement",
  pendingPosted: "Pending item already posted",
  excluded: "Excluded from books",
  excludedPosted: "Posted item excluded from books",
  duplicateId: "Repeated provider transaction ID",
  lookalike: "Same account, day, amount and description",
  unreviewed: "Awaiting categorization",
  wrongAmount: "Posted cash amount or account differs",
  reused: "More than one transaction claims the same line",
  unmatched: "Cash line has no matching feed item",
  currency: "Foreign currency requires review",
  dateShift: "Posting falls in a different month",
  repeatedLink: "Multiple journal links for a transaction",
};
export type Finding = {
  key: string;
  kind: keyof typeof issueLabels;
  date: string;
  amount: number | null;
  bankId: string | null;
  recordId: string;
  entryId: string | null;
};
export function validateScope(input: FinanceInput) {
  const { ledger, transactions, links, accounts } = input;
  for (const rows of [transactions, links, accounts]) {
    const ids = new Set<string>();
    for (const row of rows) {
      if (row.practice_id !== ledger.practiceId || ids.has(row.id)) throw Error("Foreign or repeated row");
      ids.add(row.id);
    }
  }
  const bankIds = new Set(accounts.map((a) => a.id));
  if (
    bankIds.size !== ledger.financialAccounts.length ||
    ledger.financialAccounts.some((a) => !bankIds.has(a.id))
  )
    throw Error("Incomplete bank scope");
}
export function inspectLedger(input: FinanceInput, from: string, through: string) {
  validateScope(input);
  const { ledger, transactions, accounts, links } = input;
  // Keep the raw validation independent of baseline substitution and the monthly filter.
  buildAccountantPackage({ ...ledger, from: "0001-01-01", through: "9999-12-31" });
  const source = effectiveLedger(ledger, input.sources);
  const report = statements(source, from, through);
  const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map((row) => [row.id, row]));
  const banks = byId(accounts),
    feeds = byId(transactions),
    entries = byId(ledger.entries);
  const findings: Finding[] = [];
  const inRange = (date: string) =>
    date >= from && date <= through && (!source.baseline || date > source.baseline.through);
  const byFeed = new Map<string, typeof links>();
  const byEntry = new Map<string, Ledger["lines"]>();
  const provider = new Map<string, string>(),
    similar = new Map<string, string>();
  const used = new Set<string>();
  function add(
    kind: Finding["kind"],
    recordId: string,
    date: string,
    amount: number | null,
    bankId: string | null,
    entryId: string | null,
    version: unknown = null,
  ) {
    const key = fingerprint([ledger.practiceId, kind, recordId, date, amount, bankId, entryId, version]);
    findings.push({ kind, recordId, date, amount, bankId, entryId, key });
  }
  for (const link of links) {
    const tx = feeds.get(link.financial_transaction_id),
      e = entries.get(link.journal_entry_id);
    if (!tx || !e)
      add(
        "brokenLink",
        link.id,
        tx?.transaction_date ?? e?.entry_date ?? through,
        tx?.amount_cents ?? null,
        tx?.account_id ?? null,
        link.journal_entry_id,
      );
    const group = byFeed.get(link.financial_transaction_id) ?? [];
    group.push(link);
    byFeed.set(link.financial_transaction_id, group);
  }
  for (const line of ledger.lines) {
    if (!line.financial_account_id) continue;
    const group = byEntry.get(line.journal_entry_id) ?? [];
    group.push(line);
    byEntry.set(line.journal_entry_id, group);
  }
  let settled = 0,
    matched = 0;
  for (const t of [...transactions].sort((a, b) => a.id.localeCompare(b.id))) {
    const group = byFeed.get(t.id) ?? [];
    const e = entries.get(group[0]?.journal_entry_id);
    const posted = e?.status === "posted";
    const account = t.account_id ? banks.get(t.account_id) : null;
    const current = inRange(t.transaction_date);
    if (!current && (!e || !inRange(e.entry_date))) continue;
    const note = (kind: Finding["kind"], version?: unknown) =>
      add(kind, t.id, t.transaction_date, t.amount_cents, t.account_id, e?.id ?? null, [
        t.name,
        t.review_status,
        t.is_removed,
        version,
      ]);
    if (group.length > 1) note("repeatedLink");
    if (t.is_removed) {
      if (posted) note("removed");
      continue;
    }
    if (!account) {
      note("missingAccount");
      continue;
    }
    if (!account.included_in_bookkeeping) {
      if (posted) note("excludedPosted");
      continue;
    }
    if (t.pending) {
      note(posted ? "pendingPosted" : "pending");
      continue;
    }
    if (t.currency_code !== "USD") note("currency");
    const prov = JSON.stringify([t.connection_id, t.provider_transaction_id]);
    if (provider.has(prov)) note("duplicateId", provider.get(prov));
    else provider.set(prov, t.id);
    const key = JSON.stringify([
      t.account_id,
      t.transaction_date,
      t.amount_cents,
      t.name.trim().toLowerCase().replace(/\s+/g, " "),
    ]);
    if (similar.has(key)) note("lookalike", similar.get(key));
    else similar.set(key, t.id);
    if (current) settled++;
    if (t.review_status === "excluded") {
      note(posted ? "excludedPosted" : "excluded");
      continue;
    }
    if (t.review_status !== "reviewed") note("unreviewed");
    if (!posted) {
      if (t.review_status === "reviewed") note("notPosted");
      continue;
    }
    const cash = (byEntry.get(e.id) ?? []).filter(
      (l) => l.financial_account_id === t.account_id && l.credit_cents - l.debit_cents === t.amount_cents,
    );
    const exact = cash.find((l) => !used.has(l.id));
    if (!exact) {
      note(cash.length ? "reused" : "wrongAmount");
      continue;
    }
    used.add(exact.id);
    if (e.entry_date.slice(0, 7) !== t.transaction_date.slice(0, 7))
      note("dateShift", [
        e.entry_date,
        e.source_transaction_id,
        e.transfer_kind ?? null,
        group.map((l) => l.id).sort(),
        exact.id,
        t.provider_transaction_id,
        t.connection_id,
        t.currency_code,
        t.original_description ?? null,
      ]);
    if (current) matched++;
  }
  for (const e of ledger.entries) {
    if (e.status !== "posted" || !inRange(e.entry_date)) continue;
    if (
      e.source_transaction_id &&
      !byFeed.get(e.source_transaction_id)?.some((l) => l.journal_entry_id === e.id)
    )
      add("missingSource", e.id, e.entry_date, null, null, e.id);
    for (const l of byEntry.get(e.id) ?? []) {
      if (
        !used.has(l.id) &&
        e.source_type !== "opening_balance" &&
        !findings.some(
          (f) =>
            f.entryId === e.id &&
            f.bankId === l.financial_account_id &&
            f.amount === l.credit_cents - l.debit_cents,
        )
      ) {
        add("unmatched", l.id, e.entry_date, l.credit_cents - l.debit_cents, l.financial_account_id, e.id);
      }
    }
  }
  const priorYear = Number(through.slice(0, 4)) - 1;
  const priorEnd = priorYear + "-12-31";
  let rollover = null;
  if (!source.baseline || priorEnd >= source.baseline.from) {
    const previous = statements(source, priorYear + "-01-01", priorEnd);
    const current =
      from === through.slice(0, 4) + "-01-01"
        ? report
        : statements(source, through.slice(0, 4) + "-01-01", through);
    const openings = new Map(
      current.extract.account_activity.map((a) => [a.account_key, a.opening_net_cents]),
    );
    const passed =
      previous.extract.account_activity.every((a) => openings.get(a.account_key) === a.closing_net_cents) &&
      current.balance.carriedEarnings ===
        sumCents([previous.balance.carriedEarnings, previous.balance.currentEarnings]);
    if (!passed) throw Error("Annual carryforward mismatch");
    rollover = {
      priorEnd,
      accounts: previous.extract.account_activity.length,
      priorEquity: previous.balance.equity,
      carried: current.balance.carriedEarnings,
    };
  }
  return {
    report,
    rollover,
    settled,
    matched,
    posted: ledger.entries.filter((e) => e.status === "posted").length,
    voided: ledger.entries.filter((e) => e.status === "voided").length,
    findings: findings.sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key)),
  };
}
