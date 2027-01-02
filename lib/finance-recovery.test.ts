import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { recoveryKeyId } from "../scripts/finance-recovery/receipts";
import { verifiedReceipt } from "../scripts/finance-recovery/publish-restore";
import {
  core,
  requireReleaseScope,
  parseAnchor,
  practice,
  sha,
  tableList,
  verifySource,
  type Source,
} from "../scripts/finance-recovery/source";
import { prepare, seal, openArchive, verifyArchive } from "../scripts/finance-recovery/archive";
import { recoveryHealth, type RecoveryEvent } from "./finance-recovery";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import {
  invoiceRefs,
  missingOriginals,
  original,
  readOriginal,
  preserveOriginals,
  validateFile,
} from "./finance-originals";
import { migration, uid, owner } from "./testing/practice-db";

const pdf = Buffer.from("%PDF-1.7\nexample\n%%EOF");
const invoice = {
  id: "15368805-2382-4435-98b9-31e6fb947614",
  practice_id: practice,
  resend_email_id: "m",
  attachment_count: 1,
  attachments: [{ id: "doc", content_type: "application/pdf", filename: "invoice.pdf", size: pdf.length }],
};
function fixture(change: Record<string, unknown[]> = {}): Source {
  const rows: Record<string, unknown[]> = {
    practices: [{ id: practice }],
    supply_invoice_events: [invoice],
    ...change,
  };
  const tables = [...core, ...(rows.accounting_invoice_files ? ["accounting_invoice_files"] : [])];
  const data = Object.fromEntries(tableList(tables).map((name) => [name, JSON.stringify(rows[name] ?? [])]));
  return {
    data,
    manifest: Object.entries(data).map(([name, file]) => ({
      name,
      n: JSON.parse(file).length,
      bytes: Buffer.byteLength(file),
      hash: sha(file),
    })),
    captured: "2027-01-01T13:00:00Z",
    snapshot: "test",
    version: "17",
    catalog: tables.map((name) => ({
      name,
      columns: [{ name: "id", type: "uuid", required: true, default: null }],
      constraints: [],
      indexes: [],
      triggers: [],
      policies: [],
      grants: [],
      rls: true,
    })),
    routines: "[]",
  };
}
const keys = () =>
  generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
test("independent key is required to recover the encrypted archive, including documents", async () => {
  const pair = keys();
  const archive = await prepare(fixture(), async () => pdf);
  assert.deepEqual(archive.missing, []);
  const sealed = await seal(archive, pair.publicKey);
  assert(!sealed.includes("invoice.pdf"));
  assert.deepEqual(await openArchive(sealed, pair.privateKey), archive);
  await assert.rejects(openArchive(sealed, keys().privateKey));
  const pieces = sealed.split(".");
  pieces[3] = (pieces[3][0] === "a" ? "b" : "a") + pieces[3].slice(1);
  await assert.rejects(openArchive(pieces.join("."), pair.privateKey));
  archive.documents[0].content = "bad";
  assert.throws(() => verifyArchive(archive), /checksum/);
});
test("unavailable attachments are partial, never silently complete", async () => {
  const partial = await prepare(fixture(), async () => Buffer.alloc(pdf.length));
  assert.equal(partial.missing.length, 1);
  verifyArchive(partial);
  partial.missing = [];
  assert.throws(() => verifyArchive(partial), /inventory/);
  await assert.rejects(prepare(fixture({ supply_invoice_events: [invoice, invoice] })), /Duplicate/);
});
test("fail closed on table drift, changes after the anchor, token leaks and mixed tenants", () => {
  assert.throws(() => tableList([...core, "financial_new"]), /inventory/);
  const bad = fixture();
  bad.data.financial_transactions = "[{}]";
  assert.throws(() => verifySource(bad), /checksum/);
  assert.throws(
    () =>
      verifySource(
        fixture({ financial_connections: [{ practice_id: practice, access_token_ciphertext: "not empty" }] }),
      ),
    /Unsafe/,
  );
  assert.throws(
    () => verifySource(fixture({ financial_accounts: [{ practice_id: "another" }] })),
    /boundary/,
  );
  assert.throws(
    () =>
      verifySource(fixture({ owner_bank_snapshots: [{ account_balances: [{ account_id: "elsewhere" }] }] })),
    /snapshot/,
  );
  assert.throws(
    () => verifySource(fixture({ financial_loan_auto_postings: [{ schedule_entry_id: "foreign" }] })),
    /loan/,
  );
});
const now = Date.parse("2027-01-01T13:01:00Z");
const ok: RecoveryEvent = {
  kind: "backup",
  outcome: "verified",
  captured_at: "2027-01-01T13:00:00Z",
  finished_at: "2027-01-01T13:00:01Z",
  archive_sha256: "d".repeat(64),
  key_sha256: "a".repeat(64),
  report_sha256: "b".repeat(64),
  table_count: 30,
  row_count: 12,
  documents: 1,
  missing_documents: 0,
  step: "complete",
  elapsed_ms: 1000,
};
test("temporary drills cannot satisfy backup and retained-key requirements", () => {
  assert.equal(recoveryHealth([{ ...ok, kind: "drill" }], now).alerts.length, 2);
  const both: RecoveryEvent[] = [ok, { ...ok, kind: "restore" }];
  assert.deepEqual(recoveryHealth(both, now).alerts, []);
  assert.equal(recoveryHealth(both, now + 91 * 86400000).alerts.length, 2);
  assert.match(
    recoveryHealth([{ ...ok, outcome: "partial", missing_documents: 1 }], now).alerts[0],
    /missing/,
  );
  assert.match(
    recoveryHealth(
      [...both, { ...ok, outcome: "failed", step: "seal", finished_at: new Date(now).toISOString() }],
      now,
    ).alerts[0],
    /failed/,
  );
});

