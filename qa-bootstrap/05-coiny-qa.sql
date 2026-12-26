-- Isolated QA only; first verify the live project URL. Never run on production.
begin;
set local lock_timeout='5s';
set local statement_timeout='100s';
do $guard$
begin
 if not exists(select from coiny_qa_install.state where id=1 and target='__COINY_QA_PROJECT_REF__' and source='57391edb993e703565d9084afc9fb68f4a98e471' and step=4 for update) then raise exception 'Out of order, previously applied, or wrong QA installation'; end if;
 if exists(select from auth.users) then raise exception 'Bootstrap must finish before QA users are created'; end if;
end; $guard$;

-- SOURCE 20260926130000_security_hardening_iteration.sql sha256:355c23d32a31f451ff1fcb19292f83ad02cede5cbd7f579eeab4ef970fd67453
-- Security hardening pass: close privilege escalation, bearer-id invites,
-- unbounded user data and storage path confusion.

create extension if not exists pgcrypto with schema extensions;

-- Username login no longer needs to expose auth.users.email through a public
-- resolver. Keep the function only for backwards-compatible deployments, but
-- make it unreachable from the Data API.
revoke all on function public.resolve_username_auth_email(text) from public, anon, authenticated;

create or replace function public.handle_new_user()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  username_val text := lower(btrim(coalesce(new.raw_user_meta_data->>'username', split_part(new.email, '@', 1))));
  display_name_val text := btrim(coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email, '@', 1)));
begin
  if username_val !~ '^[a-z0-9_]{3,32}$' then
    raise exception 'Username must contain 3-32 lowercase letters, numbers or underscores' using errcode = '22023';
  end if;
  if username_val in ('admin', 'administrator', 'support', 'moderator', 'system', 'root', 'null', 'undefined') then
    raise exception 'This username is reserved' using errcode = '23505';
  end if;
  if char_length(display_name_val) > 128 then
    raise exception 'Display name is too long' using errcode = '22001';
  end if;
  insert into public.profiles (id, username, display_name, avatar, avatar_color, bio)
  values (new.id, username_val, nullif(display_name_val, ''), '🪙',
    'linear-gradient(135deg, #12c2e9 0%, #c471ed 50%, #f64f59 100%)', '');
  return new;
end;
$$;
revoke execute on function public.handle_new_user() from public, anon, authenticated;

-- A member may never grant their own account admin privileges by inserting a
-- row directly. The managed chat creation RPC still creates the owner as admin.
create or replace function public.normalize_chat_member_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
  owner_id uuid;
begin
  if actor is not null and new.profile_id = actor then
    select c.created_by into owner_id from public.chats c where c.id = new.chat_id;
    if owner_id is distinct from actor or (select c.type from public.chats c where c.id = new.chat_id) = 'personal' then
      new.role := 'member';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.normalize_chat_member_insert() from public, anon, authenticated;
drop trigger if exists before_chat_member_insert_hardening on public.chat_members;
create trigger before_chat_member_insert_hardening
  before insert on public.chat_members
  for each row execute function public.normalize_chat_member_insert();

create or replace function public.enforce_chat_creation_limit()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare actor uuid := (select auth.uid()); created_count integer;
begin
  if actor is null then return new; end if;
  if new.created_by is distinct from actor then
    raise exception 'Chat owner must match the authenticated user' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text || ':chat-create', 0));
  select count(*) into created_count from public.chats
    where created_by = actor and created_at >= statement_timestamp() - interval '1 hour';
  if created_count >= 20 then
    raise exception 'Chat creation rate limit exceeded' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke all on function public.enforce_chat_creation_limit() from public, anon, authenticated;
drop trigger if exists before_chat_creation_limit_hardening on public.chats;
create trigger before_chat_creation_limit_hardening
  before insert on public.chats for each row execute function public.enforce_chat_creation_limit();

-- Validate the size and shape of values accepted through broad Data API grants.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_username_format') then
    alter table public.profiles add constraint profiles_username_format
      check (username ~ '^[a-z0-9_]{3,32}$') not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'profiles_text_size_limits') then
    alter table public.profiles add constraint profiles_text_size_limits
      check (char_length(coalesce(display_name, '')) <= 128
        and char_length(coalesce(bio, '')) <= 4000
        and octet_length(coalesce(avatar, '')) <= 1048576
        and octet_length(coalesce(public_key, '')) <= 16384) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'chats_text_size_limits') then
    alter table public.chats add constraint chats_text_size_limits
      check (char_length(name) between 1 and 100
        and char_length(coalesce(bio, '')) <= 4000
        and octet_length(coalesce(avatar, '')) <= 1048576
        and octet_length(coalesce(settings::text, '')) <= 32768
        and (username is null or username ~ '^[a-z0-9_]{3,32}$')) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'stories_text_size_limits') then
    alter table public.stories add constraint stories_text_size_limits
      check (char_length(coalesce(caption, '')) <= 4096
        and octet_length(coalesce(media, '')) <= 8192
        and octet_length(coalesce(media_path, '')) <= 512) not valid;
  end if;
