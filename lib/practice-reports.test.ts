import assert from "node:assert/strict";
import test from "node:test";
import { sampleData } from "./testing/finance-reports";
import { recoveryCopy } from "./testing/recovery-copy";
import { entry, line } from "./testing/close-books";
import { uid } from "./testing/practice-db";
import { practiceReports } from "./practice-reports";
import { compareReports } from "../scripts/finance-recovery/report-parity";
import { buildReports, reportDates } from "./finance-package";

const now = new Date("2027-01-02T08:00:00Z");
test("the dashboard, close and accountant use posted activity, not the feed or a covered journal", () => {
  const sample = sampleData();
  const { ledger, transactions } = sample.input;
  transactions[0].amount_cents = -500001;
  ledger.entries.push(
    entry(80, "2025-12-31"),
    entry(81, "2026-08-31"),
    { ...entry(82, "2026-12-31"), status: "voided" },
    { ...entry(83, "2026-12-31"), status: "draft" },
    entry(84, "2027-01-03"),
  );
  for (const n of [80, 81, 82, 83, 84])
    ledger.lines.push(line(300 + n, n, uid(10), 9000, true), line(400 + n, n, uid(6), -9000));
  const result = practiceReports(sample.input, now);
  const month = (key: string) => result.periods.find((p) => p.key === key)!;
  const dec = month("month:2026-12");
  assert.equal(dec.revenueCents, 400);
  assert.equal(dec.expenseCents, 525);
  assert.equal(dec.netIncomeCents, -125);
  assert.equal(month("month:2026-08").netIncomeCents, 0);
  assert(!month("month:2025-12"));
  assert.equal(month("year").netIncomeCents, 300);
  assert.equal(month("all_time").netIncomeCents, 175);
  assert.equal(result.months.at(-1)?.revenueCents, 300);
  const report = buildReports(sample, reportDates("2026-12", "2026-12", "2026-12"), 7);
  assert.equal(report.profit.net, dec.netIncomeCents);
  assert.doesNotMatch(JSON.stringify(result), /DO_NOT_DISCLOSE|patient-test|updated_by/);
});

test("Phoenix midnight controls both the trend and the selected month", () => {
  const sample = sampleData();
  const last = practiceReports(sample.input, new Date("2027-01-01T06:59:59Z"));
  const first = practiceReports(sample.input, new Date("2027-01-01T07:00:00Z"));
  assert.equal(last.periods[0].key, "month:2026-12");
  assert.equal(last.periods[0].netIncomeCents, -125);
  assert.equal(first.periods[0].key, "month:2027-01");
  assert.equal(first.periods[0].netIncomeCents, 300);
});

test("incomplete, mis-scoped or unbalanced ledgers fail instead of using bank amounts", () => {
  const sample = sampleData();
  const input = sample.input;
  assert.throws(() => practiceReports({ ...input, sources: [] }, now), /opening source/);
  assert.throws(
    () => practiceReports({ ...input, ledger: { ...input.ledger, practiceId: "household" } }, now),
    /Practice/,
  );
  input.sources[0].source_sha256 = "1".repeat(64);
  assert.throws(() => practiceReports(input, now), /source identity/);
  input.sources[0].source_sha256 = "b".repeat(64);
  input.ledger.lines[1].credit_cents++;
  assert.throws(() => practiceReports(input, now), /Unbalanced/);
});

test("the read-only comparison checks every calendar month including the current partial period", async () => {
  const source = await recoveryCopy();
  const result = compareReports(source);
  assert.equal(result.months, 13);
  assert.deepEqual(result.newDifferences, []);
  assert(!result.oldDifferences.includes("2026-12"));
});
