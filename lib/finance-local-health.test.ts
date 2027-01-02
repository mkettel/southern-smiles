import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { inspectVault, notifyLocal } from "../scripts/finance-recovery/health";
import { writeMember } from "../scripts/finance-recovery/local-files";
import { sha } from "../scripts/finance-recovery/source";
import { prepare, seal } from "../scripts/finance-recovery/archive";
import { recoveryKeyId } from "../scripts/finance-recovery/receipts";
import { uid } from "./testing/practice-db";
import { proof, recoveryCopy } from "./testing/recovery-copy";

function vault(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "practice-health-"));
  fs.chmodSync(dir, 0o700);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const now = Date.parse("2027-01-02T14:00:00Z");
const checks = { tables: 30, rows: 100 };
function receipt(id: number, kind: string, content: string, seconds: number) {
  return {
    id: uid(id),
    kind,
    outcome: "verified",
    step: "complete",
    captured_at: new Date(now - 30000).toISOString(),
    finished_at: new Date(now - seconds * 1000).toISOString(),
    key_sha256: "a".repeat(64),
    archive_sha256: sha(content),
    report_sha256: sha(JSON.stringify(checks)),
    table_count: 30,
    row_count: 100,
    documents: 1,
    missing_documents: 0,
    elapsed_ms: 200,
    checks,
  };
}

test("daily check covers the newest and last tested copies; a full check includes old archives", (t) => {
  const dir = vault(t);
  for (const r of [
    receipt(1, "backup", "old", 16),
    receipt(2, "backup", "tested", 10),
    receipt(3, "restore", "tested", 8),
    receipt(4, "backup", "newest", 2),
  ]) {
    writeMember(dir, r.id + ".json", JSON.stringify(r));
  }
  const oldest = path.join(dir, uid(1) + ".jwe");
  const tested = path.join(dir, uid(2) + ".jwe");
  writeMember(dir, uid(1) + ".jwe", "old");
  writeMember(dir, uid(2) + ".jwe", "tested");
  writeMember(dir, uid(4) + ".jwe", "newest");
  const check = () => inspectVault(dir, "nightly", now);
  assert.equal(check().checked, 2);
  assert.equal(check().retained, 3);
  assert.equal(check().outcome, "verified");
  assert.equal(inspectVault(dir, "all", now).checked, 3);
  fs.writeFileSync(oldest, "old changed");
  assert.equal(inspectVault(dir, "all", now).outcome, "failed");
  fs.writeFileSync(tested, "BROKEN");
  assert.equal(check().outcome, "failed");
  fs.unlinkSync(tested);
  assert.match(check().alerts.join(" "), /missing/);
  fs.symlinkSync(oldest, tested);
  assert.equal(check().outcome, "failed");
});
test("malformed receipt, orphan, interrupted drill and simulated alert cannot expose error data", (t) => {
  const dir = vault(t);
  assert.equal(inspectVault(dir, "all", now).outcome, "attention");
  const r = receipt(5, "backup", "value", 1);
  writeMember(dir, r.id + ".json", JSON.stringify({ ...r, checks: { tables: 0 } }));
  writeMember(dir, "private.jwe", "not matched");
  writeMember(dir, "private.drill", "never complete");
  const report = inspectVault(dir, "all", now);
  assert.equal(report.outcome, "failed");
  assert.equal(JSON.stringify(report).includes("private"), false);
  assert.equal(report.alerts.length, 5);
  let times = 0;
  const show = () => {
    times++;
  };
  notifyLocal(undefined, show);
  notifyLocal("unknown", show);
  assert.equal(times, 0);
  notifyLocal("macos", show);
  assert.equal(times, 1);
});
test("fixture runs the real offline CLI from a private pipe without a network or retained secret", async (t) => {
  const dir = vault(t);
  const pair = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const source = await recoveryCopy();
  const encrypted = await seal(await prepare(source, async () => proof), pair.publicKey);
  const file = path.join(dir, uid(1) + ".jwe");
  writeMember(dir, uid(1) + ".jwe", encrypted);
  const run = (digest: string) =>
    spawnSync(process.execPath, ["--import", "tsx", "scripts/finance-recovery/run.ts", "restore", file], {
      input: pair.privateKey,
      encoding: "utf8",
      timeout: 30000,
      env: {
        NODE_ENV: "test",
        FINANCE_RECOVERY_DIR: dir,
        FINANCE_EXPECTED_SHA256: digest,
        FINANCE_PUBLISH_RECEIPT: "yes",
        SUPABASE_CLI: "/not/available",
        TMPDIR: os.tmpdir(),
      },
    });
  const first = run(sha(encrypted));
  assert.equal(first.status, 0, first.stderr);
  assert(!first.stdout.includes("PRIVATE KEY"));
  assert(!first.stdout.includes("fictional evidence"));
  const item = fs.readdirSync(dir).find((s) => s.endsWith(".json"))!;
  const report = JSON.parse(fs.readFileSync(path.join(dir, item), "utf8"));
  assert.equal(report.outcome, "verified");
  assert.equal(report.key_sha256, recoveryKeyId(pair.publicKey));
  assert.equal(report.documents, 2);
  assert.equal(report.checks.postedEntries, 7);
  assert.equal(report.checks.packages[2026].worksheets, 24);
  // Normalize the synthetic receipt clock even on CI hosts before the fixture year.
  report.finished_at = new Date(now).toISOString();
  fs.writeFileSync(path.join(dir, item), JSON.stringify(report));
  const b = { ...report, kind: "backup", id: uid(1) };
  writeMember(dir, b.id + ".json", JSON.stringify(b));
  // The fixture capture date may be stale; possession and content are separate checks.
  const result = inspectVault(dir, "all", now);
  assert.equal(result.checked, 1);
  assert.equal(result.restored, report.finished_at);
  const second = run("0".repeat(64));
  assert.equal(second.status, 1);
  assert.match(second.stderr, /storage/);
  assert.equal(second.stderr.includes(dir), false);
});