end $$;

-- Prevent a client from claiming another user's story path. The image service
-- writes paths as <user uuid>/story_<uuid>.webp.
create or replace function public.validate_story_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
begin
  if actor is null then return new; end if;
  if new.user_id is distinct from actor then
    raise exception 'Story owner must match the authenticated user' using errcode = '42501';
  end if;
  if new.media_path is not null and new.media_path !~ ('^' || actor::text || '/story_[0-9a-f-]{36}\.(webp|jpg|jpeg|png)$') then
    raise exception 'Invalid story media path' using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke all on function public.validate_story_insert() from public, anon, authenticated;
drop trigger if exists before_story_insert_hardening on public.stories;
create trigger before_story_insert_hardening
  before insert on public.stories
  for each row execute function public.validate_story_insert();

-- Invite tokens are random, expiring and stored only as hashes. Usernames
-- remain public discovery handles; chat UUIDs are no longer bearer invites.
create table if not exists public.chat_invites (
  id uuid primary key default gen_random_uuid(),
  chat_id uuid not null references public.chats(id) on delete cascade,
  token_hash bytea not null unique,
  created_by uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '7 days'),
  max_uses integer check (max_uses is null or max_uses > 0),
  uses integer not null default 0 check (uses >= 0),
  revoked_at timestamptz
);
alter table public.chat_invites enable row level security;
revoke all on public.chat_invites from anon, authenticated;

create or replace function private.create_chat_invite(p_chat_id uuid)
returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
  token text := encode(extensions.gen_random_bytes(24), 'hex');
  chat_type text;
begin
  if actor is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  select type into chat_type from public.chats c
  where c.id = p_chat_id and (c.created_by = actor or exists (
    select 1 from public.chat_members m where m.chat_id = c.id and m.profile_id = actor and m.role = 'admin'));
  if chat_type not in ('group', 'channel') then
    raise exception 'Only group and channel chats can have invites' using errcode = '42501';
  end if;
  insert into public.chat_invites(chat_id, token_hash, created_by)
  values (p_chat_id, extensions.digest(token, 'sha256'), actor);
  return token;
end;
$$;

create or replace function public.create_chat_invite(p_chat_id uuid)
returns text language sql volatile security invoker set search_path = ''
as $$ select private.create_chat_invite(p_chat_id); $$;
revoke all on function private.create_chat_invite(uuid), public.create_chat_invite(uuid) from public, anon;
grant execute on function private.create_chat_invite(uuid), public.create_chat_invite(uuid) to authenticated;

-- Replace the old UUID-or-username resolver. UUIDs are deliberately rejected;
-- only an expiring token or a public username can be used.
create or replace function private.join_chat_by_invite(p_invite text)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
  clean text := btrim(regexp_replace(coalesce(p_invite, ''), '^@+', ''));
  hash bytea;
  invite public.chat_invites%rowtype;
  chat public.chats%rowtype;
  profile public.profiles%rowtype;
  allow_add boolean;
  result_id uuid;
begin
  if actor is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if clean = '' or clean ~* '^[0-9a-f]{8}-[0-9a-f-]{27}$' then
    raise exception 'Chat UUIDs are not invite links. Generate a new invite link.' using errcode = '22023';
  end if;

  hash := extensions.digest(clean, 'sha256');
  select * into invite from public.chat_invites where token_hash = hash for update;
  if found then
    if invite.revoked_at is not null or invite.expires_at <= now() or (invite.max_uses is not null and invite.uses >= invite.max_uses) then
      raise exception 'Invite link expired or revoked' using errcode = '42501';
    end if;
    select * into chat from public.chats where id = invite.chat_id;
    if chat.type not in ('group', 'channel') then raise exception 'Invalid invite target' using errcode = '42501'; end if;
    if exists (select 1 from public.chat_members where chat_id = chat.id and profile_id = actor) then
      return jsonb_build_object('chat_id', chat.id, 'type', chat.type, 'name', chat.name, 'username', chat.username, 'status', 'already_member');
    end if;
    allow_add := coalesce((chat.settings ->> 'allow_add_members')::boolean, true);
    if chat.type = 'group' and not allow_add then raise exception 'Приглашения в данную группу отключены' using errcode = '42501'; end if;
    insert into public.chat_members(chat_id, profile_id, role) values (chat.id, actor, 'member');
    update public.chat_invites set uses = uses + 1 where id = invite.id;
    return jsonb_build_object('chat_id', chat.id, 'type', chat.type, 'name', chat.name, 'username', chat.username, 'status', 'joined');
  end if;

  if clean ~* '^[0-9a-f]{32,}$' then raise exception 'Invalid invite token' using errcode = 'P0002'; end if;
  select * into chat from public.chats where lower(username) = lower(clean) and type in ('group', 'channel');
  if found then
    if exists (select 1 from public.chat_members where chat_id = chat.id and profile_id = actor) then
      return jsonb_build_object('chat_id', chat.id, 'type', chat.type, 'name', chat.name, 'username', chat.username, 'status', 'already_member');
    end if;
    allow_add := coalesce((chat.settings ->> 'allow_add_members')::boolean, true);
    if chat.type = 'group' and not allow_add then raise exception 'Приглашения в данную группу отключены' using errcode = '42501'; end if;
    insert into public.chat_members(chat_id, profile_id, role) values (chat.id, actor, 'member');
    return jsonb_build_object('chat_id', chat.id, 'type', chat.type, 'name', chat.name, 'username', chat.username, 'status', 'joined');
  end if;
  select * into profile from public.profiles where lower(username) = lower(clean);
  if found then
    if profile.id = actor then
      result_id := public.ensure_saved_messages_chat();
      return jsonb_build_object('chat_id', result_id, 'type', 'saved', 'name', 'Избранное', 'status', 'self');
    end if;
    result_id := private.ensure_personal_chat(profile.id);
    return jsonb_build_object('chat_id', result_id, 'type', 'personal', 'name', coalesce(profile.display_name, profile.username), 'username', profile.username, 'status', 'personal_created');
  end if;
  raise exception 'Чат или профиль с никнеймом % не найден', clean using errcode = 'P0002';
