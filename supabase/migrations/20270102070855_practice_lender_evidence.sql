-- Record revisions, not replacements for contractual or prior bank history.
create table public.accounting_lender_reviews (
 id uuid primary key default gen_random_uuid(),
 practice_id uuid not null references public.practices(id),
 bookkeeping_account_id uuid not null references public.bookkeeping_accounts(id),
 period text not null check(period ~ '^20[0-9]{2}-(0[1-9]|1[012])$'),
 kind text not null check(kind in ('statement','amendment')),
 as_of date not null,
 principal_cents bigint check(principal_cents between 0 and 99999999999999),
 ytd_cost_cents bigint check(ytd_cost_cents between 0 and 99999999999999),
 payment_cents bigint check(payment_cents between 1 and 99999999999999),
 reference text not null check(length(trim(reference)) between 5 and 240),
 notes text not null check(length(trim(notes)) between 5 and 500),
 basis text not null check(basis ~ '^[0-9a-f]{64}$'),
 created_at timestamptz not null default clock_timestamp(),
 created_by uuid not null references public.profiles(id),
 check(as_of>=cast(period||'-01' as date) and as_of<cast(period||'-01' as date)+interval '1 month'),
 check((kind='statement' and principal_cents is not null and payment_cents is null
         and as_of=cast(period||'-01' as date)+interval '1 month -1 day')
       or (kind='amendment' and principal_cents is null and ytd_cost_cents is null)),
 unique(practice_id,bookkeeping_account_id,period,kind,reference,basis)
);
create index lender_review_history on public.accounting_lender_reviews(practice_id,bookkeeping_account_id,as_of desc,created_at desc);
alter table public.accounting_lender_reviews enable row level security;
revoke all on public.accounting_lender_reviews from public,anon,authenticated,service_role;
grant select on public.accounting_lender_reviews to service_role;
create trigger practice_ledger_gate after insert or update or delete on public.accounting_lender_reviews
 for each row execute function public.guard_practice_ledger();

create function finance_private.lender_review(tenant uuid,actor uuid,expected bigint,month_key text,body jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare receipt uuid;
begin
 perform public.finance_assert_revision(tenant,actor,expected);
 if month_key<'2026-09' or (body->>'as_of')::date>(now() at time zone 'America/Phoenix')::date
   or (body->>'kind'='statement' and month_key>=to_char(now() at time zone 'America/Phoenix','YYYY-MM'))
   or not exists(select from public.financial_loans l join public.bookkeeping_accounts b
      on b.id=l.bookkeeping_account_id and b.practice_id=l.practice_id
      where l.practice_id=tenant and b.id=(body->>'account')::uuid)
 then raise exception 'Check the practice debt and review date'; end if;
 insert into public.accounting_lender_reviews(practice_id,bookkeeping_account_id,period,kind,as_of,
  principal_cents,ytd_cost_cents,payment_cents,reference,notes,basis,created_by)
 values(tenant,(body->>'account')::uuid,month_key,body->>'kind',(body->>'as_of')::date,
  (body->>'principal')::bigint,(body->>'cost')::bigint,(body->>'payment')::bigint,
  trim(body->>'reference'),trim(body->>'notes'),body->>'basis',actor)
 returning id into receipt;
 return receipt;
end $$;
revoke all on function finance_private.lender_review(uuid,uuid,bigint,text,jsonb) from public,anon,authenticated;
grant execute on function finance_private.lender_review(uuid,uuid,bigint,text,jsonb) to service_role;
create function public.finance_lender_review(p_practice uuid,p_actor uuid,p_revision bigint,p_period text,p_payload jsonb)
returns uuid language sql security invoker set search_path='' as $$
 select finance_private.lender_review(p_practice,p_actor,p_revision,p_period,p_payload)
$$;
revoke all on function public.finance_lender_review(uuid,uuid,bigint,text,jsonb) from public,anon,authenticated;
grant execute on function public.finance_lender_review(uuid,uuid,bigint,text,jsonb) to service_role;

-- An amendment invalidates unattended use of the old schedule. Existing sync
-- handles P7001 by retaining the bank debit in review without losing the cursor.
create function public.finance_amended_schedule() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 if new.practice_id='4410400a-84eb-4984-a7f9-68661bdb5213' and new.created_by is null and
  exists(select from public.financial_loans l join public.accounting_lender_reviews r
   on r.bookkeeping_account_id=l.bookkeeping_account_id and r.practice_id=l.practice_id
   where l.practice_id=new.practice_id and l.id=new.loan_id and r.kind='amendment' and r.as_of<=new.payment_date)
 then raise exception using errcode='P7001',message='Revised agreement requires review'; end if;
 return new;
end $$;
revoke all on function public.finance_amended_schedule() from public,anon,authenticated;
create trigger check_amended_schedule before insert on public.financial_loan_payments
 for each row execute function public.finance_amended_schedule();
