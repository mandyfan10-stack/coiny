-- Isolated QA only; first verify the live project URL. Never run on production.
begin;
set local lock_timeout='5s';
set local statement_timeout='100s';
do $guard$
begin
 if not exists(select from coiny_qa_install.state where id=1 and target='__COINY_QA_PROJECT_REF__' and source='57391edb993e703565d9084afc9fb68f4a98e471' and step=6 for update) then raise exception 'Out of order, previously applied, or wrong QA installation'; end if;
 if exists(select from auth.users) then raise exception 'Bootstrap must finish before QA users are created'; end if;
end; $guard$;

-- SOURCE 20261221000003_chat_delivery_receipts.sql sha256:f9ded32c3ee473362afcb031a35a438bbf066513ceff5f1bfde4d579039f1c64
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
insert into coiny_qa_install.applied values ('20261221000003','chat_delivery_receipts','f9ded32c3ee473362afcb031a35a438bbf066513ceff5f1bfde4d579039f1c64','b1fdaaecbd9eaef250c35b9a4da5bb3663c5e27c0377bca0f72d39895b1042a7');

-- SOURCE 20261221000004_scope_media_cleanup_schedule.sql sha256:8306e67aa55ecf453c90df2a8826ed392721a1349d9b0ec19c54a656128b784d
-- Remove the legacy host URL from the active job. Each installation opts in
-- with its own Vault settings; no network request is made without them.
do $$
declare
  existing_job bigint;
begin
  for existing_job in select jobid from cron.job where jobname = 'cleanup-orphaned-media-daily' loop
    perform cron.unschedule(existing_job);
  end loop;
end;
$$;

select cron.schedule(
  'cleanup-orphaned-media-daily',
  '17 1 * * *',
  $job$
    with cleanup_config as (
      select
        (select decrypted_secret from vault.decrypted_secrets where name = 'coingram_media_cleanup_url' order by created_at desc limit 1) as endpoint,
        (select decrypted_secret from vault.decrypted_secrets where name = 'coingram_anon_key' order by created_at desc limit 1) as anon_key,
        (select decrypted_secret from vault.decrypted_secrets where name = 'coingram_media_cleanup_secret' order by created_at desc limit 1) as cleanup_secret,
        (select decrypted_secret from vault.decrypted_secrets where name = 'coingram_media_cleanup_apply' order by created_at desc limit 1) as apply_mode
    )
    select net.http_post(
      url := endpoint,
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || anon_key,
        'apikey', anon_key,
        'x-cleanup-secret', cleanup_secret
      ),
      body := jsonb_build_object('apply', coalesce(apply_mode = 'true', false)),
      timeout_milliseconds := 30000
    )
    from cleanup_config
    where endpoint ~ '^https://[a-z0-9]{20}\.supabase\.co/functions/v1/cleanup-orphaned-media$'
      and nullif(anon_key, '') is not null
      and nullif(cleanup_secret, '') is not null;
  $job$
);
-- QA overlay: no external scheduled work on this database, ever.
select cron.unschedule(jobid) from cron.job where jobname='cleanup-orphaned-media-daily';
insert into coiny_qa_install.applied values ('20261221000004','scope_media_cleanup_schedule','8306e67aa55ecf453c90df2a8826ed392721a1349d9b0ec19c54a656128b784d','3054292d9837668ded98da68d3239de2f9652bc444721e8b06fbb4dee546b4ce');
-- Dashboard fallback for projects where the migration role cannot manage the
-- locked realtime schema. Keep this equivalent to the canonical migration.

drop policy if exists "Messenger call topics can receive" on realtime.messages;
create policy "Messenger call topics can receive"
  on realtime.messages for select
  to authenticated
  using (
    (select realtime.topic()) = 'online-users' and extension = 'presence'
    or (
      (select realtime.topic()) ~ '^typing:chat:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      and extension = 'broadcast'
      and public.is_chat_member(split_part((select realtime.topic()), ':', 3)::uuid, (select auth.uid()))
    )
    or (
      (select realtime.topic()) ~ '^call:chat:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(:media)?$'
      and extension = 'broadcast'
      and public.is_chat_member(split_part((select realtime.topic()), ':', 3)::uuid, (select auth.uid()))
    )
  );

drop policy if exists "Messenger call topics can send" on realtime.messages;
create policy "Messenger call topics can send"
  on realtime.messages for insert
  to authenticated
  with check (
    (select realtime.topic()) = 'online-users' and extension = 'presence'
    or (
      (select realtime.topic()) ~ '^typing:chat:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      and extension = 'broadcast'
      and public.is_chat_member(split_part((select realtime.topic()), ':', 3)::uuid, (select auth.uid()))
    )
    or (
      (select realtime.topic()) ~ '^call:chat:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(:media)?$'
      and extension = 'broadcast'
      and public.is_chat_member(split_part((select realtime.topic()), ':', 3)::uuid, (select auth.uid()))
    )
  );

