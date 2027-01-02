import fs from "node:fs";
import path from "node:path";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { recoveryEvent, type RecoveryEvent } from "../../lib/finance-recovery";
import { publishReceipt, recoveryKeyId } from "./receipts";
import { capture, requireReleaseScope, sha } from "./source";
import { documentCount, invoiceReader, openArchive, prepare, seal, type Archive } from "./archive";
import { restore } from "./restore";
import { collectWorkpapers } from "./workpapers";
import { checkedLocal, maxCiphertext, privateFolder } from "./local-files";
import { inspectVault, notifyLocal } from "./health";
import { checkDetached } from "./detached";

process.umask(0o077);
const started = Date.now();
const id = randomUUID();
const [mode, input] = process.argv.slice(2);
const beforeUpgrade = mode === "backup" && input === "--before-upgrade";
const directory = path.resolve(process.env.FINANCE_RECOVERY_DIR ?? "");
let step: RecoveryEvent["step"] = "config";
let result: Awaited<ReturnType<typeof restore>> | undefined;
let archive: Archive | undefined;
let detached: ReturnType<typeof checkDetached> | undefined;
let checksum: string | null = null;
let keyId: string | null = null;
let canWrite = false;
function privateDirectory() {
  if (
    !process.env.FINANCE_RECOVERY_DIR ||
    !path.isAbsolute(process.env.FINANCE_RECOVERY_DIR) ||
    directory === process.cwd() ||
    directory.startsWith(process.cwd() + path.sep)
  )
    throw Error("Choose a private directory outside the repo");
  // A missing destination can mean a disconnected volume. Do not silently
  // create its replacement or write a backup into another working copy.
  privateFolder(directory);
  canWrite = true;
}

function store(filename: string, content: string) {
  const file = path.join(directory, filename);
  fs.writeFileSync(file, content, { mode: 0o600, flag: "wx", flush: true });
  if (sha(fs.readFileSync(file)) !== sha(content)) throw Error("Storage verification failed");
  return file;
}

async function run() {
  privateDirectory();
  if (!["backup", "drill", "restore"].includes(mode)) throw Error("Select backup, drill or restore");
  if (process.argv.length > 4 || (mode !== "restore" && input && !beforeUpgrade))
    throw Error("Unexpected recovery options");
  if (mode === "restore") {
    if (process.stdin.isTTY) throw Error("Use a private pipe for the offline key");
    if (!input || !/^[a-f0-9]{64}$/.test(process.env.FINANCE_EXPECTED_SHA256 ?? ""))
      throw Error("Trusted checksum required");
    step = "storage";
    const encrypted = checkedLocal(input, process.env.FINANCE_EXPECTED_SHA256!, maxCiphertext).toString(
      "utf8",
    );
    checksum = sha(encrypted);
    step = "decrypt";
    const key = fs.readFileSync(0, "utf8");
    keyId = recoveryKeyId(key);
    archive = await openArchive(encrypted, key);
    step = "restore";
    result = await restore(archive.source);
  } else {
    const temporary =
      mode === "drill"
        ? generateKeyPairSync("rsa", {
            modulusLength: 3072,
            publicKeyEncoding: { type: "spki", format: "pem" },
            privateKeyEncoding: { type: "pkcs8", format: "pem" },
          })
        : null;
    const publicKey =
      temporary?.publicKey ?? fs.readFileSync(process.env.FINANCE_PUBLIC_KEY_FILE ?? "", "utf8");
    if (
      !temporary &&
      (!/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\s*$/.test(publicKey) ||
        sha(publicKey) !== process.env.FINANCE_PUBLIC_KEY_SHA256)
    )
      throw Error("Check public key fingerprint");
    keyId = recoveryKeyId(publicKey);
    step = "capture";
    const source = capture();
    if (mode === "backup") requireReleaseScope(source.catalog, beforeUpgrade);
    step = "documents";
    const get = process.env.RESEND_API_KEY ? invoiceReader(process.env.RESEND_API_KEY) : undefined;
    archive = await prepare(source, get, {
      directory: process.env.FINANCE_MAIL_DIR,
      sha256: process.env.FINANCE_MAIL_INDEX_SHA256,
    });
    const extra = collectWorkpapers(
      process.env.FINANCE_EVIDENCE_DIR,
      process.env.FINANCE_EVIDENCE_INDEX_SHA256,
    );
    if (extra) archive.workpapers = extra;
    step = "seal";
    const encrypted = await seal(archive, publicKey);
    checksum = sha(encrypted);
    step = "storage";
    const filename = store(id + (temporary ? ".drill" : ".jwe"), encrypted);
    if (temporary) {
      try {
        step = "decrypt";
        archive = await openArchive(fs.readFileSync(filename, "utf8"), temporary.privateKey);
        if (process.env.FINANCE_DRILL_READER || process.env.FINANCE_READER_SHA256) {
          step = "restore";
          detached = checkDetached(
            process.env.FINANCE_DRILL_READER ?? "",
            process.env.FINANCE_READER_SHA256 ?? "",
            filename,
            checksum,
            temporary.privateKey,
          );
        }
      } finally {
        // Drill keys never leave memory. Remove only the throwaway test ciphertext.
        fs.unlinkSync(filename);
      }
    }
    step = temporary ? "restore" : "verification";
    result = await restore(archive.source);
    if (
      detached &&
      (detached.report_sha256 !== sha(JSON.stringify(result)) ||
        detached.missing !== archive.missing.length ||
        detached.documents !== documentCount(archive))
    )
      throw Error("Detached verification mismatch");
  }
  step = "complete";
}

