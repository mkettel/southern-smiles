import assert from "node:assert/strict";
import test from "node:test";
import {boundaries,reconcile} from "./monthly-close";

const account={id:"a",account_type:"credit"};
const row={id:"r",account_id:"a",transaction_date:"2026-11-30",amount_cents:50000,
  name:"Charge",review_status:"reviewed",review_note:null,pending:false};
const line={financial_account_id:"a",credit_cents:50000,debit_cents:0,journal_entry_id:"j",
  accounting_journal_entries:{entry_date:"2026-11-30",memo:null}};
const links=[{financial_transaction_id:"r",journal_entry_id:"j"}];
const reading=(day:string,balance_cents:number)=>({synced_at:day+"T13:00:00Z",balance_cents,account_id:"a"});
const start=reading("2026-11-01",100000);
const end=reading("2026-12-01",150000);

test("positive debits increase card debt but reduce checking",()=>{
  assert.equal(reconcile(account,"2026-11",[row],[line],links,[start,end]).variance,0);
  assert.equal(reconcile({...account,account_type:"depository"},"2026-11",[row],[line],links,[end,start]).ledger,-50000);
});
test("a delayed posting clears only with independent follow-up and subsequent activity",()=>{
  const r=reconcile(account,"2026-11",[row,{...row,id:"next",transaction_date:"2026-12-02"}],[line],links,
    [start,reading("2026-12-01",100000),reading("2026-12-05",200000)]);
  assert.equal(r.variance,-50000);
  assert.equal(r.timing,true);
  assert.equal(r.count,1);
});
test("duplicates cannot reuse a journal line; missing snapshots stay unknown",()=>{
  const r=reconcile(account,"2026-11",[row,{...row,id:"dupe"}],[line],links,[start]);
  assert.equal(r.variance,null);
  assert.equal(r.issues.length,3);
});
test("orphan ledger lines and pending items remain open",()=>{
  assert.equal(reconcile(account,"2026-11",[{...row,pending:true}],[line],links,[start,end]).issues.length,2);
});
test("calendar boundaries cross years and leap days",()=>{
  assert.equal(boundaries("2026-12").next,"2027-01-01");
  assert.equal(boundaries("2024-02").closing,"2024-02-29");
});
