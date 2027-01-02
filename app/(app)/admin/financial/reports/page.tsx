import { redirect } from "next/navigation";
import { getProfile } from "@/actions/auth";
import { requireMemberModulePage } from "@/actions/member-module-access";
import { getFinancialReportsData } from "@/actions/financial-workspace";
import { FinancialReportsDashboard } from "@/components/financial/financial-reports-dashboard";
import { FinancialWorkspaceShell } from "@/components/financial/financial-workspace-shell";

export default async function FinancialReportsPage() {
  const profile = await getProfile();
  if (!profile) redirect("/login");
  await requireMemberModulePage("financial");
  const data = await getFinancialReportsData();
  if (data.unavailable) return (
    <FinancialWorkspaceShell active="reports">
      <p role="alert">Report unavailable. The complete practice ledger could not be verified.</p>
    </FinancialWorkspaceShell>
  );
  return <FinancialWorkspaceShell active="reports"><FinancialReportsDashboard data={data} /></FinancialWorkspaceShell>;
}
