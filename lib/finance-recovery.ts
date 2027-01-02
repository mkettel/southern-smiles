import { z } from "zod";

export const recoveryEvent = z.object({
  kind: z.enum(["drill", "backup", "restore"]),
  outcome: z.enum(["verified", "partial", "failed"]),
  captured_at: z.string().datetime({ offset: true }).nullable(),
  finished_at: z.string().datetime({ offset: true }),
  archive_sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
  table_count: z.number().int().nonnegative(),
  row_count: z.number().int().nonnegative(),
  documents: z.number().int().nonnegative(),
  missing_documents: z.number().int().nonnegative(),
  elapsed_ms: z.number().int().nonnegative(),
  step: z.enum([
    "config",
    "capture",
    "documents",
    "verification",
    "seal",
    "storage",
    "decrypt",
    "restore",
    "complete",
  ]),
});
export type RecoveryEvent = z.infer<typeof recoveryEvent>;
export function recoveryHealth(events: RecoveryEvent[], now = Date.now()) {
  const history = [...events].sort((a, b) => Date.parse(b.finished_at) - Date.parse(a.finished_at));
  const latest = history.find((e) => e.kind === "backup");
  const backup = history.find((e) => e.kind === "backup" && e.outcome !== "failed");
  const test = history.find((e) => e.kind === "restore");
  const alerts: string[] = [];
  const day = 86400000;
  if (!latest) alerts.push("No permanent backup recorded.");
  if (latest?.outcome === "failed") alerts.push("Backup failed at " + latest.step + ".");
  if (backup) {
    const age = now - Date.parse(backup.captured_at ?? "");
    if (!Number.isFinite(age) || age < 0 || age > day) alerts.push("No verified capture within 24 hours.");
    if (backup.missing_documents) alerts.push(backup.missing_documents + " supporting files missing.");
  }
  if (!test) alerts.push("Recovery with the retained key has not been verified.");
  else if (test.outcome !== "verified") alerts.push("The last permanent recovery test was incomplete.");
  else if (now - Date.parse(test.finished_at) > 90 * day) alerts.push("Quarterly restore test due.");
  return { history, backup, test, alerts };
}