end;
$$;

-- Keep the public wrapper and grants after replacing the private function.
revoke all on function private.join_chat_by_invite(text), public.join_chat_by_invite(text) from public, anon;
grant execute on function private.join_chat_by_invite(text), public.join_chat_by_invite(text) to authenticated;

-- Storage paths are scoped to the authenticated uploader and have bounded,
-- predictable names. Remove the old auth-uid-as-chat-id read shortcut.
drop policy if exists "Users upload their own chat attachments" on storage.objects;
create policy "Users upload their own chat attachments"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'chat-attachments'
    and (storage.foldername(name))[2] = (select auth.uid())::text
    and storage.filename(name) ~* '^(msg|record)_[0-9a-f-]{36}\.(jpg|jpeg|png|gif|webp|mp4|webm|ogg|m4a|mp3|wav)$'
    and public.is_chat_member(((storage.foldername(name))[1])::uuid, (select auth.uid()))
  );

drop policy if exists "Chat members read referenced attachments" on storage.objects;
create policy "Chat members read referenced attachments"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'chat-attachments'
    and public.is_chat_member(((storage.foldername(name))[1])::uuid, (select auth.uid()))
  );

drop policy if exists "Users update their own chat attachments" on storage.objects;
create policy "Users update their own chat attachments"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'chat-attachments'
    and (storage.foldername(name))[2] = (select auth.uid())::text
    and public.is_chat_member(((storage.foldername(name))[1])::uuid, (select auth.uid()))
  )
  with check (
    bucket_id = 'chat-attachments'
    and (storage.foldername(name))[2] = (select auth.uid())::text
    and storage.filename(name) ~* '^(msg|record)_[0-9a-f-]{36}\.(jpg|jpeg|png|gif|webp|mp4|webm|ogg|m4a|mp3|wav)$'
    and public.is_chat_member(((storage.foldername(name))[1])::uuid, (select auth.uid()))
  );

drop policy if exists "Users delete their own chat attachments" on storage.objects;
create policy "Users delete their own chat attachments"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'chat-attachments'
    and (storage.foldername(name))[2] = (select auth.uid())::text
  );

create or replace function public.enforce_chat_attachment_quota()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
  recent_count integer;
  object_size bigint := coalesce((new.metadata ->> 'size')::bigint, 0);
begin
  if new.bucket_id <> 'chat-attachments' or actor is null then return new; end if;
  if object_size < 0 or object_size > 52428800 then
    raise exception 'Attachment is too large' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text || ':attachment-upload', 0));
  select count(*) into recent_count from storage.objects
    where bucket_id = 'chat-attachments'
      and (storage.foldername(name))[2] = actor::text
      and created_at >= statement_timestamp() - interval '24 hours';
  if recent_count >= 200 then
    raise exception 'Attachment upload quota exceeded' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke all on function public.enforce_chat_attachment_quota() from public, anon, authenticated;
drop trigger if exists before_chat_attachment_quota on storage.objects;
create trigger before_chat_attachment_quota
  before insert on storage.objects for each row execute function public.enforce_chat_attachment_quota();

drop policy if exists "Authenticated users read active story media" on storage.objects;
create policy "Authenticated users read active story media"
  on storage.objects for select to authenticated
  using (bucket_id = 'stories' and exists (
    select 1 from public.stories s
    where s.media_path = name and s.expires_at > now()
      and (storage.foldername(name))[1] = s.user_id::text
  ));

