-- Owner balances are point-in-time weekly snapshots, not daily sums.
create table public.owner_bank_snapshots (
  week_start date primary key,
  observed_at timestamptz not null,
  cash_cents bigint not null,
  reserves_cents bigint not null,
  account_balances jsonb not null
);
alter table public.owner_bank_snapshots enable row level security;
revoke all on public.owner_bank_snapshots from public, anon, authenticated;
grant select, insert, update on public.owner_bank_snapshots to service_role;

create function public.sync_owner_bank_stats(p_refresh_started timestamptz)
returns void language plpgsql security invoker set search_path=public,pg_temp as $$
declare
 tenant constant uuid := '4410400a-84eb-4984-a7f9-68661bdb5213';
 actor constant uuid := 'd6c19e94-7cce-41c7-be32-e21eaeedc0a7';
 ids uuid[] := array['ddd56d1f-0406-4209-bf1d-e0f687a9f1b8','3bc1460a-6571-45c6-ad9b-6a0b925a4bdb','397b541e-848e-44b0-8836-7f87f406c726','564dadc2-126c-4c9b-a7f5-c90b9657e2f2','db40747f-6507-4cbd-854f-53db28cc93b5']::uuid[];
 today date := (now() at time zone 'America/Phoenix')::date;
 w date; n integer; cash bigint; reserves bigint; balances jsonb; existed boolean;
 target record; r stat_entries%rowtype; previous numeric; pct numeric; cond condition_name;
begin
 if p_refresh_started is null or p_refresh_started < now()-interval '15 minutes' or p_refresh_started>now() then raise exception 'A fresh bank refresh is required'; end if;
 if today<date '2026-12-04' then raise exception 'Before bank integration start'; end if;
 w:=today-(extract(isodow from today)::int-1);
 perform pg_advisory_xact_lock(hashtextextended('owner_bank_stats',0));
 select count(*),sum(current_balance_cents),max(current_balance_cents) filter(where mask='6791'),jsonb_agg(jsonb_build_object('account_id',id,'balance_cents',current_balance_cents,'balance_updated_at',balance_updated_at,'retrieved_at',last_synced_at))
 into n,cash,reserves,balances from financial_accounts
 where id=any(ids) and practice_id=tenant and is_active and account_type='depository' and currency_code='USD'
 and current_balance_cents is not null and last_synced_at>=p_refresh_started;
 if n<>5 or reserves is null then raise exception 'All five mapped USD bank balances must refresh successfully'; end if;
 if (select count(*) from stats where practice_id=tenant and id in('a0e7b507-9449-48d8-b8e4-211c76f48619','cd30c545-6f28-4479-9cb0-0a9989653a64') and is_active and weekly_formula='manual' and not daily_tracking_enabled)<>2 then raise exception 'Owner balance stat configuration mismatch'; end if;
 select exists(select 1 from owner_bank_snapshots where week_start=w) into existed;
 if exists(select 1 from owner_bank_snapshots where week_start=w and observed_at>=p_refresh_started) then return; end if;
 insert into owner_bank_snapshots values(w,p_refresh_started,cash,reserves,balances)
 on conflict(week_start) do update set observed_at=excluded.observed_at,cash_cents=excluded.cash_cents,reserves_cents=excluded.reserves_cents,account_balances=excluded.account_balances;
 perform set_config('app.owner_bank_sync','on',true);
 for target in select * from (values('a0e7b507-9449-48d8-b8e4-211c76f48619'::uuid,cash/100.0),('cd30c545-6f28-4479-9cb0-0a9989653a64'::uuid,reserves/100.0)) as v(id,amount) loop
  insert into stat_entries(stat_id,practice_id,profile_id,week_start,value,calculated_value,is_manual_override,updated_by)
  values(target.id,tenant,actor,w,target.amount,target.amount,false,actor)
  on conflict(stat_id,week_start) do update set
   value=case when stat_entries.is_manual_override or not existed then stat_entries.value else excluded.value end,
   calculated_value=excluded.calculated_value,
   is_manual_override=stat_entries.is_manual_override or not existed,
   updated_at=now();
  for r in select * from stat_entries where stat_id=target.id and week_start>=w order by week_start loop
   select value into previous from stat_entries where stat_id=target.id and week_start<r.week_start order by week_start desc limit 1;
   pct:=case when previous is null then 0 when previous=0 then case when r.value=0 then 0 when r.value>0 then 100 else -100 end else (r.value-previous)*100/abs(previous) end;
   cond:=case when previous is null then 'non_existence' when previous=0 and r.value=0 then 'normal' when pct>50 then 'power' when pct>20 then 'affluence' when pct>0 then 'normal' when pct>=-15 then 'emergency' when pct>=-40 then 'danger' else 'non_existence' end;
   update stat_entries set previous_value=previous,percent_change=round(pct,2),auto_condition=cond,self_condition=case when r.self_condition is null or r.self_condition=r.auto_condition then cond else r.self_condition end where id=r.id;
  end loop;
 end loop;
