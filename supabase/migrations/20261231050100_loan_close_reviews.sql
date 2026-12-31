create table public.loan_close_reviews (
  practice_id uuid not null references public.practices(id),
  period text not null check (period ~ '^[0-9]{4}-(0[1-9]|1[012])$'),
  task text not null check (task in ('bank','splits','quarter','year')),
  evidence text not null check (length(trim(evidence)) between 3 and 500),
  checked_by uuid not null references public.profiles(id),
  checked_at timestamptz not null default now(),
  primary key (practice_id,period,task)
);
alter table public.loan_close_reviews enable row level security;
revoke all on public.loan_close_reviews from public, anon, authenticated;
grant select,insert on public.loan_close_reviews to service_role;