-- Serialize the per-user message window so concurrent inserts cannot bypass it.
create or replace function public.enforce_message_rate_limit()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare actor uuid := (select auth.uid()); short_window_count integer; long_window_count integer;
begin
  if actor is null then return new; end if;
  if new.sender_id is distinct from actor then raise exception 'Message sender must match the authenticated user' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text, 0));
  select count(*) filter (where created_at >= statement_timestamp() - interval '10 seconds'), count(*) filter (where created_at >= statement_timestamp() - interval '5 minutes')
    into short_window_count, long_window_count from public.messages where sender_id = actor and created_at >= statement_timestamp() - interval '5 minutes';
  if short_window_count >= 25 or long_window_count >= 300 then raise exception 'Message rate limit exceeded' using errcode = 'P0001'; end if;
  return new;
end;
$$;

-- Bind E2EE v2 rows to authenticated devices, chat membership and their
-- payload hash. This prevents a member from injecting another user's device
-- identity or replaying an event into an older epoch.
create or replace function public.validate_e2ee_v2_event()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
  sender_user uuid;
  recipient_user uuid;
  activation bigint;
begin
  select user_id into sender_user from public.user_devices where id = new.sender_device_id and status = 'active';
  if actor is null then return new; end if;
  if sender_user is distinct from actor then
    raise exception 'Sender device does not belong to the authenticated user' using errcode = '42501';
  end if;
  if not private.is_chat_member(new.chat_id, actor) then
    raise exception 'Device owner is not a chat member' using errcode = '42501';
  end if;
  select activation_epoch into activation from public.e2ee_conversations where chat_id = new.chat_id;
  if new.epoch < coalesce(activation, 0) then
    raise exception 'E2EE event epoch is stale' using errcode = '40001';
  end if;
  if tg_table_name = 'e2ee_handshake_events' then
    if new.payload_hash is distinct from extensions.digest(new.encrypted_payload, 'sha256') then
      raise exception 'E2EE payload hash mismatch' using errcode = '22023';
    end if;
  else
    select user_id into recipient_user from public.user_devices where id = new.recipient_device_id and status <> 'revoked';
    if recipient_user is null or not private.is_chat_member(new.chat_id, recipient_user) then
      raise exception 'Welcome recipient is not a chat member' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.validate_e2ee_v2_event() from public, anon, authenticated;
drop trigger if exists before_e2ee_handshake_validation on public.e2ee_handshake_events;
create trigger before_e2ee_handshake_validation before insert on public.e2ee_handshake_events for each row execute function public.validate_e2ee_v2_event();
drop trigger if exists before_e2ee_welcome_validation on public.e2ee_welcomes;
create trigger before_e2ee_welcome_validation before insert on public.e2ee_welcomes for each row execute function public.validate_e2ee_v2_event();
insert into coiny_qa_install.applied values ('20260926130000','security_hardening_iteration','355c23d32a31f451ff1fcb19292f83ad02cede5cbd7f579eeab4ef970fd67453','c42a55a8900b3f6ae99e27fbe8db3c07251a59459365c9692efda8c9226fae3d');

-- SOURCE 20261006062312_sync_secure_chat_invites.sql sha256:cf1bb21e28e99fecb2bd761f278d70bcad11cbe25904f96084c02a8afef3477c
-- Restore the invite API expected by the client on both fresh and existing schemas.
-- This migration is self-contained so the hosted project need not replay its
-- divergent historical migration timestamps to receive the invite fix.
create extension if not exists pgcrypto with schema extensions;
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

-- Password login must not expose the account email through the Data API.
revoke all on function public.resolve_username_auth_email(text) from public, anon, authenticated;

-- Keep direct self-joins from manufacturing the admin role checked by the invite RPC.
-- A member may never grant their own account admin privileges by inserting a
-- row directly. The managed chat creation RPC still creates the owner as admin.
create or replace function public.normalize_chat_member_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
  owner_id uuid;
begin
  if actor is not null and new.profile_id = actor then
    select c.created_by into owner_id from public.chats c where c.id = new.chat_id;
    if owner_id is distinct from actor or (select c.type from public.chats c where c.id = new.chat_id) = 'personal' then
      new.role := 'member';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.normalize_chat_member_insert() from public, anon, authenticated;
drop trigger if exists before_chat_member_insert_hardening on public.chat_members;
create trigger before_chat_member_insert_hardening
  before insert on public.chat_members
  for each row execute function public.normalize_chat_member_insert();

create table if not exists public.chat_invites (
  id uuid primary key default gen_random_uuid(),
  chat_id uuid not null references public.chats(id) on delete cascade,
  token_hash bytea not null unique,
  created_by uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '7 days'),
  max_uses integer check (max_uses is null or max_uses > 0),
  uses integer not null default 0 check (uses >= 0),
  revoked_at timestamptz
);
alter table public.chat_invites enable row level security;
revoke all on public.chat_invites from anon, authenticated;

create or replace function private.create_chat_invite(p_chat_id uuid)
returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
  token text := encode(extensions.gen_random_bytes(24), 'hex');
  chat_type text;
