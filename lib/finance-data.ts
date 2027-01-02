import "server-only";
import { cache } from "react";
import { z } from "zod";
import { requireFinanceAdmin } from "./finance-admin";
import { bankSchema, feedSchema, linkSchema, type FinanceInput } from "./finance-integrity";
import { packageInputSchema } from "./accountant-package";
import { OWNER_BANK_PRACTICE } from "./owner-bank-stats";
import type { createAdminClient } from "./supabase/admin";

export type AdminDb = ReturnType<typeof createAdminClient>;

async function revision(db: AdminDb) {
  const response = await db
    .from("accounting_change_history")
    .select("id", { head: true, count: "exact" })
    .eq("practice_id", OWNER_BANK_PRACTICE);
  if (response.error || response.count === null) throw Error("Accounting change tracking unavailable");
  return response.count;
}

// The audit table is append-only and populated atomically with every change.
// Read across API pages only while this revision is stable. Posting RPCs must
// check the same revision again under the practice ledger lock.
export async function consistentRead<T>(db: AdminDb, read: () => Promise<T>) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const before = await revision(db);
    const value = await read();
    if (before === (await revision(db))) return { revision: before, value };
  }
  throw Error("Books changed while reading; refresh and retry");
}

export async function practiceRows<T extends z.ZodType>(
  db: AdminDb,
  table: string,
  fields: string,
  schema: T,
  order: "id" | "signed_at" | "source_sha256" = "id",
  scope?: { column: "id" | "account_id"; ids: string[] } | { included: boolean },
) {
  const items: z.output<T>[] = [];
  if (scope && "ids" in scope && !scope.ids.length) return items;
  const seen = new Set<string>();
  const keys = order === "signed_at" ? [order, "period"] : [order];
  const select = fields === "*" ? fields : [...new Set([...fields.split(","), ...keys])].join(",");
  let count: number | undefined;
  do {
    const query = db
      .from(table)
      .select(select, { count: "exact" })
      .eq("practice_id", OWNER_BANK_PRACTICE)
      .order(order);
    if (order === "signed_at") query.order("period");
    if (scope && "ids" in scope) query.in(scope.column, scope.ids);
    if (scope && "included" in scope) query.eq("included_in_bookkeeping", scope.included);
    const page = await query.range(items.length, items.length + 749);
    if (
      page.error ||
      !page.data ||
      page.count === null ||
      !Number.isSafeInteger(page.count) ||
      page.count < 0 ||
      (count !== undefined && page.count !== count)
    )
      throw Error("Incomplete records: " + table);
    count = page.count;
    for (const row of page.data) {
      const values = keys.map((key) => (row as unknown as Record<string, unknown>)[key]);
      const identity = JSON.stringify(values);
      if (values.some((v) => typeof v !== "string" || !v) || seen.has(identity))
        throw Error("Missing or repeated record: " + table);
      seen.add(identity);
    }
    items.push(...schema.array().parse(page.data));
    if (items.length > count || (!page.data.length && items.length < count))
      throw Error("Truncated financial records");
  } while (items.length < count);
  return items;
}

const parent = z.object({ practice_id: z.literal(OWNER_BANK_PRACTICE) });
async function financialAccounts(db: AdminDb) {
  const [current, prior] = await Promise.all([
    practiceRows(
      db,
      "financial_accounts",
      "id,practice_id,name,nickname,mask,account_type,included_in_bookkeeping,is_active",
      bankSchema,
      "id",
      { included: true },
    ),
    practiceRows(
      db,
      "financial_accounts",
      "id,practice_id,account_type,included_in_bookkeeping",
      parent.extend({ id: z.string(), account_type: z.string(), included_in_bookkeeping: z.literal(false) }),
      "id",
      { included: false },
    ),
  ]);
  return [
    ...current,
    ...prior.map((a) => ({ ...a, name: "Excluded account", mask: null, nickname: null, is_active: false })),
  ].sort((a, b) => a.id.localeCompare(b.id));
}
export function includedBanks(input: FinanceInput) {
  return {
    column: "account_id" as const,
    ids: input.accounts.filter((a) => a.included_in_bookkeeping).map((a) => a.id),
  };
}
export async function practiceBooks(db: AdminDb) {
  const [entries, lines, books, accounts, sources] = await Promise.all([
    practiceRows(
      db,
      "accounting_journal_entries",
      "id,practice_id,entry_date,status,description,memo,source_type,source_transaction_id,transfer_kind",
      packageInputSchema.shape.entries.element,
    ),
    practiceRows(
      db,
      "accounting_journal_lines",
      "id,practice_id,journal_entry_id,financial_account_id,bookkeeping_account_id,debit_cents,credit_cents,memo",
      packageInputSchema.shape.lines.element,
    ),
    practiceRows(
      db,
      "bookkeeping_accounts",
      "id,practice_id,name,account_type,is_active,account_number,detail_type,external_source",
      packageInputSchema.shape.bookkeepingAccounts.element.extend({
        ...parent.shape,
        account_number: z.string().nullable(),
        detail_type: z.string().nullable(),
        external_source: z.enum(["manual", "quickbooks"]),
      }),
    ),
    financialAccounts(db),
    practiceRows(
      db,
      "accounting_source_baselines",
      "practice_id,document,source_sha256,is_active",
      parent.extend({ document: z.unknown(), source_sha256: z.string(), is_active: z.boolean() }),
      "source_sha256",
    ),
  ]);
  return {
    ledger: {
      practiceId: OWNER_BANK_PRACTICE,
      entries,
      lines,
      financialAccounts: accounts,
      bookkeepingAccounts: books,
    },
    accounts,
    sources,
  };
}

export async function practiceLedger(db: AdminDb): Promise<FinanceInput> {
  const [books, links, unassigned] = await Promise.all([
    practiceBooks(db),
    practiceRows(
      db,
      "accounting_transaction_links",
      "id,practice_id,financial_transaction_id,journal_entry_id",
      linkSchema,
    ),
    db
      .from("financial_transactions")
      .select("id", { head: true, count: "exact" })
      .eq("practice_id", OWNER_BANK_PRACTICE)
      .is("account_id", null),
  ]);
  if (unassigned.error || unassigned.count !== 0) throw Error("Unassigned bank activity");
  const read = (column: "id" | "account_id", ids: string[]) =>
    practiceRows(
      db,
      "financial_transactions",
      "id,practice_id,account_id,provider_transaction_id,connection_id,transaction_date,amount_cents,name,original_description,merchant_name,counterparty_name,review_status,review_note,bookkeeping_account_id,pending,is_removed,currency_code",
      feedSchema,
      "id",
      { column, ids },
    );
  const transactions = await read(
    "account_id",
    books.accounts.filter((a) => a.included_in_bookkeeping).map((a) => a.id),
  );
  // Keep posted history for a later-deselected bank without reading its other purchases.
  const required = new Set(links.map((l) => l.financial_transaction_id));
  for (const entry of books.ledger.entries)
    if (entry.source_transaction_id) required.add(entry.source_transaction_id);
  for (const t of transactions) required.delete(t.id);
  const prior = [...required];
  for (let i = 0; i < prior.length; i += 50) {
    const rows = await read("id", prior.slice(i, i + 50));
    transactions.push(...rows);
  }
  transactions.sort((a, b) => a.id.localeCompare(b.id));
  return {
    ...books,
    transactions,
    links,
  };
}

export const loadPracticeLedger = cache(async () => {
  const { supabase } = await requireFinanceAdmin();
  return consistentRead(supabase, () => practiceLedger(supabase));
});
