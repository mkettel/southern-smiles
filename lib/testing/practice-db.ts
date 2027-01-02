import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { OWNER_BANK_PRACTICE } from "../owner-bank-stats";

export const migration = (name: string) =>
  readFileSync(new URL("../../supabase/migrations/" + name + ".sql", import.meta.url), "utf8");
export const uid = (n: number) => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
export const pid = OWNER_BANK_PRACTICE;
export const owner = uid(2);

export async function practiceDb() {
  const db = new PGlite();
  const journal = migration("20260809200929_add_accounting_journal");
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create table practices(id uuid primary key, slug text);
      create table profiles(id uuid primary key, practice_id uuid,role text,is_active boolean);
      create table bookkeeping_accounts(id uuid primary key, practice_id uuid, name text,account_type text,is_active boolean default true);
      create table financial_connections(id uuid primary key, practice_id uuid, institution_name text);
      create table financial_accounts(id uuid primary key, practice_id uuid, name text, official_name text,
        mask text, account_type text, account_subtype text, is_active boolean default true,
        included_in_bookkeeping boolean default true,connection_id uuid);
      create table financial_transactions(id uuid primary key, practice_id uuid, account_id uuid, name text,
        amount_cents bigint, transaction_date date, original_description text, currency_code text default 'USD',
        pending boolean default false, is_removed boolean default false, review_status text default 'pending',
        bookkeeping_category text, bookkeeping_account_id uuid, category_source text, reviewed_by uuid,
        review_note text, reviewed_at timestamptz, updated_at timestamptz default now());
      ${journal.slice(journal.indexOf("CREATE TABLE accounting_journal_entries"), journal.indexOf("CREATE OR REPLACE FUNCTION exclude_financial_transaction"))}
      insert into practices values ('${pid}','ssmiles'), ('${uid(1)}','household');
      insert into profiles values ('${owner}','${pid}','admin',true), ('${uid(3)}','${uid(1)}','admin',true),
        ('${uid(4)}','${pid}','admin',false),('${uid(5)}','${pid}','member',true);
      insert into bookkeeping_accounts values ('${uid(6)}','${pid}','Fixtures','Fixed Assets',true),
        ('${uid(7)}','${pid}','Depreciation','Expenses',true), ('${uid(8)}','${uid(1)}','Home','Expenses',true),
        ('${uid(9)}','${pid}','Inactive','Expenses',false);
      insert into financial_accounts values
        ('${uid(10)}','${pid}','Practice',null,'1000','depository','checking'),
        ('${uid(11)}','${pid}','Practice Cash Card ...2000',null,'2000','credit','credit card'),
        ('${uid(12)}','${uid(1)}','Personal',null,'3000','depository','checking');
      create table financial_loans(id uuid primary key, practice_id uuid,bookkeeping_account_id uuid);
      create table financial_loan_payments(id uuid primary key, practice_id uuid,loan_id uuid,payment_date date,journal_entry_id uuid);
      create table loan_close_reviews(practice_id uuid, period text,task text,evidence text,checked_by uuid);
      create table financial_balance_snapshots(id uuid, practice_id uuid,account_id uuid,balance_cents bigint);
      create table financial_loan_auto_rules(loan_id uuid, practice_id uuid);
      create table financial_loan_schedule_entries(id uuid,practice_id uuid,loan_id uuid);
      create table bookkeeping_auto_rules(id uuid,practice_id uuid);
      create table bookkeeping_vendor_rules(id uuid,practice_id uuid);
      create table accounting_source_baselines(practice_id uuid,document jsonb,is_active boolean,source_sha256 text);
      insert into accounting_source_baselines values ('${pid}','{"through":"2026-08-31"}',true,'source');
      insert into financial_loans values ('${uid(35)}','${pid}','${uid(6)}');
      ${migration("20261231061000_financial_close")}
      ${migration("20261113045926_auto_post_named_card_payments")}
      ${migration("20261113053000_reference_transfers")}
      ${migration("20261113060000_us_bank_card_payments")}
      grant select on all tables in schema public to service_role;
      ${migration("20270102063427_practice_ledger_guardrails")}
      insert into financial_close_versions(practice_id,period,fingerprint,snapshot,notes,signed_by)
      values ('${pid}','2026-11','abc','{}','Signed','${owner}');
    `);
    return db;
  } catch (e) {
    await db.close();
    throw e;
  }
}