begin
  if actor is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  select type into chat_type from public.chats c
  where c.id = p_chat_id and (c.created_by = actor or exists (
    select 1 from public.chat_members m where m.chat_id = c.id and m.profile_id = actor and m.role = 'admin'));
  if chat_type is null or chat_type not in ('group', 'channel') then
    raise exception 'Only group and channel chats can have invites' using errcode = '42501';
  end if;
  insert into public.chat_invites(chat_id, token_hash, created_by)
  values (p_chat_id, extensions.digest(token, 'sha256'), actor);
  return token;
end;
$$;

create or replace function public.create_chat_invite(p_chat_id uuid)
returns text language sql volatile security invoker set search_path = ''
as $$ select private.create_chat_invite(p_chat_id); $$;
revoke all on function private.create_chat_invite(uuid), public.create_chat_invite(uuid) from public, anon;
grant execute on function private.create_chat_invite(uuid), public.create_chat_invite(uuid) to authenticated;

-- Replace the old UUID-or-username resolver. UUIDs are deliberately rejected;
-- only an expiring token or a public username can be used.
create or replace function private.join_chat_by_invite(p_invite text)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
  clean text := btrim(regexp_replace(coalesce(p_invite, ''), '^@+', ''));
  hash bytea;
  invite public.chat_invites%rowtype;
  chat public.chats%rowtype;
  profile public.profiles%rowtype;
  allow_add boolean;
  result_id uuid;
begin
  if actor is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if clean = '' or clean ~* '^[0-9a-f]{8}-[0-9a-f-]{27}$' then
    raise exception 'Chat UUIDs are not invite links. Generate a new invite link.' using errcode = '22023';
  end if;

  hash := extensions.digest(clean, 'sha256');
  select * into invite from public.chat_invites where token_hash = hash for update;
  if found then
    if invite.revoked_at is not null or invite.expires_at <= now() or (invite.max_uses is not null and invite.uses >= invite.max_uses) then
      raise exception 'Invite link expired or revoked' using errcode = '42501';
    end if;
    select * into chat from public.chats where id = invite.chat_id;
    if chat.type not in ('group', 'channel') then raise exception 'Invalid invite target' using errcode = '42501'; end if;
    if exists (select 1 from public.chat_members where chat_id = chat.id and profile_id = actor) then
      return jsonb_build_object('chat_id', chat.id, 'type', chat.type, 'name', chat.name, 'username', chat.username, 'status', 'already_member');
    end if;
    allow_add := coalesce((chat.settings ->> 'allow_add_members')::boolean, true);
    if chat.type = 'group' and not allow_add then raise exception 'Приглашения в данную группу отключены' using errcode = '42501'; end if;
    insert into public.chat_members(chat_id, profile_id, role) values (chat.id, actor, 'member')
      on conflict (chat_id, profile_id) do nothing;
    if found then
      update public.chat_invites set uses = uses + 1 where id = invite.id;
    end if;
    return jsonb_build_object('chat_id', chat.id, 'type', chat.type, 'name', chat.name, 'username', chat.username, 'status', 'joined');
  end if;

  if clean ~* '^[0-9a-f]{48}$' then raise exception 'Invalid invite token' using errcode = 'P0002'; end if;
  select * into chat from public.chats where lower(username) = lower(clean) and type in ('group', 'channel');
  if found then
    if exists (select 1 from public.chat_members where chat_id = chat.id and profile_id = actor) then
      return jsonb_build_object('chat_id', chat.id, 'type', chat.type, 'name', chat.name, 'username', chat.username, 'status', 'already_member');
    end if;
    allow_add := coalesce((chat.settings ->> 'allow_add_members')::boolean, true);
    if chat.type = 'group' and not allow_add then raise exception 'Приглашения в данную группу отключены' using errcode = '42501'; end if;
    insert into public.chat_members(chat_id, profile_id, role) values (chat.id, actor, 'member')
      on conflict (chat_id, profile_id) do nothing;
    return jsonb_build_object('chat_id', chat.id, 'type', chat.type, 'name', chat.name, 'username', chat.username, 'status', 'joined');
  end if;
  select * into profile from public.profiles where lower(username) = lower(clean);
  if found then
    if profile.id = actor then
      result_id := public.ensure_saved_messages_chat();
      return jsonb_build_object('chat_id', result_id, 'type', 'saved', 'name', 'Избранное', 'status', 'self');
    end if;
    result_id := private.ensure_personal_chat(profile.id);
    return jsonb_build_object('chat_id', result_id, 'type', 'personal', 'name', coalesce(profile.display_name, profile.username), 'username', profile.username, 'status', 'personal_created');
  end if;
  raise exception 'Чат или профиль с никнеймом % не найден', clean using errcode = 'P0002';
end;
$$;

-- The hosted schema may not yet contain the September join RPC.
create or replace function public.join_chat_by_invite(p_invite text)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.join_chat_by_invite(p_invite); $$;
revoke all on function private.join_chat_by_invite(text), public.join_chat_by_invite(text) from public, anon;
grant execute on function private.join_chat_by_invite(text), public.join_chat_by_invite(text) to authenticated;

