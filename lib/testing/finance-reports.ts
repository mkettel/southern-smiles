import { basicBooks, entry, line, account, simpleReadings } from "./close-books";
import { uid, pid } from "./practice-db";
import { buildReports, reportDates, type PackageInput } from "../finance-package";
export function sampleData(): PackageInput {
  const input = basicBooks();
  const { ledger } = input;
  ledger.bookkeepingAccounts.push(
    account(20, "Owner contributions", "Equity"),
    account(21, "Loan", "Long Term Liabilities"),
    account(22, "Fixtures", "Fixed Assets"),
    account(23, "Accumulated depreciation", "Fixed Assets"),
    account(24, "Depreciation", "Expenses"),
    account(25, "=TEXT(1)", "Expenses"),
  );
  ledger.entries.push(
    entry(30, "2026-12-05"),
    entry(31, "2026-12-08"),
    entry(32, "2026-12-11"),
    entry(33, "2026-12-31"),
    entry(34, "2026-12-31"),
    entry(35, "2027-01-01"),
  );
  ledger.lines.push(
    line(61, 30, uid(10), 8000, true),
    line(62, 30, uid(20), -8000),
    line(63, 31, uid(10), 2000, true),
    line(64, 31, uid(21), -2000),
    line(65, 32, uid(10), -3200, true),
    line(66, 32, uid(22), 3200),
    line(67, 33, uid(23), -500),
    line(68, 33, uid(24), 500),
    line(69, 34, uid(10), -25, true),
    line(70, 34, uid(25), 25),
    line(71, 35, uid(10), 300, true),
    line(72, 35, uid(6), -300),
  );
  ledger.entries[0].description = "DO_NOT_DISCLOSE";
  return {
    input,
    adjustments: [],
    docs: [],
    assets: [
      {
        id: uid(75),
        practice_id: pid,
        asset_code: "A-1",
        asset_name: "Fixtures",
        ledger_key: "bookkeeping:" + uid(22),
        as_of: "2026-12-31",
        in_service: "2026-12-11",
        disposed_on: null,
        cost_cents: 3200,
        accumulated_cents: 500,
        ytd_expense_cents: 500,
        method: "Straight line",
        reference: "CPA 001",
        created_at: "2027-01-01T07:00:00.000Z",
      },
    ],
    evidence: {
      connections: [],
      accounts: [],
      payrollHistory: [],
      loanHistory: { loans: [], payments: [], reviews: [], scheduled: [] },
      readings: simpleReadings,
      resolutions: [],
      versions: [],
    },
  };
}
export const samplePackage = () =>
  buildReports(sampleData(), reportDates("2026-01", "2026-12", "2026-12"), 42);
