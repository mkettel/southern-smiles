import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { proof, recoveryCopy } from "./testing/recovery-copy";
import { prepare, seal } from "../scripts/finance-recovery/archive";
import { buildKit } from "../scripts/finance-recovery/build-kit";
import { checkDetached } from "../scripts/finance-recovery/detached";
import { writeMember } from "../scripts/finance-recovery/local-files";
import { verifiedReceipt } from "../scripts/finance-recovery/publish-restore";
import { restore } from "../scripts/finance-recovery/restore";
import { sha } from "../scripts/finance-recovery/source";

const pair = () =>
  generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
test(
  "detached offline reader works without installed packages, refuses unsafe permissions and verifies full exports",
  {
    skip:
      Number(process.versions.node.split(".")[0]) < 25 ? "Requires restricted offline reader runtime" : false,
  },
  async () => {
    const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "offline-fictional-"));
    fs.chmodSync(root, 0o700);
    const dir = path.join(root, "reader");
    try {
      const { reader } = await buildKit(dir);
      const filename = path.join(dir, reader.name);
      const keys = pair();
      const source = await recoveryCopy();
      const expected = sha(JSON.stringify(await restore(source)));
      const sample = await seal(await prepare(source, async () => proof), keys.publicKey);
      const file = path.join(root, writeMember(root, "fictional.jwe", sample).name);
      const cwd = path.join(root, "empty");
      const work = path.join(root, "output");
      fs.mkdirSync(cwd, { mode: 0o700 });
      fs.mkdirSync(work, { mode: 0o700 });
      const cli = (
        args: string[],
        flags: string[] = [],
        env: Record<string, string> = {},
        key = keys.privateKey,
      ) =>
        spawnSync(
          process.execPath,
          ["--permission", "--allow-fs-read=" + dir, "--allow-fs-read=" + file, ...flags, filename, ...args],
          {
            cwd,
            encoding: "utf8",
            input: key,
            timeout: 30000,
            env: {
              NODE_ENV: "test",
              FINANCE_READER_SHA256: reader.sha256,
              FINANCE_EXPECTED_SHA256: sha(sample),
              ...env,
            },
          },
        );
      const checked = cli(["check", file]);
      const temp = path.join(root, writeMember(root, "test.drill", sample).name);
      const remote = checkDetached(filename, reader.sha256, temp, sha(sample), keys.privateKey);
      assert.equal(remote.report_sha256, expected);
      assert.throws(() => checkDetached(filename, reader.sha256, file, sha(sample), keys.privateKey));
      assert.throws(() => checkDetached(filename, "f".repeat(64), temp, sha(sample), keys.privateKey));
      assert.equal(checked.status, 0, checked.stderr);
      const check = JSON.parse(checked.stdout);
      assert.equal(check.report_sha256, expected);
      assert.equal(check.documents, 2);
      assert.equal(check.posted, 7);
      assert.equal(check.receipt, undefined);
      assert.deepEqual(fs.readdirSync(cwd), []);
      // The reader must be able to check the output is outside every Git working copy.
      const guards = [];
      for (let d = work; ; d = path.dirname(d)) {
        guards.push("--allow-fs-read=" + path.join(d, ".git"));
        if (d === path.dirname(d)) break;
      }
      const writes = ["--allow-fs-read=" + work, "--allow-fs-write=" + work, ...guards];
      for (const options of [["--allow-net"], ["--allow-child-process"], writes]) {
        assert.equal(cli(["check", file], options).status, 1);
      }
      assert.equal(cli(["check", file], [], { FINANCE_EXPECTED_SHA256: "f".repeat(64) }).status, 1);
      assert.equal(cli(["check", file], [], { FINANCE_READER_SHA256: "f".repeat(64) }).status, 1);
      assert.equal(cli(["check", file], [], {}, pair().privateKey).status, 1);
      const receipt = cli(["restore", file, work], writes);
      assert.equal(receipt.status, 0, receipt.stderr);
      const written = JSON.parse(receipt.stdout).receipt;
      const event = verifiedReceipt(fs.readFileSync(path.join(work, written.name)), written.sha256);
      assert.equal(event.report_sha256, expected);
      const out = path.join(work, "records");
      assert.equal(cli(["extract", file, out], writes).status, 1);
      assert(!fs.existsSync(out));
      const saved = cli(["extract", file, out, "--private-plaintext"], writes);
      assert.equal(saved.status, 0, saved.stderr);
      const inventory = JSON.parse(saved.stdout).inventory_sha256;
      const verified = cli(
        ["verify", out],
        ["--allow-fs-read=" + out, ...guards],
        { FINANCE_INVENTORY_SHA256: inventory },
        "",
      );
      assert.equal(verified.status, 0, verified.stderr);
      assert.equal(JSON.parse(verified.stdout).posted, 7);
      const incomplete = await seal(await prepare(source), keys.publicKey);
      const other = path.join(root, writeMember(root, "partial.jwe", incomplete).name);
      const partial = cli(["check", other], ["--allow-fs-read=" + other], {
        FINANCE_EXPECTED_SHA256: sha(incomplete),
      });
      assert.equal(partial.status, 2, partial.stderr);
      assert.equal(JSON.parse(partial.stdout).missing, 1);
      fs.appendFileSync(path.join(dir, "pglite.data"), "damaged");
      assert.equal(cli(["check", file]).status, 1);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);
