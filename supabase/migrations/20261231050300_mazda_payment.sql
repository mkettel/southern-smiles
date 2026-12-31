create or replace function public.auto_post_mazda_payment(p_practice_id uuid,p_transaction_id uuid)
returns boolean language plpgsql security invoker set search_path=public as $$
declare
  t financial_transactions%rowtype;
  l financial_loans%rowtype;
  days integer;
  cost bigint;
  prior text;
begin
  select * into t from financial_transactions where practice_id=p_practice_id and id=p_transaction_id
    and account_id='3bc1460a-6571-45c6-ad9b-6a0b925a4bdb' and not pending and not is_removed
    and review_status='pending' and amount_cents=25000 and transaction_date>date '2026-12-18'
    and original_description ~* '^BUSINESS TO BUSINESS ACH BANK OF AMERICA ONLINE PMT [0-9]{6} CKF[0-9]+POS '
    for update;
  if not found or exists(select 1 from accounting_transaction_links where financial_transaction_id=t.id)
    then return false; end if;
  select * into l from financial_loans where id='dfadbb4b-8a15-4ac6-be11-da6bb25ec369'
    and practice_id=p_practice_id and status='active' and terms_status='verified'
    and interest_method='amortizing' and annual_interest_rate=6.79 and scheduled_payment_cents=40543
    and account_reference='0617' for update;
  if not found then return false; end if;
  days:=t.transaction_date-l.balance_as_of_date;
  if days not between 11 and 17 then return false; end if;
  select b.original_description into prior from financial_loan_payments p
    join financial_transactions b on b.id=p.financial_transaction_id
    where p.loan_id=l.id and p.payment_date=l.balance_as_of_date and p.total_cents=25000
      and p.balance_after_cents=l.current_balance_cents and b.account_id=t.account_id
      and not b.is_removed and b.practice_id=p_practice_id and p.activity_kind='payment';
  if prior is null or substring(upper(prior) from 'CKF[0-9]+POS') is distinct from
     substring(upper(t.original_description) from 'CKF[0-9]+POS') then return false; end if;
  if exists(select 1 from financial_transactions b where b.account_id=t.account_id and b.id<>t.id
    and not b.is_removed and b.transaction_date>l.balance_as_of_date and b.transaction_date<=t.transaction_date+3
    and substring(upper(b.original_description) from 'CKF[0-9]+POS')=substring(upper(prior) from 'CKF[0-9]+POS'))
    then return false; end if;
  cost:=round(l.current_balance_cents*l.annual_interest_rate*days/36500);
  if cost<=0 or cost>=25000 or l.current_balance_cents<=25000-cost then return false; end if;
  perform public.post_financial_loan_allocations(p_practice_id,t.id,'payment',
    jsonb_build_array(jsonb_build_object('loan_id',l.id,'principal_cents',25000-cost,'interest_cents',cost,'fee_cents',0)),
    'f76cc13b-6fba-4694-ba08-9ab7c89cf228',null,
    'Provisional Mazda daily interest: 6.79%, '||days||' days. Verify against lender history.',null);
  return true;
end $$;
revoke all on function public.auto_post_mazda_payment(uuid,uuid) from public,anon,authenticated;
grant execute on function public.auto_post_mazda_payment(uuid,uuid) to service_role;
