-- Isolated QA only; first verify the live project URL. Never run on production.
begin;
set local lock_timeout='5s';
set local statement_timeout='100s';
do $guard$
begin
 if not exists(select from coiny_qa_install.state where id=1 and target='__COINY_QA_PROJECT_REF__' and source='57391edb993e703565d9084afc9fb68f4a98e471' and step=1 for update) then raise exception 'Out of order, previously applied, or wrong QA installation'; end if;
 if exists(select from auth.users) then raise exception 'Bootstrap must finish before QA users are created'; end if;
end; $guard$;

-- SOURCE 20260722113000_restore_legacy_media_access.sql sha256:da0b160b263a6ac3cf32998b7f350bca25ae8c20ab2e08facc974ca51836e6dc
drop policy if exists "Chat members read referenced attachments" on storage.objects;

create policy "Chat members read referenced attachments"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'chat-attachments'
    and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or public.is_chat_member(
        ((storage.foldername(name))[1])::uuid,
        (select auth.uid())
      )
      or exists (
        select 1
        from public.messages
        where split_part(split_part(messages.media, 'chat-attachments/', 2), '?', 1) = storage.objects.name
          and public.is_chat_member(messages.chat_id, (select auth.uid()))
      )
      or exists (
        select 1
        from public.profiles
        where split_part(split_part(profiles.avatar, 'chat-attachments/', 2), '?', 1) = storage.objects.name
      )
    )
  );

insert into storage.buckets (id, name, public)
values ('public-media', 'public-media', true)
on conflict (id) do update set public = true;

drop policy if exists "Users upload their own public media" on storage.objects;
create policy "Users upload their own public media"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'public-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Users update their own public media" on storage.objects;
create policy "Users update their own public media"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'public-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'public-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Users delete their own public media" on storage.objects;
create policy "Users delete their own public media"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'public-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
insert into coiny_qa_install.applied values ('20260722113000','restore_legacy_media_access','da0b160b263a6ac3cf32998b7f350bca25ae8c20ab2e08facc974ca51836e6dc','da0b160b263a6ac3cf32998b7f350bca25ae8c20ab2e08facc974ca51836e6dc');

-- SOURCE 20260722124500_harden_e2ee_storage_limits.sql sha256:bd879edc4b88244f8bef616d8faa45f8f69bee83e8ffdc60e3c189cdc7953974
-- Keep public RPC helpers out of SECURITY DEFINER while preserving recursion-safe RLS checks.
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;

create or replace function private.is_chat_member(
  target_chat_id uuid,
  target_profile_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1
    from public.chat_members
    where chat_members.chat_id = target_chat_id
      and chat_members.profile_id = target_profile_id
  );
$function$;

create or replace function private.is_chat_admin(
  target_chat_id uuid,
  target_profile_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1
    from public.chat_members
    where chat_members.chat_id = target_chat_id
      and chat_members.profile_id = target_profile_id
      and chat_members.role = 'admin'
  );
$function$;

revoke execute on function private.is_chat_member(uuid, uuid) from public;
revoke execute on function private.is_chat_admin(uuid, uuid) from public;
grant execute on function private.is_chat_member(uuid, uuid) to authenticated, service_role;
grant execute on function private.is_chat_admin(uuid, uuid) to authenticated, service_role;

create or replace function public.is_chat_member(
  target_chat_id uuid,
  target_profile_id uuid
)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $function$
  select target_profile_id = (select auth.uid())
    and private.is_chat_member(target_chat_id, target_profile_id);
$function$;

create or replace function public.is_chat_admin(
  chat_id uuid,
  user_id uuid
)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $function$
  select user_id = (select auth.uid())
    and private.is_chat_admin(chat_id, user_id);
$function$;

revoke execute on function public.is_chat_member(uuid, uuid) from public, anon;
revoke execute on function public.is_chat_admin(uuid, uuid) from public, anon;
grant execute on function public.is_chat_member(uuid, uuid) to authenticated, service_role;
grant execute on function public.is_chat_admin(uuid, uuid) to authenticated, service_role;

