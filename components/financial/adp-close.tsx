"use client";

import {useState} from "react";
import {payrollRows, reconcileAdp} from "@/lib/adp-close";

const usd = new Intl.NumberFormat("en-US", {style:"currency", currency:"USD"});
const money = (n:number) => usd.format(n/100);

export function AdpClose({period,rows}:{period:string;rows:ReturnType<typeof payrollRows>}) {
  const [text,setText] = useState("");
  const result = reconcileAdp(period,rows,text);
  if (!rows.length) return null;
  return <details className="border-b py-3 text-sm">
    <summary className="cursor-pointer font-medium">ADP payroll · {rows.length} bank items</summary>
    <label className="block py-3">ADP Payroll Liability · {period} · full month, all employees
      <textarea className="mt-2 block w-full rounded border bg-background p-2" rows={3}
        placeholder="Paste report text including From, To and Total Cash Required"
        value={text} onChange={e=>setText(e.target.value)} autoComplete="off" spellCheck={false}/>
    </label>
    {text && ("error" in result ? <p role="alert">{result.error}</p> : <div className="space-y-1 tabular-nums" role="status">
      <strong>{result.matched ? "Funding totals match" : "Review funding differences or ambiguous debits"}</strong>
      <p>Direct deposits {money(result.net)} · Taxes including withholding {money(result.taxes)} · Pay-by-Pay {money(result.insurance)}</p>
      {result.taxSplit ? <p>Employee withholding {money(result.taxSplit.withheld)} · Employer taxes {money(result.taxSplit.employer)}</p>
        : <p>Tax split unverified. Include the Total Taxes detail.</p>}
      <p>Cash required {money(result.total)} · Separate service fees {money(result.fees)}</p>
      <p>Bank minus ADP: taxes {money(result.taxDelta)} · deposits and insurance {money(result.payDelta)}</p>
    </div>)}
    <table className="my-2 w-full text-left tabular-nums">
      <thead><tr><th>Date</th><th>Bank item</th><th className="text-right">Debit</th></tr></thead>
      <tbody>{(result.items ?? rows).map((r,i)=>
        <tr key={i}><td>{r.date}</td><td>{r.kind}</td><td className="text-right">{money(r.cents)}</td></tr>)}</tbody>
    </table>
    <p className="text-muted-foreground">Local comparison only. No journal entries saved. Paper checks require separate verification.</p>
  </details>;
}