create index if not exists chat_invites_chat_id_idx on public.chat_invites(chat_id);
create index if not exists chat_invites_created_by_idx on public.chat_invites(created_by);
insert into coiny_qa_install.applied values ('20261006062312','sync_secure_chat_invites','cf1bb21e28e99fecb2bd761f278d70bcad11cbe25904f96084c02a8afef3477c','e99c3753f30b4da31955dd67f91ebab5b49acc0770f0cc9b34a4b82f38309590');

-- SOURCE 20261018120247_message_editing.sql sha256:ec8d9310a68e6f720a14cc62a99dc5346e898ce6f4043422ddc0c41f4d93183a
-- Version matches the migration applied to the hosted project.
alter table public.messages add column if not exists edited_at timestamptz;
alter table public.messages add column if not exists forwarded_from text check (octet_length(forwarded_from) <= 8192);
grant insert (forwarded_from) on public.messages to authenticated;
grant select (edited_at, forwarded_from) on public.messages to authenticated;

-- UPDATE also carries read receipts and reactions. Restrict content separately,
-- while retaining their existing policies and the append-only v2 guard.
create or replace function public.guard_message_content_edit()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.text is distinct from old.text or new.media is distinct from old.media
     or new.forwarded_from is distinct from old.forwarded_from
     or new.media_path is distinct from old.media_path or new.reply_to is distinct from old.reply_to then
    if (select auth.uid()) is null or old.sender_id <> (select auth.uid()) then
      raise exception 'Only the author may change message content' using errcode = '42501';
    end if;
    if old.crypto_version = 2 then
      raise exception 'V2 messages are immutable' using errcode = '42501';
    end if;
    new.edited_at := clock_timestamp();
  else
    new.edited_at := old.edited_at;
  end if;
  return new;
end;
$$;
revoke all on function public.guard_message_content_edit() from public, anon, authenticated;
create trigger guard_message_content_edit before update on public.messages
for each row execute function public.guard_message_content_edit();

create or replace function public.edit_message_text(
  p_message_id uuid, p_text text, p_expected_text text, p_expected_edited_at timestamptz default null
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare edited public.messages;
begin
  if (select auth.uid()) is null or p_text is null or length(btrim(p_text)) = 0 or octet_length(p_text) > 262144 then
    raise exception 'Invalid message edit' using errcode = '22023';
  end if;
  update public.messages set text = p_text
  where id = p_message_id and sender_id = (select auth.uid()) and crypto_version = 1
    and text is not distinct from p_expected_text
    and edited_at is not distinct from p_expected_edited_at
  returning * into edited;
  if edited.id is null then return null; end if;
  return jsonb_build_object('text', edited.text, 'edited_at', edited.edited_at);
end;
$$;
revoke all on function public.edit_message_text(uuid, text, text, timestamptz) from public, anon;
grant execute on function public.edit_message_text(uuid, text, text, timestamptz) to authenticated;
insert into coiny_qa_install.applied values ('20261018120247','message_editing','ec8d9310a68e6f720a14cc62a99dc5346e898ce6f4043422ddc0c41f4d93183a','02a48dc9af4a3a7f4f8cd0ad774e5a226e7871e8e146ac0b40f2864ef3eec9c8');

-- SOURCE 20261021183411_close_legacy_email_and_attachment_access.sql sha256:185b4285292d2f69f3776b7d99b6bb09b2d1b3847902b00da1cf3d41417edee1
-- This is deliberately self-contained: production has a different historical
-- migration timeline. Do not replay unrelated hardening/invite changes here.
-- Login already uses synthetic username addresses or an explicitly entered
-- email; the old resolver must not disclose auth.users.email to API clients.
revoke all on function public.resolve_username_auth_email(text)
  from public, anon, authenticated;

-- A mutable profile, story or newly posted URL is not evidence of ownership of
-- a private object. Modern paths are <chat>/<uploader>/<file>; legacy paths are
-- <uploader>/<file>. Keep legacy recipients working only when the recorded
-- sender actually owns that first path segment. The two shapes are separate
-- so creating a chat with an id equal to a user's id cannot expose old uploads.
drop policy if exists "Chat members read referenced attachments" on storage.objects;
create policy "Chat members read referenced attachments"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'chat-attachments'
    and (
      (
        cardinality(storage.foldername(name)) = 2
        and (storage.foldername(name))[2] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and coalesce(storage.objects.owner_id, storage.objects.owner::text) = (storage.foldername(name))[2]
        and public.is_chat_member(
          case when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            then ((storage.foldername(name))[1])::uuid
            else null::uuid
          end,
          (select auth.uid())
        )
      )
      or (
        cardinality(storage.foldername(name)) = 1
        and (
          (storage.foldername(name))[1] = (select auth.uid())::text
          or exists (
            select 1 from public.messages m
            where m.sender_id::text = (storage.foldername(storage.objects.name))[1]
              and (
                m.media_path = storage.objects.name
                or split_part(split_part(m.media, 'chat-attachments/', 2), '?', 1) = storage.objects.name
              )
              and public.is_chat_member(m.chat_id, (select auth.uid()))
          )
        )
      )
      -- Legacy public avatars may still live in this bucket. Publishing one's
      -- own upload is allowed; a forged avatar reference to another uploader
      -- must not widen object access. Verify both Storage ownership and the
      -- uploader path segment rather than trusting a mutable URL alone.
      or exists (
        select 1 from public.profiles p
        where split_part(split_part(p.avatar, 'chat-attachments/', 2), '?', 1) = storage.objects.name
          and coalesce(storage.objects.owner_id, storage.objects.owner::text) = p.id::text
          and (
            (cardinality(storage.foldername(storage.objects.name)) = 1
              and (storage.foldername(storage.objects.name))[1] = p.id::text)
            or (cardinality(storage.foldername(storage.objects.name)) = 2
              and (storage.foldername(storage.objects.name))[2] = p.id::text)
          )
      )
    )
  );

