import test from "node:test";
import assert from "node:assert/strict";
import { openingBridge } from "../scripts/finance-retirement/opening";
import { sampleData } from "./testing/finance-reports";
import { generateKeyPairSync } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fs from "node:fs";
import { sealRecords, recoverRecords } from "../scripts/finance-retirement/vault";
import { practice, sha } from "../scripts/finance-recovery/source";

test("rolls December loss once, preserves chart movement and excludes January income", () => {
  const { input } = sampleData();
  const result = openingBridge(input);
  assert.equal(result.recordedNet, -125);
  assert.equal(result.records.find((a) => a.name === "Retained earnings")?.january, 125);
  assert.equal(result.records.find((a) => a.name === "Sales")?.january, 0);
  assert.equal(result.records.find((a) => a.name === "Sales")?.raw, -400);
  assert.deepEqual(result.openingCandidates, []);
  const first = input.ledger.entries.find((e) => e.entry_date === "2027-01-01")!;
  first.description = "Opening balance";
  assert.deepEqual(openingBridge(input).openingCandidates, [first.id]);
  input.sources.length = 0;
  assert.throws(() => openingBridge(input), /Unverified opening/);
});

test("local archive preserves large originals, refuses overwrite, detects changes and missing chunks", async () => {
  const root = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), "ss-retirement-test-"));
  const source = join(root, "plain"),
    vault = join(root, "sealed"),
    result = join(root, "restore");
  const k = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  try {
    fs.mkdirSync(join(source, "records", "2026", "journal"), { recursive: true, mode: 0o700 });
    const name = "2026/journal/example.csv",
      bytes = Buffer.alloc(8 * 1024 * 1024 + 7, 65);
    const scope = JSON.stringify({ practice, version: 1 });
    const manifest = JSON.stringify({
      practice,
      version: 1,
      scope_sha256: sha(scope),
      inventory: { [name]: { sha256: sha(bytes), bytes: bytes.length } },
      issues: [],
    });
    fs.writeFileSync(join(source, "scope.json"), scope);
    fs.writeFileSync(join(source, "manifest.json"), manifest);
    fs.writeFileSync(join(source, "records", name), bytes);
    const receipt = await sealRecords(source, vault, sha(manifest), k.publicKey);
    assert.equal(receipt.parts, 4);
    assert.ok(fs.readdirSync(vault).every((s) => s.endsWith(".jwe")));
    await assert.rejects(recoverRecords(vault, result, "0".repeat(64), k.privateKey), /checksum/);
    const readback = await recoverRecords(vault, result, receipt.index_sha256, k.privateKey);
    assert.equal(readback.files, 3);
    assert.equal(sha(fs.readFileSync(join(result, "records", name))), sha(bytes));
    assert.equal(fs.statSync(join(result, "records", name)).mode & 0o077, 0);
    await assert.rejects(recoverRecords(vault, result, receipt.index_sha256, k.privateKey), /EEXIST/);
    fs.writeFileSync(join(vault, "4.jwe"), "truncated");
    await assert.rejects(
      recoverRecords(vault, join(root, "corrupt"), receipt.index_sha256, k.privateKey),
      /checksum/,
    );
    fs.writeFileSync(join(source, "records", name), "changed");
    await assert.rejects(
      sealRecords(source, join(root, "refuse"), sha(manifest), k.publicKey),
      /Evidence changed/,
    );
    assert.equal(fs.existsSync(join(root, "refuse", "index.jwe")), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
