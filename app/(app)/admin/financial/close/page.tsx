import Link from "next/link";
import {AdpClose} from "@/components/financial/adp-close";
import {revalidatePath} from "next/cache";
import {notFound} from "next/navigation";
import {requireMemberModuleAccess} from "@/actions/member-module-access";
import {getWorkspaceAccess} from "@/actions/workspace-access";
import {FinancialWorkspaceShell} from "@/components/financial/financial-workspace-shell";
import {monthlyClose} from "@/lib/monthly-close-data";
import {CloseReview} from "@/components/financial/financial-loans-dashboard";
import {OWNER_BANK_PRACTICE} from "@/lib/owner-bank-stats";
import {financeAdmin} from "@/lib/finance-admin";
import {PracticeClosePage} from "./practice";

const usd=new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"});
const money=(n?:number|null)=>n==null?"Unavailable":usd.format(n/100);
const stamp=(s?:string)=>s?new Date(s).toLocaleString("en-US",{timeZone:"America/Phoenix",month:"short",day:"numeric",hour:"numeric",minute:"2-digit"}):"Missing";

async function load(periodInput?:string){
  const {supabase,practiceId,userId}=await requireMemberModuleAccess("financial");
  if((await getWorkspaceAccess()).workspaceType==="household") notFound();
  const now=new Date(Date.now()-7*3600000);
  const last=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),0)).toISOString().slice(0,7);
  const period=periodInput??last;
  if(!/^20\d\d-(0[1-9]|1[012])$/.test(period)||period>last) notFound();
  const data=await monthlyClose(period,supabase,practiceId);
  const profile=await supabase.from("profiles").select("role").eq("id",userId).eq("practice_id",practiceId).single();
  const versions=await supabase.from("financial_close_versions").select("fingerprint,signed_at,notes")
    .eq("practice_id",practiceId).eq("period",period).order("signed_at",{ascending:false});
  if(versions.error) throw Error("Close history unavailable");
  const closed=versions.data[0]?.fingerprint===data.fingerprint;
  return {...data,period,last,versions:versions.data,closed,canSign:profile.data?.role==="admin"&&data.ready&&!closed,supabase,userId,practiceId};
}

async function sign(period:string,expected:string,form:FormData){
  "use server";
  const notes=String(form.get("notes")??"").trim();
  const {canSign,supabase,practiceId,userId,fingerprint,results,reviews}=await load(period);
  if(practiceId===OWNER_BANK_PRACTICE)notFound();
  if(!canSign||fingerprint!==expected||notes.length<3||notes.length>500) throw Error("Refresh the period before signing");
  const {error}=await supabase.from("financial_close_versions").insert({practice_id:practiceId,period,fingerprint,
    signed_by:userId,notes,snapshot:{results,reviews}});
  if(error) throw Error("Could not save close");
  revalidatePath("/admin/financial/close");
}

export default async function ClosePage({searchParams}:{searchParams:Promise<{month?:string}>}){
  if(await financeAdmin())return <PracticeClosePage selected={(await searchParams).month}/>;
  const {results,reviews,period,last,versions,closed,canSign,fingerprint,blockers,payroll}=await load((await searchParams).month);
  const total=results.reduce((n,r)=>n+r.count,0);
  return <FinancialWorkspaceShell active="close">
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="text-lg font-semibold">Monthly close</h2>
          <p className="text-sm text-muted-foreground">{total} transactions · {results.length} accounts · {results.filter(r=>r.issues.length).length} with exceptions · {results.filter(r=>r.timing).length} timing differences</p></div>
        <form className="flex items-center gap-2"><input aria-label="Closing month" type="month" name="month" required max={last} defaultValue={period} className="rounded border p-2"/>
          <button className="rounded bg-primary px-4 py-2 text-sm text-primary-foreground">Compare</button></form>
      </header>
      <p className="text-sm text-muted-foreground">Bank readings nearest midnight (Arizona, within 12 hours), not statement balances. Credit balances show debt owed.</p>
      <AdpClose key={period} period={period} rows={payroll}/>
      {!results.length && <p>No linked accounts. Reconciliation unavailable.</p>}
      {results.map(r=><details key={r.id} open={r.issues.length>0||r.timing} className="border-b pb-3 text-sm">
        <summary className="cursor-pointer py-2 font-medium">{r.nickname||r.name} · {r.mask} · {r.count} transactions · {r.issues.length?"Review":r.timing?"Timing difference":"Matched"} · Difference {money(r.variance)}</summary>
        <dl className="grid grid-cols-2 gap-3 py-3 tabular-nums md:grid-cols-4">
          <div><dt>Opening · {stamp(r.start?.synced_at)}</dt><dd>{money(r.start?.balance_cents)}</dd></div>
          <div><dt>Bank movement</dt><dd>{money(r.feed)}</dd></div>
          <div><dt>Ledger movement</dt><dd>{money(r.ledger)}</dd></div>
          <div><dt>Closing · {stamp(r.end?.synced_at)}</dt><dd>{money(r.end?.balance_cents)}</dd></div>
        </dl>
        {r.timing&&<p>Difference cleared by {stamp(r.later?.synced_at)} · Subsequent movement {money(r.subsequent)} · Balance {money(r.later?.balance_cents)}</p>}
        {r.issues.map((x,i)=><p key={i} className="py-1 font-medium">{x}</p>)}
      </details>)}
      <Link className="inline-block text-sm underline" href="/admin/financial-transactions">Open bookkeeping</Link>
      <CloseReview key={period} fixedPeriod={period} reviews={reviews.map(r=>({...r,period}))}/>
      <section className="space-y-2 text-sm">
        <h3 className="font-semibold">{closed?"Signed off":versions.length?"Activity changed · Re-review required":"Open"}</h3>
        {blockers.includes("Account coverage incomplete")&&<p>Account coverage incomplete</p>}
        {canSign&&<form action={sign.bind(null,period,fingerprint)} className="flex flex-wrap gap-2">
          <input required minLength={3} maxLength={500} name="notes" aria-label="Close evidence and provisional items" placeholder="Evidence and provisional items" className="flex-1 rounded border p-2"/>
          <button className="rounded bg-primary px-4 py-2 text-primary-foreground">Sign off {period}</button>
        </form>}
        {versions.map(v=><p key={v.signed_at}>{stamp(v.signed_at)} · {v.notes}</p>)}
      </section>
    </div>
  </FinancialWorkspaceShell>;
}
