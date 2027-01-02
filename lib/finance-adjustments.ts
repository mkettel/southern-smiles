import { z } from "zod";
import { createHash } from "node:crypto";
import {
  accountClass,
  effectiveLedger,
  statements,
  sumCents,
  type Ledger,
  type SourceBaseline,
} from "./finance-statements";
import { fingerprint } from "./finance-integrity";
import { cashFlowToday } from "./financial-cash-flow";

import { categories, parseCents } from "./adjustment-fields";
const amount = z.number().int().nonnegative().max(99999999999999);
export const adjustmentLine = z
  .object({ account: z.uuid(), debit: amount, credit: amount })
  .strict()
  .refine((l) => l.debit > 0 !== l.credit > 0, "Enter a debit or credit, not both.");
export const draftSchema = z.object({
  id: z.uuid(),
  practice_id: z.uuid(),
  reference: z.string().trim().min(3).max(120),
  reason: z.string().trim().min(5).max(500),
  category: z.enum(Object.keys(categories) as [keyof typeof categories, ...(keyof typeof categories)[]]),
  effective_date: z.iso.date(),
  reverses_id: z.uuid().nullable(),
  lines: adjustmentLine.array().min(2).max(32),
});
export const savedAdjustment = draftSchema.extend({
  status: z.enum(["draft", "approved", "posted", "dismissed"]),
  created_at: z.string(),
  created_by: z.uuid(),
  approved_at: z.string().nullable(),
  approved_by: z.uuid().nullable(),
  approved_fingerprint: z.string().nullable(),
  journal_entry_id: z.uuid().nullable(),
});
export type Draft = z.infer<typeof draftSchema>;
export type SavedAdjustment = z.infer<typeof savedAdjustment>;
export function parseLines(form: FormData) {
  const accounts = form.getAll("account").map(String),
    debits = form.getAll("debit").map(String),
    credits = form.getAll("credit").map(String);
  if (accounts.length !== debits.length || accounts.length !== credits.length || accounts.length > 32)
    throw Error("Check the number of lines.");
  return accounts
    .map((account, i) => ({ account, debit: parseCents(debits[i]), credit: parseCents(credits[i]) }))
    .filter((l) => l.account || l.debit || l.credit);
}
export function evidencePdf(filename: string, bytes: Buffer) {
  if (
    bytes.length < 8 ||
    bytes.length > 4194304 ||
    bytes.subarray(0, 5).toString() !== "%PDF-" ||
    !bytes.subarray(-1024).includes(Buffer.from("%%EOF"))
  )
    throw Error("Use one PDF up to 4 MB.");
  return {
    filename:
      (filename
        .replace(/[^a-zA-Z0-9 ._-]/g, "_")
        .replace(/\.pdf$/i, "")
        .slice(0, 150) || "Evidence") + ".pdf",
    sha256: createHash("sha256").update(bytes).digest("hex"),
    pdf_base64: bytes.toString("base64"),
  };
}

