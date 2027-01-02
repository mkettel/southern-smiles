import "server-only";
import { cache } from "react";
import { requireFinanceAdmin } from "./finance-admin";
import { consistentRead, practiceLedger, practiceRows, includedBanks } from "./finance-data";
import { payrollSchema } from "./finance-payroll";
import { loadLenderInput } from "./finance-lender-data";
import { readingSchema, resolutionSchema } from "./practice-close";
import { version, status, owner } from "./practice-evidence";
import { assetRecord } from "./finance-assets";
import { savedAdjustment } from "./finance-adjustments";
import { buildReports, docSchema, reportDates } from "./finance-package";

export const loadReports = cache(async (start: string, end: string) => {
  const dates = reportDates(start, end);
  const { supabase: db } = await requireFinanceAdmin();
  const { value, revision } = await consistentRead(db, async () => {
    const input = await practiceLedger(db);
    const [
      assets,
      adjustments,
      docs,
      resolutions,
      connections,
      accounts,
      readings,
      versions,
      payrollHistory,
      loanHistory,
    ] = await Promise.all([
      practiceRows(db, "accounting_fixed_assets", Object.keys(assetRecord.shape).join(","), assetRecord),
      practiceRows(
        db,
        "accounting_adjustments",
        Object.keys(savedAdjustment.shape).join(","),
        savedAdjustment,
      ),
      practiceRows(db, "accounting_adjustment_files", "practice_id,adjustment_id,sha256", docSchema),
      practiceRows(db, "accounting_close_resolutions", "*", resolutionSchema),
      practiceRows(db, "financial_connections", Object.keys(status.shape).join(","), status),
      practiceRows(db, "financial_accounts", Object.keys(owner.shape).join(","), owner),
      practiceRows(
        db,
        "financial_balance_snapshots",
        "account_id,synced_at,balance_cents",
        readingSchema,
        "id",
        includedBanks(input),
      ),
      practiceRows(
        db,
        "financial_close_versions",
        Object.keys(version.shape).join(","),
        version,
        "signed_at",
      ),
      practiceRows(db, "accounting_payroll_runs", "*", payrollSchema),
      loadLenderInput(db),
    ]);
    return {
      input,
      assets,
      adjustments,
      docs,
      evidence: { resolutions, connections, accounts, readings, versions, payrollHistory, loanHistory },
    };
  });
  return buildReports(value, dates, revision);
});
