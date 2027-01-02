import { z } from "zod";
import { OWNER_BANK_PRACTICE } from "./owner-bank-stats";
const owned = z.object({ id: z.uuid(), practice_id: z.literal(OWNER_BANK_PRACTICE) });
const amount = z.number().int().nonnegative();
export const lenderSchema = owned.extend({
  bookkeeping_account_id: z.uuid(),
  linked_financial_account_id: z.uuid().nullable(),
  name: z.string(),
  lender_name: z.string(),
  loan_type: z.string(),
  status: z.enum(["active", "paid_off", "archived"]),
  is_personal: z.boolean(),
  account_reference: z.string().nullable(),
  terms_status: z.string(),
  interest_method: z.string(),
  annual_interest_rate: z.number().min(0).max(100).nullable(),
  payment_frequency: z.string().nullable(),
  scheduled_payment_cents: amount.nullable(),
  balance_anchor_date: z.iso.date(),
  balance_anchor_cents: amount,
  original_principal_cents: amount.nullable(),
  current_balance_cents: amount,
  balance_as_of_date: z.iso.date(),
  originated_on: z.iso.date().nullable(),
});
export const loanPaymentSchema = owned.extend({
  loan_id: z.uuid(),
  financial_transaction_id: z.uuid().nullable(),
  journal_entry_id: z.uuid().nullable(),
  payment_date: z.iso.date(),
  total_cents: amount,
  principal_cents: amount,
  interest_cents: amount,
  fee_cents: amount,
  activity_kind: z.enum(["payment", "draw", "adjustment"]),
  balance_after_cents: amount.nullable(),
  source: z.string(),
});
export const scheduleSchema = owned.extend({
  loan_id: z.uuid(),
  due_date: z.iso.date(),
  payment_number: z.number().int(),
  payment_cents: amount,
  principal_cents: z.number().int(),
  interest_cents: amount,
  fee_cents: amount,
  balance_after_cents: amount,
  source_document: z.string().nullable(),
});
export const lenderReviewSchema = owned.extend({
  bookkeeping_account_id: z.uuid(),
  period: z.string().regex(/^20\d\d-(0[1-9]|1[012])$/),
  kind: z.enum(["statement", "amendment"]),
  as_of: z.iso.date(),
  principal_cents: amount.nullable(),
  ytd_cost_cents: amount.nullable(),
  payment_cents: amount.nullable(),
  reference: z.string().trim().min(5).max(240),
  notes: z.string().trim().min(5).max(500),
  basis: z.string().regex(/^[0-9a-f]{64}$/),
  created_at: z.string(),
  created_by: z.uuid(),
});
export type Lender = z.infer<typeof lenderSchema>;
export type LoanPayment = z.infer<typeof loanPaymentSchema>;
export type Instalment = z.infer<typeof scheduleSchema>;
export type LenderReview = z.infer<typeof lenderReviewSchema>;
export type LoansInput = {
  loans: Lender[];
  payments: LoanPayment[];
  scheduled: Instalment[];
  reviews: LenderReview[];
};
export function parseLoans(data: Record<string, string>): LoansInput {
  return {
    loans: lenderSchema.array().parse(JSON.parse(data.financial_loans)),
    payments: loanPaymentSchema.array().parse(JSON.parse(data.financial_loan_payments)),
    scheduled: scheduleSchema.array().parse(JSON.parse(data.financial_loan_schedule_entries)),
    reviews: lenderReviewSchema.array().parse(JSON.parse(data.accounting_lender_reviews ?? "[]")),
  };
}