export function versionOf(result: ReturnType<typeof statements>) {
  return {
    from: result.from,
    through: result.through,
    baseline: result.baseline,
    profit: result.profit,
    balance: result.balance,
    trial: result.extract.account_activity,
    // Line IDs differ between projection and insertion. Use the stable account/journal
    // dimensions and amounts to reproduce the accounting version after posting.
    journalHash: fingerprint(
      result.extract.journal
        .map((l) => [
          l.entry_id,
          l.date,
          l.account_key,
          l.debit_cents,
          l.credit_cents,
          l.description,
          l.entry_memo,
          l.line_memo,
        ])
        .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b), "en")),
    ),
  };
}
export type StatementVersion = ReturnType<typeof versionOf>;
export function previewAdjustment(
  ledger: Ledger,
  sources: SourceBaseline[],
  input: Draft,
  today = cashFlowToday(new Date()),
) {
  const draft = draftSchema.parse(input);
  const { id, practice_id, reason, reference, category, lines, effective_date } = draft;
  if (
    (category === "reversal") !== !!draft.reverses_id ||
    ledger.practiceId !== practice_id ||
    ledger.entries.some((e) => e.id === id)
  )
    throw Error("Invalid draft identity.");
  const source = effectiveLedger(ledger, sources);
  if (
    effective_date < "2026-01-01" ||
    effective_date > today ||
    (source.baseline && effective_date <= source.baseline.through)
  )
    throw Error("Choose a Board date after the imported period and no later than today.");
  const accts = new Map(ledger.bookkeepingAccounts.map((a) => [a.id, a]));
  if (lines.some((l) => !accts.has(l.account) || (!accts.get(l.account)?.is_active && !draft.reverses_id)))
    throw Error("Use active practice accounts.");
  const total = sumCents(lines.map((l) => l.debit));
  if (
    new Set(lines.map((l) => l.account)).size !== lines.length ||
    total !== sumCents(lines.map((l) => l.credit))
  )
    throw Error("Debits and credits must match, with one line per account.");
  const entry = {
    id,
    practice_id,
    entry_date: effective_date,
    source_type: "manual",
    source_transaction_id: null,
    status: "posted" as const,
    description: reason,
    memo: category + " | " + reference,
  };
  const extra = lines.map((l, i) => ({
    id: id + ":" + i,
    practice_id,
    journal_entry_id: id,
    bookkeeping_account_id: l.account,
    financial_account_id: null,
    debit_cents: l.debit,
    credit_cents: l.credit,
    memo: null,
  }));
  const year = effective_date.slice(0, 4),
    from = year + "-01-01",
    through = year === today.slice(0, 4) ? today : year + "-12-31";
  const before = versionOf(statements(source, from, through));
  const projected = {
    ...source,
    ledger: {
      ...source.ledger,
      entries: [...source.ledger.entries, entry],
      lines: [...source.ledger.lines, ...extra],
    },
  };
  const after = versionOf(statements(projected, from, through));
  const fields = { adjustmentId: id, before, after };
  return { ...fields, fingerprint: fingerprint([draft, fields]) };
}
export function reverseLines(original: Draft) {
  return original.lines.map((line) => ({ ...line, debit: line.credit, credit: line.debit }));
}
export const versionSchema = z.object({
  from: z.iso.date(),
  through: z.iso.date(),
  journalHash: z.string().regex(/^[a-f0-9]{64}$/),
  profit: z.object({ revenue: z.number().int(), expenses: z.number().int(), net: z.number().int() }),
  balance: z.object({
    assets: z.number().int(),
    liabilities: z.number().int(),
    postedEquity: z.number().int(),
    carriedEarnings: z.number().int(),
    currentEarnings: z.number().int(),
    equity: z.number().int(),
    difference: z.literal(0),
  }),
  trial: z.array(
    z.object({
      account_key: z.string(),
      account_name: z.string(),
      account_type: z.string(),
      opening_net_cents: z.number().int(),
      period_debit_cents: z.number().int(),
      period_credit_cents: z.number().int(),
      closing_net_cents: z.number().int(),
    }),
  ),
});
export const snapshotSchema = z.object({
  adjustmentId: z.uuid(),
  before: versionSchema,
  after: versionSchema,
  fingerprint: z.string(),
});
export type AdjustmentSnapshot = z.infer<typeof snapshotSchema>;

// Derive the next opening from the saved version, never today's ledger. This
// is a reporting roll-forward, not a second journal or a change to the signature.
export function adjustmentOpening({ before, after }: Pick<AdjustmentSnapshot, "before" | "after">) {
  const year = before.through.slice(0, 4);
  if (
    before.through !== year + "-12-31" ||
    before.from !== year + "-01-01" ||
    before.from !== after.from ||
    before.through !== after.through
  )
    return null;
  function opening(v: AdjustmentSnapshot["after"]) {
    const b = v.balance;
    const earnings = sumCents([b.carriedEarnings, b.currentEarnings]);
    const accounts = new Map(
      v.trial.map((a) => {
        const kind = accountClass(a.account_type);
        return [a.account_key, kind === "income" || kind === "expense" ? 0 : a.closing_net_cents] as const;
      }),
    );
    if (
      accounts.size !== v.trial.length ||
      sumCents([...accounts.values(), -earnings]) !== 0 ||
      sumCents([b.postedEquity, earnings, -b.equity]) !== 0 ||
      v.profit.net !== b.currentEarnings
    )
      throw Error("Opening trial balance does not match the statement version.");
    return { accounts, earnings, equity: b.equity, currentEarnings: 0 };
  }
  return { date: String(Number(year) + 1) + "-01-01", before: opening(before), after: opening(after) };
}
