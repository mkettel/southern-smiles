import Link from "next/link";
import { DatabaseBackup, Plus, ListChecks, BookOpenCheck, Files } from "lucide-react";
import { financeAdmin, readRecovery } from "@/lib/finance-admin";
import { getWorkspaceAccess } from "@/actions/workspace-access";
import { cn } from "@/lib/utils";

const tabs = [
  { id: "overview", href: "/admin/financial" },
  { id: "spending", href: "/admin/financial/spending" },
  { id: "bookkeeping", href: "/admin/financial-transactions" },
  { id: "close", href: "/admin/financial/close" },
  { id: "rules", href: "/admin/financial/rules" },
  { id: "accounts", href: "/admin/financial/accounts" },
  { id: "loans", href: "/admin/financial/loans" },
  { id: "reports", href: "/admin/financial/reports" },
  { id: "cash-flow", href: "/admin/financial/cash-flow" },
  { id: "connections", href: "/admin/financial-connections" },
] as const;

export type FinancialWorkspaceTab = typeof tabs[number]["id"];

// A null label hides the tab for that workspace. Practices keep the full
// QuickBooks-style bookkeeping set; households get personal-finance tabs.
const TAB_LABELS: Record<"practice" | "household", Record<FinancialWorkspaceTab, string | null>> = {
  practice: {
    overview: "Overview",
    spending: null,
    bookkeeping: "Bookkeeping",
    close: "Monthly close",
    rules: "Rules",
    accounts: "Chart of accounts",
    loans: "Loans",
    reports: "P&L",
    "cash-flow": "Cash flow",
    connections: "Connections",
  },
  household: {
    overview: "Overview",
    spending: "Spending",
    bookkeeping: "Transactions",
    close: null,
    rules: null,
    accounts: null,
    loans: "Loans",
    reports: null,
    "cash-flow": null,
    connections: "Connections",
  },
};

export async function FinancialWorkspaceShell({
  active,
  children,
}: {
  active: FinancialWorkspaceTab | "recovery" | "integrity" | "adjustments" | "accountant";
  children: React.ReactNode;
}) {
  const access = await getWorkspaceAccess();
  const isHousehold = access.workspaceType === "household";
  const admin = !isHousehold && await financeAdmin();
  const recovery = admin ? await readRecovery() : null;
  const labels = TAB_LABELS[isHousehold ? "household" : "practice"];
  const visibleTabs = tabs.flatMap((tab) => {
    const label = labels[tab.id];
    return label ? [{ ...tab, label }] : [];
  });

  return (
    <div className="mx-auto w-full max-w-[1500px] [font-family:var(--font-geist-sans)]">
      <header className="mb-8 border-b">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="px-1 text-2xl font-semibold">{isHousehold ? "Finances" : "Financial"}</h1>
          {admin && (
            <nav aria-label="Accounting controls" className="flex flex-wrap items-center gap-4 text-sm">
            <Link href="/admin/financial/accountant" prefetch={false} aria-current={active === "accountant" ? "page" : undefined}
              className="flex items-center gap-1.5 font-medium hover:underline">
              <Files className="size-4" aria-hidden /> Accountant
            </Link>
            <Link href="/admin/financial/adjustments" aria-current={active === "adjustments" ? "page" : undefined}
              className="flex items-center gap-1.5 font-medium hover:underline">
              <BookOpenCheck className="size-4" aria-hidden /> Adjustments
            </Link>
            <Link href="/admin/financial/integrity" aria-current={active === "integrity" ? "page" : undefined}
              className="flex items-center gap-1.5 font-medium hover:underline">
              <ListChecks className="size-4" aria-hidden /> Ledger checks
            </Link>
            <Link href="/admin/financial/recovery" aria-current={active === "recovery" ? "page" : undefined}
              className="flex items-center gap-1.5 px-1 text-sm font-medium hover:underline">
              <DatabaseBackup className="size-4" aria-hidden /> Recovery
              {(!recovery || recovery.alerts.length > 0) && <span className="text-amber-800 dark:text-amber-300" role="status">Review</span>}
            </Link>
            </nav>
          )}
          {isHousehold && <Link href="/admin/financial/cash" className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm font-medium hover:bg-accent"><Plus className="h-4 w-4" aria-hidden />Add expense</Link>}
        </div>
        <nav className="mt-5 flex gap-7 overflow-x-auto px-1" aria-label="Financial workspace">
          {visibleTabs.map((tab) => (
            <Link
              key={tab.id}
              href={tab.href}
              className={cn(
                "relative shrink-0 pb-3 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground",
                active === tab.id && "text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-emerald-600",
              )}
            >
              {tab.label}
            </Link>
          ))}
        </nav>
      </header>
      {admin && active !== "recovery" && (!recovery || recovery.alerts.length > 0) ?
        <Link href="/admin/financial/recovery" role="alert" className="mb-4 block border-l-2 border-amber-500 px-3 text-sm">
          {recovery?.alerts[0] ?? "Backup status unavailable."} <span className="underline">View recovery history</span>
        </Link> : null}
      {children}
    </div>
  );
}
