import { PGlite } from "@electric-sql/pglite";
import { sampleData } from "./finance-reports";
import { uid, pid } from "./practice-db";
import { original } from "../finance-originals";
import {
  anchorSql,
  core,
  parseAnchor,
  payloadSql,
  tableList,
  verifySource,
  type Source,
} from "../../scripts/finance-recovery/source";

export const proof = Buffer.from("%PDF-1.7\nfictional evidence\n%%EOF");
export async function recoveryCopy(): Promise<Source> {
  const db = new PGlite();
  try {
    const { input } = sampleData();
    const ref = {
      id: "attachment",
      event: uid(111),
      email: "mail",
      size: proof.length,
      filename: "../../escape.pdf",
      content_type: "application/pdf",
      key: uid(111) + "/attachment",
    };
    const rows: Record<string, object[]> = {
      practices: [{ id: pid }],
      accounting_journal_entries: input.ledger.entries,
      accounting_journal_lines: input.ledger.lines.map((r) => ({ ...r, updated_by: uid(123) })),
      financial_transactions: input.transactions,
      financial_accounts: input.accounts.map((r) => ({ ...r, connection_id: null })),
      accounting_source_baselines: input.sources,
      accounting_transaction_links: input.links,
      bookkeeping_accounts: input.ledger.bookkeepingAccounts.map((a) => ({ ...a, practice_id: pid })),
      supply_invoice_events: [ref.event, uid(112)].map((id) => ({
        id,
        practice_id: pid,
        resend_email_id: "mail",
        source_message_id: "<" + id + "@example.invalid>",
        from_address: "office@example.invalid",
        attachment_count: 1,
        attachments: [ref],
      })),
      accounting_invoice_files: [{ id: uid(113), ...original(ref, proof) }],
    };
    const names = tableList([...core, "accounting_invoice_files"]);
    // Only fictional fields are generated below. The production payload builder
    // supplies ordering and redaction, and Postgres supplies the JSONB bytes.
    const extra: Record<string, string> = {
      practices: "id uuid primary key",
      profiles: "id uuid primary key,practice_id uuid",
      financial_connections:
        "id uuid,practice_id uuid,status text,access_token_ciphertext text,transactions_cursor text",
      owner_bank_snapshots: "week_start date,account_balances jsonb",
      financial_loan_auto_postings: "schedule_entry_id uuid,financial_transaction_id text",
      financial_balance_snapshots: "id uuid,practice_id uuid,account_id text",
      financial_loan_payments: "id uuid,practice_id uuid,financial_transaction_id text",
      financial_close_versions: "practice_id uuid,period text,signed_at timestamptz",
      financial_recurring_overrides: "practice_id uuid,stream_key text",
      financial_loan_auto_rules: "practice_id uuid,loan_id uuid",
      loan_close_reviews: "practice_id uuid,period text,task text",
    };
    for (const name of names) {
      const items = rows[name] ?? [];
      const fields = items.length
        ? Object.entries(items[0])
            .map(([k, v]) => {
              const type =
                typeof v === "object" && v !== null
                  ? "jsonb"
                  : typeof v === "number"
                    ? "bigint"
                    : typeof v === "boolean"
                      ? "boolean"
                      : "text";
              return '"' + k + '" ' + type;
            })
            .join(",")
        : "id uuid,practice_id uuid";
      await db.exec("create table public." + name + " (" + (extra[name] ?? fields) + ")");
      if (items.length)
        await db.query(
          "insert into public." +
            name +
            " select * from jsonb_populate_recordset(null::public." +
            name +
            ",$1::jsonb)",
          [JSON.stringify(items)],
        );
    }
    const meta = parseAnchor(names, (await db.query<Record<string, unknown>>(anchorSql(names))).rows[0]);
    const data: Source["data"] = {};
    for (const name of names) {
      const { rows } = await db.query<{ payload: string }>(
        "select convert_from(payload,'UTF8') as payload from (" + payloadSql(name) + ") p",
      );
      data[name] = rows[0].payload;
    }
    const copy = { ...meta, captured: "2027-01-02T07:30:00Z", data };
    verifySource(copy);
    return copy;
  } finally {
    await db.close();
  }
}
