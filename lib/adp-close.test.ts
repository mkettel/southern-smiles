import test from "node:test";
import assert from "node:assert/strict";
import {payrollRows,reconcileAdp} from "./adp-close";

const period="2026-12";
const report="From: 12/11/2026 - Payroll 1 To: 12/24/2026 - Payroll 1 Total Cash Required $10,030.00 Debit for FSDD (Full Service Direct Deposit) $8,000.00 Debit for Taxes $2,000.00 Debit for Pay-by-Pay $30.00";
const debit=(name:string,amount_cents:number)=>({name:"ACH ADP "+name,amount_cents,transaction_date:"2026-12-10",pending:false});
const payroll=(n:number)=>debit("EEPAY/GARNWC",n);
const bank=[payroll(350000),payroll(450000),payroll(3000),debit("Tax",90000),debit("Tax",110000),debit("Payroll Fees",5000),debit("Payroll Fees",6000)];
const check=(data=bank,text=report)=>reconcileAdp(period,payrollRows(data,period),text);

test("matches December funding without service fees, paper checks or next month",()=>{
  const result=check([...bank,{...payroll(40000),name:"DEPOSITED OR CASHED CHECK"},{...payroll(111),transaction_date:"2027-01-01"}]);
  assert.equal(result.matched,true);
  assert.equal(result.fees,11000);
  assert.equal(result.items?.length,7);
  assert.equal(result.items?.[2].kind,"Pay-by-Pay");
  assert.deepEqual(check(bank,report+" Total Taxes 1,500.00 500.00 2,000.00").taxSplit,
    {withheld:150000,employer:50000});
});
test("holds ambiguous, pending, reversed and missing debits",()=>{
  for(const rows of [[...bank,payroll(3000)],bank.slice(1),[...bank,payroll(-100)],[...bank,{...payroll(50),pending:true}],
    [...bank.slice(1),payroll(3000),payroll(350000-3000)]]) assert.equal(check(rows).matched,false);
});
test("rejects wrong periods, incomplete and duplicated reports",()=>{
  for(const text of [report.repeat(2),report.replace("12/11","11/11"),report.replace("$30.00","")])
    assert.ok(check(bank,text).error);
});
