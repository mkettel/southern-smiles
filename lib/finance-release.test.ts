import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import {
  migrationHistory,
  migrationSummary,
  projectMigrations,
  validateHistory,
  migrationSql,
} from "../scripts/finance-recovery/migrations";
import { matcherCheckSql, releaseCheckSql, releaseStatus } from "../scripts/finance-recovery/release-check";
import { reviewBundle, writeReview, release } from "../scripts/finance-recovery/review-sql";
import { practice, sha } from "../scripts/finance-recovery/source";

test("registry evidence distinguishes exact statements from timestamp and name-only matches", () => {
  const sql = "\nselect 1;\r\n";
  const local = { name: "001_demo.sql", sha256: sha(sql), sql };
  const record = { name: "demo", version: "002", statements: 1, sha256: sha("select 1;") };
  const h = migrationHistory([local], [record, { ...record, version: "003", sha256: null }]);
  assert.deepEqual(migrationSummary(h), {
    projectFiles: 1,
    hostedRecords: 2,
    matchedSql: 1,
    differentVersion: 1,
    unmatchedRecords: 1,
    digest: h.sha256,
  });
  assert.equal(
    migrationSummary(migrationHistory([local], [{ ...record, version: "001" }])).differentVersion,
    0,
  );
  assert.equal(migrationSummary(migrationHistory([local], [{ ...record, name: "different" }])).matchedSql, 0);
  assert.throws(() => migrationHistory([local, local], []));
  assert.throws(() => migrationHistory([local], [record, record]));
  assert.throws(() => migrationHistory([local], [{ ...record, name: "bad' syntax" }]));
  assert.throws(() => migrationSql([{ ...local, name: "../unsafe.sql" }]));
  assert.throws(() => validateHistory({ ...h, project: [{ ...local, sql: "changed" }] }));
  assert.throws(() => validateHistory({ ...h, recorded: [record] }));
  assert.throws(() => validateHistory({ ...h, sha256: sha("") }));
});
test("the private release worksheet contains only the reviewed transaction followed by rollback", () => {
  const project = projectMigrations();
  assert.equal(project.length, 57);
  const bundle = reviewBundle();
  assert.equal(bundle.files.length, 11);
  assert.deepEqual(
    bundle.files.map((f) => f.name),
    release,
  );
  assert.equal(new Set(release).size, release.length);
  assert.equal(sha(bundle.transaction), bundle.digest);
  assert.doesNotMatch(bundle.transaction, /^\s*(?:commit|rollback|end transaction)\s*;/im);
  for (const f of bundle.files) assert.equal(project.find((p) => p.name === f.name)?.sha256, f.sha256);
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "release-test-"));
  try {
    fs.chmodSync(root, 0o700);
    const dir = path.join(root, "review");
    const receipt = writeReview(dir);
    const text = fs.readFileSync(path.join(dir, "review-only.sql"), "utf8");
    const index = fs.readFileSync(path.join(dir, "manifest.json"), "utf8");
    assert.equal(text, bundle.transaction + "rollback;\n");
    assert.equal(receipt.review, sha(text));
    assert.equal(receipt.manifest, sha(index));
    assert.equal(JSON.parse(index).transaction_sha256, bundle.digest);
    assert.equal(fs.statSync(path.join(dir, "review-only.sql")).mode & 0o777, 0o600);
    assert.throws(() => writeReview(dir));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test("release rejects wrong practice, partial installation or unexpected bank matcher access before DDL", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role;
      create table practices (id uuid primary key, slug text); insert into practices values ('${practice}','other');`);
    for (const f of projectMigrations().filter((f) => f.name.startsWith("20261113"))) await db.exec(f.sql);
    const matches = async (phase: "prior" | "upgraded") =>
      (await db.query<{ matches: boolean }>(matcherCheckSql(phase))).rows[0].matches;
    assert.equal(await matches("prior"), true);
    assert.equal(await matches("upgraded"), false);
    const state = async () => releaseStatus((await db.query(releaseCheckSql)).rows).status;
    const reject = async () => {
      await assert.rejects(db.exec(reviewBundle().transaction + "rollback;"), /Unexpected practice/);
      await db.exec("rollback");
      assert.equal(
        (
          await db.query<{ absent: boolean }>(
            "select to_regclass('public.financial_recovery_events') is null as absent",
          )
        ).rows[0].absent,
        true,
      );
    };
    assert.equal(await state(), "not installed");
    await reject();
    await db.exec("update practices set slug='ssmiles';create schema finance_private;");
    assert.equal(await state(), "incomplete");
    await reject();
    await db.exec(
      "drop schema finance_private;revoke execute on function public.post_named_card_pairs(uuid) from service_role;",
    );
    assert.equal(await matches("prior"), false);
    await reject();
    await db.exec(
      "grant execute on function public.post_named_card_pairs(uuid) to service_role, authenticated;",
    );
    assert.equal(await matches("prior"), false);
    await reject();
  } finally {
    await db.close();
  }
});
