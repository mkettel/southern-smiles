-- Public key thumbprint and aggregate report digest only. A receipt predating
-- these fields remains visible but cannot certify the currently held key.
alter table public.financial_recovery_events
  add column key_sha256 text check(key_sha256 ~ '^[0-9a-f]{64}$'),
  add column report_sha256 text check(report_sha256 ~ '^[0-9a-f]{64}$');

create unique index financial_recovery_unique_backup on public.financial_recovery_events(practice_id,archive_sha256)
  where kind='backup' and outcome='verified';