test("nightly capture requires the whole release; older archives remain restorable", () => {
  const original = fixture();
  verifySource(original);
  requireReleaseScope(original.catalog, true);
  assert.throws(() => requireReleaseScope(original.catalog), /inventory/);
  const mixed = fixture({ accounting_invoice_files: [] });
  for (const before of [false, true])
    assert.throws(() => requireReleaseScope(mixed.catalog, before), /inventory/);
  const next = [
    "financial_recovery_events",
    "accounting_adjustments",
    "accounting_adjustment_events",
    "accounting_adjustment_files",
    "accounting_change_history",
    "accounting_payroll_runs",
    "accounting_lender_reviews",
    "accounting_close_resolutions",
    "accounting_fixed_assets",
    "accounting_invoice_files",
  ];
  const upgraded = [...original.catalog, ...next.map((name) => ({ ...original.catalog[0], name }))];
  assert.throws(() => requireReleaseScope(upgraded), /receipt schema/);
  upgraded[core.length].columns = ["key_sha256", "report_sha256"].map((name) => ({
    ...original.catalog[0].columns[0],
    name,
  }));
  assert.throws(() => requireReleaseScope(upgraded), /statement support/);
  upgraded.find((t) => t.name === "accounting_close_resolutions")!.columns = [
    "statement_id",
    "bank_item_id",
    "bank_amount_cents",
    "bank_date",
  ].map((name) => ({ ...original.catalog[0].columns[0], name }));
  requireReleaseScope(upgraded);
  assert.throws(() => requireReleaseScope(upgraded, true), /inventory/);
  for (const missing of next)
    assert.throws(() => requireReleaseScope(upgraded.filter((t) => t.name !== missing)), /inventory/);
  const oldRestore = { ...ok, kind: "restore" as const };
  const backup = {
    ...ok,
    table_count: 40,
    finished_at: "2027-01-01T13:00:30Z",
    archive_sha256: "2".repeat(64),
  };
  assert(!recoveryHealth([backup, ok, oldRestore], now).test);
});

