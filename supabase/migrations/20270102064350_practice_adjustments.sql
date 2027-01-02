-- Append-only supporting evidence and versions. An approved correction is a
-- new manual journal, never a change to an existing line or locked source.
create schema if not exists finance_private;
revoke all on schema finance_private from public,anon,authenticated;
grant usage on schema finance_private to service_role;

create table public.accounting_adjustments(
  id uuid primary key,
  practice_id uuid not null references public.practices(id),
  effective_date date not null,
  category text not null check(category in
    ('manual','depreciation','amortization','loan','accrual','prepaid','equity','reversal')),
  reference text not null check(length(trim(reference)) between 3 and 120),
  reason text not null check(length(trim(reason)) between 5 and 500),
  lines jsonb not null check(jsonb_typeof(lines)='array' and jsonb_array_length(lines) between 2 and 32),
  status text not null default 'draft' check(status in ('draft','approved','posting','posted','dismissed')),
  reverses_id uuid references public.accounting_adjustments(id),
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default clock_timestamp(),
  approved_by uuid references public.profiles(id),
  approved_at timestamptz,
  approved_fingerprint text,
  journal_entry_id uuid unique references public.accounting_journal_entries(id),
  check((category='reversal')=(reverses_id is not null)),
  check((status='posted')=(journal_entry_id is not null)),
  check(journal_entry_id is null or journal_entry_id=id)
);
create unique index adjustment_reference on public.accounting_adjustments(practice_id,lower(trim(reference)))
  where status<>'dismissed';
create unique index adjustment_reversal on public.accounting_adjustments(reverses_id)
  where reverses_id is not null and status<>'dismissed';
create table public.accounting_adjustment_events(
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  adjustment_id uuid not null references public.accounting_adjustments(id),
  actor_id uuid not null references public.profiles(id),
  action text not null check(action in ('draft','approve','post','dismiss')),
  reason text not null,
  created_at timestamptz not null default clock_timestamp(),
  ledger_revision bigint not null,
  fingerprint text,
  snapshot jsonb,
  check ((action='post')=(snapshot is not null))
);
create index adjustment_timeline on public.accounting_adjustment_events(practice_id,created_at desc);
create table public.accounting_adjustment_files(
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  adjustment_id uuid not null unique references public.accounting_adjustments(id),
  filename text not null check(length(filename) between 1 and 160),
  sha256 text not null check(sha256 ~ '^[0-9a-f]{64}$'),
  pdf_base64 text not null,
  created_at timestamptz not null default clock_timestamp()
);