create or replace function private.pin_chat_message(
  p_chat_id uuid,
  p_message_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_chat_type text;
  v_created_by uuid;
  v_settings jsonb;
  v_is_admin boolean;
  v_is_member boolean;
begin
  if (select auth.uid()) is null then
    return false;
  end if;

  select type, created_by, settings
  into v_chat_type, v_created_by, v_settings
  from public.chats
  where id = p_chat_id;

  if not found then
    return false;
  end if;

  if p_message_id is not null and not exists (
    select 1
    from public.messages
    where id = p_message_id and chat_id = p_chat_id
  ) then
    return false;
  end if;

  if v_created_by = (select auth.uid()) then
    null;
  else
    v_is_admin := private.is_chat_admin(p_chat_id, (select auth.uid()));
    v_is_member := private.is_chat_member(p_chat_id, (select auth.uid()));

    if v_chat_type = 'personal' and v_is_member then
      null;
    elsif v_chat_type = 'group'
      and (v_is_admin or (v_is_member and coalesce((v_settings->>'allow_pin_messages')::boolean, true))) then
      null;
    elsif v_chat_type = 'channel' and v_is_admin then
      null;
    else
      raise exception 'Недостаточно прав для закрепления сообщения в этом чате';
    end if;
  end if;

  update public.chats
  set pinned_message_id = p_message_id
  where id = p_chat_id;

  return true;
end;
$function$;

revoke execute on function private.pin_chat_message(uuid, uuid) from public;
grant execute on function private.pin_chat_message(uuid, uuid) to authenticated, service_role;

create or replace function public.pin_chat_message(
  p_chat_id uuid,
  p_message_id uuid
)
returns boolean
language sql
security invoker
set search_path = ''
as $function$
  select private.pin_chat_message(p_chat_id, p_message_id);
$function$;

create or replace function public.unpin_chat_message(
  p_chat_id uuid
)
returns boolean
language sql
security invoker
set search_path = ''
as $function$
  select private.pin_chat_message(p_chat_id, null);
$function$;

revoke execute on function public.pin_chat_message(uuid, uuid) from public, anon;
revoke execute on function public.unpin_chat_message(uuid) from public, anon;
grant execute on function public.pin_chat_message(uuid, uuid) to authenticated, service_role;
grant execute on function public.unpin_chat_message(uuid) to authenticated, service_role;

-- Match server-side limits to the client and keep encrypted blobs accepted.
update storage.buckets
set file_size_limit = 15728640,
    allowed_mime_types = array[
      'application/octet-stream',
      'audio/aac',
      'audio/flac',
      'audio/m4a',
      'audio/mp4',
      'audio/mpeg',
      'audio/ogg',
      'audio/wav',
      'audio/webm',
      'audio/x-m4a',
      'image/avif',
      'image/gif',
      'image/jpeg',
      'image/png',
      'image/webp',
      'video/mp4',
      'video/ogg',
      'video/webm'
    ]::text[]
where id = 'chat-attachments';

update storage.buckets
set file_size_limit = 10485760,
    allowed_mime_types = array[
      'image/avif',
      'image/gif',
      'image/jpeg',
      'image/png',
      'image/webp'
    ]::text[]
where id = 'public-media';

update storage.buckets
set file_size_limit = 5242880,
    allowed_mime_types = array[
      'application/gzip',
      'application/json',
      'application/octet-stream',
      'application/x-tgsticker',
      'image/jpeg',
      'image/png',
      'image/webp',
      'video/webm'
    ]::text[]
where id = 'stickers';
insert into coiny_qa_install.applied values ('20260722124500','harden_e2ee_storage_limits','bd879edc4b88244f8bef616d8faa45f8f69bee83e8ffdc60e3c189cdc7953974','bd879edc4b88244f8bef616d8faa45f8f69bee83e8ffdc60e3c189cdc7953974');

-- SOURCE 20260722130000_allow_legacy_story_media_reads.sql sha256:d08bbd8435774b31064edb60908946be2c45a0e5675ca891712c8a3eef047228
-- Legacy stories were stored in the private chat-attachments bucket.
-- Authenticated users may read an object only when it is referenced by a visible story.
alter policy "Chat members read referenced attachments"
on storage.objects
using (
  bucket_id = 'chat-attachments'
  and (
    (storage.foldername(name))[1] = (select auth.uid())::text
    or public.is_chat_member(
      ((storage.foldername(name))[1])::uuid,
      (select auth.uid())
    )
    or exists (
      select 1
      from public.messages
      where split_part(split_part(messages.media, 'chat-attachments/', 2), '?', 1) = storage.objects.name
        and public.is_chat_member(messages.chat_id, (select auth.uid()))
    )
    or exists (
      select 1
      from public.profiles
      where split_part(split_part(profiles.avatar, 'chat-attachments/', 2), '?', 1) = storage.objects.name
    )
    or exists (
      select 1
      from public.stories
      where split_part(split_part(stories.media, 'chat-attachments/', 2), '?', 1) = storage.objects.name
    )
  )
);
insert into coiny_qa_install.applied values ('20260722130000','allow_legacy_story_media_reads','d08bbd8435774b31064edb60908946be2c45a0e5675ca891712c8a3eef047228','b1abd03d20e89f7f46b950a1e6de9afa14ca2434f0fc2bc915771e49c4ec3793');

-- SOURCE 20260723114811_harden_messenger_security_and_limits.sql sha256:9d9dcdb3017f8cdbabd21b2955f1eb9dea082176b90919fd8f9cc4b765a3a8e3
-- Harden exposed messenger data, repair E2EE profile persistence, and add
-- server-side abuse controls. Every privileged function uses an empty
-- search_path and is only reachable through a trigger.

-- Move legacy encrypted private-key backups out of the globally visible
-- profiles table before removing the obsolete column.
-- The source column existed only on some live deployments, not in the
-- historical fresh bootstrap. Dynamic SQL prevents PostgreSQL from resolving
-- an absent source column before the existence guard can run.
do $block$
begin
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'profiles'
      and column_name = 'encrypted_private_key'
  ) then
    execute $sql$
      insert into public.user_private_keys (id, encrypted_private_key)
      select profile.id, profile.encrypted_private_key
      from public.profiles as profile
      where profile.encrypted_private_key is not null
      on conflict (id) do nothing
    $sql$;
  end if;
end;
$block$;

alter table public.profiles
  drop column if exists encrypted_private_key;

-- Stories created before expires_at was introduced never received the column
-- because the original migration used CREATE TABLE IF NOT EXISTS.
alter table public.stories
  add column if not exists expires_at timestamptz;

update public.stories
set expires_at = coalesce(created_at, now()) + interval '24 hours'
where expires_at is null;

alter table public.stories
  alter column expires_at set default (now() + interval '24 hours'),
  alter column expires_at set not null;

create index if not exists stories_expires_at_idx
  on public.stories (expires_at);

drop policy if exists "Stories are visible to authenticated users" on public.stories;
drop policy if exists "Authenticated users can view active stories" on public.stories;
create policy "Authenticated users can view active stories"
  on public.stories for select
  to authenticated
  using (expires_at > now());

