import { CircleAlert, ShieldCheck } from "lucide-react";
import { FinancialWorkspaceShell } from "@/components/financial/financial-workspace-shell";
import { readRecovery, requireFinanceAdmin } from "@/lib/finance-admin";
import { originalsInventory } from "@/lib/finance-invoice-store";
import { Preserve } from "./preserve";

const stamp = (value?: string | null) =>
  value
    ? new Date(value).toLocaleString("en-US", {
        timeZone: "America/Phoenix",
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "Not recorded";
const labels = { backup: "Encrypted backup", drill: "Temporary drill", restore: "Retained-key restore" };

export default async function RecoveryPage() {
  const { supabase } = await requireFinanceAdmin();
  const [status, originals] = await Promise.all([
    readRecovery(),
    originalsInventory(supabase).catch(() => null),
  ]);
  return (
    <FinancialWorkspaceShell active="recovery">
      <section className="space-y-6 text-sm">
        <h2 className="text-lg font-semibold">Financial recovery</h2>
        {!status ? (
          <p role="alert">Backup history is unavailable. Check the local runner and receipt connection.</p>
        ) : (
          <>
            <dl className="grid gap-4 border-y py-5 sm:grid-cols-2 lg:grid-cols-4">
              {[
                ["Latest backup", stamp(status.backup?.captured_at)],
                ["Rows recovered", status.backup?.row_count.toLocaleString() ?? "Not recorded"],
                [
                  "Supporting files",
                  status.backup
                    ? status.backup.documents +
                      " of " +
                      (status.backup.documents + status.backup.missing_documents)
                    : "Not recorded",
                ],
                ["Retained-key test", stamp(status.test?.finished_at)],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="mt-1 font-semibold tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
            {status.alerts.length || !originals || originals.pending.length ? (
              <ul role="alert" className="space-y-2">
                {!originals ? (
                  <li>Original file inventory unavailable.</li>
                ) : originals.pending.length ? (
                  <li>{originals.pending.length} invoice files are not yet preserved in the Board.</li>
                ) : null}
                {status.alerts.map((item) => (
                  <li key={item} className="flex items-start gap-2">
                    <CircleAlert className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden />
                    {item}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="flex items-center gap-2">
                <ShieldCheck className="size-4 text-emerald-600" aria-hidden />
                Backup current and restore tested
              </p>
            )}
            {!!originals && (
              <div className="space-y-2 border-y py-4">
                <h3 className="font-semibold">Supply invoice originals</h3>
                <p>
                  {originals.total - originals.pending.length} of {originals.total} files stored in the Board
                </p>
                {originals.available ? (
                  <Preserve count={originals.pending.length} />
                ) : originals.pending.length ? (
                  <p role="alert">Attachment service unavailable.</p>
                ) : null}
              </div>
            )}
            <h3 className="font-semibold">Run history</h3>
            {!status.history.length && <p>No recovery receipts yet.</p>}
            {status.history.map((event, i) => (
              <details className="border-b pb-3" key={i}>
                <summary className="cursor-pointer">
                  <span className="ml-1 inline-flex max-w-full flex-wrap gap-x-4 gap-y-1">
                    <span className="font-medium">{labels[event.kind]}</span>
                    <span>{stamp(event.finished_at)}</span>
                    <span className="capitalize">{event.outcome}</span>
                  </span>
                </summary>
                <div className="mt-3 space-y-1 pl-4 text-muted-foreground">
                  <p>
                    {event.step} · {Math.ceil(event.elapsed_ms / 1000)}s · {event.table_count} tables ·{" "}
                    {event.row_count.toLocaleString()} rows
                  </p>
                  <p>
                    {event.documents} documents checked · {event.missing_documents} missing
                  </p>
                  <p className="break-all font-mono text-xs">
                    SHA-256: {event.archive_sha256 ?? "Unavailable"}
                  </p>
                  {event.key_sha256 && (
                    <p className="break-all font-mono text-xs">Key fingerprint: {event.key_sha256}</p>
                  )}
                  {event.report_sha256 && (
                    <p className="break-all font-mono text-xs">Report fingerprint: {event.report_sha256}</p>
                  )}
                </div>
              </details>
            ))}
          </>
        )}
      </section>
    </FinancialWorkspaceShell>
  );
}
