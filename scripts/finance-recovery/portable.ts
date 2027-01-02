import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { recoveryEvent } from "../../lib/finance-recovery";
import { checkedLocal, maxCiphertext, privateFolder, writeMember } from "./local-files";
import { recoveryKeyId } from "./receipts";
import { sha } from "./source";
import { documentCount, openArchive } from "./archive";
import { restore } from "./restore";
import { extractOffline, verifyOffline } from "./offline";

declare const KIT_FILES: { name: string; sha256: string; bytes: number }[];
const started = Date.now();
let stage = "runtime restrictions";

function checkEnvironment(action: string) {
  // Also use a physically disconnected host. This guard prevents an accidental
  // ordinary invocation; it does not establish trust in the executable.
  const permissions = process.permission as { has(scope: string): boolean } | undefined;
  if (
    !permissions ||
    Number(process.versions.node.split(".")[0]) < 25 ||
    ["net", "child", "worker", "addons"].some((scope) => permissions.has(scope)) ||
    permissions.has("fs.write") ||
    permissions.has("fs.read") ||
    process.env.NODE_OPTIONS ||
    process.env.NODE_PATH ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.RESEND_API_KEY ||
    (action === "check" && process.execArgv.some((arg) => arg.startsWith("--allow-fs-write")))
  )
    throw Error("Use a clean offline host and restricted runtime");
  const script = fileURLToPath(import.meta.url);
  stage = "reader integrity";
  checkedLocal(script, process.env.FINANCE_READER_SHA256 ?? "", 16 * 1024 * 1024);
  stage = "engine integrity";
  for (const file of KIT_FILES) {
    checkedLocal(path.join(path.dirname(script), file.name), file.sha256, file.bytes);
  }
}

async function run() {
  process.umask(0o077);
  const [action, file, output, flag] = process.argv.slice(2);
  checkEnvironment(action);
  stage = "command options";
  if (!file || process.argv.length > 6) throw Error("Arguments");
  if (action === "verify" && process.argv.length === 4) {
    stage = "offline inventory";
    return verifyOffline(file, process.env.FINANCE_INVENTORY_SHA256 ?? "");
  }
  if (process.stdin.isTTY) throw Error("Use a private key pipe");
  const expected = process.env.FINANCE_EXPECTED_SHA256 ?? "";
  if (action === "extract" && output && flag === "--private-plaintext") {
    stage = "authorized extraction";
    return extractOffline(file, expected, fs.readFileSync(0, "utf8"), output);
  }
  if (
    !(
      (action === "check" && process.argv.length === 4) ||
      (action === "restore" && output && process.argv.length === 5)
    )
  )
    throw Error("Arguments");
  stage = "archive integrity";
  const data = checkedLocal(file, expected, maxCiphertext);
  stage = "private pipe";
  const key = fs.readFileSync(0, "utf8");
  const keyId = recoveryKeyId(key);
  stage = "archive decryption";
  const archive = await openArchive(data.toString("utf8"), key);
  stage = "database and reports";
  const checks = await restore(archive.source);
  stage = "receipt";
  const missing = archive.missing.length;
  const event = recoveryEvent.parse({
    kind: "restore",
    step: "complete",
    outcome: missing ? "partial" : "verified",
    captured_at: archive.source.captured,
    finished_at: new Date().toISOString(),
    key_sha256: keyId,
    archive_sha256: expected,
    report_sha256: sha(JSON.stringify(checks)),
    table_count: checks.tables,
    row_count: checks.rows,
    missing_documents: missing,
    documents: documentCount(archive),
    elapsed_ms: Date.now() - started,
  });
  let receipt;
  if (action === "restore") {
    stage = "private receipt folder";
    const parent = privateFolder(output);
    stage = "writing local receipt";
    const id = randomUUID();
    receipt = writeMember(parent, id + ".json", JSON.stringify({ id, ...event, checks }, null, 2));
  }
  return {
    rows: checks.rows,
    posted: checks.postedEntries,
    tables: checks.tables,
    documents: event.documents,
    missing,
    report_sha256: event.report_sha256,
    receipt,
  };
}

run()
  .then((result) => {
    console.log(JSON.stringify(result));
    if (result.missing) process.exitCode = 2;
  })
  .catch((error) => {
    const code = [
      "ERR_ACCESS_DENIED",
      "EACCES",
      "EPERM",
      "ENOENT",
      "EEXIST",
      "EIO",
      "EAGAIN",
      "ENOSPC",
    ].includes(error?.code)
      ? ": " + error.code
      : "";
    console.error("Offline reader stopped at " + stage + code + ". Treat any output as incomplete.");
    process.exitCode = 1;
  });