do $$
declare t text;
begin
  foreach t in array array['accounting_adjustments','accounting_adjustment_events','accounting_adjustment_files'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from public,anon,authenticated,service_role',t);
    execute format('grant select on public.%I to service_role',t);
  end loop;
end $$;
create trigger practice_ledger_gate after insert or update or delete on public.accounting_adjustments
  for each row execute function public.guard_practice_ledger();

-- The service role has no direct writes on the workflow tables. "posting"
-- exists only inside the transition, never as a committed authorization.
create or replace function public.finance_posting_adjustment(tenant uuid,entry_id uuid) returns boolean
language sql security invoker set search_path='' as $$
  select exists(select from public.accounting_adjustments a where a.id=entry_id
    and a.practice_id=tenant and a.status='posting')
$$;

create function public.finance_keep_adjustment() returns trigger language plpgsql
security invoker set search_path='' as $$
declare
  before_id uuid;
  after_id uuid;
  k text:=case when tg_table_name='accounting_journal_entries' then 'id' else 'journal_entry_id' end;
begin
  before_id:=(to_jsonb(old)->>k)::uuid;
  after_id:=(to_jsonb(new)->>k)::uuid;
  if exists(select from public.accounting_adjustments where id in(before_id,after_id)
    and (status<>'posting' or tg_op<>'INSERT')) then
    raise exception 'Adjustment journal is immutable; issue a reversal';
  end if;
  return coalesce(new,old);
end $$;
revoke all on function public.finance_keep_adjustment() from public,anon,authenticated;
grant execute on function public.finance_keep_adjustment() to service_role;
create trigger immutable_adjustment before insert or update or delete on public.accounting_journal_entries
  for each row execute function public.finance_keep_adjustment();
create trigger immutable_adjustment before insert or update or delete on public.accounting_journal_lines
  for each row execute function public.finance_keep_adjustment();
create trigger immutable_adjustment before insert or update or delete on public.accounting_transaction_links
  for each row execute function public.finance_keep_adjustment();

create function public.finance_assert_revision(tenant uuid, actor uuid, expected bigint) returns void
language plpgsql security invoker set search_path='' as $$
begin
  if tenant is distinct from '4410400a-84eb-4984-a7f9-68661bdb5213'::uuid or not exists(
    select from public.profiles where practice_id=tenant and id=actor and is_active and role='admin')
    then raise exception 'Practice administrator required'; end if;
  perform public.finance_practice_lock(tenant);
  if expected is distinct from (select count(*) from public.accounting_change_history where practice_id=tenant)
    then raise exception using errcode='P7002',message='Books changed; refresh the preview'; end if;
  perform set_config('app.finance_actor',actor::text,true);
end $$;
revoke all on function public.finance_assert_revision(uuid,uuid,bigint) from public,anon,authenticated;
grant execute on function public.finance_assert_revision(uuid,uuid,bigint) to service_role;

create function finance_private.adjustment_transition(
  tenant uuid, actor uuid, expected bigint, target uuid, command text, body jsonb
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  a public.accounting_adjustments;
  original public.accounting_adjustments;
  line jsonb;
  total_d numeric:=0;
  total_c numeric:=0;
  d bigint;
  c bigint;
  bytes bytea;
  doc jsonb:=body->'document';
  digest text:=body->>'fingerprint';
  note text:=trim(body->>'note');
  version jsonb;
begin
  perform public.finance_assert_revision(tenant,actor,expected);
  if command is null or command not in ('draft','approve','post','dismiss') then raise exception 'Invalid action'; end if;
  if command='draft' then
    if exists(select from public.accounting_journal_entries where id=target) then raise exception 'Used journal ID'; end if;
    insert into public.accounting_adjustments(id,practice_id,effective_date,category,reference,reason,lines,reverses_id,created_by)
      values(target,tenant,(body->>'effective_date')::date,body->>'category',trim(body->>'reference'),
        trim(body->>'reason'),body->'lines',(body->>'reverses_id')::uuid,actor) returning * into a;
    note:=a.reason;
    if doc is not null and doc<>'null'::jsonb then
      bytes:=decode(doc->>'pdf_base64','base64');
      if octet_length(bytes) not between 8 and 4194304 or substring(bytes from 1 for 5)<>convert_to('%PDF-','UTF8')
        or encode(sha256(bytes),'hex') is distinct from doc->>'sha256' then raise exception 'Invalid document'; end if;
      insert into public.accounting_adjustment_files(practice_id,adjustment_id,filename,sha256,pdf_base64)
        values(tenant,a.id,doc->>'filename',doc->>'sha256',doc->>'pdf_base64');
    end if;
  else
    select * into strict a from public.accounting_adjustments where practice_id=tenant and id=target for update;
    if a.status not in ('draft','approved') or coalesce(length(note),0) not between 3 and 500 then
      raise exception 'Invalid transition or note'; end if;
  end if;
  if command<>'dismiss' then
    if a.effective_date>(now() at time zone 'America/Phoenix')::date or a.effective_date<date '2026-01-01'
       or exists(select from public.accounting_source_baselines b where b.practice_id=tenant and b.is_active
         and a.effective_date<=(b.document->>'through')::date) then
      raise exception 'Use a Board date after imported history'; end if;
    if a.reverses_id is not null then
      select * into strict original from public.accounting_adjustments
        where id=a.reverses_id and practice_id=tenant and status='posted' and category<>'reversal';
      if original.effective_date>a.effective_date or a.lines is distinct from
        (select jsonb_agg(v||jsonb_build_object('debit',v->'credit','credit',v->'debit') order by ord)
         from jsonb_array_elements(original.lines) with ordinality t(v,ord))
        then raise exception 'Incorrect reversal'; end if;
    end if;
    for line in select value from jsonb_array_elements(a.lines) loop
      if (line->>'debit') !~ '^[0-9]{1,14}$' or (line->>'credit') !~ '^[0-9]{1,14}$'
        or jsonb_typeof(line->'debit') is distinct from 'number' or jsonb_typeof(line->'credit') is distinct from 'number'
        or not exists(select from public.bookkeeping_accounts b where b.id=(line->>'account')::uuid
          and b.practice_id=tenant and (b.is_active or a.reverses_id is not null)) then raise exception 'Invalid account or cents'; end if;
      d:=(line->>'debit')::bigint; c:=(line->>'credit')::bigint;
      if (d>0)=(c>0) then raise exception 'Each line needs one amount'; end if;
      total_d:=total_d+d; total_c:=total_c+c;
    end loop;
    if total_d<>total_c or (select count(distinct value->>'account') from jsonb_array_elements(a.lines))<>jsonb_array_length(a.lines)
      then raise exception 'Unbalanced or repeated account'; end if;
  end if;
  if command in ('approve','post') and (digest is null or digest !~ '^[0-9a-f]{64}$') then raise exception 'Preview required'; end if;
  if command='approve' then
    update public.accounting_adjustments set status='approved',approved_by=actor,approved_at=clock_timestamp(),
      approved_fingerprint=digest where id=a.id;
  elsif command='dismiss' then
    update public.accounting_adjustments set status='dismissed' where id=a.id;
  elsif command='post' then
    version:=body->'snapshot';
    if a.status<>'approved' or a.approved_fingerprint is distinct from digest
      or jsonb_typeof(version->'before') is distinct from 'object' or jsonb_typeof(version->'after') is distinct from 'object'
      or version->>'fingerprint' is distinct from digest or version->>'adjustmentId' is distinct from a.id::text
      then raise exception 'Approved preview required'; end if;
    update public.accounting_adjustments set status='posting' where id=a.id;
    insert into public.accounting_journal_entries(id,practice_id,entry_date,description,memo,source_type,created_by)
      values(a.id,tenant,a.effective_date,a.reason,a.category||' | '||a.reference,'manual',actor);
    insert into public.accounting_journal_lines(practice_id,journal_entry_id,bookkeeping_account_id,debit_cents,credit_cents)
      select tenant,a.id,(v->>'account')::uuid,(v->>'debit')::bigint,(v->>'credit')::bigint
        from jsonb_array_elements(a.lines) v;
    update public.accounting_adjustments set status='posted',journal_entry_id=a.id where id=a.id;
  end if;
  insert into public.accounting_adjustment_events(practice_id,adjustment_id,actor_id,action,reason,ledger_revision,fingerprint,snapshot)
    values(tenant,a.id,actor,command,note,expected,digest,version);
  return a.id;
end $$;
revoke all on function finance_private.adjustment_transition(uuid,uuid,bigint,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function finance_private.adjustment_transition(uuid,uuid,bigint,uuid,text,jsonb) to service_role;

create function public.finance_adjustment_transition(
 p_practice uuid,p_actor uuid,p_revision bigint,p_id uuid,p_action text,p_payload jsonb
) returns uuid language sql security invoker set search_path='' as $$
 select finance_private.adjustment_transition(p_practice,p_actor,p_revision,p_id,p_action,p_payload)
$$;
revoke all on function public.finance_adjustment_transition(uuid,uuid,bigint,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.finance_adjustment_transition(uuid,uuid,bigint,uuid,text,jsonb) to service_role;
