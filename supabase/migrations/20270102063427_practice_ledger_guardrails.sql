-- Additional protections for the practice books only. Do not backfill invented history.
create table public.accounting_change_history (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  changed_at timestamptz not null default clock_timestamp(),
  transaction_ref text not null default pg_current_xact_id()::text,
  relation_name text not null,
  record_key text not null,
  operation text not null check (operation in ('INSERT','UPDATE','DELETE')),
  actor_id uuid,
  db_actor text not null default current_user,
  prior jsonb,
  result jsonb,
  check(prior is not null or result is not null)
);
create index accounting_history_timeline on public.accounting_change_history(practice_id,changed_at desc);
create index accounting_history_lookup on public.accounting_change_history(practice_id,relation_name,record_key);
alter table public.accounting_change_history enable row level security;
revoke all on public.accounting_change_history from public,anon,authenticated,service_role;
grant select,insert on public.accounting_change_history to service_role;

create function public.finance_practice_lock(tenant uuid) returns void
language sql security invoker set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended('finance:'||tenant::text,0))
$$;
revoke all on function public.finance_practice_lock(uuid) from public,anon,authenticated;
grant execute on function public.finance_practice_lock(uuid) to service_role;

create function public.period_is_protected(tenant uuid, d date) returns boolean
language sql security invoker set search_path = '' as $$
  select exists(select from public.financial_close_versions v where v.practice_id=tenant
    and v.period=to_char(d,'YYYY-MM')) or exists(select from public.accounting_source_baselines b
    where b.practice_id=tenant and b.is_active and d<=(b.document->>'through')::date)
$$;
revoke all on function public.period_is_protected(uuid,date) from public,anon,authenticated;
grant execute on function public.period_is_protected(uuid,date) to service_role;

-- Closed by default. The adjustment migration can authorize a new
-- journal during its own atomic posting, never a rewrite of an old one.
create function public.finance_posting_adjustment(tenant uuid, entry_id uuid) returns boolean
language sql security invoker set search_path = '' as $$ select false $$;
revoke all on function public.finance_posting_adjustment(uuid,uuid) from public,anon,authenticated;
grant execute on function public.finance_posting_adjustment(uuid,uuid) to service_role;

-- Check both dates of moves and both sides of references. Keep provider
-- corrections visible to reconciliation, but never rewrite the posted entry.
create function public.guard_practice_ledger() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  tenant constant uuid:='4410400a-84eb-4984-a7f9-68661bdb5213';
  before_row jsonb:=to_jsonb(old);
  after_row jsonb:=to_jsonb(new);
  item jsonb;
  d date;
  txn_date date;
  actor uuid;
  locked boolean;
  retain_reference boolean;
