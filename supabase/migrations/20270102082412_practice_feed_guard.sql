-- Sync readiness is part of the signed month. A status change alone must
-- invalidate previews, but no provider payload or credential belongs in history.
create function finance_private.track_feed_status() returns trigger
language plpgsql security invoker set search_path='' as $$
declare
  tenant constant uuid := '4410400a-84eb-4984-a7f9-68661bdb5213';
  previous jsonb;
  current_status jsonb;
begin
  if tg_op = 'UPDATE' and new.practice_id is distinct from old.practice_id
     and tenant in (new.practice_id, old.practice_id) then
    raise exception 'Cannot move connections between practices';
  end if;
  if coalesce(new.practice_id,old.practice_id) is distinct from tenant then return null; end if;
  if tg_op <> 'INSERT' then
    previous := jsonb_build_object('id',old.id,'status',old.status,
      'transactions_status',old.transactions_status,'transactions_last_synced_at',old.transactions_last_synced_at);
  end if;
  if tg_op <> 'DELETE' then
    current_status := jsonb_build_object('id',new.id,'status',new.status,
      'transactions_status',new.transactions_status,'transactions_last_synced_at',new.transactions_last_synced_at);
  end if;
  if previous is not distinct from current_status then return null; end if;
  perform public.finance_practice_lock(tenant);
  insert into public.accounting_change_history(practice_id,relation_name,record_key,operation,actor_id,prior,result)
    values(tenant,tg_table_name,coalesce(new.id,old.id)::text,tg_op,
      nullif(current_setting('app.finance_actor',true),'')::uuid,previous,current_status);
  return null;
end $$;
revoke all on function finance_private.track_feed_status() from public,anon,authenticated;
grant execute on function finance_private.track_feed_status() to service_role;
create trigger practice_feed_gate after insert or update or delete on public.financial_connections
  for each row execute function finance_private.track_feed_status();

-- A normal FK requires a real connection, not ownership by this practice.
create function finance_private.check_feed_owner() returns trigger
language plpgsql security invoker set search_path='' as $$
declare
  tenant constant uuid := '4410400a-84eb-4984-a7f9-68661bdb5213';
  parent uuid;
begin
  if new.connection_id is null then return null; end if;
  select practice_id into parent from public.financial_connections where id=new.connection_id;
  if tenant in (new.practice_id,parent) and new.practice_id is distinct from parent then
    raise exception 'Mismatched bank connection';
  end if;
  return null;
end $$;
revoke all on function finance_private.check_feed_owner() from public,anon,authenticated;
grant execute on function finance_private.check_feed_owner() to service_role;
create trigger practice_feed_owner after insert or update of practice_id,connection_id on public.financial_accounts
  for each row execute function finance_private.check_feed_owner();
create trigger practice_feed_owner after insert or update of practice_id,connection_id on public.financial_transactions
  for each row execute function finance_private.check_feed_owner();
