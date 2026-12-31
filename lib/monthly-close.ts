export type BankRow = {
  id:string; account_id:string; transaction_date:string; amount_cents:number;
  name:string; review_status:string; review_note:string|null; pending:boolean;
};
export type CashLine = {
  financial_account_id:string; debit_cents:number; credit_cents:number;
  journal_entry_id:string; accounting_journal_entries:{entry_date:string; memo:string|null};
};
export type Reading = {account_id:string; balance_cents:number; synced_at:string};
export type LinkRow = {financial_transaction_id:string; journal_entry_id:string};

export function boundaries(period:string) {
  if (!/^20\d\d-(0[1-9]|1[012])$/.test(period)) throw Error("Invalid month");
  const first = period+"-01";
  const date = new Date(first+"T00:00:00Z");
  date.setUTCMonth(date.getUTCMonth()+1);
  const next = date.toISOString().slice(0,10);
  const dayBefore = (d:string)=>new Date(Date.parse(d)-86400000).toISOString().slice(0,10);
  const follow=next.slice(0,8)+"05";
  return {first,next,opening:dayBefore(first),closing:dayBefore(next),follow};
}

export function reconcile(account:{id:string;account_type:string},period:string,bank:BankRow[],lines:CashLine[],links:LinkRow[],readings:Reading[]) {
  const {first,next,follow}=boundaries(period);
  const issues:string[]=[];
  const near=(day:string)=>{
    const midnight=Date.parse(day+"T07:00:00Z");
    const distance=(x:Reading)=>Math.abs(Date.parse(x.synced_at)-midnight);
    return readings.filter(x=>x.account_id===account.id && distance(x)<=12*3600000)
      .sort((a,b)=>distance(a)-distance(b))[0];
  };
  const start=near(first), end=near(next);
  const rows=bank.filter(x=>x.account_id===account.id && x.transaction_date>=first && x.transaction_date<next);
  const cash=lines.filter(x=>x.financial_account_id===account.id);
  const matched=new Set<CashLine>();
  const seen=new Set<string>();
  let movement=0;
  for(const row of rows) {
    const label=row.transaction_date+" · $"+(Math.abs(row.amount_cents)/100).toFixed(2);
    if(row.pending){issues.push(label+" · Pending settlement");continue;}
    movement+=Number(row.amount_cents);
    const key=label+":"+row.amount_cents+":"+row.name?.trim().toLowerCase();
    if(seen.has(key)) issues.push(label+" · Possible duplicate");
    seen.add(key);
    const link=links.find(l=>l.financial_transaction_id===row.id);
    const line=link && cash.find(l=>l.journal_entry_id===link.journal_entry_id && !matched.has(l));
    if(row.review_status!=="reviewed") issues.push(label+" · "+row.review_status);
    else if(!line) issues.push(label+" · No matching posted line in month");
    if(line){
      matched.add(line);
      if(line.credit_cents-line.debit_cents!==row.amount_cents) issues.push(label+" · Amount mismatch");
      if(/provisional/i.test([row.review_note,line.accounting_journal_entries.memo].join(" ")))
        issues.push(label+" · Provisional allocation: verify lender history");
    }
  }
  for(const line of cash) if(!matched.has(line)) issues.push(line.accounting_journal_entries.entry_date+" · Ledger line without matched bank activity");
  const sign=account.account_type==="credit"?1:account.account_type==="depository"?-1:0;
  const ledger=sign*cash.reduce((s,l)=>s+l.credit_cents-l.debit_cents,0);
  const variance=start && end && sign?Number(end.balance_cents)-Number(start.balance_cents)-ledger:null;
  const later=near(follow);
  const after=bank.filter(x=>x.account_id===account.id && x.transaction_date>=next && x.transaction_date<follow);
  const subsequent=sign*after.filter(x=>!x.pending).reduce((s,x)=>s+Number(x.amount_cents),0);
  const timing=Boolean(variance && start && later && !after.some(x=>x.pending)
    && Number(later.balance_cents)-Number(start.balance_cents)===ledger+subsequent);
  if(variance===null) issues.push("Missing boundary balance or unsupported account");
  else if(variance!==0 && !timing) issues.push("Balance difference: check posting times and statement");
  return {start,end,ledger,variance,feed:sign*movement,issues,count:rows.length,timing,later,subsequent};
}
