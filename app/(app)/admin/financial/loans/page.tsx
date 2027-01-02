import { getFinancialLoansData } from "@/actions/financial-loans";
import { FinancialLoansDashboard } from "@/components/financial/financial-loans-dashboard";
import { FinancialWorkspaceShell } from "@/components/financial/financial-workspace-shell";
import Link from "next/link";
import { cashFlowToday } from "@/lib/financial-cash-flow";
import { loadPracticeClose } from "@/lib/practice-close-data";
import { financeAdmin } from "@/lib/finance-admin";
import { LenderForm } from "../close/lender-form";

async function PracticeReview() {
  const period = cashFlowToday(new Date()).slice(0, 7);
  const data = await loadPracticeClose(period).catch(() => null);
  return (
    <section className="space-y-2 text-sm">
      <Link className="underline" href="/admin/financial/close#lenders">
        Monthly loan reconciliation
      </Link>
      {!data ? (
        <p role="alert">Unable to verify agreement history.</p>
      ) : (
        <details>
          <summary className="cursor-pointer font-medium">Current agreements · {period}</summary>
          {data.lenders.groups.map((g) => (
            <div className="border-b py-3" key={g.id}>
              <p className="font-medium">{g.label}</p>
              {g.amendments.map((a) => (
                <p key={a.id} className="break-words text-muted-foreground">
                  {a.as_of} · {a.reference} · {a.notes}
                </p>
              ))}
              <LenderForm account={g.id} basis={g.basis} period={period} revision={data.revision} amendment />
            </div>
          ))}
        </details>
      )}
    </section>
  );
}

export default async function FinancialLoansPage() {
  const data = await getFinancialLoansData();
  const admin = await financeAdmin();
  return (
    <FinancialWorkspaceShell active="loans">
      <FinancialLoansDashboard initialData={data} practiceControls={admin ? <PracticeReview /> : undefined} />
    </FinancialWorkspaceShell>
  );
}