begin
  if tg_op='UPDATE' and old.practice_id<>new.practice_id and tenant in (old.practice_id,new.practice_id)
    then raise exception 'Cannot move rows between practices'; end if;
  -- A forged foreign child must not be able to attach itself to a
  -- practice parent, even when its practice_id is not the practice.
  if tg_op<>'DELETE' and tg_table_name in ('accounting_journal_entries','accounting_journal_lines',
    'accounting_transaction_links','financial_loan_payments','financial_transactions','financial_loans',
    'financial_balance_snapshots','financial_loan_auto_rules','financial_loan_schedule_entries') then
    if exists(
      select from (
        select practice_id from public.accounting_journal_entries where id=(after_row->>'journal_entry_id')::uuid
        union all select practice_id from public.financial_transactions where id in (
          (after_row->>'financial_transaction_id')::uuid,(after_row->>'source_transaction_id')::uuid)
        union all select practice_id from public.financial_accounts where id in (
          (after_row->>'financial_account_id')::uuid,(after_row->>'account_id')::uuid,
          (after_row->>'linked_financial_account_id')::uuid)
        union all select practice_id from public.bookkeeping_accounts where id in (
          (after_row->>'bookkeeping_account_id')::uuid,(after_row->>'interest_account_id')::uuid)
        union all select practice_id from public.financial_loans where id=(after_row->>'loan_id')::uuid
      ) parents where parents.practice_id<>new.practice_id and tenant in (parents.practice_id,new.practice_id)
    ) then raise exception 'Mismatched financial relationship'; end if;
  end if;
  if coalesce(new.practice_id,old.practice_id)<>tenant then return null; end if;
  if tg_op='UPDATE' and (before_row-'updated_at')=(after_row-'updated_at') then return null; end if;
  perform public.finance_practice_lock(tenant);
  if tg_table_name='financial_close_versions' then
    if tg_op<>'INSERT' or not exists(select from public.profiles p where p.id=(after_row->>'signed_by')::uuid
      and p.practice_id=tenant and p.is_active and p.role='admin') then raise exception 'Invalid close signer'; end if;
  elsif tg_table_name='accounting_source_baselines' and tg_op<>'INSERT' and before_row->>'is_active'='true' then
    raise exception 'Active historical source is protected';
  elsif tg_table_name in ('bookkeeping_accounts','financial_accounts') and tg_op='UPDATE' and
    (before_row->>'account_type') is distinct from (after_row->>'account_type') and exists(
      select from public.accounting_journal_lines l join public.accounting_journal_entries e on e.id=l.journal_entry_id
      where coalesce(l.bookkeeping_account_id,l.financial_account_id)=(before_row->>'id')::uuid and e.practice_id=tenant
        and public.period_is_protected(tenant,e.entry_date))
    then raise exception 'Historical account type is locked';
  end if;
  for item in select x from (values(before_row),(after_row)) rows(x) where x is not null loop
    d:=null;
    txn_date:=null;
    if tg_table_name='accounting_journal_entries' then
      d:=(item->>'entry_date')::date;
      if item->>'source_transaction_id' is not null then
        select transaction_date into strict txn_date from public.financial_transactions
          where practice_id=tenant and id=(item->>'source_transaction_id')::uuid;
      end if;
    elsif tg_table_name in ('accounting_journal_lines','accounting_transaction_links','financial_loan_payments') then
      if item->>'journal_entry_id' is not null then
        select entry_date into d from public.accounting_journal_entries
          where practice_id=tenant and id=(item->>'journal_entry_id')::uuid;
        -- During a parent cascade, the deleted parent is checked by its own trigger.
        if d is null and tg_op<>'DELETE' then raise exception 'Invalid journal parent'; end if;
      end if;
      if item->>'financial_transaction_id' is not null and tg_op<>'DELETE' then
        select transaction_date into strict txn_date from public.financial_transactions
          where practice_id=tenant and id=(item->>'financial_transaction_id')::uuid;
      end if;
      if item->>'financial_account_id' is not null and not exists(
        select from public.financial_accounts where practice_id=tenant and id=(item->>'financial_account_id')::uuid)
        then raise exception 'Invalid bank account'; end if;
      if item->>'bookkeeping_account_id' is not null and not exists(
        select from public.bookkeeping_accounts where practice_id=tenant and id=(item->>'bookkeeping_account_id')::uuid)
        then raise exception 'Invalid chart account'; end if;
      if tg_table_name='financial_loan_payments' then
        if not exists(select from public.financial_loans where practice_id=tenant and id=(item->>'loan_id')::uuid)
          then raise exception 'Invalid loan'; end if;
        if public.period_is_protected(tenant,(item->>'payment_date')::date)
          then raise exception using errcode='P7001',message='Protected loan payment'; end if;
      end if;
    elsif tg_table_name='financial_transactions' then
      if tg_op='DELETE' or (tg_op='UPDATE' and
        (before_row->'review_status',before_row->'bookkeeping_account_id',before_row->'review_note',before_row->'bookkeeping_category')
        is distinct from (after_row->'review_status',after_row->'bookkeeping_account_id',after_row->'review_note',after_row->'bookkeeping_category'))
      then d:=(item->>'transaction_date')::date; end if;
    end if;
    locked:=(d is not null and public.period_is_protected(tenant,d))
      or (txn_date is not null and public.period_is_protected(tenant,txn_date));
    if locked and tg_op='INSERT' and tg_table_name in ('accounting_journal_entries','accounting_journal_lines')
      and public.finance_posting_adjustment(tenant,case when tg_table_name='accounting_journal_entries'
        then (item->>'id')::uuid else (item->>'journal_entry_id')::uuid end) then
      locked:=false;
    end if;
    if locked then
      raise exception using errcode='P7001', message='Protected period: use an approved adjustment';
    end if;
  end loop;
  -- Identify the authenticated actor when known; never attribute a bank
  -- import to the person who last reviewed the underlying transaction.
  actor:=coalesce(nullif(current_setting('app.finance_actor',true),'')::uuid,
    nullif(current_setting('request.jwt.claim.sub',true),'')::uuid,
    case when tg_op='INSERT' then coalesce(after_row->>'signed_by',after_row->>'created_by',after_row->>'checked_by')::uuid
      when (after_row->>'reviewed_at') is distinct from (before_row->>'reviewed_at')
      then (after_row->>'reviewed_by')::uuid end);
  if tg_table_name='financial_close_versions' then
    before_row:=before_row-'snapshot'; after_row:=after_row-'snapshot';
  elsif tg_table_name='financial_accounts' then
    -- Do not blow up the change feed when the only change is a heartbeat.
    if tg_op='UPDATE' and before_row-array['updated_at','last_synced_at','balance_updated_at']
      =after_row-array['updated_at','last_synced_at','balance_updated_at'] then return null; end if;
    -- The provider can return unrelated accounts under the same connection.
    -- Track scope changes but never copy excluded balances into practice history.
    if before_row is not null and before_row->>'included_in_bookkeeping' is distinct from 'true' then
      before_row:=jsonb_build_object('id',before_row->'id','included_in_bookkeeping',false);
    end if;
    if after_row is not null and after_row->>'included_in_bookkeeping' is distinct from 'true' then
      after_row:=jsonb_build_object('id',after_row->'id','included_in_bookkeeping',false);
    end if;
    if before_row is not distinct from after_row then return null; end if;
  elsif tg_table_name in ('financial_transactions','financial_balance_snapshots') then
    -- A posted source can belong to a bank later removed from the books.
    -- Invalidate pending reviews on changes without logging excluded activity.
    retain_reference:=tg_table_name='financial_transactions' and (
      (before_row is not null and before_row->>'account_id' is null) or
      (after_row is not null and after_row->>'account_id' is null) or
      exists(select from public.accounting_transaction_links l where l.practice_id=tenant
        and l.financial_transaction_id=coalesce(after_row->>'id',before_row->>'id')::uuid) or
      exists(select from public.accounting_journal_entries e where e.practice_id=tenant
        and e.source_transaction_id=coalesce(after_row->>'id',before_row->>'id')::uuid)
    );
    if before_row is not null and not exists(select from public.financial_accounts
        where practice_id=tenant and id=(before_row->>'account_id')::uuid and included_in_bookkeeping) then
      before_row:=case when retain_reference then jsonb_build_object('id',before_row->'id') end;
    end if;
    if after_row is not null and not exists(select from public.financial_accounts
        where practice_id=tenant and id=(after_row->>'account_id')::uuid and included_in_bookkeeping) then
      after_row:=case when retain_reference then jsonb_build_object('id',after_row->'id') end;
    end if;
    if before_row is null and after_row is null then return null; end if;
  end if;
  insert into public.accounting_change_history(practice_id,relation_name,record_key,operation,actor_id,prior,result)
    values(tenant,tg_table_name,coalesce(after_row->>'id',before_row->>'id',
      (after_row->>'period')||':'||coalesce(after_row->>'task',after_row->>'fingerprint'),
      (before_row->>'period')||':'||(before_row->>'task'),after_row->>'source_sha256',before_row->>'source_sha256',
      after_row->>'loan_id',before_row->>'loan_id'),
      tg_op,actor,before_row,after_row);
  return null;
