import type {createAdminClient} from "./supabase/admin";
import {createHash} from "node:crypto";
import {closeTasks} from "./loan-close";
import {payrollRows} from "./adp-close";
import {boundaries,reconcile,type CashLine,type BankRow,type LinkRow,type Reading} from "./monthly-close";

export async function monthlyClose(period:string,db:ReturnType<typeof createAdminClient>,practiceId:string){
  const {first,next,opening,closing,follow}=boundaries(period);
  const [accounts,bank,lines,snapshots,reviews]=await Promise.all([
    db.from("financial_accounts").select("id,name,nickname,mask,account_type,is_active,included_in_bookkeeping").eq("practice_id",practiceId).order("name"),
    db.from("financial_transactions").select("id,account_id,transaction_date,name,amount_cents,bookkeeping_account_id,review_status,review_note,pending,accounting_transaction_links(journal_entry_id)",{count:"exact"})
      .eq("practice_id",practiceId).eq("is_removed",false).gte("transaction_date",first).lt("transaction_date",follow).order("transaction_date"),
    db.from("accounting_journal_lines").select("id,bookkeeping_account_id,financial_account_id,debit_cents,credit_cents,journal_entry_id,accounting_journal_entries!inner(entry_date,memo)",{count:"exact"})
      .eq("practice_id",practiceId).eq("accounting_journal_entries.status","posted")
      .gte("accounting_journal_entries.entry_date",first).lt("accounting_journal_entries.entry_date",next),
    db.from("financial_balance_snapshots").select("account_id,balance_cents,synced_at").eq("practice_id",practiceId)
      .in("snapshot_date",[opening,first,closing,next,follow]),
    db.from("loan_close_reviews").select("task,evidence,checked_at").eq("practice_id",practiceId).eq("period",period),
  ]);
  for(const result of [accounts,bank,lines,snapshots,reviews]) if(result.error) throw Error(result.error.message);
  if(bank.count!==bank.data?.length || lines.count!==lines.data?.length) throw Error("Incomplete transaction or ledger records");
  // Excluded feeds are not practice books. Unknown IDs and unmatched ledger lines still block.
  const excluded=new Set(accounts.data!.filter(a=>a.included_in_bookkeeping===false).map(a=>a.id));
  const scoped=bank.data!.filter(t=>!excluded.has(t.account_id));
  const rows=scoped as unknown as BankRow[];
  const cash=lines.data!.filter(line=>line.financial_account_id) as unknown as CashLine[];
  const links:LinkRow[]=scoped.flatMap(t=>[t.accounting_transaction_links].flat().filter(Boolean).map(l=>({
    financial_transaction_id:t.id,journal_entry_id:l.journal_entry_id
  })));
  const results=accounts.data!.filter(a=>a.included_in_bookkeeping && (a.is_active||rows.some(t=>t.account_id===a.id)||cash.some(l=>l.financial_account_id===a.id)))
    .map(a=>({...a,...reconcile(a,period,rows,cash,links,snapshots.data as Reading[])}));
  const stable=<T extends {id:string}>(items:T[])=>[...items].sort((a,b)=>a.id.localeCompare(b.id));
  const fingerprint=createHash("sha256").update(JSON.stringify([
    stable(scoped.filter(t=>t.transaction_date<next)),stable(lines.data!),
    stable(results).map(r=>[r.id,r.start,r.end,r.timing,r.timing?r.later:null,r.timing?r.subsequent:null])
  ])).digest("hex");
  const blockers=results.flatMap(r=>r.issues.filter(issue=>!issue.includes("Provisional allocation")));
  if(!results.length ||rows.some(t=>t.transaction_date<next&&!results.some(a=>a.id===t.account_id))||
    cash.some(l=>!results.some(a=>a.id===l.financial_account_id))) blockers.push("Account coverage incomplete");
  const ready=blockers.length===0 && closeTasks(period).every(([key])=>reviews.data!.some(r=>r.task===key));
  return {results,reviews:reviews.data!,fingerprint,ready,blockers,payroll:payrollRows(scoped,period)};
}
