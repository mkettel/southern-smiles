import { practice, type Source } from "./source";
import type { Ledger } from "../../lib/finance-statements";
import { packageInputSchema } from "../../lib/accountant-package";
import { bankSchema, feedSchema, linkSchema } from "../../lib/finance-integrity";
import { parseLoans } from "../../lib/finance-lender-source";
import { readingSchema, resolutionSchema } from "../../lib/practice-close";
import { status, owner, version } from "../../lib/practice-evidence";
import { payrollSchema } from "../../lib/finance-payroll";
import { docSchema, type PackageInput } from "../../lib/finance-package";
import { savedAdjustment } from "../../lib/finance-adjustments";
import { assetRecord } from "../../lib/finance-assets";

export function readLedger(data: Source["data"]): Ledger {
  // Match practiceLedger's field projection and order exactly. Extra database
  // columns still live in the archive, but must not invalidate a signed close.
  return {
    practiceId: practice,
    entries: packageInputSchema.shape.entries.parse(JSON.parse(data.accounting_journal_entries)),
    lines: packageInputSchema.shape.lines.parse(JSON.parse(data.accounting_journal_lines)),
    bookkeepingAccounts: packageInputSchema.shape.bookkeepingAccounts.parse(
      JSON.parse(data.bookkeeping_accounts),
    ),
    financialAccounts: bankSchema.array().parse(JSON.parse(data.financial_accounts)),
  };
}

export function readFinanceInput(data: Source["data"]) {
  return {
    ledger: readLedger(data),
    sources: JSON.parse(data.accounting_source_baselines),
    transactions: feedSchema.array().parse(JSON.parse(data.financial_transactions)),
    accounts: bankSchema.array().parse(JSON.parse(data.financial_accounts)),
    links: linkSchema.array().parse(JSON.parse(data.accounting_transaction_links)),
  };
}

export function packageInput(
  data: Record<string, string>,
  states?: Source["connectionStates"],
): PackageInput {
  const rows = (key: string) => JSON.parse(data[key] ?? "[]");
  const byId = new Map(states?.map((c) => [c.id, c.status]));
  return {
    input: readFinanceInput(data),
    assets: assetRecord.array().parse(rows("accounting_fixed_assets")),
    adjustments: savedAdjustment.array().parse(rows("accounting_adjustments")),
    docs: docSchema.array().parse(rows("accounting_adjustment_files")),
    evidence: {
      readings: readingSchema.array().parse(rows("financial_balance_snapshots")),
      resolutions: resolutionSchema.array().parse(rows("accounting_close_resolutions")),
      versions: version.array().parse(rows("financial_close_versions")),
      accounts: owner.array().parse(rows("financial_accounts")),
      connections: status
        .array()
        .parse(rows("financial_connections"))
        .map((c) => ({ ...c, status: byId.get(c.id) ?? c.status })),
      loanHistory: parseLoans(data),
      payrollHistory: payrollSchema.array().parse(rows("accounting_payroll_runs")),
    },
  };
}