async function record() {
  const event = recoveryEvent.parse({
    kind: mode,
    step,
    outcome: step !== "complete" ? "failed" : archive?.missing.length ? "partial" : "verified",
    captured_at: archive?.source.captured ?? null,
    finished_at: new Date().toISOString(),
    archive_sha256: checksum,
    key_sha256: keyId,
    report_sha256: result ? sha(JSON.stringify(result)) : null,
    table_count: result?.tables ?? 0,
    row_count: result?.rows ?? 0,
    documents: archive ? documentCount(archive) : 0,
    missing_documents: archive?.missing.length ?? 0,
    elapsed_ms: Date.now() - started,
  });
  const receipt = JSON.stringify({ id, ...event, checks: result, detached }, null, 2);
  if (canWrite) store(id + ".json", receipt);
  console.log(receipt);
  if (mode === "restore") console.log("Receipt SHA-256: " + sha(receipt));
  if (event.outcome !== "verified") process.exitCode = event.outcome === "partial" ? 2 : 1;
  // Restores and drills are offline. Their process never posts even if the
  // operator reused an online configuration by mistake.
  if (mode === "backup" && !beforeUpgrade && process.env.FINANCE_PUBLISH_RECEIPT === "yes")
    await publishReceipt({ id, ...event });
}

run()
  .catch((err) => {
    // Keep data-bearing exceptions out of both local and central logs.
    const reason = String(err?.message).split("\n")[0];
    const safe =
      /^(Isolated restore failed at|Source checksum mismatch:|Read-only snapshot request failed:)/.test(
        reason,
      );
    console.error("Finance recovery failed at " + step + (safe ? ": " + reason : ""));
    process.exitCode = 1;
  })
  .then(record)
  .catch(() => {
    console.error("Could not record recovery status");
    process.exitCode = 1;
  })
  .finally(() => {
    if (mode !== "backup") return;
    if (canWrite) {
      try {
        const state = inspectVault(directory, "nightly");
        console.log(JSON.stringify(state));
        if (state.outcome === "failed") process.exitCode = 1;
        if (state.outcome === "attention" && !process.exitCode) process.exitCode = 2;
      } catch {
        console.error("Local recovery inventory unavailable.");
        process.exitCode = 1;
      }
    }
    if (process.exitCode) notifyLocal(process.env.FINANCE_LOCAL_ALERTS);
  });
