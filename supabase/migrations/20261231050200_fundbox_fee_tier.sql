-- Fundbox draw May 14: lender history switches Sep 29, bank posts Oct 1.
-- Correct only the reviewed snapshot. Preserve bank dates and cash credits.
do $$
declare
  loan public.financial_loans%rowtype;
  p record;
  lines integer;
  n integer := 0;
  delta bigint := 0;
begin
  select l.* into loan from public.financial_loans l join public.practices s on s.id=l.practice_id
    where s.slug='ssmiles' and l.id='5965b594-2c18-4444-9847-a9091068986d'
    and l.name='Fundbox advance' for update of l;
  if not found then return; end if;
  if loan.current_balance_cents=944278 and loan.balance_as_of_date=date '2026-12-17'
     and not exists (select 1 from public.financial_loan_payments where loan_id=loan.id
       and payment_date >= date '2026-10-01' and fee_cents<>3951) then return; end if;
  if loan.current_balance_cents<>1147129 or loan.balance_as_of_date<>date '2026-12-17'
    or loan.balance_anchor_date<>date '2026-08-19' then raise exception 'Refresh Fundbox reconciliation'; end if;
  for p in select a.* from public.financial_loan_payments a
    join public.accounting_journal_entries j on j.id=a.journal_entry_id and j.practice_id=a.practice_id
    where a.loan_id=loan.id and a.practice_id=loan.practice_id and j.status='posted'
      and a.payment_date>=date '2026-10-01' order by a.payment_date for update of a,j
  loop
    n := n+1;
    if p.payment_date is distinct from (array['2026-10-01','2026-10-08','2026-10-15','2026-10-22',
      '2026-10-29','2026-11-06','2026-11-13','2026-11-19','2026-11-27','2026-12-03',
      '2026-12-10','2026-12-17']::date[])[n]
      or p.total_cents<>46873 or p.interest_cents<>0 or p.activity_kind<>'payment'
      or p.balance_after_cents is null or p.principal_cents+p.fee_cents<>46873
      or p.fee_cents<>(case when n=5 then 3951 else 22392 end)
      then raise exception 'Unexpected Fundbox payment %',n; end if;
    if n<>5 then
      update public.accounting_journal_lines set debit_cents=case when debit_cents=24481 then 42922 else 3951 end
        where journal_entry_id=p.journal_entry_id and practice_id=loan.practice_id and
          ((bookkeeping_account_id=loan.bookkeeping_account_id and debit_cents=24481) or
           (bookkeeping_account_id='f76cc13b-6fba-4694-ba08-9ab7c89cf228' and debit_cents=22392));
      get diagnostics lines = row_count;
      if lines<>2 then raise exception 'Unexpected Fundbox journal %',n; end if;
      delta := delta+18441;
    end if;
    update public.financial_loan_payments set principal_cents=42922,fee_cents=3951,
      balance_after_cents=p.balance_after_cents-delta,
      notes=concat_ws(' ',p.notes,'Fundbox history verified: fee tier from Sep 29 2026. Prior fee cents:',p.fee_cents)
      where id=p.id;
  end loop;
  if n<>12 or delta<>202851 then raise exception 'Incomplete Fundbox reconciliation'; end if;
  update public.financial_loans set current_balance_cents=loan.current_balance_cents-delta where id=loan.id;
end $$;
