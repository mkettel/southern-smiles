import type { FinanceInput } from "../finance-integrity";
import { pid, uid } from "./practice-db";
export const account = (n: number, name: string, account_type: string) => ({
  id: uid(n),
  name,
  account_type,
  is_active: true,
});
export const entry = (n: number, entry_date: string) => ({
  id: uid(n),
  practice_id: pid,
  entry_date,
  status: "posted" as const,
  memo: null,
  description: "Entry " + n,
  source_type: "manual",
  source_transaction_id: null,
});
export const line = (n: number, e: number, account: string, cents: number, financial = false) => ({
  id: uid(n),
  practice_id: pid,
  journal_entry_id: uid(e),
  memo: null,
  financial_account_id: financial ? account : null,
  bookkeeping_account_id: financial ? null : account,
  debit_cents: Math.max(cents, 0),
  credit_cents: Math.max(-cents, 0),
});
export const sourceAccount = (name: string, type: string, id: string) => ({
  ...account(20, name, type),
  id: "qb:" + id,
});
export const linked = (n: number, mask: string, type: string) => ({
  ...account(n, "Business " + mask, type),
  practice_id: pid,
  mask,
  nickname: null,
  included_in_bookkeeping: true,
});
export function basicBooks(): FinanceInput {
  const bank = linked(10, "1000", "depository");
  return {
    ledger: {
      practiceId: pid,
      financialAccounts: [bank],
      bookkeepingAccounts: [account(6, "Sales", "Income")],
      entries: [
        { ...entry(12, "2026-12-03"), source_transaction_id: uid(13), source_type: "bank_transaction" },
      ],
      lines: [line(14, 12, bank.id, 400, true), line(15, 12, uid(6), -400)],
    },
    sources: [
      {
        practice_id: pid,
        is_active: true,
        source_sha256: "b".repeat(64),
        document: {
          version: 1,
          sourceSha256: "b".repeat(64),
          openingDate: "2025-12-31",
          from: "2026-01-01",
          through: "2026-08-31",
          practiceId: pid,
          financialAccounts: [],
          expectedEntryCount: 1,
          expectedLineCount: 2,
          entries: [entry(50, "2025-12-31")],
          lines: [line(51, 50, "qb:cash", 10000), line(52, 50, "qb:equity", -10000)],
          closingBalances: { "qb:cash": 10000, "qb:equity": -10000 },
          bookkeepingAccounts: [
            sourceAccount("Checking (1000)", "Bank", "cash"),
            sourceAccount("Capital", "Equity", "equity"),
          ],
        },
      },
    ],
    accounts: [bank],
    transactions: [
      {
        practice_id: pid,
        id: uid(13),
        account_id: bank.id,
        transaction_date: "2026-12-03",
        name: "Sale",
        connection_id: uid(100),
        provider_transaction_id: "patient-test",
        amount_cents: -400,
        review_status: "reviewed",
        review_note: null,
        bookkeeping_account_id: uid(6),
        pending: false,
        is_removed: false,
        currency_code: "USD",
      },
    ],
    links: [{ practice_id: pid, id: uid(16), financial_transaction_id: uid(13), journal_entry_id: uid(12) }],
  };
}
export const reading = (day: string, balance_cents: number, n = 10) => ({
  account_id: uid(n),
  synced_at: day + "T07:00:00Z",
  balance_cents,
});
export const simpleReadings = [reading("2026-12-01", 10000), reading("2027-01-01", 10400)];