-- Keep message identity and routing immutable. Authors may edit their content;
-- other chat members may only change reactions.
create or replace function public.validate_message_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if new.id is distinct from old.id
     or new.chat_id is distinct from old.chat_id
     or new.sender_id is distinct from old.sender_id
     or new.created_at is distinct from old.created_at then
    raise exception 'Message identity and routing fields are immutable'
      using errcode = '42501';
  end if;

  if (select auth.uid()) is distinct from old.sender_id
     and (
       new.text is distinct from old.text
       or new.media is distinct from old.media
       or new.reply_to is distinct from old.reply_to
       or new.read is distinct from old.read
     ) then
    raise exception 'Only the sender may edit message content'
      using errcode = '42501';
  end if;

  return new;
end;
$function$;

revoke execute on function public.validate_message_update()
  from public, anon, authenticated;

drop trigger if exists on_message_updated on public.messages;
create trigger on_message_updated
  before update on public.messages
  for each row execute function public.validate_message_update();

-- Prevent changing a chat into another type or transferring its ownership via
-- a broad UPDATE policy.
create or replace function public.validate_chat_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if new.id is distinct from old.id
     or new.type is distinct from old.type
     or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at then
    raise exception 'Chat identity, type and owner are immutable'
      using errcode = '42501';
  end if;
  return new;
end;
$function$;

revoke execute on function public.validate_chat_update()
  from public, anon, authenticated;

drop trigger if exists on_chat_updated on public.chats;
create trigger on_chat_updated
  before update on public.chats
  for each row execute function public.validate_chat_update();

-- Members may update their own notification/pin preferences. Only the chat
-- creator or an admin may change another member (including roles).
drop policy if exists "chat_members_update_policy" on public.chat_members;
create policy "chat_members_update_policy"
  on public.chat_members for update
  to authenticated
  using (
    profile_id = (select auth.uid())
    or public.is_chat_admin(chat_id, (select auth.uid()))
    or exists (
      select 1
      from public.chats
      where chats.id = chat_members.chat_id
        and chats.created_by = (select auth.uid())
    )
  )
  with check (
    profile_id = (select auth.uid())
    or public.is_chat_admin(chat_id, (select auth.uid()))
    or exists (
      select 1
      from public.chats
      where chats.id = chat_members.chat_id
        and chats.created_by = (select auth.uid())
    )
  );

create or replace function public.validate_chat_member_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  actor uuid := (select auth.uid());
  actor_is_admin boolean;
  actor_is_creator boolean;
begin
  if new.chat_id is distinct from old.chat_id
     or new.profile_id is distinct from old.profile_id
     or new.joined_at is distinct from old.joined_at then
    raise exception 'Chat membership identity is immutable'
      using errcode = '42501';
  end if;

  if actor = old.profile_id then
    if new.role is distinct from old.role then
      raise exception 'Members cannot change their own role'
        using errcode = '42501';
    end if;
    return new;
  end if;

  select exists (
    select 1
    from public.chat_members
    where chat_id = old.chat_id
      and profile_id = actor
      and role = 'admin'
  ) into actor_is_admin;

  select exists (
    select 1
    from public.chats
    where id = old.chat_id
      and created_by = actor
  ) into actor_is_creator;

  if not actor_is_admin and not actor_is_creator then
    raise exception 'Only chat administrators may update other members'
      using errcode = '42501';
  end if;

  return new;
end;
$function$;

revoke execute on function public.validate_chat_member_update()
  from public, anon, authenticated;

drop trigger if exists on_chat_member_updated on public.chat_members;
create trigger on_chat_member_updated
  before update on public.chat_members
  for each row execute function public.validate_chat_member_update();

-- Bound data growth and reject malformed oversized message payloads.
alter table public.messages
  drop constraint if exists messages_text_size_check,
  drop constraint if exists messages_media_size_check,
  drop constraint if exists messages_reactions_size_check,
  add constraint messages_text_size_check
    check (octet_length(text) <= 65536),
  add constraint messages_media_size_check
    check (media is null or octet_length(media) <= 8192),
  add constraint messages_reactions_size_check
    check (octet_length(reactions::text) <= 16384);

create index if not exists messages_sender_created_at_idx
  on public.messages (sender_id, created_at desc);

create or replace function public.enforce_message_rate_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  actor uuid := (select auth.uid());
  short_window_count integer;
  long_window_count integer;
begin
  if actor is null then
    return new;
  end if;

  if new.sender_id is distinct from actor then
    raise exception 'Message sender must match the authenticated user'
      using errcode = '42501';
  end if;

  select
    count(*) filter (where created_at >= statement_timestamp() - interval '10 seconds'),
    count(*) filter (where created_at >= statement_timestamp() - interval '5 minutes')
  into short_window_count, long_window_count
  from public.messages
  where sender_id = actor
    and created_at >= statement_timestamp() - interval '5 minutes';

  if short_window_count >= 25 or long_window_count >= 300 then
    raise exception 'Message rate limit exceeded'
      using errcode = 'P0001',
            hint = 'Wait before sending more messages.';
  end if;

  return new;
end;
$function$;

revoke execute on function public.enforce_message_rate_limit()
  from public, anon, authenticated;

drop trigger if exists before_message_rate_limit on public.messages;
create trigger before_message_rate_limit
  before insert on public.messages
  for each row execute function public.enforce_message_rate_limit();

-- Minimize Data API privileges. RLS still determines which allowed rows are
-- visible, but API roles no longer receive unused table-wide permissions.
revoke all privileges on all tables in schema public from anon, authenticated;

grant select (
  id, username, display_name, avatar, avatar_color, bio, theme, wallpaper,
  last_seen, public_key, has_e2ee
) on public.profiles to authenticated;
grant update (
  display_name, avatar, avatar_color, bio, theme, wallpaper, last_seen,
  public_key, has_e2ee
) on public.profiles to authenticated;

