import { redirect, notFound } from "next/navigation";
import Link from "next/link";
import { requireFinanceAdmin } from "@/lib/finance-admin";
import { lastClosedMonth } from "@/lib/practice-close";
import { closeReview, locateReview } from "@/lib/close-review";
import { DatabaseZap } from "lucide-react";
import { getProfile } from "@/actions/auth";
import { getWorkspaceAccess } from "@/actions/workspace-access";
import { requireMemberModulePage } from "@/actions/member-module-access";
import { getFinancialTransactionDashboardData } from "@/actions/financial-transactions";
import { FinancialWorkspaceShell } from "@/components/financial/financial-workspace-shell";
import { FinancialTransactionsDashboard } from "@/components/financial-transactions/financial-transactions-dashboard";

export default async function AdminFinancialTransactionsPage(props: {
  searchParams: Promise<{ close?: string; transaction?: string }>;
}) {
  const profile = await getProfile();
  if (!profile) redirect("/login");
  await requireMemberModulePage("financial");
  const access = await getWorkspaceAccess();

  const params = (await props?.searchParams) ?? {};
  const focused = params.close !== undefined || params.transaction !== undefined;
  let request: ReturnType<typeof closeReview> | null = null;
  if (focused) {
    await requireFinanceAdmin();
    try {
      request = closeReview(params, lastClosedMonth());
    } catch {
      notFound();
    }
  }
  const data = await getFinancialTransactionDashboardData(request?.close).catch(() => null);
  if (request) {
    let missing = !data;
    if (data)
      try {
        locateReview(data.transactions, request);
      } catch {
        missing = true;
      }
    const { supabase, practiceId } = await requireFinanceAdmin();
    const lock = await supabase
      .from("financial_close_versions")
      .select("period", { head: true, count: "exact" })
      .eq("practice_id", practiceId)
      .eq("period", request.close);
    const locked = !!lock.error || lock.count === null || lock.count > 0;
    return (
      <FinancialWorkspaceShell active="bookkeeping">
        <header className="mb-4 flex flex-wrap items-baseline justify-between gap-3">
          <h2 className="text-lg font-semibold">Bookkeeping · {request.close}</h2>
          <Link className="text-sm underline" href={"/admin/financial/close?month=" + request.close}>
            Back to monthly close
          </Link>
        </header>
        {locked && (
          <p role="status" className="mb-4 text-sm">
            Read only · {lock.error || lock.count === null ? "Close status unavailable" : "Signature on file"}{" "}
            ·{" "}
            <Link className="underline" href="/admin/financial/adjustments">
              Review adjustments
            </Link>
          </p>
        )}
        {missing || !data ? (
          <p role="alert">
            {!data
              ? "The complete month could not be verified. Refresh the close."
              : "Transaction not found in this month’s active bank feed. Recheck the exception in Monthly close."}
          </p>
        ) : (
          <FinancialTransactionsDashboard
            key={request.close + ":" + (request.transaction ?? "all")}
            initialData={data}
            closing={{ ...request, locked }}
          />
        )}
      </FinancialWorkspaceShell>
    );
  }

  return (
    <FinancialWorkspaceShell active="bookkeeping">
      <div className="mb-5">
        <h2 className="text-lg font-semibold">Bookkeeping</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Reconcile each connected account and review imported activity before it becomes trusted bookkeeping
          data.
        </p>
      </div>
      {data ? (
        <FinancialTransactionsDashboard
          initialData={data}
          isHousehold={access.workspaceType === "household"}
        />
      ) : (
        <SchemaSetupNotice />
      )}
    </FinancialWorkspaceShell>
  );
}

function SchemaSetupNotice() {
  return (
    <div className="rounded-md border bg-card p-6 text-sm text-card-foreground">
      <div className="flex items-start gap-3">
        <DatabaseZap className="mt-0.5 h-5 w-5 text-muted-foreground" />
        <div>
          <h2 className="font-medium">Transaction ledger migration is ready to apply</h2>
          <p className="mt-1 text-muted-foreground">
            Apply the financial transaction migration to enable imports and review.
          </p>
        </div>
      </div>
    </div>
  );
}
