-- Source workpapers only. Amounts cannot generate depreciation or move ledger balances.
create table public.accounting_fixed_assets(
 id uuid primary key default gen_random_uuid(),practice_id uuid not null references public.practices(id),
 asset_code text not null check(asset_code ~ '^[A-Z0-9][A-Z0-9._/-]{0,63}$'),
 asset_name text not null check(length(trim(asset_name)) between 2 and 140),
 ledger_key text not null check(length(ledger_key) between 3 and 160),
 as_of date not null, in_service date not null, disposed_on date,
 cost_cents bigint not null check(cost_cents between 1 and 99999999999999),
 accumulated_cents bigint not null check(accumulated_cents between 0 and cost_cents),
 ytd_expense_cents bigint not null check(ytd_expense_cents between 0 and accumulated_cents),
 method text not null check(length(trim(method)) between 2 and 100),
 reference text not null check(length(trim(reference)) between 5 and 240),
 created_by uuid not null references public.profiles(id),created_at timestamptz not null default clock_timestamp(),
 check(in_service<=as_of and (disposed_on is null or disposed_on between in_service and as_of)),
 unique(practice_id,asset_code,as_of,reference)
);
alter table public.accounting_fixed_assets enable row level security;
revoke all on public.accounting_fixed_assets from public,anon,authenticated,service_role;
grant select on public.accounting_fixed_assets to service_role;
create trigger practice_ledger_gate after insert or update or delete on public.accounting_fixed_assets
 for each row execute function public.guard_practice_ledger();
create function finance_private.record_asset(tenant uuid,actor uuid,expected bigint,body jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare
 receipt uuid; k text:=body->>'ledger_key';
begin
 perform public.finance_assert_revision(tenant,actor,expected);
 if (body->>'as_of')::date>(now() at time zone 'America/Phoenix')::date or not exists(
  select from (
    select 'bookkeeping:'||id::text key,account_type,name from public.bookkeeping_accounts where practice_id=tenant
    union all
    select 'bookkeeping:'||(r->>'id'),r->>'account_type',r->>'name'
      from public.accounting_source_baselines b cross join lateral jsonb_array_elements(b.document->'bookkeepingAccounts') r
      where b.practice_id=tenant and b.is_active
    ) a where a.key=k and a.account_type='Fixed Assets' and a.name!~*'accumulated|depreciation|amortization'
  ) then raise exception 'Invalid asset account or date'; end if;
 insert into public.accounting_fixed_assets(practice_id,asset_code,asset_name,ledger_key,as_of,in_service,
  disposed_on,cost_cents,accumulated_cents,ytd_expense_cents,method,reference,created_by)
 values(tenant,upper(trim(body->>'asset_code')),trim(body->>'asset_name'),k,(body->>'as_of')::date,(body->>'in_service')::date,
 (body->>'disposed_on')::date,(body->>'cost_cents')::bigint,(body->>'accumulated_cents')::bigint,
 (body->>'ytd_expense_cents')::bigint,trim(body->>'method'),trim(body->>'reference'),actor)
 returning id into receipt;
 return receipt;
end $$;
revoke all on function finance_private.record_asset(uuid,uuid,bigint,jsonb) from public,anon,authenticated;
grant execute on function finance_private.record_asset(uuid,uuid,bigint,jsonb) to service_role;
create function public.finance_record_asset(p_practice uuid,p_actor uuid,p_revision bigint,p_payload jsonb)
returns uuid language sql security invoker set search_path='' as $$
 select finance_private.record_asset(p_practice,p_actor,p_revision,p_payload)
$$;
revoke all on function public.finance_record_asset(uuid,uuid,bigint,jsonb) from public,anon,authenticated;
grant execute on function public.finance_record_asset(uuid,uuid,bigint,jsonb) to service_role;