grant select, insert, update, delete on public.chats to authenticated;
grant select, insert, update, delete on public.chat_members to authenticated;
grant select, insert, update, delete on public.messages to authenticated;
grant select, insert, update, delete on public.user_private_keys to authenticated;
grant select, insert on public.message_reads to authenticated;
grant select, delete on public.stories to authenticated;
grant insert (user_id, media, caption) on public.stories to authenticated;
grant select on public.sticker_packs to authenticated;
grant select on public.stickers to authenticated;
grant select, insert, delete on public.user_sticker_packs to authenticated;

-- Existing public RPC endpoints are explicit; trigger helpers stay private.
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.is_chat_member(uuid, uuid)
  to authenticated, service_role;
grant execute on function public.is_chat_admin(uuid, uuid)
  to authenticated, service_role;
grant execute on function public.pin_chat_message(uuid, uuid)
  to authenticated, service_role;
grant execute on function public.unpin_chat_message(uuid)
  to authenticated, service_role;

alter default privileges in schema public
  revoke execute on functions from public, anon, authenticated;
-- Restrict WebRTC/call signaling to private Realtime topics. User topics are
-- readable only by their owner and writable only by users sharing a chat.
create or replace function public.users_share_chat(first_user uuid, second_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1
    from public.chat_members first_membership
    join public.chat_members second_membership
      on second_membership.chat_id = first_membership.chat_id
    where first_membership.profile_id = first_user
      and second_membership.profile_id = second_user
  );
$function$;

revoke execute on function public.users_share_chat(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.users_share_chat(uuid, uuid)
  to authenticated, service_role;

-- Keep server and client limits aligned. application/octet-stream is required
-- because E2EE attachments are encrypted before upload.
update storage.buckets
set file_size_limit = 15728640,
    allowed_mime_types = array[
      'application/octet-stream',
      'image/avif', 'image/gif', 'image/jpeg', 'image/png', 'image/webp',
      'video/mp4', 'video/ogg', 'video/webm',
      'audio/aac', 'audio/flac', 'audio/mp4', 'audio/mpeg', 'audio/ogg',
      'audio/wav', 'audio/webm', 'audio/x-m4a'
    ]::text[]
where id = 'chat-attachments';
-- Do not expose private channel metadata to non-members.
drop policy if exists "chats_select_policy" on public.chats;
create policy "chats_select_policy"
  on public.chats for select
  to authenticated
  using (
    created_by = (select auth.uid())
    or public.is_chat_member(id, (select auth.uid()))
    or (type = 'channel' and username is not null)
  );
insert into coiny_qa_install.applied values ('20260723114811','harden_messenger_security_and_limits','9d9dcdb3017f8cdbabd21b2955f1eb9dea082176b90919fd8f9cc4b765a3a8e3','07fa9fc00f23d67934dbd934b5d320499379019dc6708c78544c51acf8b6c5c9');

-- SOURCE 20260723122802_add_orphan_media_cleanup.sql sha256:b77d37b2ea11c291df2d97601f9a68db4440be6a445844048c4c7f213463b21d
create table if not exists private.media_cleanup_config (
  singleton boolean primary key default true check (singleton),
  secret_hash text not null,
  updated_at timestamptz not null default now()
);

revoke all on private.media_cleanup_config from public, anon, authenticated;

drop function if exists public.verify_media_cleanup_secret(text);
create function public.verify_media_cleanup_secret(p_secret text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1
    from private.media_cleanup_config
    where singleton
      and secret_hash = encode(extensions.digest(p_secret, 'sha256'), 'hex')
  );
$function$;

revoke execute on function public.verify_media_cleanup_secret(text)
  from public, anon, authenticated;
grant execute on function public.verify_media_cleanup_secret(text)
  to service_role;
insert into coiny_qa_install.applied values ('20260723122802','add_orphan_media_cleanup','b77d37b2ea11c291df2d97601f9a68db4440be6a445844048c4c7f213463b21d','b77d37b2ea11c291df2d97601f9a68db4440be6a445844048c4c7f213463b21d');

-- SOURCE 20260723123118_schedule_orphan_media_cleanup.sql sha256:f2911cc07a10b55343dfa1f5496be76cd5afbccd3a680d47ed305e3b4d1f5d09
create extension if not exists pg_cron;

do $function$
declare
  existing_job bigint;
begin
  select jobid into existing_job
  from cron.job
  where jobname = 'cleanup-orphaned-media-daily';

  if existing_job is not null then
    perform cron.unschedule(existing_job);
  end if;
end;
$function$;
-- QA overlay: deliberately skip registration of the legacy external cleanup target.
insert into coiny_qa_install.applied values ('20260723123118','schedule_orphan_media_cleanup','f2911cc07a10b55343dfa1f5496be76cd5afbccd3a680d47ed305e3b4d1f5d09','9b7c081c2b19d995b724d57ae936cecf1a950661d8e49742b248a2f6e4871b73');

-- SOURCE 20260723123527_remove_unused_call_helper.sql sha256:185816dc3716a73ce854a62c3f763b59f31685b181d9106ab7cfb1e7687ed70a
drop function if exists public.users_share_chat(uuid, uuid);
insert into coiny_qa_install.applied values ('20260723123527','remove_unused_call_helper','185816dc3716a73ce854a62c3f763b59f31685b181d9106ab7cfb1e7687ed70a','4dae1f1a44b42dbab8f960f79895e35ca7bf54cc3073e087899f82e03340df48');

-- SOURCE 20260726075715_ensure_saved_messages_chat.sql sha256:d8b83e563fc9ec9396f18728186f518863c0a20cd9d06209b9e8cf65011aa8c2
create unique index if not exists chats_one_saved_per_owner_idx
on public.chats (created_by)
where type = 'personal'
  and name = 'Избранное'
  and created_by is not null;

create or replace function public.ensure_saved_messages_chat()
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  caller_id uuid := (select auth.uid());
  saved_chat_id uuid;
  created_saved boolean := false;
begin
  if caller_id is null then
    raise exception 'Authentication required';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(caller_id::text, 0));

  select c.id
  into saved_chat_id
  from public.chats c
  where c.created_by = caller_id
    and c.type = 'personal'
    and c.name = 'Избранное'
  limit 1;

  if saved_chat_id is null then
    insert into public.chats (name, type, avatar, avatar_color, created_by)
    values (
      'Избранное',
      'personal',
      '🔖',
      'linear-gradient(135deg, #3a7bd5 0%, #3a6073 100%)',
      caller_id
    )
    returning id into saved_chat_id;
    created_saved := true;
  end if;

  insert into public.chat_members (chat_id, profile_id, role)
  values (saved_chat_id, caller_id, 'admin')
  on conflict (chat_id, profile_id)
  do update set role = 'admin';

  if created_saved then
    insert into public.messages (chat_id, sender_id, text)
    values (
      saved_chat_id,
      caller_id,
      'Добро пожаловать в Избранное! 🔖 Сохраняйте здесь нужные сообщения и файлы.'
    );
  end if;

  return saved_chat_id;