end $$;
revoke all on function public.sync_owner_bank_stats(timestamptz) from public,anon,authenticated;
grant execute on function public.sync_owner_bank_stats(timestamptz) to service_role;

-- Legacy editors also become overrides, so a bank refresh cannot erase a correction.
create function public.protect_owner_bank_override() returns trigger
language plpgsql security invoker set search_path=public,pg_temp as $$
begin
 if new.stat_id in('a0e7b507-9449-48d8-b8e4-211c76f48619','cd30c545-6f28-4479-9cb0-0a9989653a64')
 and new.week_start>=date '2026-11-30' and current_setting('app.owner_bank_sync',true) is distinct from 'on' then
  if tg_op='INSERT' or new.value is distinct from old.value then new.is_manual_override:=true; end if;
 end if;
 return new;
end $$;
create trigger owner_bank_manual_override before insert or update on public.stat_entries for each row execute function public.protect_owner_bank_override();

create function public.reset_owner_bank_override(p_stat uuid,p_week date,p_actor uuid)
returns void language plpgsql security invoker set search_path=public,pg_temp as $$
declare r stat_entries%rowtype; previous numeric; pct numeric; cond condition_name;
begin
 if p_stat not in('a0e7b507-9449-48d8-b8e4-211c76f48619','cd30c545-6f28-4479-9cb0-0a9989653a64') or p_stat is null or p_week<date '2026-11-30' then raise exception 'Invalid balance stat/week'; end if;
 if not exists(select 1 from profiles p where p.id=p_actor and p.practice_id='4410400a-84eb-4984-a7f9-68661bdb5213' and p.is_active and (p.role='admin' or exists(select 1 from employee_posts ep join stats s on s.post_id=ep.post_id where ep.profile_id=p.id and s.id=p_stat))) then raise exception 'Not authorized'; end if;
 perform pg_advisory_xact_lock(hashtextextended('owner_bank_stats',0));
 if not exists(select 1 from owner_bank_snapshots where week_start=p_week) then raise exception 'No bank snapshot for this week'; end if;
 perform set_config('app.owner_bank_sync','on',true);
 update stat_entries set value=calculated_value,is_manual_override=false,updated_by=p_actor,updated_at=now() where stat_id=p_stat and week_start=p_week and calculated_value is not null;
 for r in select * from stat_entries where stat_id=p_stat and week_start>=p_week order by week_start loop
  select value into previous from stat_entries where stat_id=p_stat and week_start<r.week_start order by week_start desc limit 1;
  pct:=case when previous is null then 0 when previous=0 then case when r.value=0 then 0 when r.value>0 then 100 else -100 end else (r.value-previous)*100/abs(previous) end;
  cond:=case when previous is null then 'non_existence' when previous=0 and r.value=0 then 'normal' when pct>50 then 'power' when pct>20 then 'affluence' when pct>0 then 'normal' when pct>=-15 then 'emergency' when pct>=-40 then 'danger' else 'non_existence' end;
  update stat_entries set previous_value=previous,percent_change=round(pct,2),auto_condition=cond,self_condition=cond where id=r.id;
 end loop;
end $$;
revoke all on function public.reset_owner_bank_override(uuid,date,uuid) from public,anon,authenticated;
grant execute on function public.reset_owner_bank_override(uuid,date,uuid) to service_role;

update public.stats set daily_tracking_enabled=false,weekly_formula='manual',updated_at=now(),
 description=case when name='Cash in Bank' then 'Friday bank balance snapshot: Business Profit 6791 + Business Income 2625 + Specialists Fund 6356 + Equipment 9664 + Monthly Bills 9777. Manual weekly overrides are preserved.' else 'Friday bank balance snapshot: Business Profit savings account 6791 only. Manual weekly overrides are preserved.' end
where practice_id='4410400a-84eb-4984-a7f9-68661bdb5213' and id in('a0e7b507-9449-48d8-b8e4-211c76f48619','cd30c545-6f28-4479-9cb0-0a9989653a64');
