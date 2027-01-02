-- Preserve a removed provider row. Only independent statement evidence for
-- one existing, uniquely matched cash line can supplement the bank reading.
alter table public.accounting_close_resolutions
  drop constraint accounting_close_resolutions_kind_check,
  add constraint accounting_close_resolutions_kind_check check(kind in
    ('distinct','exclusion','boundary','statement','offline','handoff','statement_line')),
  add column statement_id uuid references public.accounting_close_resolutions(id),
  add column bank_item_id uuid references public.financial_transactions(id),
  add column bank_date date,
  add column bank_amount_cents bigint,
  add constraint statement_line_details check(
    (kind='statement_line' and statement_id is not null and bank_item_id is not null
      and bank_date is not null and bank_amount_cents is not null and bank_amount_cents<>0)
    or (kind<>'statement_line' and statement_id is null and bank_item_id is null
      and bank_date is null and bank_amount_cents is null));
create unique index statement_item_once on public.accounting_close_resolutions
  (practice_id,statement_id,bank_item_id,issue_key) where kind='statement_line';

create function finance_private.bank_line(tenant uuid,actor uuid,expected bigint,month_key text,body jsonb)
returns text language plpgsql security definer set search_path='' as $$
declare
  statement uuid:=(body->>'statement_id')::uuid;
  item uuid:=(body->>'bank_item_id')::uuid;
  settled date:=(body->>'bank_date')::date;
  amount bigint:=(body->>'bank_amount_cents')::bigint;
  digest text:=body->>'key';
begin
  perform public.finance_assert_revision(tenant,actor,expected);
  if month_key is distinct from to_char(settled,'YYYY-MM') or month_key<'2026-09'
    or month_key>=to_char(now() at time zone 'America/Phoenix','YYYY-MM')
    or exists(
      select from public.accounting_source_baselines where practice_id=tenant and is_active
      and settled<=(document->>'through')::date)
    or not exists(select from public.accounting_close_resolutions s where
      s.id=statement and s.practice_id=tenant and s.period=month_key and s.kind='statement'
      and s.issue_key=body->>'statement_key' and not exists(
        select from public.accounting_close_resolutions n where n.practice_id=tenant and n.period=month_key
          and n.issue_key=s.issue_key and (n.created_at,n.id)>(s.created_at,s.id)))
    then raise exception 'Current statement required'; end if;
  if (select count(*)
    from public.financial_transactions t
    join public.financial_accounts b on b.id=t.account_id and b.practice_id=tenant
      and b.included_in_bookkeeping and b.account_type in ('depository','credit')
    join public.accounting_transaction_links x on x.financial_transaction_id=t.id and x.practice_id=tenant
    join public.accounting_journal_entries j on j.id=x.journal_entry_id and j.practice_id=tenant
      and j.status='posted' and j.source_transaction_id=t.id and j.source_type='bank_transaction'
      and to_char(j.entry_date,'YYYY-MM')=month_key
    join public.accounting_journal_lines l on l.journal_entry_id=j.id and l.practice_id=tenant
      and l.financial_account_id=t.account_id and l.credit_cents-l.debit_cents=amount
    where t.practice_id=tenant and t.id=item and t.currency_code='USD' and t.is_removed and not t.pending
      and t.review_status='reviewed' and t.transaction_date=settled and t.amount_cents=amount
      and not exists(select from public.financial_transactions o where o.practice_id=tenant and
        o.id<>item and o.account_id=t.account_id and o.amount_cents=amount
        and o.transaction_date between settled-7 and settled+7)
      and not exists(select from public.accounting_transaction_links other
        where (other.journal_entry_id=j.id or other.financial_transaction_id=t.id) and other.id<>x.id)
      and not exists(select from public.accounting_journal_lines other
        where other.journal_entry_id=j.id and other.financial_account_id is not null and other.id<>l.id)
    )<>1 then raise exception 'Unverified or ambiguous statement item'; end if;
  insert into public.accounting_close_resolutions(practice_id,period,kind,issue_key,evidence,created_by,
      statement_id,bank_item_id,bank_date,bank_amount_cents)
    values(tenant,month_key,'statement_line',digest,trim(body->>'evidence'),actor,statement,item,settled,amount);
  return digest;
end $$;
revoke all on function finance_private.bank_line(uuid,uuid,bigint,text,jsonb) from public,anon,authenticated;
grant execute on function finance_private.bank_line(uuid,uuid,bigint,text,jsonb) to service_role;

create function public.finance_bank_line(p_practice uuid,p_actor uuid,p_revision bigint,p_period text,p_payload jsonb)
returns text language sql security invoker set search_path='' as $$
  select finance_private.bank_line(p_practice,p_actor,p_revision,p_period,p_payload)
$$;
revoke all on function public.finance_bank_line(uuid,uuid,bigint,text,jsonb) from public,anon,authenticated;
grant execute on function public.finance_bank_line(uuid,uuid,bigint,text,jsonb) to service_role;