end;
$$;

revoke execute on function public.ensure_saved_messages_chat() from public, anon;
grant execute on function public.ensure_saved_messages_chat() to authenticated;
insert into coiny_qa_install.applied values ('20260726075715','ensure_saved_messages_chat','d8b83e563fc9ec9396f18728186f518863c0a20cd9d06209b9e8cf65011aa8c2','d8b83e563fc9ec9396f18728186f518863c0a20cd9d06209b9e8cf65011aa8c2');

-- SOURCE 20260726125251_ensure_personal_chat.sql sha256:4cac94ac240af8da46cb736dedcfecb2ef6ef5b72af421f620175d7250f2228d
create or replace function public.ensure_personal_chat(p_target_profile_id uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  caller_id uuid := (select auth.uid());
  target_profile public.profiles%rowtype;
  personal_chat_id uuid;
begin
  if caller_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_target_profile_id is null or p_target_profile_id = caller_id then
    raise exception 'Invalid target profile' using errcode = '22023';
  end if;

  select profile.* into target_profile
  from public.profiles as profile
  where profile.id = p_target_profile_id;
  if not found then
    raise exception 'Target profile not found' using errcode = 'P0002';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended(
      least(caller_id::text, p_target_profile_id::text)
      || ':' || greatest(caller_id::text, p_target_profile_id::text),
      0
    )
  );

  select chat.id into personal_chat_id
  from public.chats as chat
  where chat.type = 'personal'
    and exists (
      select 1 from public.chat_members as member
      where member.chat_id = chat.id and member.profile_id = caller_id
    )
    and exists (
      select 1 from public.chat_members as member
      where member.chat_id = chat.id and member.profile_id = p_target_profile_id
    )
    and (
      select count(*) from public.chat_members as member where member.chat_id = chat.id
    ) = 2
  order by chat.created_at
  limit 1;

  if personal_chat_id is not null then
    return personal_chat_id;
  end if;

  insert into public.chats (
    name, type, avatar, avatar_color, created_by
  ) values (
    coalesce(target_profile.display_name, target_profile.username, 'Пользователь'),
    'personal',
    coalesce(target_profile.avatar, '👤'),
    target_profile.avatar_color,
    caller_id
  ) returning id into personal_chat_id;

  insert into public.chat_members (chat_id, profile_id, role)
  values
    (personal_chat_id, caller_id, 'member'),
    (personal_chat_id, p_target_profile_id, 'member');

  return personal_chat_id;
end;
$$;

revoke execute on function public.ensure_personal_chat(uuid) from public, anon;
grant execute on function public.ensure_personal_chat(uuid) to authenticated;
insert into coiny_qa_install.applied values ('20260726125251','ensure_personal_chat','4cac94ac240af8da46cb736dedcfecb2ef6ef5b72af421f620175d7250f2228d','4cac94ac240af8da46cb736dedcfecb2ef6ef5b72af421f620175d7250f2228d');

-- SOURCE 20260726125625_move_personal_chat_function_private.sql sha256:e419e1fae1926bbc526d1eb43c71c92e9fe29fb5f4234e8a3373a17420a434fc
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

alter function public.ensure_personal_chat(uuid) set schema private;

revoke execute on function private.ensure_personal_chat(uuid) from public, anon;
grant execute on function private.ensure_personal_chat(uuid) to authenticated;

create function public.ensure_personal_chat(p_target_profile_id uuid)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.ensure_personal_chat(p_target_profile_id);
$$;

revoke execute on function public.ensure_personal_chat(uuid) from public, anon;
grant execute on function public.ensure_personal_chat(uuid) to authenticated;
insert into coiny_qa_install.applied values ('20260726125625','move_personal_chat_function_private','e419e1fae1926bbc526d1eb43c71c92e9fe29fb5f4234e8a3373a17420a434fc','e419e1fae1926bbc526d1eb43c71c92e9fe29fb5f4234e8a3373a17420a434fc');

