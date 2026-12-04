-- Run after the migration inside BEGIN ... ROLLBACK. Never commit fixtures.
do $$
declare
 w date := date_trunc('week',now() at time zone 'America/Phoenix')::date;
 started timestamptz := now()-interval '1 minute';
 cash_id uuid := 'a0e7b507-9449-48d8-b8e4-211c76f48619';
 reserve_id uuid := 'cd30c545-6f28-4479-9cb0-0a9989653a64';
 actor uuid := 'd6c19e94-7cce-41c7-be32-e21eaeedc0a7';
 v numeric; expected numeric; caught boolean;
begin
 -- Isolate the test week inside the caller's rollback-only transaction.
 delete from owner_bank_snapshots where week_start=w;
 delete from stat_entries where week_start=w and stat_id in(cash_id,reserve_id);
 update financial_accounts set last_synced_at=now() where practice_id='4410400a-84eb-4984-a7f9-68661bdb5213' and id in('ddd56d1f-0406-4209-bf1d-e0f687a9f1b8','3bc1460a-6571-45c6-ad9b-6a0b925a4bdb','397b541e-848e-44b0-8836-7f87f406c726','564dadc2-126c-4c9b-a7f5-c90b9657e2f2','db40747f-6507-4cbd-854f-53db28cc93b5');
 select sum(current_balance_cents)/100.0 into expected from financial_accounts where id in('ddd56d1f-0406-4209-bf1d-e0f687a9f1b8','3bc1460a-6571-45c6-ad9b-6a0b925a4bdb','397b541e-848e-44b0-8836-7f87f406c726','564dadc2-126c-4c9b-a7f5-c90b9657e2f2','db40747f-6507-4cbd-854f-53db28cc93b5');
 perform sync_owner_bank_stats(started);
 select value into v from stat_entries where stat_id=cash_id and week_start=w;
 if v<>expected then raise exception 'Incorrect five-account sum'; end if;
 if (select value from stat_entries where stat_id=reserve_id and week_start=w)<>(select current_balance_cents/100.0 from financial_accounts where mask='6791' and practice_id='4410400a-84eb-4984-a7f9-68661bdb5213') then raise exception 'Reserves mismatch'; end if;
 perform sync_owner_bank_stats(started);
 if (select value from stat_entries where stat_id=cash_id and week_start=w)<>expected then raise exception 'Retry changed value'; end if;
 perform set_config('app.owner_bank_sync','off',true);
 update stat_entries set value=123 where stat_id=cash_id and week_start=w;
 if not (select is_manual_override from stat_entries where stat_id=cash_id and week_start=w) then raise exception 'Legacy edit not protected'; end if;
 perform sync_owner_bank_stats(started+interval '1 second');
 if (select value from stat_entries where stat_id=cash_id and week_start=w)<>123 then raise exception 'Override overwritten'; end if;
 if (select calculated_value from stat_entries where stat_id=cash_id and week_start=w)<>expected then raise exception 'Calculated snapshot lost'; end if;
 perform reset_owner_bank_override(cash_id,w,actor);
 if (select value from stat_entries where stat_id=cash_id and week_start=w)<>expected or (select is_manual_override from stat_entries where stat_id=cash_id and week_start=w) then raise exception 'Reset failed'; end if;
 caught:=false;
 begin perform reset_owner_bank_override(cash_id,w,'00000000-0000-0000-0000-000000000000'); exception when others then caught:=true; end;
 if not caught then raise exception 'Unauthorized reset accepted'; end if;
 update financial_accounts set last_synced_at=now()-interval '1 day' where id='db40747f-6507-4cbd-854f-53db28cc93b5';
 caught:=false;
 begin perform sync_owner_bank_stats(started+interval '2 seconds'); exception when others then caught:=true; end;
 if not caught then raise exception 'Stale partial bank set accepted'; end if;
 update financial_accounts set last_synced_at=now(),current_balance_cents=null where id='db40747f-6507-4cbd-854f-53db28cc93b5';
 caught:=false;
 begin perform sync_owner_bank_stats(started+interval '2 seconds'); exception when others then caught:=true; end;
 if not caught then raise exception 'Missing balance accepted'; end if;
 update financial_accounts set current_balance_cents=-100 where id='db40747f-6507-4cbd-854f-53db28cc93b5';
 perform sync_owner_bank_stats(started+interval '3 seconds');
 if (select value from stat_entries where stat_id=reserve_id and week_start=w)<>-1 then raise exception 'Overdraft incorrectly clamped'; end if;
 -- Preserve an existing weekly entry when first switching to automatic snapshots.
 delete from owner_bank_snapshots where week_start=w;
 perform set_config('app.owner_bank_sync','on',true);
 update stat_entries set value=456,is_manual_override=false where stat_id=cash_id and week_start=w;
 perform sync_owner_bank_stats(started+interval '4 seconds');
 if (select value from stat_entries where stat_id=cash_id and week_start=w)<>456 or not (select is_manual_override from stat_entries where stat_id=cash_id and week_start=w) then raise exception 'Existing manual history overwritten'; end if;
 if has_function_privilege('authenticated','public.sync_owner_bank_stats(timestamptz)','execute') or has_function_privilege('anon','public.reset_owner_bank_override(uuid,date,uuid)','execute') then raise exception 'RPC exposed publicly'; end if;
end $$;