test("reject unscoped owner readings and new connection fields before retrieving rows", () => {
  const original = fixture();
  const anchor = {
    names: JSON.stringify(core),
    manifest: JSON.stringify(original.manifest),
    captured: original.captured,
    catalog: JSON.stringify(original.catalog),
    snapshot: original.snapshot,
    routines: original.routines,
    connection_states: "[]",
    version: original.version,
    owner_snapshots_scoped: true,
    assigned_bank_items: true,
  };
  parseAnchor(tableList(core), anchor);
  assert.throws(
    () => parseAnchor(tableList(core), { ...anchor, assigned_bank_items: false }),
    /Unassigned bank activity/,
  );
  assert.throws(
    () => parseAnchor(tableList(core), { ...anchor, owner_snapshots_scoped: false }),
    /Unassigned/,
  );
  const table = original.catalog.find((t) => t.name === "financial_connections")!;
  table.columns.push({ ...table.columns[0], name: "unexpected_secret" });
  assert.throws(
    () => parseAnchor(tableList(core), { ...anchor, catalog: JSON.stringify(original.catalog) }),
    /connection fields/,
  );
});
test("a retained test has to match an actual recorded archive for the active public key", () => {
  const restore = { ...ok, kind: "restore" as const };
  for (const change of [
    { key_sha256: "c".repeat(64) },
    { archive_sha256: "1".repeat(64) },
    { report_sha256: "3".repeat(64) },
    { documents: 2 },
    { row_count: 623 },
    { finished_at: "2028-01-01T00:00:00Z" },
  ]) {
    assert.equal(recoveryHealth([ok, { ...restore, ...change }], now).test, undefined);
  }
  const newer = { ...ok, archive_sha256: "e".repeat(64), finished_at: "2027-01-01T13:00:30Z" };
  assert.deepEqual(recoveryHealth([newer, ok, restore], now).alerts, []);
  assert.equal(recoveryHealth([{ ...newer, key_sha256: "c".repeat(64) }, ok, restore], now).test, undefined);
  assert.equal(recoveryHealth([ok, { ...restore, kind: "drill" }], now).test, undefined);
});
test("offline receipt transfer pins the file, strips unlisted fields and rechecks report hashes", () => {
  const pair = keys();
  assert.equal(recoveryKeyId(pair.privateKey), recoveryKeyId(pair.publicKey));
  const checks = { tables: 30, rows: 12 };
  const report = {
    ...ok,
    id: uid(39),
    kind: "restore",
    checks,
    report_sha256: sha(JSON.stringify(checks)),
    arbitrary: "not transmitted",
  };
  const body = Buffer.from(JSON.stringify(report));
  const event = verifiedReceipt(body, sha(body));
  assert.equal(Object.hasOwn(event, "checks"), false);
  assert.equal(Object.hasOwn(event, "arbitrary"), false);
  assert.throws(() => verifiedReceipt(body, "0".repeat(64)), /Untrusted/);
  for (const change of [{ kind: "drill" }, { kind: "backup" }, { checks: {} }, { key_sha256: null }]) {
    const altered = Buffer.from(JSON.stringify({ ...report, ...change }));
    assert.throws(() => verifiedReceipt(altered, sha(altered)), /Invalid/);
  }
});
test("connection evidence preserves original sync status but not bank credentials", () => {
  const status = { id: uid(1), status: "active" as const };
  const copy = fixture({
    financial_connections: [
      {
        practice_id: practice,
        id: status.id,
        access_token_ciphertext: "RECONNECT_REQUIRED_NO_SECRETS",
        transactions_cursor: null,
        status: "reconnect_required",
      },
    ],
  });
  verifySource({ ...copy, connectionStates: [status] });
  assert.throws(() => verifySource({ ...copy, connectionStates: [] }), /connection/);
  assert.throws(() => verifySource({ ...copy, connectionStates: [{ ...status, id: uid(5) }] }), /connection/);
  assert.throws(() =>
    verifySource({ ...copy, connectionStates: [Object.assign({}, status, { token: "invalid" })] }),
  );
});

test("status table only permits aggregate append and read by service role", async () => {
  const db = new PGlite();
  try {
    await db.exec(
      "create role anon; create role authenticated; create role service_role bypassrls; create table practices(id uuid primary key)",
    );
    await db.exec(readFileSync("supabase/migrations/20270102062711_financial_recovery_events.sql", "utf8"));
    await db.exec(migration("20270102074306_practice_recovery_key"));
    const result = await db.query(`select rolname,
      has_table_privilege(rolname,'financial_recovery_events','select') as r,
      has_table_privilege(rolname,'financial_recovery_events','insert') as w,
      has_table_privilege(rolname,'financial_recovery_events','update,delete,truncate') as d
      from pg_roles where rolname in ('service_role','authenticated','anon') order by rolname`);
    assert.deepEqual(result.rows, [
      { rolname: "anon", r: false, w: false, d: false },
      { rolname: "authenticated", r: false, w: false, d: false },
      { rolname: "service_role", r: true, w: true, d: false },
    ]);
  } finally {
    await db.close();
  }
});

