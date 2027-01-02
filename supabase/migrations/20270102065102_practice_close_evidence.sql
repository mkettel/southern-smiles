-- Owner decisions bind to a specific hash of the evidence. New evidence is
-- appended, never substituted into a previously signed version.
create table public.accounting_close_resolutions(
 id uuid primary key default gen_random_uuid(),
 practice_id uuid not null references public.practices(id),
 period text not null check(period ~ '^20[0-9]{2}-(0[1-9]|1[012])$'),
 issue_key text not null check(issue_key ~ '^[0-9a-f]{64}$'),
 kind text not null check(kind in ('distinct','exclusion','boundary','statement','offline','handoff')),
 opening_cents bigint, closing_cents bigint,
 evidence text not null check(length(trim(evidence)) between 8 and 500),
 created_by uuid not null references public.profiles(id),
 created_at timestamptz not null default clock_timestamp(),
 check((kind in ('statement','offline') and opening_cents is not null and closing_cents is not null)
    or (kind not in ('statement','offline') and opening_cents is null and closing_cents is null))
);
alter table public.accounting_close_resolutions enable row level security;
revoke all on public.accounting_close_resolutions from public,anon,authenticated,service_role;
grant select on public.accounting_close_resolutions to service_role;
create index resolution_by_period on public.accounting_close_resolutions(practice_id,period,issue_key,created_at desc);
create trigger practice_ledger_gate after insert or update or delete on public.accounting_close_resolutions
  for each row execute function public.guard_practice_ledger();

-- Restrict new practice signatures to the revision-checked action, without
-- invalidating a legacy signature or changing signing in other practices.
create function public.finance_guard_signature() returns trigger language plpgsql
security invoker set search_path='' as $$
begin
 if new.practice_id='4410400a-84eb-4984-a7f9-68661bdb5213' and
    (current_user='service_role' or new.snapshot->>'schema' is distinct from 'practice-close-v2'
       or new.snapshot->>'period' is distinct from new.period or new.snapshot->>'fingerprint' is distinct from new.fingerprint
       or new.snapshot->'ready' is distinct from 'true'::jsonb)
    then raise exception 'Verified close snapshot required'; end if;
 return new;
end $$;
revoke all on function public.finance_guard_signature() from public,anon,authenticated;
create trigger verified_signature before insert on public.financial_close_versions
 for each row execute function public.finance_guard_signature();

create function finance_private.save_close(tenant uuid,actor uuid,expected bigint,month_key text,command text,body jsonb)
returns text language plpgsql security definer set search_path='' as $$
declare
 note text:=trim(body->>'evidence');
 snapshot_data jsonb:=body->'snapshot';
 digest text:=body->>'key';
begin
 perform public.finance_assert_revision(tenant,actor,expected);
 if month_key is null or month_key !~ '^20[0-9]{2}-(0[1-9]|1[012])$' or
    month_key>=to_char(now() at time zone 'America/Phoenix','YYYY-MM') or
    exists(select from public.accounting_source_baselines where practice_id=tenant and is_active
      and month_key<=substring(document->>'through',1,7)) or
    coalesce(length(note),0) not between 8 and 500 or digest is null or digest !~ '^[0-9a-f]{64}$'
    then raise exception 'Invalid period or evidence'; end if;
 if command='sign' then
    if jsonb_typeof(snapshot_data->'accounts') is distinct from 'array' or jsonb_array_length(snapshot_data->'accounts')=0
       or snapshot_data->'blockers' is distinct from '[]'::jsonb
       or snapshot_data#>'{statement,balance,difference}' is distinct from '0'::jsonb
       or snapshot_data->>'revision' is distinct from expected::text then raise exception 'Incomplete close'; end if;
    if exists(select from public.financial_close_versions where practice_id=tenant and period=month_key
        and fingerprint=digest) then raise exception 'Version already signed'; end if;
    insert into public.financial_close_versions(practice_id,period,fingerprint,snapshot,notes,signed_by)
      values(tenant,month_key,digest,snapshot_data,note,actor);
 elsif command='resolve' then
    insert into public.accounting_close_resolutions(practice_id,period,issue_key,kind,opening_cents,closing_cents,evidence,created_by)
      values(tenant,month_key,digest,body->>'kind',(body->>'opening')::bigint,(body->>'closing')::bigint,note,actor);
 else raise exception 'Unsupported action'; end if;
 return digest;
end $$;
revoke all on function finance_private.save_close(uuid,uuid,bigint,text,text,jsonb) from public,anon,authenticated;
grant execute on function finance_private.save_close(uuid,uuid,bigint,text,text,jsonb) to service_role;
create function public.finance_save_close(p_practice uuid,p_actor uuid,p_revision bigint,p_period text,p_action text,p_payload jsonb)
returns text language sql security invoker set search_path='' as $$
 select finance_private.save_close(p_practice,p_actor,p_revision,p_period,p_action,p_payload)
$$;
revoke all on function public.finance_save_close(uuid,uuid,bigint,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.finance_save_close(uuid,uuid,bigint,text,text,jsonb) to service_role;
