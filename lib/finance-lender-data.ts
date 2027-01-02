import "server-only";
import { practiceRows, type AdminDb } from "./finance-data";
import {
  lenderSchema,
  scheduleSchema,
  loanPaymentSchema,
  lenderReviewSchema,
  type LoansInput,
} from "./finance-lender-source";

export async function loadLenderInput(db: AdminDb): Promise<LoansInput> {
  const [loans, payments, scheduled, reviews] = await Promise.all([
    practiceRows(db, "financial_loans", Object.keys(lenderSchema.shape).join(","), lenderSchema),
    practiceRows(
      db,
      "financial_loan_payments",
      Object.keys(loanPaymentSchema.shape).join(","),
      loanPaymentSchema,
    ),
    practiceRows(
      db,
      "financial_loan_schedule_entries",
      Object.keys(scheduleSchema.shape).join(","),
      scheduleSchema,
    ),
    practiceRows(db, "accounting_lender_reviews", "*", lenderReviewSchema),
  ]);
  return { loans, payments, scheduled, reviews };
}
