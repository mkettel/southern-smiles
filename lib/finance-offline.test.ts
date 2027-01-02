import assert from "node:assert/strict";
import test from "node:test";
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { unzipSync } from "fflate";
import { practiceClose } from "./practice-close";
import { fingerprint } from "./finance-integrity";
import { proof, recoveryCopy } from "./testing/recovery-copy";
import { sampleData } from "./testing/finance-reports";
import { extractOffline, verifyOffline } from "../scripts/finance-recovery/offline";
import { readFinanceInput } from "../scripts/finance-recovery/snapshot-input";
import { checkedLocal, privateFolder, writeMember } from "../scripts/finance-recovery/local-files";
import { prepare, seal } from "../scripts/finance-recovery/archive";
import { sha, practice } from "../scripts/finance-recovery/source";
import { migrationHistory } from "../scripts/finance-recovery/migrations";
import { collectWorkpapers, verifiedWorkpapers } from "../scripts/finance-recovery/workpapers";

function dir() {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "board-fictional-"));
  fs.chmodSync(root, 0o700);
  return root;
}

test("JSONB object keys do not affect fingerprints, but ordered evidence still does", () => {
  const a = { id: "S", version: { amount: 1, date: "2026-12-31" }, lines: [1, 2] };
  assert.equal(
    fingerprint(a),
    fingerprint({ lines: [1, 2], version: { date: "2026-12-31", amount: 1 }, id: "S" }),
  );
  assert.notEqual(fingerprint(a), fingerprint({ ...a, lines: [2, 1] }));
  assert.notEqual(fingerprint(a), fingerprint({ ...a, version: { ...a.version, amount: 2 } }));
});

test("a full JSONB export with extra metadata matches the live month fingerprint", async () => {
  const source = await recoveryCopy();
  const fromSql = readFinanceInput(source.data);
  const applied = sampleData().input;
  const evidence = { readings: [], resolutions: [], controls: [] };
  const fromApi = practiceClose("2026-12", applied, evidence);
  const reloaded = practiceClose("2026-12", fromSql, evidence);
  assert.equal(reloaded.ledgerHash, fromApi.ledgerHash);
  assert.equal(reloaded.bankHash, fromApi.bankHash);
  assert.equal(reloaded.fingerprint, fromApi.fingerprint);
  assert.match(source.data.accounting_journal_lines, /updated_by/);
  fromSql.ledger.lines[0].memo = "changed";
  assert.notEqual(practiceClose("2026-12", fromSql, evidence).fingerprint, fromApi.fingerprint);
});

