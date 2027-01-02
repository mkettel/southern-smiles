-- Keep one immutable local original per supplier email attachment. The supplier
-- inbox remains a separate review workflow; these rows never cause a posting.
create table public.accounting_invoice_files (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id)
    check(practice_id='4410400a-84eb-4984-a7f9-68661bdb5213'),
  event_id uuid not null references public.supply_invoice_events(id) on delete restrict,
  attachment_id text not null check (length(attachment_id)<=998 and attachment_id ~ '^[a-zA-Z0-9_-]+$'),
  content_base64 text not null,
  byte_length integer not null check (byte_length between 1 and 15728640),
  sha256 text not null check(sha256 ~ '^[0-9a-f]{64}$'),
  captured_by uuid references public.profiles(id),
  captured_at timestamptz not null default now(),
  unique(event_id,attachment_id),
  check(length(content_base64)=(byte_length+2)/3*4 and
    octet_length(decode(content_base64,'base64'))=byte_length and
    encode(sha256(decode(content_base64,'base64')),'hex')=sha256)
);
alter table public.accounting_invoice_files enable row level security;
revoke all on public.accounting_invoice_files from public, anon, authenticated, service_role;
grant select,insert on public.accounting_invoice_files to service_role;

create function finance_private.check_invoice_file() returns trigger
language plpgsql set search_path='' as $$
begin
  if tg_table_name='supply_invoice_events' then
    if (old.practice_id='4410400a-84eb-4984-a7f9-68661bdb5213' or new.practice_id='4410400a-84eb-4984-a7f9-68661bdb5213')
      and (old.id,old.practice_id,old.resend_email_id,old.source_message_id,old.attachment_count,old.attachments)
        is distinct from (new.id,new.practice_id,new.resend_email_id,new.source_message_id,new.attachment_count,new.attachments) then
      raise exception 'Original invoice references are immutable';
    end if;
    return new;
  end if;
  if tg_op<>'INSERT' then raise exception 'Invoice files are immutable'; end if;
  if new.captured_by is not null and not exists(
    select from public.profiles where id=new.captured_by and practice_id=new.practice_id and role='admin' and is_active
  ) then raise exception 'An active practice admin is required'; end if;
  if (select count(*) from public.supply_invoice_events e,
      lateral jsonb_array_elements(e.attachments) a
      where e.id=new.event_id and e.practice_id=new.practice_id and a->>'id'=new.attachment_id
        and e.attachment_count=jsonb_array_length(e.attachments)
        and (a->>'size' is null or (a->>'size')::integer=new.byte_length))<>1 then
    raise exception 'Invoice evidence does not match the original metadata';
  end if;
  return new;
end $$;
revoke all on function finance_private.check_invoice_file() from public,anon,authenticated;
create trigger protect_original_invoice_file before insert or update or delete on public.accounting_invoice_files
  for each row execute function finance_private.check_invoice_file();
create trigger protect_original_invoice_metadata before update on public.supply_invoice_events
  for each row execute function finance_private.check_invoice_file();
