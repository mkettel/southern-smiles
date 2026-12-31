create table public.financial_close_versions (
  practice_id uuid not null references public.practices(id),
  period text not null check (period ~ '^20[0-9]{2}-(0[1-9]|1[012])$'),
  fingerprint text not null,
  snapshot jsonb not null,
  notes text not null check(length(trim(notes)) between 3 and 500),
  signed_by uuid not null references public.profiles(id),
  signed_at timestamptz not null default now(),
  primary key(practice_id, period, signed_at)
);
alter table public.financial_close_versions enable row level security;
revoke all on public.financial_close_versions from public, anon, authenticated, service_role;
grant select,insert on public.financial_close_versions to service_role;
