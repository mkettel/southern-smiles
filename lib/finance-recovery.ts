import { z } from "zod";
const digest = z.string().regex(/^[0-9a-f]{64}$/);

export const recoveryEvent = z.object({
  kind: z.enum(["drill", "backup", "restore"]),
  outcome: z.enum(["verified", "partial", "failed"]),
  captured_at: z.string().datetime({ offset: true }).nullable(),
  finished_at: z.string().datetime({ offset: true }),
  key_sha256: digest.nullish(),
  report_sha256: digest.nullish(),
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
  const latestRestore = history.find((e) => e.kind === "restore");
  // A drill or a restore of a different key or unrecorded archive does not
  // establish recoverability for the current nightly job.
  const test = backup?.key_sha256
    ? history.find(
        (e) =>
          e.kind === "restore" &&
          e.outcome === "verified" &&
          e.key_sha256 === backup.key_sha256 &&
          e.table_count === backup.table_count &&
          !!e.report_sha256 &&
          !!e.archive_sha256 &&
          history.some(
            (b) =>
              b.kind === "backup" &&
              b.outcome === "verified" &&
              b.key_sha256 === e.key_sha256 &&
              b.archive_sha256 === e.archive_sha256 &&
              b.report_sha256 === e.report_sha256 &&
              b.table_count === e.table_count &&
              b.row_count === e.row_count &&
              b.documents === e.documents &&
              !b.missing_documents &&
              !e.missing_documents &&
              Date.parse(b.captured_at ?? "") === Date.parse(e.captured_at ?? "") &&
              Date.parse(b.finished_at) <= Date.parse(e.finished_at) &&
              Date.parse(e.finished_at) <= now,
          ),
      )
    : undefined;
  const alerts: string[] = [];
  const day = 86400000;
  if (!latest) alerts.push("No permanent backup recorded.");
  if (latest?.outcome === "failed") alerts.push("Backup failed at " + latest.step + ".");
  if (backup) {
    const age = now - Date.parse(backup.captured_at ?? "");
    if (!Number.isFinite(age) || age < 0 || age > day) alerts.push("No verified capture within 24 hours.");
    if (backup.missing_documents) alerts.push(backup.missing_documents + " supporting files missing.");
    if (!backup.report_sha256 || !backup.key_sha256)
      alerts.push("The current backup has no verified key or report fingerprint.");
  }
  if (latestRestore && latestRestore.outcome !== "verified")
    alerts.push("The last permanent recovery test was incomplete.");
  if (!test) alerts.push("No matching restore for this key and table count.");
  else if (now - Date.parse(test.finished_at) > 90 * day) alerts.push("Quarterly restore test due.");
  return { history, backup, test, alerts };
}