-- Broadcast remains governed by the existing call policies. Presence is only
-- needed for the group media roster; do not extend it to invitations or typing.
drop policy if exists "Coiny group members receive call presence" on realtime.messages;
create policy "Coiny group members receive call presence"
  on realtime.messages for select to authenticated using (
    extension = 'presence' and case
      when (select realtime.topic()) ~ '^call:chat:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}:media$'
      then exists (
        select 1 from public.chats as chat
        where chat.id = split_part((select realtime.topic()), ':', 3)::uuid
          and chat.type = 'group'
          and public.is_chat_member(chat.id, (select auth.uid()))
      )
      else false
    end
  );

drop policy if exists "Coiny group members track call presence" on realtime.messages;
create policy "Coiny group members track call presence"
  on realtime.messages for insert to authenticated with check (
    extension = 'presence' and case
      when (select realtime.topic()) ~ '^call:chat:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}:media$'
      then exists (
        select 1 from public.chats as chat
        where chat.id = split_part((select realtime.topic()), ':', 3)::uuid
          and chat.type = 'group'
          and public.is_chat_member(chat.id, (select auth.uid()))
      )
      else false
    end
  );


-- Schema access only: per-table, per-column and RPC rights are the migration allowlist.
grant usage on schema public to authenticated, service_role;
do $accept$
declare v text;
begin
 if (select count(*) from coiny_qa_install.applied)<>60 then raise exception 'Incomplete QA schema'; end if;
 if exists(select from cron.job where jobname='cleanup-orphaned-media-daily') then raise exception 'Unexpected cleanup job'; end if;
 if not exists(select from pg_trigger where tgrelid='public.messages'::regclass and tgname='notify_web_push_message' and tgenabled='D') then raise exception 'Unexpected push transport'; end if;
 if not exists(select from pg_trigger where tgrelid='auth.users'::regclass and tgname='on_auth_user_created' and tgenabled='O') then raise exception 'Missing Auth provisioning hook'; end if;
 if (select count(*) from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename in ('messages','message_reads','chat_members','stories'))<>4 then raise exception 'Realtime publication incomplete'; end if;
 if (select count(*) from pg_policies where schemaname='realtime' and tablename='messages' and policyname in ('Messenger call topics can receive','Messenger call topics can send','Coiny group members receive call presence','Coiny group members track call presence'))<>4 then raise exception 'Realtime call policies incomplete'; end if;
 if exists(select from pg_class c where c.relnamespace='public'::regnamespace and c.relkind in ('r','p') and not c.relrowsecurity and not exists(select from pg_depend d where d.classid='pg_class'::regclass and d.objid=c.oid and d.deptype='e')) then raise exception 'Public application table without RLS'; end if;
 if not has_schema_privilege('authenticated','public','usage') or not has_schema_privilege('authenticated','private','usage') then raise exception 'Missing schema grant'; end if;
 if not has_column_privilege('authenticated','public.profiles','username','select') or not has_column_privilege('authenticated','public.messages','text','insert') or not has_column_privilege('authenticated','public.messages','sender_id','select') or not has_table_privilege('authenticated','public.user_private_keys','insert') or not has_table_privilege('authenticated','public.chat_members','select') then raise exception 'Incomplete authenticated API grants'; end if;
 if has_column_privilege('anon','public.messages','text','select') or has_schema_privilege('anon','coiny_qa_install','usage') then raise exception 'Unexpected anonymous grant'; end if;
 foreach v in array array['ensure_personal_chat','ensure_saved_messages_chat','get_latest_chat_messages','get_my_unread_chat_counts','mark_chat_as_read_through','remove_chat_message','toggle_message_reaction','get_hidden_personal_chats','set_personal_chat_hidden','create_managed_chat','create_chat_invite','join_chat_by_invite','edit_message_text','mark_chat_as_read','activate_e2ee_conversation','activate_initial_e2ee_device','approve_e2ee_device','register_web_push_subscription','remove_chat_member','remove_web_push_subscription','restore_chat_member_access','revoke_chat_invites','revoke_e2ee_device','rotate_chat_invite'] loop
  if not exists(select from pg_proc p where p.pronamespace='public'::regnamespace and p.proname=v and has_function_privilege('authenticated',p.oid,'execute')) then raise exception 'Missing app RPC grant: %',v; end if;
 end loop;
 if (select count(*) from storage.buckets where (id in ('chat-attachments','public-media','avatars','stories','wallpapers','group-avatars','history-transfers','banners') and not public) or (id='stickers' and public))<>9 then raise exception 'Storage bucket classification mismatch'; end if;
end; $accept$;

update coiny_qa_install.state set step=7 where id=1;
commit;
