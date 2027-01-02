import fs from "node:fs";
import path from "node:path";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { recoveryEvent, type RecoveryEvent } from "../../lib/finance-recovery";
import { capture, practice, project, sha } from "./source";
import { invoiceReader, openArchive, prepare, seal, type Archive } from "./archive";
import { restore } from "./restore";

process.umask(0o077);
const started = Date.now();
const id = randomUUID();
const [mode, input] = process.argv.slice(2);
const directory = path.resolve(process.env.FINANCE_RECOVERY_DIR ?? "");
let step: RecoveryEvent["step"] = "config";
let result: Awaited<ReturnType<typeof restore>> | undefined;
let archive: Archive | undefined;
let checksum: string | null = null;
let canWrite = false;
function privateDirectory() {
  if (
    !process.env.FINANCE_RECOVERY_DIR ||
    !path.isAbsolute(process.env.FINANCE_RECOVERY_DIR) ||
    directory === process.cwd() ||
    directory.startsWith(process.cwd() + path.sep)
  )
    throw Error("Choose a private directory outside the repo");
  fs.mkdirSync(directory, { mode: 0o700, recursive: true });
  const stat = fs.lstatSync(directory);
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o077) !== 0 ||
    fs.realpathSync(directory) !== directory
  )
    throw Error("Insecure recovery directory");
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
  if (mode === "restore") {
    if (!input || !/^[a-f0-9]{64}$/.test(process.env.FINANCE_EXPECTED_SHA256 ?? ""))
      throw Error("Trusted checksum required");
    step = "storage";
    const encrypted = fs.readFileSync(input, "utf8");
    checksum = sha(encrypted);
    if (checksum !== process.env.FINANCE_EXPECTED_SHA256) throw Error("Storage checksum mismatch");
    step = "decrypt";
    archive = await openArchive(encrypted, fs.readFileSync(0, "utf8"));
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
    if (!temporary && sha(publicKey) !== process.env.FINANCE_PUBLIC_KEY_SHA256)
      throw Error("Check public key fingerprint");
    step = "capture";
    const source = capture();
    step = "documents";
    const get = process.env.RESEND_API_KEY ? invoiceReader(process.env.RESEND_API_KEY) : undefined;
    archive = await prepare(source, get);
    step = "seal";
    const encrypted = await seal(archive, publicKey);
    checksum = sha(encrypted);
    step = "storage";
    const filename = store(id + (temporary ? ".drill" : ".jwe"), encrypted);
    if (temporary) {
      try {
        step = "decrypt";
        archive = await openArchive(fs.readFileSync(filename, "utf8"), temporary.privateKey);
      } finally {
        // Drill keys never leave memory. Remove only the throwaway test ciphertext.
        fs.unlinkSync(filename);
      }
    }
    step = temporary ? "restore" : "verification";
    result = await restore(archive.source);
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
    table_count: result?.tables ?? 0,
    row_count: result?.rows ?? 0,
    documents:
      (archive?.documents.length ?? 0) +
      (archive?.source.manifest.find((t) => t.name === "accounting_invoice_files")?.n ?? 0) +
      (archive?.source.manifest.find((t) => t.name === "accounting_adjustment_files")?.n ?? 0),
    missing_documents: archive?.missing.length ?? 0,
    elapsed_ms: Date.now() - started,
  });
  const receipt = JSON.stringify({ id, ...event, checks: result }, null, 2);
  if (canWrite) store(id + ".json", receipt);
  console.log(receipt);
  if (event.outcome !== "verified") process.exitCode = event.outcome === "partial" ? 2 : 1;
  // Disabled for offline drills. Only aggregate receipts go to the dashboard.
  if (process.env.FINANCE_PUBLISH_RECEIPT === "yes") {
    const token = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!token) throw Error("No receipt destination");
    const response = await fetch("https://" + project + ".supabase.co/rest/v1/financial_recovery_events", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: { apikey: token, Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ id, practice_id: practice, ...event }),
    });
    if (!response.ok) throw Error("Receipt failed");
  }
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
  });