test("stored files travel once; corrupted or unreferenced originals cannot pass backup", async () => {
  const [ref] = invoiceRefs([invoice]);
  const file = original(ref, pdf);
  assert.deepEqual(readOriginal(ref, file), pdf);
  const source = fixture({ accounting_invoice_files: [file] });
  let calls = 0;
  const complete = await prepare(source, async () => {
    calls++;
    return pdf;
  });
  assert.equal(calls, 0);
  assert.deepEqual(complete.documents, []);
  assert.deepEqual(complete.missing, []);
  verifyArchive(complete);
  const pair = keys();
  assert.deepEqual(await openArchive(await seal(complete, pair.publicKey), pair.privateKey), complete);
  assert.throws(() => verifyArchive({ ...complete, missing: [ref.key] }), /inventory/);
  await assert.rejects(
    prepare(fixture({ accounting_invoice_files: [{ ...file, sha256: "0".repeat(64) }] })),
    /original/,
  );
  assert.throws(() => missingOriginals([ref], [file, file]), /reference/);
  assert.throws(() => missingOriginals([ref], [{ ...file, event_id: uid(5) }]), /reference/);
  assert.throws(() => invoiceRefs([{ ...invoice, practice_id: uid(5) }]));
  assert.throws(() => invoiceRefs([{ ...invoice, attachment_count: 0 }]), /metadata/);
});

test("partial preservation retries only failed files and validates PDF and PNG envelopes", async () => {
  const bytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  const refs = invoiceRefs([
    {
      ...invoice,
      attachment_count: 2,
      attachments: [
        ...invoice.attachments,
        { id: "img", filename: "logo.png", content_type: "image/png", size: bytes.length },
      ],
    },
  ]);
  const files: unknown[] = [];
  const result = await preserveOriginals(
    refs,
    async (ref) => (ref.id === "img" ? bytes : Buffer.alloc(pdf.length)),
    async (file) => {
      files.push(file);
    },
  );
  assert.deepEqual(result, { saved: 1, missing: 1 });
  const pending = missingOriginals(refs, files, true);
  assert.deepEqual(pending, [refs[0]]);
  await preserveOriginals(
    pending,
    async () => pdf,
    async (file) => {
      files.push(file);
    },
  );
  assert.deepEqual(missingOriginals(refs, files, true), []);
  assert.throws(() => validateFile(refs[1], Buffer.alloc(bytes.length)), /PNG/);
  assert.throws(() => validateFile(refs[1], bytes.subarray(0, 5)), /length/);
});

test("database scopes invoice evidence, protects originals and allows review updates", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;create role authenticated;create role service_role bypassrls;
      create schema finance_private;
      create table practices(id uuid primary key);
      create table profiles(id uuid primary key,practice_id uuid,role text,is_active boolean);
      create function get_practice_id() returns uuid language sql as $$select '${practice}'::uuid$$;
      create function is_admin() returns boolean language sql as $$select true$$;
      insert into practices values ('${practice}'),('${uid(7)}');
      insert into profiles values ('${owner}','${practice}','admin',true),('${uid(3)}','${uid(7)}','admin',true);
      grant select on profiles to service_role;
      ${migration("047_add_supply_invoice_inbox")}
      ${migration("20270102073740_practice_invoice_files")}
      insert into supply_invoice_events(id,practice_id,resend_email_id,source_message_id,vendor_key,vendor_name,from_address,received_at,attachment_count,attachments) values
       ('${invoice.id}','${practice}','m','s','test','test','a@b',now(),1,'${JSON.stringify(invoice.attachments)}'),
       ('${uid(8)}','${uid(7)}','o','t','test','test','a@b',now(),1,'${JSON.stringify(invoice.attachments)}');
      set role service_role;
    `);
    const file = original(invoiceRefs([invoice])[0], pdf);
    const insert = (changes: Record<string, unknown> = {}) =>
      db.query(
        "insert into accounting_invoice_files (practice_id,event_id,attachment_id,byte_length,content_base64,sha256,captured_by) values ($1,$2,$3,$4,$5,$6,$7) returning sha256",
        Object.values({
          practice_id: practice,
          event_id: invoice.id,
          attachment_id: "doc",
          byte_length: pdf.length,
          content_base64: file.content_base64,
          sha256: file.sha256,
          captured_by: owner,
          ...changes,
        }),
      );
    await assert.rejects(insert({ event_id: uid(8) }), /metadata/);
    await assert.rejects(insert({ captured_by: uid(3) }), /practice admin/);
    await assert.rejects(insert({ sha256: "0".repeat(64) }), /check constraint/);
    await assert.rejects(insert({ byte_length: 1 }), /metadata/);
    assert.deepEqual((await insert()).rows, [{ sha256: file.sha256 }]);
    await assert.rejects(insert(), /unique/);
    await assert.rejects(db.exec("delete from accounting_invoice_files"), /permission/);
    await db.exec("set role authenticated");
    await assert.rejects(db.exec("select * from accounting_invoice_files"), /permission/);
    await assert.rejects(db.exec("update supply_invoice_events set attachments='[]'"), /immutable/);
    await db.exec("update supply_invoice_events set status='reconciled'");
  } finally {
    await db.close();
  }
});
