-- Status only. Never upload an archive, key, filename or raw exception.
create table public.financial_recovery_events (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  kind text not null check(kind in ('backup','drill','restore')),
  outcome text not null check(outcome in ('verified','partial','failed')),
  captured_at timestamptz,
  finished_at timestamptz not null default now(),
  archive_sha256 text check(archive_sha256 ~ '^[0-9a-f]{64}$'),
  table_count integer not null check(table_count>=0),
  row_count integer not null check(row_count>=0),
  documents integer not null check(documents>=0),
  missing_documents integer not null check(missing_documents>=0),
  elapsed_ms integer not null check(elapsed_ms>=0),
  step text not null check(step in ('config','capture','documents','verification','seal','storage','decrypt','restore','complete')),
  check (outcome='failed' or (archive_sha256 is not null and captured_at is not null
    and table_count>0 and row_count>0 and step='complete'
    and ((outcome='verified')=(missing_documents=0))))
);
create index financial_recovery_history on public.financial_recovery_events(practice_id,finished_at desc);
alter table public.financial_recovery_events enable row level security;
revoke all on public.financial_recovery_events from public, anon, authenticated, service_role;
grant select, insert on public.financial_recovery_events to service_role;