insert into coiny_qa_install.applied values ('20261021183411','close_legacy_email_and_attachment_access','185b4285292d2f69f3776b7d99b6bb09b2d1b3847902b00da1cf3d41417edee1','7882f5b89103f0eed6e86fd4cb3c91c84413db710786967584199efc43028a38');

-- SOURCE 20261021183422_constrain_membership_insert_roles.sql sha256:b33ec6e73dc5b0cca8df9cb5180640c319736c39bbc9501365ace94bc01fe116
-- INSERT is an authorization boundary too: an invitation permission allows
-- adding a member, not assigning an administrator to another account.
create or replace function public.normalize_chat_member_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
  chat_owner uuid;
  chat_type text;
begin
  -- Trusted service/migration writes have no user JWT and keep their role.
  if actor is null then return new; end if;

  if new.role = 'admin' then
    select c.created_by, c.type into chat_owner, chat_type
      from public.chats c where c.id = new.chat_id;
    if chat_type = 'personal'
       or (chat_owner is distinct from actor
           and not public.is_chat_admin(new.chat_id, actor)) then
      new.role := 'member';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.normalize_chat_member_insert()
  from public, anon, authenticated;
drop trigger if exists before_chat_member_insert_hardening on public.chat_members;
create trigger before_chat_member_insert_hardening
  before insert on public.chat_members
  for each row execute function public.normalize_chat_member_insert();

insert into coiny_qa_install.applied values ('20261021183422','constrain_membership_insert_roles','b33ec6e73dc5b0cca8df9cb5180640c319736c39bbc9501365ace94bc01fe116','8d08c85075a4152d13b938e038e6910bb5b1fa301bc74581258f7c67f58c5f3e');

-- SOURCE 20261024091714_fix_saved_messages_membership.sql sha256:d47d7cee782298ce16c49b97184c0188bd60d65d65d2ad6467c41f7878d153e2
-- Opening personal notes must not promote an existing membership.
-- Preserve legacy roles, messages and chat IDs; keep invoker RLS checks.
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
  values (saved_chat_id, caller_id, 'member')
  on conflict (chat_id, profile_id) do nothing;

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
insert into coiny_qa_install.applied values ('20261024091714','fix_saved_messages_membership','d47d7cee782298ce16c49b97184c0188bd60d65d65d2ad6467c41f7878d153e2','f64ed1c37a2898ec45f0c726306fcf3db26df3c6dc3360b7f24fce4a66d14431');

-- SOURCE 20261024182230_restore_hosted_invite_api.sql sha256:909bf67dc580a97467c1665f5cc3ca8ae9a39a4fabfc574a8177b39b5c3b8ed7
-- Restore only the missing invite API. Do not replay the older role trigger.
-- Existing profiles, messages, chats and membership permissions are preserved.
create extension if not exists pgcrypto with schema extensions;
create table if not exists public.chat_invites (
  id uuid primary key default gen_random_uuid(),
  chat_id uuid not null references public.chats(id) on delete cascade,
  token_hash bytea not null unique,
  created_by uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '7 days'),
  max_uses integer check (max_uses is null or max_uses > 0),
  uses integer not null default 0 check (uses >= 0),
  revoked_at timestamptz
);
alter table public.chat_invites enable row level security;
revoke all on public.chat_invites from anon, authenticated;

create or replace function private.create_chat_invite(p_chat_id uuid)
returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
  token text := encode(extensions.gen_random_bytes(24), 'hex');
  chat_type text;
begin
  if actor is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  select type into chat_type from public.chats c
  where c.id = p_chat_id and (c.created_by = actor or exists (
    select 1 from public.chat_members m where m.chat_id = c.id and m.profile_id = actor and m.role = 'admin'));
  if chat_type is null or chat_type not in ('group', 'channel') then
    raise exception 'Only group and channel chats can have invites' using errcode = '42501';
  end if;
  insert into public.chat_invites(chat_id, token_hash, created_by)
  values (p_chat_id, extensions.digest(token, 'sha256'), actor);
  return token;
end;
$$;

