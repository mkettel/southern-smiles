import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { recoveryHealth } from "../../lib/finance-recovery";
import { inspectCiphertext, privateFolder, readLocal } from "./local-files";
import { receiptSchema } from "./receipts";
import { sha } from "./source";

type Receipt = z.infer<typeof receiptSchema>;
function readReceipt(file: string, now: number) {
  const body = JSON.parse(readLocal(file, 128 * 1024).toString("utf8"));
  const event = receiptSchema.parse(body);
  const finished = Date.parse(event.finished_at);
  if (path.basename(file) !== event.id + ".json" || finished > now) throw Error("Invalid receipt");
  if (event.outcome !== "failed") {
    if (
      event.step !== "complete" ||
      !event.captured_at ||
      Date.parse(event.captured_at) > finished ||
      !event.archive_sha256 ||
      !event.table_count ||
      !event.row_count ||
      (event.outcome === "verified") !== (event.missing_documents === 0) ||
      (event.kind !== "drill" && (!event.report_sha256 || !event.key_sha256)) ||
      (event.report_sha256 &&
        (!body.checks ||
          sha(JSON.stringify(body.checks)) !== event.report_sha256 ||
          body.checks.tables !== event.table_count ||
          body.checks.rows !== event.row_count))
    )
      throw Error("Incomplete receipt");
  }
  return event;
}

// This is a local damage detector, not a substitute for a separately pinned
// digest or offline decryption. Only aggregate status leaves this function.
export function inspectVault(directory: string, mode: "all" | "nightly" = "all", now = Date.now()) {
  const dir = privateFolder(directory);
  const errors = new Set<string>();
  const files = new Set<string>();
  const events: Receipt[] = [];
  for (const name of fs.readdirSync(dir)) {
    if (name.endsWith(".drill")) errors.add("An interrupted temporary drill needs review.");
    if (name.endsWith(".jwe")) files.add(name);
    if (!name.endsWith(".json")) continue;
    try {
      events.push(readReceipt(path.join(dir, name), now));
    } catch {
      errors.add("Unreadable or inconsistent recovery receipt.");
    }
  }
  const { history, backup, test, alerts } = recoveryHealth(events, now);
  const matching = new Set([backup?.archive_sha256, test?.archive_sha256]);
  const digests = new Set<string>();
  let retained = 0,
    checked = 0,
    bytes = 0;
  for (const b of events) {
    if (b.kind !== "backup" || b.outcome === "failed" || !b.archive_sha256) continue;
    if (digests.has(b.archive_sha256)) errors.add("Multiple receipts identify the same backup.");
    digests.add(b.archive_sha256);
    const file = b.id + ".jwe";
    if (!files.delete(file)) {
      errors.add("A retained archive is missing.");
      continue;
    }
    const check = mode === "all" || matching.has(b.archive_sha256);
    try {
      bytes += inspectCiphertext(path.join(dir, file), check ? b.archive_sha256 : undefined);
      retained++;
      if (check) checked++;
    } catch {
      errors.add("A retained archive failed integrity or access checks.");
    }
  }
  if (files.size) errors.add("Unmatched archive files need review.");
  return {
    outcome: errors.size ? "failed" : alerts.length ? "attention" : "verified",
    mode,
    retained,
    checked,
    bytes,
    receipts: history.length,
    captured: backup?.captured_at ?? null,
    restored: test?.finished_at ?? null,
    alerts: [...errors, ...alerts],
  };
}

function displayLocalWarning() {
  if (process.platform !== "darwin") throw Error("Local notifications require a Mac");
  execFileSync(
    "/usr/bin/osascript",
    ["-e", 'display notification "Check the local recovery status." with title "Survival Board"'],
    { stdio: "ignore", timeout: 5000, env: { NODE_ENV: "production" } },
  );
}

export function notifyLocal(enabled: string | undefined, show = displayLocalWarning) {
  if (enabled !== "macos") return;
  try {
    show();
  } catch {
    console.error("Local recovery alert could not be displayed.");
  }
}

if (process.argv[1]?.endsWith("/health.ts")) {
  try {
    const result = inspectVault(process.env.FINANCE_RECOVERY_DIR ?? "");
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.outcome === "verified" ? 0 : result.outcome === "attention" ? 2 : 1;
  } catch {
    console.error("Recovery folder could not be inspected.");
    process.exitCode = 1;
  }
}
