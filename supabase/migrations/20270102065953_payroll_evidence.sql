-- Aggregate monthly payroll evidence. No raw employee report text or credentials.
create table public.accounting_payroll_runs(
 id uuid primary key default gen_random_uuid(),
 practice_id uuid not null references public.practices(id),
 period text not null check(period ~ '^20[0-9]{2}-(0[1-9]|1[012])$'),
 reference text not null check(length(trim(reference)) between 5 and 240),
 report_digest text check(report_digest ~ '^[0-9a-f]{64}$'),
 totals jsonb not null check(jsonb_typeof(totals)='object'),
 bank_fingerprint text not null check(bank_fingerprint ~ '^[0-9a-f]{64}$'),
 notes text not null check(length(trim(notes)) between 5 and 500),
 created_by uuid not null references public.profiles(id),
 created_at timestamptz not null default clock_timestamp(),
 unique(practice_id,period,reference,bank_fingerprint,totals)
);
create index payroll_evidence_period on public.accounting_payroll_runs(practice_id,period,created_at desc);
alter table public.accounting_payroll_runs enable row level security;
revoke all on public.accounting_payroll_runs from public,anon,authenticated,service_role;
grant select on public.accounting_payroll_runs to service_role;
create trigger practice_ledger_gate after insert or update or delete on public.accounting_payroll_runs
  for each row execute function public.guard_practice_ledger();

create function finance_private.payroll_review(tenant uuid,actor uuid,expected bigint,month_key text,body jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare receipt uuid;
begin
 perform public.finance_assert_revision(tenant,actor,expected);
 if month_key>=to_char(now() at time zone 'America/Phoenix','YYYY-MM') or month_key<'2026-09'
   or not (body->'totals' ?& array['gross','withheld','employer','employeeBenefits','employerBenefits','direct','paper',
   'directPaid','taxesPaid','benefitsPaid','comp','fees','taxesDue','netDue','benefitsDue'])
   or (select count(*) from jsonb_each(body->'totals'))<>15
   or body->'totals' is null or exists(select from jsonb_each(body->'totals') f
        where jsonb_typeof(f.value)<>'number' or f.value::text !~ '^[0-9]{1,14}$') then
   raise exception 'Invalid payroll period or totals'; end if;
 if exists(select from public.accounting_payroll_runs where practice_id=tenant
     and period<>month_key and (report_digest=body->>'report_digest' or lower(reference)=lower(trim(body->>'reference')))) then
   raise exception 'This source was previously used in another month'; end if;
 insert into public.accounting_payroll_runs(practice_id,period,reference,report_digest,totals,bank_fingerprint,notes,created_by)
 values(tenant,month_key,trim(body->>'reference'),body->>'report_digest',body->'totals',body->>'bank_fingerprint',trim(body->>'notes'),actor)
 returning id into receipt;
 return receipt;
end $$;
revoke all on function finance_private.payroll_review(uuid,uuid,bigint,text,jsonb) from public,anon,authenticated;
grant execute on function finance_private.payroll_review(uuid,uuid,bigint,text,jsonb) to service_role;
create function public.finance_payroll_review(p_practice uuid,p_actor uuid,p_revision bigint,p_period text,p_payload jsonb)
returns uuid language sql security invoker set search_path='' as $$
 select finance_private.payroll_review(p_practice,p_actor,p_revision,p_period,p_payload)
$$;
revoke all on function public.finance_payroll_review(uuid,uuid,bigint,text,jsonb) from public,anon,authenticated;
grant execute on function public.finance_payroll_review(uuid,uuid,bigint,text,jsonb) to service_role;

-- A tax debit settles a payroll liability, never a second payroll expense.
-- Validate the final journal at commit, including a later recategorization.
create function public.finance_tax_funding_guard() returns trigger language plpgsql
security invoker set search_path='' as $$
declare
 tenant constant uuid:='4410400a-84eb-4984-a7f9-68661bdb5213';
 previous jsonb:=to_jsonb(old);
 current_row jsonb:=to_jsonb(new);
 parent_key text:=case when tg_table_name='accounting_journal_entries' then 'id' else 'journal_entry_id' end;
 j uuid;
 movement record;
 valid boolean;
begin
 if (current_row->>'practice_id')::uuid is distinct from tenant and
    (previous->>'practice_id')::uuid is distinct from tenant then return null; end if;
 -- Check both parents after a move. A voided or replaced journal no longer posts.
 for j in select distinct id from (values ((current_row->>parent_key)::uuid),
    ((previous->>parent_key)::uuid)) as parents(id) where id is not null
 loop
  -- Remember a removed association so stripping both references cannot disguise an expense.
  for movement in
   select t.id,t.amount_cents,t.account_id,t.currency_code,t.pending,t.is_removed,t.transaction_date,
          e.entry_date,e.source_type,e.source_transaction_id
   from public.accounting_journal_entries e
   cross join lateral (
     select e.source_transaction_id as id
     union select x.financial_transaction_id from public.accounting_transaction_links x where x.journal_entry_id=e.id
     union select coalesce(previous->>'source_transaction_id',previous->>'financial_transaction_id')::uuid
           where (previous->>parent_key)::uuid=e.id
   ) sources
   join public.financial_transactions t on t.id=sources.id and t.practice_id=e.practice_id
   where e.id=j and e.status='posted' and e.practice_id=tenant and t.amount_cents>0
     and t.transaction_date>=date '2027-01-01'
     and concat_ws(' ',t.name,t.original_description,to_jsonb(t)->>'merchant_name',to_jsonb(t)->>'counterparty_name')
       ~* '\mADP[[:space:]]+(PAYROLL[[:space:]]+)?TAX(ES)?\M'
  loop
   select count(*)=2
     and count(*) filter(where l.financial_account_id=movement.account_id and l.credit_cents=movement.amount_cents)=1
     and count(*) filter(where b.name='Payroll Taxes' and b.account_type='Other Current Liabilities'
                        and l.debit_cents=movement.amount_cents)=1
   into valid from public.accounting_journal_lines l
   left join public.bookkeeping_accounts b on b.id=l.bookkeeping_account_id and b.practice_id=tenant
   where l.journal_entry_id=j and l.practice_id=tenant;
   if not valid or movement.pending is not false or movement.is_removed is not false
      or movement.currency_code is distinct from 'USD' or movement.entry_date<>movement.transaction_date
      or movement.source_type<>'bank_transaction' or movement.source_transaction_id is distinct from movement.id
      or not (select count(*)=1 and bool_and(x.financial_transaction_id=movement.id and x.practice_id=tenant)
              from public.accounting_transaction_links x where x.journal_entry_id=j)
   then raise exception using errcode='P7003',message='ADP tax funding must settle payroll taxes payable against the matching withdrawal'; end if;
  end loop;
 end loop;
 return null;
end $$;
revoke all on function public.finance_tax_funding_guard() from public,anon,authenticated;
create constraint trigger tax_funding_entry after insert or update on public.accounting_journal_entries
 deferrable initially deferred for each row execute function public.finance_tax_funding_guard();
create constraint trigger tax_funding_line after insert or update or delete on public.accounting_journal_lines
 deferrable initially deferred for each row execute function public.finance_tax_funding_guard();
create constraint trigger tax_funding_link after insert or update or delete on public.accounting_transaction_links
 deferrable initially deferred for each row execute function public.finance_tax_funding_guard();