end $$;
revoke all on function public.guard_practice_ledger() from public,anon,authenticated;
grant execute on function public.guard_practice_ledger() to service_role;

do $$
declare t text;
begin
  foreach t in array array['accounting_journal_entries','accounting_journal_lines','accounting_transaction_links',
    'financial_transactions','financial_close_versions','bookkeeping_accounts','financial_loans',
    'financial_loan_payments','loan_close_reviews','accounting_source_baselines','financial_accounts',
    'financial_balance_snapshots','financial_loan_schedule_entries','financial_loan_auto_rules',
    'bookkeeping_auto_rules','bookkeeping_vendor_rules'] loop
    execute format('create trigger practice_ledger_gate after insert or update or delete on public.%I
      for each row execute function public.guard_practice_ledger()', t);
  end loop;
end $$;

-- The original line-only constraint does not see a header inserted with no
-- lines or the old parent when a line is reassigned.
create function public.check_practice_journal() returns trigger language plpgsql
security invoker set search_path='' as $$
declare target uuid;
begin
  if coalesce(new.practice_id,old.practice_id)<>'4410400a-84eb-4984-a7f9-68661bdb5213' then return null; end if;
  if tg_table_name='accounting_journal_entries' then target:=new.id;
  else target:=old.journal_entry_id; end if;
  if exists(select from public.accounting_journal_entries e where e.id=target and e.status='posted'
    and not exists(select from public.accounting_journal_lines l where l.journal_entry_id=e.id
      and l.practice_id=e.practice_id having count(*)>=2 and sum(l.debit_cents)=sum(l.credit_cents)))
    then raise exception 'Incomplete posted journal'; end if;
  return null;
end $$;
revoke all on function public.check_practice_journal() from public,anon,authenticated;
grant execute on function public.check_practice_journal() to service_role;
create constraint trigger practice_journal_complete after insert or update on public.accounting_journal_entries
  deferrable initially deferred for each row execute function public.check_practice_journal();
create constraint trigger practice_journal_move after update of journal_entry_id on public.accounting_journal_lines
  deferrable initially deferred for each row execute function public.check_practice_journal();

-- Preserve the existing matchers and their permissions. Isolate just the
-- transfer call so a late item cannot roll back every open-period pair.
CREATE OR REPLACE FUNCTION public.post_named_card_pairs(p_practice_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  pair record;
  posted integer := 0;
  -- October was already reviewed. Never back-post before the November rollout.
  starts_on constant date := date '2026-11-01';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM practices WHERE id = p_practice_id AND slug = 'ssmiles') THEN
    RETURN 0;
  END IF;
  FOR pair IN
    WITH cards AS (
      SELECT a.id, mask, name, official_name, included_in_bookkeeping, fc.institution_name, count(*) OVER (PARTITION BY mask) AS mask_count
      FROM financial_accounts a LEFT JOIN financial_connections fc ON fc.id=a.connection_id AND fc.practice_id=a.practice_id
      WHERE a.practice_id = p_practice_id AND is_active AND account_type = 'credit'
        AND account_subtype = 'credit card' AND mask ~ '^[0-9]{4}$'
    ), candidates AS (
      SELECT d.id AS debit, c.id AS receipt, card.id AS destination,
        count(*) OVER (PARTITION BY d.id) AS receipts,
        count(*) OVER (PARTITION BY c.id) AS debits,
        d.updated_at AS debit_version, c.updated_at AS receipt_version
      FROM financial_transactions d
      JOIN financial_accounts a ON a.id = d.account_id AND a.practice_id = p_practice_id
        AND a.is_active AND a.included_in_bookkeeping
        AND a.account_type = 'depository' AND a.account_subtype = 'checking'
      LEFT JOIN LATERAL regexp_match(upper(coalesce(nullif(trim(d.original_description), ''), trim(d.name))),
        '^(?:ONLINE TRANSFER(?: REF #[A-Z0-9]+)? TO |(?:ONLINE )?PAYMENT TO )([A-Z0-9 &-]{1,80} CARD) +(?:X+|[*]+|ENDING (?:IN )?)([0-9]{4})(?: ON [0-9]{2}/[0-9]{2}/[0-9]{2,4})?$') AS named(parts) ON true
      LEFT JOIN LATERAL regexp_match(upper(trim(d.original_description)),
        '^BUSINESS TO BUSINESS ACH U[.]S[.] BANK WEB PYMT [0-9]{6} [*]{3,}([0-9]{4}) SHAKALLY,MONZER [0-9]+$') AS ach(digits) ON true
      JOIN cards card ON card.mask_count = 1 AND card.included_in_bookkeeping AND card.mask = coalesce(parts[2],digits[1])
        AND ((digits IS NOT NULL AND upper(card.institution_name)='U.S. BANK') OR parts[1] IN (
          regexp_replace(upper(trim(card.name)), ' +[.X*]*[0-9]{4}$', ''),
          regexp_replace(upper(trim(card.official_name)), ' +[.X*]*[0-9]{4}$', '')
        ))
      JOIN financial_transactions c ON c.practice_id = p_practice_id AND c.account_id = card.id
        AND c.amount_cents = -d.amount_cents AND c.currency_code = d.currency_code
        AND c.transaction_date BETWEEN d.transaction_date - 5 AND d.transaction_date + 5
        AND upper(trim(coalesce(nullif(trim(c.original_description), ''), c.name)))
          ~ '^(?:(?:ONLINE|INTERNET|AUTOMATIC|AUTOPAY) )?PAYMENT (?:THANK YOU|RECEIVED)$'
      WHERE d.practice_id = p_practice_id AND d.amount_cents > 0
        AND NOT d.is_removed AND NOT c.is_removed AND d.transaction_date >= starts_on - 5
        AND (SELECT count(*) FROM generate_series(1, abs(c.transaction_date - d.transaction_date)) AS days(n)
             WHERE extract(isodow FROM least(c.transaction_date, d.transaction_date) + n) <= 5) <= 3
    )
    -- Count contenders before filtering by review status: a reviewed or
    -- pending lookalike must not make an ambiguous pair look unique.
    SELECT d.id AS debit, c.id AS receipt, k.destination
    FROM candidates k JOIN financial_transactions d ON d.id = k.debit
      JOIN financial_transactions c ON c.id = k.receipt
    WHERE k.receipts = 1 AND k.debits = 1
      AND d.updated_at = k.debit_version AND c.updated_at = k.receipt_version
      AND least(d.transaction_date, c.transaction_date) >= starts_on
      AND NOT d.pending AND NOT c.pending
      AND d.review_status = 'pending' AND c.review_status = 'pending'
      AND NOT EXISTS (SELECT 1 FROM accounting_transaction_links l
                      WHERE l.financial_transaction_id IN (d.id, c.id))
      AND NOT EXISTS (SELECT 1 FROM accounting_journal_entries e
                      WHERE e.source_transaction_id IN (d.id, c.id))
    ORDER BY d.id FOR UPDATE OF d,c SKIP LOCKED
  LOOP
    BEGIN
      PERFORM post_financial_transfer(p_practice_id, pair.debit, pair.destination, pair.receipt,
        'credit_card_payment', 'Auto-approved: named destination card and unique matching payment', NULL);
      posted := posted + 1;
    EXCEPTION WHEN SQLSTATE 'P7001' THEN
      -- Leave both legs in review. Keep counting every competing leg.
      CONTINUE;
    END;
  END LOOP;
  RETURN posted;
END;
$$;

CREATE OR REPLACE FUNCTION public.auto_post_named_card_payments(p_practice_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  n integer;
  pair record;
BEGIN
  n := public.post_named_card_pairs(p_practice_id);
  IF NOT EXISTS (SELECT FROM practices WHERE id=p_practice_id AND slug='ssmiles') THEN RETURN n; END IF;
  FOR pair IN
    WITH legs AS (
      SELECT t.*, a.mask, a.account_type, a.account_subtype, a.included_in_bookkeeping, a.is_active,
        m[1] AS direction, m[2] AS other_mask, m[3] AS ref, m[4] AS bank_date,
        count(*) OVER (PARTITION BY m[3]) AS copies
      FROM financial_transactions t
      JOIN financial_accounts a ON a.id=t.account_id AND a.practice_id=t.practice_id
      CROSS JOIN LATERAL regexp_match(upper(trim(coalesce(nullif(t.original_description,''),t.name))),
        '^ONLINE TRANSFER (TO|FROM) DR[.] MONZER SHAKALLY, DDS LLC BUSINESS (?:CHECKING|MARKET RATE SAVINGS) X+([0-9]{4}) REF #([A-Z0-9]+) ON ([0-9]{2}/[0-9]{2}/[0-9]{2})$') AS m
      WHERE t.practice_id=p_practice_id AND NOT t.is_removed
    ), eligible AS (
      SELECT * FROM legs WHERE copies=2 AND included_in_bookkeeping AND is_active
        AND account_type='depository' AND account_subtype IN ('checking','savings','money market')
        AND transaction_date >= DATE '2026-11-01' AND NOT pending AND review_status='pending'
    )
    SELECT d.id AS debit,c.id AS receipt,c.account_id AS destination
    FROM eligible d JOIN eligible c ON c.ref=d.ref AND c.bank_date=d.bank_date
      AND c.transaction_date=d.transaction_date AND c.currency_code=d.currency_code
      AND d.other_mask=c.mask AND c.other_mask=d.mask AND c.mask<>d.mask
      AND d.amount_cents=-c.amount_cents AND d.amount_cents>0
    JOIN financial_transactions dt ON dt.id=d.id AND dt.updated_at=d.updated_at AND dt.review_status='pending'
    JOIN financial_transactions ct ON ct.id=c.id AND ct.updated_at=c.updated_at AND ct.review_status='pending'
    WHERE d.direction='TO' AND c.direction='FROM'
      AND NOT EXISTS (SELECT FROM accounting_transaction_links WHERE financial_transaction_id IN (d.id,c.id))
      AND NOT EXISTS (SELECT FROM accounting_journal_entries WHERE source_transaction_id IN (d.id,c.id))
    ORDER BY dt.id FOR UPDATE OF dt,ct SKIP LOCKED
  LOOP
    BEGIN
      PERFORM post_financial_transfer(p_practice_id,pair.debit,pair.destination,pair.receipt,
        'internal','Auto-approved: shared bank reference and reciprocal practice accounts',NULL);
      n := n+1;
    EXCEPTION WHEN SQLSTATE 'P7001' THEN
      -- Leave both legs in review. Keep counting every competing leg.
      CONTINUE;
    END;
  END LOOP;
  RETURN n;
END;
$$;
