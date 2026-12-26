-- Read receipts belong to the viewer. Keep the existing RPC for old clients.
create or replace function public.get_my_unread_chat_counts(p_chat_ids uuid[])
returns table(chat_id uuid, unread_count bigint)
language sql
stable
security invoker
set search_path = ''
as $function$
  select membership.chat_id, count(msg.id)
  from public.chat_members as membership
  left join public.messages as msg
    on msg.chat_id = membership.chat_id
    and msg.sender_id is distinct from membership.profile_id
    and not exists (
      select 1 from public.message_reads as receipt
      where receipt.message_id = msg.id
        and receipt.profile_id = membership.profile_id
    )
  where membership.profile_id = (select auth.uid())
    and membership.chat_id = any(p_chat_ids)
  group by membership.chat_id;
$function$;

revoke all on function public.get_my_unread_chat_counts(uuid[]) from public, anon;
grant execute on function public.get_my_unread_chat_counts(uuid[]) to authenticated;

-- Mark through the newest row actually displayed, not messages that arrive
-- after the request begins. The same membership check and receipt semantics as
-- mark_chat_as_read apply, and the anchor must belong to this particular chat.
create or replace function public.mark_chat_as_read_through(p_chat_id uuid, p_last_message_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  actor uuid := (select auth.uid());
  anchor_time timestamptz;
  inserted_count integer;
begin
  if actor is null or not private.is_chat_member(p_chat_id, actor) then
    raise exception 'Not a chat member' using errcode = '42501';
  end if;
  select msg.created_at into anchor_time
  from public.messages as msg
  where msg.chat_id = p_chat_id and msg.id = p_last_message_id;
  if not found or anchor_time is null then return 0; end if;

  with inserted as (
    insert into public.message_reads (message_id, profile_id)
    select msg.id, actor
    from public.messages as msg
    where msg.chat_id = p_chat_id
      and msg.sender_id is distinct from actor
      and (msg.created_at, msg.id) <= (anchor_time, p_last_message_id)
      and not exists (
        select 1 from public.message_reads as receipt
        where receipt.message_id = msg.id and receipt.profile_id = actor
      )
    on conflict (message_id, profile_id) do nothing
    returning 1
  )
  select count(*)::integer into inserted_count from inserted;

  -- Only legacy messages carry a mutable read flag. The receipt rows above
  -- also cover v2 without attempting to modify an append-only envelope.
  update public.messages as msg
  set read = true
  where msg.chat_id = p_chat_id
    and msg.crypto_version = 1
    and msg.sender_id is distinct from actor
    and (msg.created_at, msg.id) <= (anchor_time, p_last_message_id)
    and msg.read is distinct from true;

  return inserted_count;
end;
$function$;

revoke all on function public.mark_chat_as_read_through(uuid, uuid) from public, anon;
grant execute on function public.mark_chat_as_read_through(uuid, uuid) to authenticated;
