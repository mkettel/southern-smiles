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
declare j uuid; due bigint; settled bigint;
begin
 if coalesce(new.practice_id,old.practice_id)<>'4410400a-84eb-4984-a7f9-68661bdb5213' then return null; end if;
 j:=coalesce(new.journal_entry_id,old.journal_entry_id);
 select sum(t.amount_cents) into due from public.accounting_transaction_links x
 join public.accounting_journal_entries e on e.id=x.journal_entry_id and e.status='posted'
 join public.financial_transactions t on t.id=x.financial_transaction_id and t.practice_id=e.practice_id
 where x.journal_entry_id=j and t.amount_cents>0 and t.transaction_date>=date '2027-01-01'
   and concat_ws(' ',t.name,t.original_description) ~* '\mADP[[:space:]]+TAX\M';
 if due is null then return null; end if;
 select sum(l.debit_cents-l.credit_cents) filter(where b.name='Payroll Taxes' and b.account_type='Other Current Liabilities')
   into settled from public.accounting_journal_lines l join public.bookkeeping_accounts b on b.id=l.bookkeeping_account_id
   where l.journal_entry_id=j;
 if due is distinct from settled then raise exception using errcode='P7003',message='ADP tax funding must settle payroll taxes payable'; end if;
 return null;
end $$;
revoke all on function public.finance_tax_funding_guard() from public,anon,authenticated;
create constraint trigger tax_funding_line after insert or update or delete on public.accounting_journal_lines
 deferrable initially deferred for each row execute function public.finance_tax_funding_guard();
create constraint trigger tax_funding_link after insert or update on public.accounting_transaction_links
 deferrable initially deferred for each row execute function public.finance_tax_funding_guard();