-- SOURCE 20260726143000_enable_message_reads_realtime.sql sha256:82f361bb6f888f9e3ec9101b0fcb4437684f323c92a8bb079d6ae648c55b4e88
alter publication supabase_realtime add table public.message_reads;
insert into coiny_qa_install.applied values ('20260726143000','enable_message_reads_realtime','82f361bb6f888f9e3ec9101b0fcb4437684f323c92a8bb079d6ae648c55b4e88','82f361bb6f888f9e3ec9101b0fcb4437684f323c92a8bb079d6ae648c55b4e88');

-- SOURCE 20260726144500_get_latest_chat_messages.sql sha256:22bb02e6a2dcfd74550432b2780d7acfd29f53712926513b0dbc5b36eb5bb2cc
create or replace function public.get_latest_chat_messages(p_chat_ids uuid[])
returns table (
  id uuid,
  chat_id uuid,
  sender_id uuid,
  text text,
  media text,
  reply_to uuid,
  legacy_read boolean,
  reactions jsonb,
  created_at timestamptz,
  read_by uuid[]
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    latest.id,
    latest.chat_id,
    latest.sender_id,
    latest.text,
    latest.media,
    latest.reply_to,
    latest.read as legacy_read,
    latest.reactions,
    latest.created_at,
    coalesce(
      array(
        select receipt.profile_id
        from public.message_reads as receipt
        where receipt.message_id = latest.id
        order by receipt.read_at, receipt.profile_id
      ),
      '{}'::uuid[]
    ) as read_by
  from (
    select distinct on (message.chat_id)
      message.id,
      message.chat_id,
      message.sender_id,
      message.text,
      message.media,
      message.reply_to,
      message.read,
      message.reactions,
      message.created_at
    from public.messages as message
    where message.chat_id = any(coalesce(p_chat_ids, '{}'::uuid[]))
    order by message.chat_id, message.created_at desc, message.id desc
  ) as latest;
$$;

revoke execute on function public.get_latest_chat_messages(uuid[])
  from public, anon;
grant execute on function public.get_latest_chat_messages(uuid[])
  to authenticated;
insert into coiny_qa_install.applied values ('20260726144500','get_latest_chat_messages','22bb02e6a2dcfd74550432b2780d7acfd29f53712926513b0dbc5b36eb5bb2cc','22bb02e6a2dcfd74550432b2780d7acfd29f53712926513b0dbc5b36eb5bb2cc');

-- SOURCE 20260726151000_create_managed_chat.sql sha256:b6bf1fa6d9a39135f9fb9ceb3974ea8ea634c37c8da4b79587390d9a4d790a88
create or replace function public.create_managed_chat(
  p_name text,
  p_type text,
  p_member_ids uuid[] default '{}'::uuid[]
)
returns uuid
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  caller_id uuid := (select auth.uid());
  clean_name text := btrim(coalesce(p_name, ''));
  new_chat_id uuid;
begin
  if caller_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_type not in ('group', 'channel') then
    raise exception 'Unsupported chat type' using errcode = '22023';
  end if;
  if char_length(clean_name) < 1 or char_length(clean_name) > 100 then
    raise exception 'Chat name must contain 1 to 100 characters' using errcode = '22023';
  end if;
  if coalesce(cardinality(p_member_ids), 0) > 200 then
    raise exception 'Too many initial members' using errcode = '22023';
  end if;

  insert into public.chats (
    name, type, avatar, avatar_color, created_by, settings
  ) values (
    clean_name,
    p_type,
    case when p_type = 'channel' then '📢' else '👥' end,
    case when p_type = 'channel'
      then 'linear-gradient(135deg, #fbc2eb 0%, #a6c1ee 100%)'
      else 'linear-gradient(135deg, #a1c4fd 0%, #c2e9fb 100%)'
    end,
    caller_id,
    jsonb_build_object(
      'only_admins_can_post', p_type = 'channel',
      'allow_media', true,
      'allow_add_members', true,
      'allow_pin_messages', true
    )
  ) returning id into new_chat_id;

  insert into public.chat_members (chat_id, profile_id, role)
  select new_chat_id, member_id,
    case when member_id = caller_id then 'admin' else 'member' end
  from (
    select distinct unnest(array_append(coalesce(p_member_ids, '{}'::uuid[]), caller_id)) as member_id
  ) members
  where member_id is not null;

  return new_chat_id;
end;
$$;

revoke execute on function public.create_managed_chat(text, text, uuid[])
  from public, anon;
grant execute on function public.create_managed_chat(text, text, uuid[])
  to authenticated;
insert into coiny_qa_install.applied values ('20260726151000','create_managed_chat','b6bf1fa6d9a39135f9fb9ceb3974ea8ea634c37c8da4b79587390d9a4d790a88','b6bf1fa6d9a39135f9fb9ceb3974ea8ea634c37c8da4b79587390d9a4d790a88');

-- SOURCE 20260727120000_remove_mock_demo_bots.sql sha256:ea16ea358287088464fa36f582ad5409c80c7ea9a53089fa6d0bb3dd43203a68
-- Demo bots (echo / quiz / weather) exist only in client mock mode.
-- They were seeded into production profiles via supabase_schema.sql and
-- appear in global search / personal chats, but never reply when live.
-- Remove those profiles and any personal chats that still reference them.

do $$
declare
  bot_ids uuid[];
begin
  select coalesce(array_agg(id), array[]::uuid[])
  into bot_ids
  from public.profiles
  where id in (
      '00000000-0000-0000-0000-000000000003'::uuid,
      '00000000-0000-0000-0000-000000000004'::uuid,
      '00000000-0000-0000-0000-000000000005'::uuid
    )
    or username in ('echo_bot', 'quiz_bot', 'weather_bot');

  if cardinality(bot_ids) = 0 then
    raise notice 'No mock demo bot profiles found — nothing to delete.';
    return;
  end if;

  -- Drop personal chats that include a bot member (messages/members cascade).
  delete from public.chats c
  where c.type = 'personal'
    and exists (
      select 1
      from public.chat_members cm
      where cm.chat_id = c.id
        and cm.profile_id = any (bot_ids)
    );

  -- Any remaining memberships / messages from bots in other chat types.
  delete from public.chat_members
  where profile_id = any (bot_ids);

  delete from public.messages
  where sender_id = any (bot_ids);

  delete from public.profiles
  where id = any (bot_ids);

  raise notice 'Removed % mock demo bot profile(s).', cardinality(bot_ids);
end $$;
insert into coiny_qa_install.applied values ('20260727120000','remove_mock_demo_bots','ea16ea358287088464fa36f582ad5409c80c7ea9a53089fa6d0bb3dd43203a68','8c7e4145c9b972585798af07d02843dea487c03c9ac11437fda679cf29320703');

-- SOURCE 20260727140000_allow_member_read_flag_update.sql sha256:8b252b4abafc6de0a5fa4a98d004ab37cd09a06cb0eb45836e8bc8699f0ddd07
-- Allow any chat member to mark messages as read (flip messages.read -> true).
-- Content fields remain sender-only. This powers read-receipt UI via the
-- existing messages UPDATE realtime subscription.

create or replace function public.validate_message_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if new.id is distinct from old.id
     or new.chat_id is distinct from old.chat_id
     or new.sender_id is distinct from old.sender_id
     or new.created_at is distinct from old.created_at then
    raise exception 'Message identity and routing fields are immutable'
      using errcode = '42501';
  end if;

  if (select auth.uid()) is distinct from old.sender_id then
    -- Non-senders may: set read=true (receipts) and update reactions.
    -- They may not change message content.
    if new.text is distinct from old.text
       or new.media is distinct from old.media
       or new.reply_to is distinct from old.reply_to then
      raise exception 'Only the sender may edit message content'
        using errcode = '42501';
    end if;

    if new.read is distinct from old.read and new.read is not true then
      raise exception 'Only the sender may edit message content'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$function$;

revoke execute on function public.validate_message_update()
  from public, anon, authenticated;
insert into coiny_qa_install.applied values ('20260727140000','allow_member_read_flag_update','8b252b4abafc6de0a5fa4a98d004ab37cd09a06cb0eb45836e8bc8699f0ddd07','17c9601b970a76f1f12268fec624d1c2155a0e39a0ff7ef3723099fadf6e673d');

-- SOURCE 20260727180000_pulse_v1.sql sha256:5a82ebcc00e3cc1fffd82986c54f086c6e76ca053fe7cab77dcf79b93051faca
-- Pulse v1: curated YouTube feed + social engagement (reactions, timed comments, views)

create table if not exists public.pulse_items (
  id uuid primary key default gen_random_uuid(),
  youtube_id text not null unique,
  title text not null,
  tags text[] not null default '{}',
  duration_sec integer,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.pulse_reactions (
  item_id uuid not null references public.pulse_items (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (item_id, profile_id)
);

create table if not exists public.pulse_comments (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.pulse_items (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  t_sec real not null check (t_sec >= 0),
  body text not null check (char_length(body) between 1 and 280),
  created_at timestamptz not null default now()
);

create table if not exists public.pulse_views (
  item_id uuid not null references public.pulse_items (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  watch_ms integer not null default 0 check (watch_ms >= 0),
  updated_at timestamptz not null default now(),
  primary key (item_id, profile_id)
);

create index if not exists pulse_comments_item_t_idx on public.pulse_comments (item_id, t_sec);
create index if not exists pulse_reactions_profile_idx on public.pulse_reactions (profile_id);
create index if not exists pulse_views_profile_idx on public.pulse_views (profile_id);
create index if not exists pulse_items_active_idx on public.pulse_items (is_active) where is_active;

alter table public.pulse_items enable row level security;
alter table public.pulse_reactions enable row level security;
alter table public.pulse_comments enable row level security;
alter table public.pulse_views enable row level security;

-- Items: read active only; no client writes (curated seed / service role)
drop policy if exists pulse_items_select on public.pulse_items;
create policy pulse_items_select on public.pulse_items
  for select to authenticated
  using (is_active = true);

-- Reactions
drop policy if exists pulse_reactions_select on public.pulse_reactions;
create policy pulse_reactions_select on public.pulse_reactions
  for select to authenticated
  using (true);

drop policy if exists pulse_reactions_insert on public.pulse_reactions;
create policy pulse_reactions_insert on public.pulse_reactions
  for insert to authenticated
  with check (profile_id = (select auth.uid()));

drop policy if exists pulse_reactions_delete on public.pulse_reactions;
create policy pulse_reactions_delete on public.pulse_reactions
  for delete to authenticated
  using (profile_id = (select auth.uid()));

-- Comments
drop policy if exists pulse_comments_select on public.pulse_comments;
create policy pulse_comments_select on public.pulse_comments
  for select to authenticated
  using (true);

drop policy if exists pulse_comments_insert on public.pulse_comments;
create policy pulse_comments_insert on public.pulse_comments
  for insert to authenticated
  with check (profile_id = (select auth.uid()));

-- Views
drop policy if exists pulse_views_select on public.pulse_views;
create policy pulse_views_select on public.pulse_views
  for select to authenticated
  using (true);

drop policy if exists pulse_views_insert on public.pulse_views;
create policy pulse_views_insert on public.pulse_views
  for insert to authenticated
  with check (profile_id = (select auth.uid()));

drop policy if exists pulse_views_update on public.pulse_views;
create policy pulse_views_update on public.pulse_views
  for update to authenticated
  using (profile_id = (select auth.uid()))
  with check (profile_id = (select auth.uid()));

grant select on public.pulse_items to authenticated;
grant select, insert, delete on public.pulse_reactions to authenticated;
grant select, insert on public.pulse_comments to authenticated;
grant select, insert, update on public.pulse_views to authenticated;

-- Curated catalog (embed-only YouTube ids)
insert into public.pulse_items (youtube_id, title, tags, duration_sec) values
  ('jNQXAC9IVRw', 'Me at the zoo', array['classic','funny','short'], 19),
  ('kJQP7kiw5Fk', 'Despacito', array['music','pop'], 282),
  ('9bZkp7q19f0', 'Gangnam Style', array['music','funny','dance'], 252),
  ('fJ9rUzIMcZQ', 'Bohemian Rhapsody', array['music','rock'], 355),
  ('OPf0YbXqDm0', 'Uptown Funk', array['music','pop','dance'], 270),
  ('hTWKbfoikeg', 'Smells Like Teen Spirit', array['music','rock'], 278),
  ('RgKAFK5djSk', 'See You Again', array['music','pop'], 237),
  ('JGwWNGJdvx8', 'Shape of You', array['music','pop'], 264),
  ('CevxZvSJLk8', 'Roar', array['music','pop'], 224),
  ('09R8_2nJtjg', 'Sugar', array['music','pop'], 242)
on conflict (youtube_id) do nothing;
insert into coiny_qa_install.applied values ('20260727180000','pulse_v1','5a82ebcc00e3cc1fffd82986c54f086c6e76ca053fe7cab77dcf79b93051faca','fd23fd225d3fbdf53e9f539e2b9d513b208f52860096cc9f2d8ee996ff7ea7e7');

-- SOURCE 20260727182000_pulse_embeddable_catalog.sql sha256:b3cf2d5499aef4c180ade33c459d41f8ff269c7f5c11aeea1cc7327ffcc389f2
-- Replace VEVO / embed-blocked tracks with reliably embeddable public videos

update public.pulse_items set is_active = false;

insert into public.pulse_items (youtube_id, title, tags, duration_sec, is_active) values
  ('aqz-KE-bpKQ', 'Big Buck Bunny', array['film','classic','fun'], 596, true),
  ('eRsGyueVLvQ', 'Sintel', array['film','classic'], 888, true),
  ('wh3rqhy5Hxs', 'Tears of Steel', array['film','scifi'], 734, true),
  ('LXb3EKWsInQ', 'Costa Rica in 4K', array['nature','travel'], 312, true),
  ('jNQXAC9IVRw', 'Me at the zoo', array['classic','short','funny'], 19, true),
  ('M7lc1UVf-VE', 'YouTube Developers Live', array['tech','demo'], 0, true),
  ('ScMzIvxBSi4', 'Peaceful Piano', array['music','calm'], 180, true),
  ('DWcJFNfaw9c', 'Earth From Space', array['nature','space'], 240, true),
  ('hFZFjoX2cGg', 'Caminandes Llama Drama', array['film','fun','short'], 150, true),
  ('YE7VzlLtp-4', 'Big Buck Bunny (short)', array['film','fun','short'], 60, true)
on conflict (youtube_id) do update set
  title = excluded.title,
  tags = excluded.tags,
  duration_sec = excluded.duration_sec,
  is_active = true;
insert into coiny_qa_install.applied values ('20260727182000','pulse_embeddable_catalog','b3cf2d5499aef4c180ade33c459d41f8ff269c7f5c11aeea1cc7327ffcc389f2','bcb9a2a3029ded199a742840a30822532f5f228840fe94f2961009f4611b9225');

-- SOURCE 20260727183000_pulse_views_taste_signals.sql sha256:dde7b6097b8f57619edb9af34caffb97636a2411756b6fdc0dd49c61406ba02a
-- Richer in-Pulse watch signals for taste ranking
alter table public.pulse_views
  add column if not exists watched_sec real not null default 0,
  add column if not exists duration_sec integer,
  add column if not exists completed boolean not null default false,
  add column if not exists skipped boolean not null default false;

comment on column public.pulse_views.watched_sec is 'Max playback position seconds observed';
comment on column public.pulse_views.completed is 'User reached ~65%+ of the video';
comment on column public.pulse_views.skipped is 'User left almost immediately';
insert into coiny_qa_install.applied values ('20260727183000','pulse_views_taste_signals','dde7b6097b8f57619edb9af34caffb97636a2411756b6fdc0dd49c61406ba02a','ea5253a6434a01c77d4084fd6b22783bd90c27b197eb563569eeb91bf1d49f7b');

-- SOURCE 20260727190000_pulse_youtube_discovery.sql sha256:d566a56dd3b36ba0362c9330351983cfecf39a9cd0252e9b6b875d7b17b50ddd
-- Allow authenticated clients to discover/cache YouTube videos into pulse_items.
-- Upserts are insert-only on conflict (unique youtube_id); no public updates.

alter table public.pulse_items
  add column if not exists source text not null default 'curated';

comment on column public.pulse_items.source is 'curated | youtube_api';

drop policy if exists pulse_items_insert_authenticated on public.pulse_items;
create policy pulse_items_insert_authenticated on public.pulse_items
  for insert to authenticated
  with check (true);

grant insert on public.pulse_items to authenticated;
insert into coiny_qa_install.applied values ('20260727190000','pulse_youtube_discovery','d566a56dd3b36ba0362c9330351983cfecf39a9cd0252e9b6b875d7b17b50ddd','7fedc36cf8acd9c9ecc72a3ad9cade289766dd03e282037163795f795f27b755');

update coiny_qa_install.state set step=2 where id=1;
commit;