test("only new private directories and private, unlinked, independently checked regular files", () => {
  const root = dir();
  try {
    const dest = path.join(root, "new");
    privateFolder(dest, true);
    assert.throws(() => privateFolder(dest, true));
    assert.throws(() => writeMember(dest, "../escape", proof));
    assert.throws(() => privateFolder(process.cwd()));
    const file = path.join(dest, "private.bin");
    writeMember(dest, "private.bin", proof);
    assert.throws(() => writeMember(dest, "private.bin", proof));
    assert.deepEqual(checkedLocal(file, sha(proof), 1024), proof);
    fs.symlinkSync(file, path.join(root, "pointer"));
    assert.throws(() => checkedLocal(path.join(root, "pointer"), sha(proof), 1024));
    fs.chmodSync(file, 0o644);
    assert.throws(() => checkedLocal(file, sha(proof), 1024));
    fs.chmodSync(file, 0o600);
    fs.linkSync(file, path.join(root, "also"));
    assert.throws(() => checkedLocal(file, sha(proof), 1024));
    fs.chmodSync(dest, 0o755);
    assert.throws(() => privateFolder(dest));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const record = {
  name: "payroll.pdf",
  period: "2026-12",
  source: "payroll",
  reference: "Register",
  sha256: sha(proof),
};
function writeIndex(root: string, files = [record], tenant = practice) {
  const raw = JSON.stringify({ version: 1, practice: tenant, files });
  fs.writeFileSync(path.join(root, "evidence.json"), raw, { mode: 0o600 });
  return sha(raw);
}

test("only pinned practice workpapers are read and external evidence cannot stand in for originals", () => {
  const root = dir();
  try {
    assert.equal(collectWorkpapers(), undefined);
    assert.throws(() => collectWorkpapers(root));
    writeMember(root, record.name, proof);
    writeMember(root, "ignored.pdf", "not approved, not included");
    const pin = writeIndex(root);
    assert.throws(() => collectWorkpapers(root, "0".repeat(64)));
    const bundle = collectWorkpapers(root, pin)!;
    assert.equal(bundle.contents.length, 1);
    assert.deepEqual(verifiedWorkpapers(bundle)[0].data, proof);
    assert.throws(() => verifiedWorkpapers({ ...bundle, contents: [] }));
    assert.throws(() => verifiedWorkpapers({ ...bundle, contents: ["AAAA"] }));
    assert.throws(() => collectWorkpapers(root, writeIndex(root, [record], "household")));
    assert.throws(() => collectWorkpapers(root, writeIndex(root, [record, record])));
    for (const override of [
      { name: "../escape.pdf" },
      { name: "other.txt" },
      { name: "absent.pdf" },
      { source: "household" },
      { period: "2026-13" },
      { sha256: "0".repeat(64) },
    ]) {
      assert.throws(() => collectWorkpapers(root, writeIndex(root, [{ ...record, ...override }])));
    }
    fs.writeFileSync(path.join(root, record.name), "changed");
    assert.throws(() => collectWorkpapers(root, writeIndex(root)), /checksum/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("portable recovery reloads a durable directory, verifies all reports and rejects changed copies", async () => {
  const root = dir();
  try {
    const pair = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const source = await recoveryCopy();
    const sql = "never execute metadata as SQL";
    source.migrations = migrationHistory([{ name: "001_example.sql", sha256: sha(sql), sql }], []);
    writeMember(root, record.name, proof);
    const workpapers = collectWorkpapers(root, writeIndex(root));
    for (const incomplete of [false, true]) {
      const encrypted = await seal(
        { ...(await prepare(source, incomplete ? undefined : async () => proof)), workpapers },
        pair.publicKey,
      );
      const file = path.join(root, "backup-" + Number(incomplete) + ".jwe");
      const dest = path.join(root, "restored-" + Number(incomplete));
      fs.writeFileSync(file, encrypted, { mode: 0o600 });
      await assert.rejects(extractOffline(file, "0".repeat(64), pair.privateKey, dest), /checksum/);
      assert(!fs.existsSync(dest));
      const recovered = await extractOffline(file, sha(encrypted), pair.privateKey, dest);
      assert.equal(recovered.missing, Number(incomplete));
      const { rows, posted, missing } = await verifyOffline(dest, recovered.inventory_sha256);
      assert.equal(posted, 7);
      const restoredMeta = JSON.parse(fs.readFileSync(path.join(dest, "catalog.json"), "utf8"));
      assert.deepEqual(restoredMeta.migrations, source.migrations);
      assert.equal(
        rows,
        source.manifest.reduce((a, b) => a + b.n, 0),
      );
      assert.equal(missing, Number(incomplete));
      assert.equal(fs.statSync(dest).mode & 0o777, 0o700);
      assert.deepEqual(fs.readFileSync(path.join(dest, "workpaper-00001.pdf")), proof);
      assert.equal(sha(fs.readFileSync(path.join(dest, "evidence.json"))), workpapers!.sha256);
      assert(!fs.existsSync(path.join(root, "escape.pdf")));
      const docs = JSON.parse(fs.readFileSync(path.join(dest, "documents.json"), "utf8"));
      assert.equal(docs.length, 2);
      assert.equal(docs.filter((d: { member: string | null }) => !d.member).length, Number(incomplete));
      for (const d of docs) if (d.member) assert.deepEqual(fs.readFileSync(path.join(dest, d.member)), proof);
      const files = unzipSync(fs.readFileSync(path.join(dest, "reports-2026-01-01-2026-12-31.zip")));
      assert.equal(Object.keys(files).filter((f) => f.endsWith(".csv")).length, 24);
      await assert.rejects(verifyOffline(dest, "0".repeat(64)), /checksum/);
      fs.writeFileSync(path.join(dest, "rows-accounting_journal_lines.json"), "[]");
      await assert.rejects(verifyOffline(dest, recovered.inventory_sha256), /checksum/);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
