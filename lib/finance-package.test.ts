import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { unzipSync, strFromU8 } from "fflate";
import { samplePackage, sampleData } from "./testing/finance-reports";
import { uid, owner, pid, practiceDb, migration } from "./testing/practice-db";
import { entry, line, linked, account } from "./testing/close-books";
import { buildReports, reportDates } from "./finance-package";
import { parseAsset } from "./finance-assets";
import { csvBundle, excelFile } from "./finance-download";
import { summaryPdf } from "./finance-pdf";

const dates = reportDates("2026-01", "2026-12", "2027-01");
test("completed single-year spans only", () => {
  assert.throws(() => reportDates("2026-11", "2026-10", "2026-12"));
  assert.throws(() => reportDates("2026-12", "2027-01", "2027-01"));
  assert.throws(() => reportDates("2027-01", "2027-01", "2026-12"));
  assert.throws(() => reportDates("2026-12", "2026-13", "2027-01"));
});
test("reports tie and opening is carried once; earnings view leaves ledger intact", () => {
  const p = samplePackage();
  assert.equal(p.profit.net, -125);
  assert.equal(p.balance.assets, 19875);
  assert.equal(p.balance.liabilities, 2000);
  assert.equal(p.balance.difference, 0);
  assert.equal(p.cash.opening, 10000);
  assert.equal(p.cash.closing, 17175);
  assert.deepEqual(
    p.cash.categories.map((s) => s.total),
    [375, -3200, 10000, 0],
  );
  assert.equal(p.tables.length, 24);
  assert.equal(p.reviews.length, 4);
  assert.equal(p.signed, 0);
  assert.equal(p.imported.length, 8);
  assert.equal(p.register.status, "Amounts agree");
  const next = buildReports(sampleData(), reportDates("2027-01", "2027-01", "2027-01"), 42);
  assert.equal(next.balance.carriedEarnings, -125);
  assert.equal(next.balance.currentEarnings, 300);
  assert.equal(next.cash.opening, p.cash.closing);
  const [tb, raw] = next.tables.filter((t) => ["Trial balance", "Unclosed trial"].includes(t.name));
  assert.equal(tb.rows.find((r) => r[0] === "Sales")?.[3], 0);
  assert.equal(raw.rows.find((r) => r[0] === "Sales")?.[3], 400);
  assert.equal(tb.rows.find((r) => r[0] === "Unclosed prior earnings")?.[2], 125);
  assert.equal(next.register.status, "Refresh asset values");
});
test("cross-scope records, missing baseline, broken journal and unsupported posting are rejected", () => {
  for (const change of [
    (d: ReturnType<typeof sampleData>) => {
      d.input.ledger.practiceId = uid(1);
    },
    (d: ReturnType<typeof sampleData>) => {
      d.assets[0].practice_id = uid(1) as typeof pid;
    },
    (d: ReturnType<typeof sampleData>) => {
      d.input.sources = [];
    },
    (d: ReturnType<typeof sampleData>) => {
      d.input.ledger.lines[0].debit_cents++;
    },
    (d: ReturnType<typeof sampleData>) => {
      d.adjustments.push({
        id: uid(30),
        practice_id: pid,
        reference: "Test",
        status: "posted",
        category: "manual",
        reason: "Testing",
        reverses_id: null,
        effective_date: "2026-12-05",
        lines: [
          { account: uid(22), debit: 5, credit: 0 },
          { account: uid(21), credit: 5, debit: 0 },
        ],
        created_at: "test",
        created_by: owner,
        approved_at: "test",
        approved_by: owner,
        approved_fingerprint: "test",
        journal_entry_id: uid(30),
      });
    },
  ]) {
    const data = sampleData();
    change(data);
    assert.throws(() => buildReports(data, dates, 42));
  }
});
test("no double count internal transfers or noncash movements; flag ambiguous cash and isolate holding assets", () => {
  const data = sampleData(),
    other = linked(90, "1111", "depository"),
    ledger = data.input.ledger;
  data.input.accounts.push(other);
  if (ledger.financialAccounts !== data.input.accounts) ledger.financialAccounts.push(other);
  ledger.bookkeepingAccounts.push(account(91, "QuickBooks Tax Holding Account", "Other Current Assets"));
  ledger.entries.push(entry(80, "2026-12-01"), entry(81, "2026-12-02"), entry(82, "2026-12-03"));
  ledger.lines.push(
    line(91, 80, uid(10), -100, true),
    line(92, 80, uid(90), 100, true),
    line(93, 81, uid(10), -200, true),
    line(94, 81, uid(21), -500),
    line(95, 81, uid(22), 700),
    line(96, 82, uid(10), -150, true),
    line(97, 82, uid(91), 150),
  );
  const p = buildReports(data, dates, 42);
  assert.equal(p.cash.unclassified, 1);
  assert.deepEqual(
    p.cash.categories.map((s) => s.total),
    [225, -3200, 10000, -200],
  );
  assert.equal(p.cash.closing, 16825);
  assert.equal(p.reviews.at(-1)?.payroll.liabilities.taxes.closing, 0);
  assert.equal(
    p.cash.activity.some((a) => a.id === uid(80)),
    false,
  );
});
test("asset workpapers are versioned, not ledger effects, including a later disposal", () => {
  const data = sampleData(),
    first = data.assets[0];
  data.assets.push(
    { ...first, id: uid(76), created_at: "2027-01-01T12:00:00.000Z", reference: "CPA 002", cost_cents: 3210 },
    { ...first, id: uid(77), as_of: "2027-01-31", disposed_on: "2027-01-31" },
  );
  const p = buildReports(data, dates, 42);
  assert.equal(p.register.versions.length, 2);
  assert.equal(p.register.latest[0].cost_cents, 3210);
  assert.equal(p.register.status, "Register and journal differ");
  assert.deepEqual(samplePackage().balance, p.balance);
  assert.equal(
    buildReports(data, reportDates("2027-01", "2027-01", "2027-01"), 42).register.totals[0].listed,
    0,
  );
  const f = new FormData();
  for (const [k, v] of Object.entries({ ...first, cost: "32", accumulated: "5.00", ytd: "5.00" }))
    if (v !== null) f.set(k, String(v));
  assert.equal(parseAsset(f).cost_cents, 3200);
  f.set("ytd", "6");
  assert.throws(() => parseAsset(f));
  f.set("ytd", "");
  assert.throws(() => parseAsset(f));
});
test("private files use explicit text, numeric money, no memos and independently checkable hashes", async () => {
  const p = samplePackage(),
    bytes = unzipSync(csvBundle(p));
  const manifest = JSON.parse(strFromU8(bytes["manifest.json"]));
  assert.equal(manifest.report_sha256, p.digest);
  for (const item of manifest.inventory) {
    assert.equal(createHash("sha256").update(bytes[item.name]).digest("hex"), item.sha256);
    assert.doesNotMatch(strFromU8(bytes[item.name]), /DO_NOT_DISCLOSE|patient-test/);
  }
  assert.match(strFromU8(bytes["02-profit-and-loss.csv"]), /"'=TEXT\(1\)"/);
  assert.match(strFromU8(bytes["02-profit-and-loss.csv"]), /,-1\.25,/);
  const x = unzipSync(await excelFile(p));
  const sheet = strFromU8(x["xl/worksheets/sheet2.xml"]);
  assert.match(sheet, /<v>-1\.25<\/v>/);
  assert.doesNotMatch(sheet, /<f[> ]/);
  assert.match(strFromU8(x["xl/worksheets/sheet7.xml"]), /autoFilter ref="A1:H33"/);
  assert.doesNotMatch(strFromU8(x["xl/sharedStrings.xml"]), /DO_NOT_DISCLOSE/);
  const pdf = await summaryPdf(p);
  assert.ok(pdf.length > 9000);
  assert.equal(pdf.toString("ascii", 0, 5), "%PDF-");
  assert.notEqual(buildReports(sampleData(), dates, 43).digest, p.digest);
});
test("asset SQL: practice admin and revision required; ledger untouched and no direct edits", async () => {
  const db = await practiceDb();
  try {
    await db.exec(
      migration("20270102064350_practice_adjustments") +
        migration("20270102071546_practice_asset_workpapers"),
    );
    await db.exec("set role service_role");
    const rev = async () =>
      Number(
        (await db.query<{ n: number }>("select count(*) as n from accounting_change_history")).rows[0].n,
      );
    const start = await rev();
    const source = {
      ...sampleData().assets[0],
      ledger_key: "bookkeeping:" + uid(6),
      as_of: "2025-12-31",
      in_service: "2025-12-11",
    };
    const save = (v: typeof source, who = owner, tenant: string = pid, n = start) =>
      db.query("select finance_record_asset($1,$2,$3,$4::jsonb)", [tenant, who, n, JSON.stringify(v)]);
    await assert.rejects(save(source, uid(3)), /administrator/);
    await assert.rejects(save(source, uid(3), uid(1)), /administrator/);
    await assert.rejects(save({ ...source, ledger_key: "bookkeeping:" + uid(7) }), /Invalid asset/);
    await save(source);
    assert.equal(await rev(), start + 1);
    await assert.rejects(save({ ...source, reference: "B-0002" }), /Books changed/);
    await assert.rejects(save(source, owner, pid, start + 1), /duplicate/);
    await assert.rejects(db.exec("update accounting_fixed_assets set cost_cents=2222"), /permission denied/);
    assert.equal((await db.query("select * from accounting_journal_entries")).rows.length, 0);
    await db.exec("reset role;set role authenticated");
    await assert.rejects(db.query("select * from accounting_fixed_assets"), /permission denied/);
  } finally {
    await db.close();
  }
});