create or replace function public.create_chat_invite(p_chat_id uuid)
returns text language sql volatile security invoker set search_path = ''
as $$ select private.create_chat_invite(p_chat_id); $$;
revoke all on function private.create_chat_invite(uuid), public.create_chat_invite(uuid) from public, anon;
grant execute on function private.create_chat_invite(uuid), public.create_chat_invite(uuid) to authenticated;

-- Replace the old UUID-or-username resolver. UUIDs are deliberately rejected;
-- only an expiring token or a public username can be used.
create or replace function private.join_chat_by_invite(p_invite text)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
  clean text := btrim(regexp_replace(coalesce(p_invite, ''), '^@+', ''));
  hash bytea;
  invite public.chat_invites%rowtype;
  chat public.chats%rowtype;
  profile public.profiles%rowtype;
  allow_add boolean;
  result_id uuid;
begin
  if actor is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if clean = '' or clean ~* '^[0-9a-f]{8}-[0-9a-f-]{27}$' then
    raise exception 'Chat UUIDs are not invite links. Generate a new invite link.' using errcode = '22023';
  end if;

  hash := extensions.digest(clean, 'sha256');
  select * into invite from public.chat_invites where token_hash = hash for update;
  if found then
    if invite.revoked_at is not null or invite.expires_at <= now() or (invite.max_uses is not null and invite.uses >= invite.max_uses) then
      raise exception 'Invite link expired or revoked' using errcode = '42501';
    end if;
    select * into chat from public.chats where id = invite.chat_id;
    if chat.type not in ('group', 'channel') then raise exception 'Invalid invite target' using errcode = '42501'; end if;
    if exists (select 1 from public.chat_members where chat_id = chat.id and profile_id = actor) then
      return jsonb_build_object('chat_id', chat.id, 'type', chat.type, 'name', chat.name, 'username', chat.username, 'status', 'already_member');
    end if;
    allow_add := coalesce((chat.settings ->> 'allow_add_members')::boolean, true);
    if chat.type = 'group' and not allow_add then raise exception 'Приглашения в данную группу отключены' using errcode = '42501'; end if;
    insert into public.chat_members(chat_id, profile_id, role) values (chat.id, actor, 'member')
      on conflict (chat_id, profile_id) do nothing;
    if found then
      update public.chat_invites set uses = uses + 1 where id = invite.id;
    end if;
    return jsonb_build_object('chat_id', chat.id, 'type', chat.type, 'name', chat.name, 'username', chat.username, 'status', 'joined');
  end if;

  if clean ~* '^[0-9a-f]{48}$' then raise exception 'Invalid invite token' using errcode = 'P0002'; end if;
  select * into chat from public.chats where lower(username) = lower(clean) and type in ('group', 'channel');
  if found then
    if exists (select 1 from public.chat_members where chat_id = chat.id and profile_id = actor) then
      return jsonb_build_object('chat_id', chat.id, 'type', chat.type, 'name', chat.name, 'username', chat.username, 'status', 'already_member');
    end if;
    allow_add := coalesce((chat.settings ->> 'allow_add_members')::boolean, true);
    if chat.type = 'group' and not allow_add then raise exception 'Приглашения в данную группу отключены' using errcode = '42501'; end if;
    insert into public.chat_members(chat_id, profile_id, role) values (chat.id, actor, 'member')
      on conflict (chat_id, profile_id) do nothing;
    return jsonb_build_object('chat_id', chat.id, 'type', chat.type, 'name', chat.name, 'username', chat.username, 'status', 'joined');
  end if;
  select * into profile from public.profiles where lower(username) = lower(clean);
  if found then
    if profile.id = actor then
      result_id := public.ensure_saved_messages_chat();
      return jsonb_build_object('chat_id', result_id, 'type', 'saved', 'name', 'Избранное', 'status', 'self');
    end if;
    result_id := private.ensure_personal_chat(profile.id);
    return jsonb_build_object('chat_id', result_id, 'type', 'personal', 'name', coalesce(profile.display_name, profile.username), 'username', profile.username, 'status', 'personal_created');
  end if;
  raise exception 'Чат или профиль с никнеймом % не найден', clean using errcode = 'P0002';
end;
$$;

-- The hosted schema may not yet contain the September join RPC.
create or replace function public.join_chat_by_invite(p_invite text)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.join_chat_by_invite(p_invite); $$;
revoke all on function private.join_chat_by_invite(text), public.join_chat_by_invite(text) from public, anon;
grant execute on function private.join_chat_by_invite(text), public.join_chat_by_invite(text) to authenticated;

create index if not exists chat_invites_chat_id_idx on public.chat_invites(chat_id);
create index if not exists chat_invites_created_by_idx on public.chat_invites(created_by);

notify pgrst, 'reload schema';
insert into coiny_qa_install.applied values ('20261024182230','restore_hosted_invite_api','909bf67dc580a97467c1665f5cc3ca8ae9a39a4fabfc574a8177b39b5c3b8ed7','f1a7d44c6884597fd29b3adbcf0feb42df7c3a088286f93bd325131986290d0d');

update coiny_qa_install.state set step=5 where id=1;
commit;
