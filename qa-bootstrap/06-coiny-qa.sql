-- Isolated QA only; first verify the live project URL. Never run on production.
begin;
set local lock_timeout='5s';
set local statement_timeout='100s';
do $guard$
begin
 if not exists(select from coiny_qa_install.state where id=1 and target='__COINY_QA_PROJECT_REF__' and source='57391edb993e703565d9084afc9fb68f4a98e471' and step=5 for update) then raise exception 'Out of order, previously applied, or wrong QA installation'; end if;
 if exists(select from auth.users) then raise exception 'Bootstrap must finish before QA users are created'; end if;
end; $guard$;

-- SOURCE 20261030120000_security_scan_remediation.sql sha256:ee9b2dd15556d3818a42166f978a3ace2e2e67a8353cef1ce41aecd14ed2098b
-- Client build flags do not authorize a server-side protocol transition.
-- Keep the unfinished MLS rollout disabled until an operator enables it.
create table if not exists private.e2ee_runtime_config (
  singleton boolean primary key default true check (singleton),
  activation_enabled boolean not null default false
);
revoke all on private.e2ee_runtime_config from public, anon, authenticated;
insert into private.e2ee_runtime_config(singleton) values (true) on conflict do nothing;

revoke insert on public.e2ee_conversations from authenticated;
drop policy if exists "Members activate E2EE conversations" on public.e2ee_conversations;

create or replace function private.activate_e2ee_conversation(
  p_chat_id uuid, p_mls_group_id bytea, p_activation_epoch bigint,
  p_sender_device_id uuid, p_initial_commit bytea, p_payload_hash bytea
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  owner_id uuid;
begin
  if actor is null then
    raise exception 'Authentication is required' using errcode = '42501';
  end if;
  if not exists (select 1 from private.e2ee_runtime_config where singleton and activation_enabled) then
    raise exception 'E2EE v2 activation is disabled' using errcode = '42501';
  end if;
  select created_by into owner_id from public.chats where id = p_chat_id for update;
  if not exists (select 1 from public.chat_members where chat_id = p_chat_id and profile_id = actor) then
    raise exception 'Chat membership is required' using errcode = '42501';
  end if;
  if owner_id is distinct from actor and not exists (
    select 1 from public.chat_members where chat_id = p_chat_id and profile_id = actor and role = 'admin'
  ) then
    raise exception 'Only chat administrators can activate E2EE v2' using errcode = '42501';
  end if;
  if not exists (select 1 from public.user_devices where id = p_sender_device_id and user_id = actor and status = 'active') then
    raise exception 'An active owned device is required' using errcode = '42501';
  end if;
  insert into public.e2ee_conversations(chat_id, mls_group_id, activation_epoch, created_by)
    values (p_chat_id, p_mls_group_id, p_activation_epoch, actor);
  insert into public.e2ee_handshake_events(chat_id, epoch, sender_device_id, event_type, encrypted_payload, payload_hash)
    values (p_chat_id, p_activation_epoch, p_sender_device_id, 'commit', p_initial_commit, p_payload_hash);
end;
$$;
revoke all on function private.activate_e2ee_conversation(uuid, bytea, bigint, uuid, bytea, bytea) from public, anon;
grant execute on function private.activate_e2ee_conversation(uuid, bytea, bigint, uuid, bytea, bytea) to authenticated, service_role;

-- One server-owned posting decision for messages and attachment writes.
-- Encrypted v2 payloads expose no media metadata; do not infer their contents.
create or replace function private.can_post_to_chat(p_chat_id uuid, p_media boolean default false)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.chats c
    join public.chat_members m on m.chat_id = c.id and m.profile_id = (select auth.uid())
    where c.id = p_chat_id and (
      c.created_by = (select auth.uid()) or m.role = 'admin'
      or (c.type = 'personal')
      or (c.type = 'group' and not coalesce((c.settings ->> 'only_admins_can_post')::boolean, false))
    ) and (
      not p_media or c.type = 'personal' or c.created_by = (select auth.uid()) or m.role = 'admin'
      or coalesce((c.settings ->> 'allow_media')::boolean, true)
    )
  );
$$;
revoke all on function private.can_post_to_chat(uuid, boolean) from public, anon;
grant execute on function private.can_post_to_chat(uuid, boolean) to authenticated, service_role;

drop policy if exists "messages_insert_policy" on public.messages;
create policy "messages_insert_policy" on public.messages for insert to authenticated
  with check (sender_id = (select auth.uid()) and private.can_post_to_chat(chat_id, media is not null or media_path is not null));

-- Content edits can publish new text/media through the same table API. Keep
-- reactions/read receipts available without granting posting authority.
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
    if not private.can_post_to_chat(new.chat_id, new.media is not null or new.media_path is not null) then
      raise exception 'Chat posting permissions do not allow this edit' using errcode = '42501';
    end if;
    new.edited_at := clock_timestamp();
  else
    new.edited_at := old.edited_at;
  end if;
  return new;
end;
$$;
revoke all on function public.guard_message_content_edit() from public, anon, authenticated;

alter policy "Users upload their own chat attachments" on storage.objects
  with check (
    bucket_id = 'chat-attachments' and (storage.foldername(name))[2] = (select auth.uid())::text
    and storage.filename(name) ~* '^(msg|record)_[0-9a-f-]{36}\.(jpg|jpeg|png|gif|webp|mp4|webm|ogg|m4a|mp3|wav)$'
    and private.can_post_to_chat(((storage.foldername(name))[1])::uuid, true)
  );
alter policy "Users update their own chat attachments" on storage.objects
  using (
    bucket_id = 'chat-attachments' and (storage.foldername(name))[2] = (select auth.uid())::text
    and private.can_post_to_chat(((storage.foldername(name))[1])::uuid, true)
  )
  with check (
    bucket_id = 'chat-attachments' and (storage.foldername(name))[2] = (select auth.uid())::text
    and storage.filename(name) ~* '^(msg|record)_[0-9a-f-]{36}\.(jpg|jpeg|png|gif|webp|mp4|webm|ogg|m4a|mp3|wav)$'
    and private.can_post_to_chat(((storage.foldername(name))[1])::uuid, true)
  );

-- Count successful creations independently of mutable/deletable chat rows.
create table private.chat_creation_events (
  actor uuid not null,
  created_at timestamptz not null default statement_timestamp()
);
revoke all on private.chat_creation_events from public, anon, authenticated;
create index chat_creation_events_actor_time_idx on private.chat_creation_events(actor, created_at);
insert into private.chat_creation_events(actor, created_at)
  select created_by, created_at from public.chats
  where created_by is not null and created_at >= statement_timestamp() - interval '1 hour';

create or replace function public.enforce_chat_creation_limit()
returns trigger language plpgsql security definer set search_path = '' as $$
declare actor_id uuid := (select auth.uid()); created_count integer;
begin
  if actor_id is null then return new; end if;
  if new.created_by is distinct from actor_id then
    raise exception 'Chat owner must match the authenticated user' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(actor_id::text || ':chat-create', 0));
  delete from private.chat_creation_events e where e.actor = actor_id and e.created_at < statement_timestamp() - interval '1 hour';
  select count(*) into created_count from private.chat_creation_events e where e.actor = actor_id;
  if created_count >= 20 then
    raise exception 'Chat creation rate limit exceeded' using errcode = 'P0001';
  end if;
  new.created_at := statement_timestamp();
  insert into private.chat_creation_events(actor) values (actor_id);
  return new;
end;
$$;
revoke all on function public.enforce_chat_creation_limit() from public, anon, authenticated;

insert into coiny_qa_install.applied values ('20261030120000','security_scan_remediation','ee9b2dd15556d3818a42166f978a3ace2e2e67a8353cef1ce41aecd14ed2098b','fc523deb631a108eee0df239f42d59f1ab4c6435985f727c1791e85be81777da');

-- SOURCE 20261031055057_restore_security_remediation_dependencies.sql sha256:c5b4d7df68a8e4c7165348a3994227e516ebfa3e69439e54db39ae35be89e317
-- Some hosted installations predate the September trigger bindings. Restore
-- only the dependencies of the October remediation, without replaying older
-- membership policies over their later security fixes.
drop trigger if exists before_chat_creation_limit_hardening on public.chats;
create trigger before_chat_creation_limit_hardening
  before insert on public.chats
  for each row execute function public.enforce_chat_creation_limit();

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
create trigger before_e2ee_handshake_validation
  before insert on public.e2ee_handshake_events
  for each row execute function public.validate_e2ee_v2_event();
drop trigger if exists before_e2ee_welcome_validation on public.e2ee_welcomes;
create trigger before_e2ee_welcome_validation
  before insert on public.e2ee_welcomes
  for each row execute function public.validate_e2ee_v2_event();
insert into coiny_qa_install.applied values ('20261031055057','restore_security_remediation_dependencies','c5b4d7df68a8e4c7165348a3994227e516ebfa3e69439e54db39ae35be89e317','6b9ee387f3b3f08beedc888d8a5bff17f839c743ca2121d04f6ed41480e41848');

-- SOURCE 20261101131924_preserve_message_send_quota.sql sha256:f6410761b86b3bcd4f277017ba22232eb671f5ea7ce43d861205ffa4e2065376
-- Switch accounting atomically with respect to message inserts and deletions.
-- Ordinary reads remain available. No message or account rows are changed.
lock table public.messages in share row exclusive mode;

create table private.message_send_events (
  actor uuid not null,
  created_at timestamptz not null default clock_timestamp()
);
alter table private.message_send_events enable row level security;
revoke all on private.message_send_events from public, anon, authenticated;
create index message_send_events_actor_time_idx
  on private.message_send_events (actor, created_at);

-- Preserve the active window on upgrade. Previously deleted sends cannot be
-- reconstructed, but every accepted send after the switch has its own event.
insert into private.message_send_events (actor, created_at)
select sender_id, least(created_at, statement_timestamp())
from public.messages
where created_at >= statement_timestamp() - interval '5 minutes';

create or replace function public.enforce_message_rate_limit()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare actor uuid := (select auth.uid());
begin
  if actor is null then return new; end if;
  if new.sender_id is distinct from actor then
    raise exception 'Message sender must match the authenticated user' using errcode = '42501';
  end if;
  -- Keep the existing lock-before-row order, including Saved creation and
  -- duplicate retries. Ignored conflicts must not consume a sending slot.
  perform pg_advisory_xact_lock(hashtextextended(actor::text, 0));
  return new;
end;
$$;
revoke all on function public.enforce_message_rate_limit() from public, anon, authenticated;
drop trigger if exists before_message_rate_limit on public.messages;
create trigger before_message_rate_limit before insert on public.messages
  for each row execute function public.enforce_message_rate_limit();

create function private.record_message_send()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  actor_id uuid := (select auth.uid());
  event_time timestamptz;
  short_count bigint;
  long_count bigint;
begin
  -- Trusted imports/fixtures keep their existing bypass and chronology, while
  -- still contributing to subsequent authenticated windows as before.
  if actor_id is null then
    insert into private.message_send_events (actor, created_at)
    values (new.sender_id, least(new.created_at, clock_timestamp()));
    return null;
  end if;
  event_time := clock_timestamp();
  delete from private.message_send_events e
  where e.actor = actor_id and e.created_at < event_time - interval '5 minutes';
  select count(*) filter (where e.created_at >= event_time - interval '10 seconds'), count(*)
    into short_count, long_count
    from private.message_send_events e
    where e.actor = actor_id;
  if short_count >= 25 or long_count >= 300 then
    raise exception 'Message rate limit exceeded' using errcode = 'P0001';
  end if;
  insert into private.message_send_events (actor, created_at) values (actor_id, event_time);
  return null;
end;
$$;
revoke all on function private.record_message_send() from public, anon, authenticated;
create trigger after_message_send_accounting after insert on public.messages
  for each row execute function private.record_message_send();

insert into coiny_qa_install.applied values ('20261101131924','preserve_message_send_quota','f6410761b86b3bcd4f277017ba22232eb671f5ea7ce43d861205ffa4e2065376','8e576b6ab61f84fcac64ac4c70e2d18d5371afa109ffae874c5e2c7eeb9c9ddd');

-- SOURCE 20261101132326_align_attachment_media_formats.sql sha256:3889a7463d048e483e937560633bb25bdbb78f1d6204f1d96461099b3c791ce8
-- Align accepted filenames with the existing client and bucket MIME allowlists.
alter policy "Users upload their own chat attachments" on storage.objects
  with check (
    bucket_id = 'chat-attachments' and (storage.foldername(name))[2] = (select auth.uid())::text
    and storage.filename(name) ~* '^(msg|record)_[0-9a-f-]{36}\.(jpg|jpeg|png|gif|webp|avif|mp4|webm|ogg|ogv|m4a|mp3|wav|aac|flac)$'
    and private.can_post_to_chat(((storage.foldername(name))[1])::uuid, true)
  );
alter policy "Users update their own chat attachments" on storage.objects
  using (
    bucket_id = 'chat-attachments' and (storage.foldername(name))[2] = (select auth.uid())::text
    and private.can_post_to_chat(((storage.foldername(name))[1])::uuid, true)
  )
  with check (
    bucket_id = 'chat-attachments' and (storage.foldername(name))[2] = (select auth.uid())::text
    and storage.filename(name) ~* '^(msg|record)_[0-9a-f-]{36}\.(jpg|jpeg|png|gif|webp|avif|mp4|webm|ogg|ogv|m4a|mp3|wav|aac|flac)$'
    and private.can_post_to_chat(((storage.foldername(name))[1])::uuid, true)
  );


insert into coiny_qa_install.applied values ('20261101132326','align_attachment_media_formats','3889a7463d048e483e937560633bb25bdbb78f1d6204f1d96461099b3c791ce8','6d4534829fb5e7602b4bfa492c2cddbd0440de45dc64b280c4e097088e11efc1');

-- SOURCE 20261101165228_serialize_media_attempt_quotas.sql sha256:e5158a2486d77350b13c063def3ed7c25cb7f9e67edc3715de906a21598d42a9
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create or replace function private.consume_media_upload_quota(p_user_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $function$
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text || ':media-upload-quota', 0));
  delete from private.media_upload_attempts
  where user_id = p_user_id and attempted_at < clock_timestamp() - interval '1 hour';
  delete from private.media_upload_attempts where ctid in (
    select ctid from private.media_upload_attempts
    where attempted_at < clock_timestamp() - interval '1 hour'
    limit 100 for update skip locked
  );
  if (select count(*) from private.media_upload_attempts
      where user_id = p_user_id and attempted_at >= clock_timestamp() - interval '1 minute') >= 20 then
    return false;
  end if;
  insert into private.media_upload_attempts (user_id) values (p_user_id);
  return true;
end;
$function$;

create or replace function private.consume_sticker_import_quota(p_user_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $function$
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text || ':sticker-import-quota', 0));
  delete from private.sticker_import_attempts
  where user_id = p_user_id and attempted_at < clock_timestamp() - interval '1 hour';
  delete from private.sticker_import_attempts where ctid in (
    select ctid from private.sticker_import_attempts
    where attempted_at < clock_timestamp() - interval '1 hour'
    limit 100 for update skip locked
  );
  if (select count(*) from private.sticker_import_attempts
      where user_id = p_user_id and attempted_at >= clock_timestamp() - interval '10 minutes') >= 5 then
    return false;
  end if;
  insert into private.sticker_import_attempts (user_id) values (p_user_id);
  return true;
end;
$function$;

insert into coiny_qa_install.applied values ('20261101165228','serialize_media_attempt_quotas','e5158a2486d77350b13c063def3ed7c25cb7f9e67edc3715de906a21598d42a9','1e945e46915d9949874f471114e04773df4843ebac4e61599a1bfb612ea30c90');

-- SOURCE 20261101165817_preserve_attachment_upload_quota.sql sha256:dd7f18acda990d7be12f14be8d0ea1ddef08aea1f5c1bf83e78b4583e0f989ab
set local lock_timeout = '5s';
set local statement_timeout = '30s';

-- Keep the active window while switching accounting atomically. Deleted
-- historical objects cannot be reconstructed.
lock table storage.objects in share row exclusive mode;

create table private.attachment_upload_events (
  actor uuid not null,
  created_at timestamptz not null default clock_timestamp()
);
alter table private.attachment_upload_events enable row level security;
revoke all on private.attachment_upload_events from public, anon, authenticated;
create index attachment_upload_events_actor_time_idx on private.attachment_upload_events(actor, created_at);
create index attachment_upload_events_time_idx on private.attachment_upload_events(created_at);

insert into private.attachment_upload_events(actor, created_at)
select split_part(name, '/', 2)::uuid, least(created_at, clock_timestamp())
from storage.objects
where bucket_id = 'chat-attachments'
  and split_part(name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  and created_at >= clock_timestamp() - interval '24 hours';

-- Leave size validation in place, but count only completed row operations.
create or replace function public.enforce_chat_attachment_quota()
returns trigger language plpgsql security definer set search_path = '' as $$
declare object_size bigint := coalesce((new.metadata ->> 'size')::bigint, 0);
begin
  if new.bucket_id = 'chat-attachments' and (select auth.uid()) is not null
     and (object_size < 0 or object_size > 52428800) then
    raise exception 'Attachment is too large' using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke all on function public.enforce_chat_attachment_quota() from public, anon, authenticated;

create function private.record_attachment_upload()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  actor_id uuid;
  path_actor text := split_part(new.name, '/', 2);
  event_time timestamptz;
begin
  if new.bucket_id <> 'chat-attachments' then return null; end if;
  if tg_op = 'UPDATE' and old.bucket_id = new.bucket_id
     and (new.version is not distinct from old.version or old.name is distinct from new.name) then
    return null;
  end if;
  if path_actor !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return null; end if;
  actor_id := path_actor::uuid;
  -- Storage commits as service_role after an RLS preflight; owner_id carries
  -- the uploader there. Skip unrelated trusted imports with no matching owner.
  if (select auth.uid()) is distinct from actor_id and new.owner_id is distinct from actor_id::text then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended(actor_id::text || ':attachment-upload', 0));
  event_time := clock_timestamp();
  delete from private.attachment_upload_events where attachment_upload_events.actor = actor_id
    and created_at < event_time - interval '24 hours';
  delete from private.attachment_upload_events where ctid in (
    select ctid from private.attachment_upload_events where created_at < event_time - interval '24 hours'
    limit 100 for update skip locked
  );
  if (select count(*) from private.attachment_upload_events e where e.actor = actor_id) >= 200 then
    raise exception 'Attachment upload quota exceeded' using errcode = 'P0001';
  end if;
  insert into private.attachment_upload_events(actor, created_at) values (actor_id, event_time);
  return null;
end;
$$;
revoke all on function private.record_attachment_upload() from public, anon, authenticated;
create trigger after_attachment_upload_insert after insert on storage.objects
  for each row execute function private.record_attachment_upload();
create trigger after_attachment_upload_update after update on storage.objects
  for each row execute function private.record_attachment_upload();

insert into coiny_qa_install.applied values ('20261101165817','preserve_attachment_upload_quota','dd7f18acda990d7be12f14be8d0ea1ddef08aea1f5c1bf83e78b4583e0f989ab','9873805b3ee295133c7270dd3e3600472001a54c4d86f71791041e9d9020b38e');

-- SOURCE 20261103044330_web_push_notifications.sql sha256:dc25b49285ce3834cbec47e7803a2c2f0ab5af11527547947d0972592d705b97
-- Subscription endpoints and encryption keys are private delivery credentials.
create table private.web_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  updated_at timestamptz not null default now()
);
create index web_push_subscriptions_owner_idx on private.web_push_subscriptions(owner_id);
alter table private.web_push_subscriptions enable row level security;
revoke all on private.web_push_subscriptions from public, anon, authenticated;

create function public.register_web_push_subscription(p_owner_id uuid, p_endpoint text, p_p256dh text, p_auth text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  subscription_id uuid;
begin
  if actor is null or actor is distinct from p_owner_id then raise exception 'Notification account changed' using errcode = '42501'; end if;
  if p_endpoint is null or octet_length(p_endpoint) > 2048
    or p_endpoint !~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)/[^[:space:]#]+$'
    or p_p256dh is null or p_p256dh !~ '^[A-Za-z0-9_-]{87}$'
    or p_auth is null or p_auth !~ '^[A-Za-z0-9_-]{22}$' then
    raise exception 'Invalid push subscription' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(actor::text, 7431));
  delete from private.web_push_subscriptions where owner_id = actor and updated_at <= now() - interval '90 days';
  if not exists (select 1 from private.web_push_subscriptions where endpoint = p_endpoint and owner_id = actor)
    and (select count(*) from private.web_push_subscriptions where owner_id = actor) >= 10 then
    raise exception 'Too many push subscriptions' using errcode = '54000';
  end if;
  insert into private.web_push_subscriptions as stored(owner_id, endpoint, p256dh, auth)
    values(actor, p_endpoint, p_p256dh, p_auth)
    on conflict(endpoint) do update set p256dh = excluded.p256dh, auth = excluded.auth, updated_at = now()
      where stored.owner_id = actor
    returning id into subscription_id;
  if subscription_id is null then raise exception 'Subscription belongs to another account' using errcode = '42501'; end if;
  return subscription_id;
end;
$$;

create function public.remove_web_push_subscription(p_endpoint text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  delete from private.web_push_subscriptions where owner_id = auth.uid() and endpoint = p_endpoint;
end;
$$;

-- Only the dispatcher can enumerate subscriptions. Re-check membership and reads
-- at delivery time so a delayed webhook cannot notify a former member.
create function public.get_message_push_recipients(p_message_id uuid, p_after uuid default null)
returns table(id uuid, owner_id uuid, endpoint text, p256dh text, auth text)
language sql stable security definer set search_path = '' as $$
  select s.id, s.owner_id, s.endpoint, s.p256dh, s.auth
  from public.messages m
  join public.chat_members member on member.chat_id = m.chat_id
  join private.web_push_subscriptions s on s.owner_id = member.profile_id
  where m.id = p_message_id and m.sender_id <> s.owner_id
    and coalesce(member.notifications, true)
    and m.created_at > now() - interval '5 minutes'
    and s.updated_at > now() - interval '90 days'
    and (p_after is null or s.id > p_after)
    and not exists (select 1 from public.message_reads r where r.message_id = m.id and r.profile_id = s.owner_id)
  order by s.id limit 100;
$$;

create function public.delete_expired_push_subscription(p_id uuid)
returns void language sql security definer set search_path = '' as $$
  delete from private.web_push_subscriptions where id = p_id;
$$;

revoke all on function public.register_web_push_subscription(uuid,text,text,text), public.remove_web_push_subscription(text),
  public.get_message_push_recipients(uuid,uuid), public.delete_expired_push_subscription(uuid) from public, anon, authenticated;
grant execute on function public.register_web_push_subscription(uuid,text,text,text), public.remove_web_push_subscription(text) to authenticated;
grant execute on function public.get_message_push_recipients(uuid,uuid), public.delete_expired_push_subscription(uuid) to service_role;

create function private.notify_web_push_message()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  push_url text;
  webhook_secret text;
begin
  select decrypted_secret into push_url from vault.decrypted_secrets where name = 'coiny_push_url' order by created_at desc limit 1;
  select decrypted_secret into webhook_secret from vault.decrypted_secrets where name = 'coiny_push_webhook_secret' order by created_at desc limit 1;
  -- Optional until the Edge Function and VAPID keys have been configured.
  if push_url is null or webhook_secret is null then return new; end if;
  if push_url !~ '^https://[a-z0-9]+\.supabase\.co/functions/v1/send-web-push$' then return new; end if;
  perform net.http_post(url := push_url,
    headers := jsonb_build_object('Content-Type','application/json','x-push-secret',webhook_secret),
    body := jsonb_build_object('messageId',new.id), timeout_milliseconds := 10000);
  return new;
exception when others then
  -- An optional notification transport must not roll back a delivered message.
  raise warning 'Web push enqueue failed';
  return new;
end;
$$;
revoke all on function private.notify_web_push_message() from public, anon, authenticated;
create trigger notify_web_push_message after insert on public.messages
for each row execute function private.notify_web_push_message();
-- QA overlay: keep code and grants, disable optional web push.
alter table public.messages disable trigger notify_web_push_message;
insert into coiny_qa_install.applied values ('20261103044330','web_push_notifications','dc25b49285ce3834cbec47e7803a2c2f0ab5af11527547947d0972592d705b97','7d6e711d6472fe38da0f6e895954b50660bf54849cfc938f76db8504e025c1e3');

-- SOURCE 20261221000001_chat_management_and_reply_deletion.sql sha256:1e026b482f47d90e440be77111bcfed283e68e7cec2add8833a330f69bccab58
-- Preserve replies when the referenced v1 message is deleted, and keep personal
-- sidebar visibility separate from membership/authorization.
create or replace function public.guard_message_content_edit()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  -- PostgreSQL's reply FK performs a nested UPDATE solely to clear a deleted
  -- parent pointer. No client UPDATE may enter this narrowly scoped branch.
  if pg_trigger_depth() > 1
     and old.reply_to is not null and new.reply_to is null
     and (to_jsonb(new) - 'reply_to') = (to_jsonb(old) - 'reply_to')
     and not exists (select 1 from public.messages where id = old.reply_to) then
    return new;
  end if;
  if new.text is distinct from old.text or new.media is distinct from old.media
     or new.forwarded_from is distinct from old.forwarded_from
     or new.media_path is distinct from old.media_path or new.reply_to is distinct from old.reply_to then
    if (select auth.uid()) is null or old.sender_id <> (select auth.uid()) then
      raise exception 'Only the author may change message content' using errcode = '42501';
    end if;
    if old.crypto_version = 2 then
      raise exception 'V2 messages are immutable' using errcode = '42501';
    end if;
    if not private.can_post_to_chat(new.chat_id, new.media is not null or new.media_path is not null) then
      raise exception 'Chat posting permissions do not allow this edit' using errcode = '42501';
    end if;
    new.edited_at := clock_timestamp();
  else
    new.edited_at := old.edited_at;
  end if;
  return new;
end;
$$;
revoke all on function public.guard_message_content_edit() from public, anon, authenticated;

create or replace function public.validate_message_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  -- PostgreSQL's reply FK performs a nested UPDATE solely to clear a deleted
  -- parent pointer. No client UPDATE may enter this narrowly scoped branch.
  if pg_trigger_depth() > 1
     and old.reply_to is not null and new.reply_to is null
     and (to_jsonb(new) - 'reply_to') = (to_jsonb(old) - 'reply_to')
     and not exists (select 1 from public.messages where id = old.reply_to) then
    return new;
  end if;
  if new.id is distinct from old.id
     or new.chat_id is distinct from old.chat_id
     or new.sender_id is distinct from old.sender_id
     or new.created_at is distinct from old.created_at then
    raise exception 'Message identity and routing fields are immutable'
      using errcode = '42501';
  end if;

  if new.reactions is distinct from old.reactions
     and current_setting('coiny.reaction_rpc', true) is distinct from '1' then
    raise exception 'Reactions may only be changed via toggle_message_reaction'
      using errcode = '42501';
  end if;

  if (select auth.uid()) is distinct from old.sender_id then
    -- Non-senders may: set read=true (receipts). Content remains sender-only.
    -- Reactions are handled above via RPC GUC.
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
revoke all on function public.validate_message_update() from public, anon, authenticated;

create index if not exists messages_reply_to_idx on public.messages(reply_to)
  where reply_to is not null;

-- Invoker rights preserve the existing sender-only DELETE policy. Separately
-- treating an already-removed message as success keeps client retries idempotent.
create or replace function public.remove_chat_message(p_message_id uuid)
returns void language sql volatile security invoker set search_path = ''
as $$
  delete from public.messages
    where id = p_message_id and sender_id = (select auth.uid());
$$;
revoke all on function public.remove_chat_message(uuid) from public, anon;
grant execute on function public.remove_chat_message(uuid) to authenticated;

create table private.hidden_personal_chats (
  chat_id uuid not null,
  profile_id uuid not null,
  hidden_at timestamptz not null default clock_timestamp(),
  primary key (profile_id, chat_id),
  foreign key (chat_id, profile_id)
    references public.chat_members(chat_id, profile_id) on delete cascade
);
alter table private.hidden_personal_chats enable row level security;
revoke all on private.hidden_personal_chats from public, anon, authenticated;
create index hidden_personal_chats_membership_idx on private.hidden_personal_chats(chat_id, profile_id);

-- A new message restores the sidebar entry permanently, even if the new
-- message is subsequently deleted. This changes presentation only.
create or replace function private.restore_hidden_personal_chat_on_message()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  delete from private.hidden_personal_chats where chat_id = new.chat_id;
  return new;
end;
$$;
revoke all on function private.restore_hidden_personal_chat_on_message() from public, anon, authenticated;
create trigger restore_hidden_personal_chat_on_message after insert on public.messages
  for each row execute function private.restore_hidden_personal_chat_on_message();

create or replace function private.set_personal_chat_hidden(p_chat_id uuid, p_hidden boolean)
returns void language plpgsql volatile security definer set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
begin
  if actor is null or not exists (
    select 1 from public.chats c
    join public.chat_members own on own.chat_id = c.id and own.profile_id = actor
    where c.id = p_chat_id and c.type = 'personal'
      and exists (select 1 from public.chat_members peer where peer.chat_id = c.id and peer.profile_id <> actor)
  ) then
    raise exception 'Personal chat membership required' using errcode = '42501';
  end if;
  if p_hidden then
    insert into private.hidden_personal_chats(chat_id, profile_id)
    values (p_chat_id, actor)
    on conflict (profile_id, chat_id) do update set hidden_at = excluded.hidden_at;
  else
    delete from private.hidden_personal_chats where chat_id = p_chat_id and profile_id = actor;
  end if;
end;
$$;

create or replace function private.get_hidden_personal_chats()
returns table(chat_id uuid, hidden_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select chat_id, hidden_at from private.hidden_personal_chats
  where profile_id = (select auth.uid());
$$;

create or replace function public.set_personal_chat_hidden(p_chat_id uuid, p_hidden boolean)
returns void language sql volatile security invoker set search_path = ''
as $$ select private.set_personal_chat_hidden(p_chat_id, p_hidden); $$;

create or replace function public.get_hidden_personal_chats()
returns table(chat_id uuid, hidden_at timestamptz)
language sql stable security invoker set search_path = ''
as $$ select * from private.get_hidden_personal_chats(); $$;

revoke all on function private.set_personal_chat_hidden(uuid, boolean), public.set_personal_chat_hidden(uuid, boolean),
  private.get_hidden_personal_chats(), public.get_hidden_personal_chats() from public, anon;
grant execute on function private.set_personal_chat_hidden(uuid, boolean), public.set_personal_chat_hidden(uuid, boolean),
  private.get_hidden_personal_chats(), public.get_hidden_personal_chats() to authenticated;

create table private.chat_member_blocks (
  chat_id uuid not null references public.chats(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key(chat_id, profile_id)
);
alter table private.chat_member_blocks enable row level security;
revoke all on private.chat_member_blocks from public, anon, authenticated;
create index chat_member_blocks_profile_idx on private.chat_member_blocks(profile_id);

-- All join paths (token, public handle, direct invite) write this table; put
-- the rule here instead of relying on the menu or only one join endpoint.
create or replace function private.reject_blocked_membership()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('coiny-member:' || new.chat_id::text || ':' || new.profile_id::text, 0));
  if exists (select 1 from private.chat_member_blocks where chat_id = new.chat_id and profile_id = new.profile_id) then
    raise exception 'Доступ к чату ограничен администратором.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function private.reject_blocked_membership() from public, anon, authenticated;
create trigger reject_blocked_membership before insert on public.chat_members
  for each row execute function private.reject_blocked_membership();

create or replace function private.remove_chat_member(p_chat_id uuid, p_profile_id uuid, p_block_rejoin boolean)
returns boolean language plpgsql volatile security definer set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
  owner_id uuid;
  target_role text;
begin
  if actor is null or p_profile_id is null or actor = p_profile_id then
    raise exception 'Cannot manage this membership' using errcode = '42501';
  end if;
  select c.created_by into owner_id from public.chats c
    where c.id = p_chat_id and c.type in ('group', 'channel');
  if not found or p_profile_id = owner_id or (actor is distinct from owner_id and not exists (
    select 1 from public.chat_members where chat_id = p_chat_id and profile_id = actor and role = 'admin' for share
  )) then
    raise exception 'Chat owner or admin required' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('coiny-member:' || p_chat_id::text || ':' || p_profile_id::text, 0));
  select role into target_role from public.chat_members where chat_id = p_chat_id and profile_id = p_profile_id for update;
  if not found then return false; end if;
  if target_role = 'admin' and actor is distinct from owner_id then
    raise exception 'Only the owner can remove an admin' using errcode = '42501';
  end if;
  if p_block_rejoin then
    insert into private.chat_member_blocks(chat_id, profile_id) values (p_chat_id, p_profile_id) on conflict do nothing;
  end if;
  delete from public.chat_members where chat_id = p_chat_id and profile_id = p_profile_id;
  return found;
end;
$$;

create or replace function private.restore_chat_member_access(p_chat_id uuid, p_profile_id uuid)
returns boolean language plpgsql volatile security definer set search_path = ''
as $$
begin
  if (select auth.uid()) is null or not exists (
    select 1 from public.chats c where c.id = p_chat_id and c.type in ('group', 'channel') and c.created_by = (select auth.uid())
  ) then
    raise exception 'Only the owner can restore chat access' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('coiny-member:' || p_chat_id::text || ':' || p_profile_id::text, 0));
  delete from private.chat_member_blocks where chat_id = p_chat_id and profile_id = p_profile_id;
  return found;
end;
$$;

create or replace function public.remove_chat_member(p_chat_id uuid, p_profile_id uuid, p_block_rejoin boolean default false)
returns boolean language sql volatile security invoker set search_path = ''
as $$ select private.remove_chat_member(p_chat_id, p_profile_id, p_block_rejoin); $$;

create or replace function public.restore_chat_member_access(p_chat_id uuid, p_profile_id uuid)
returns boolean language sql volatile security invoker set search_path = ''
as $$ select private.restore_chat_member_access(p_chat_id, p_profile_id); $$;

revoke all on function private.remove_chat_member(uuid, uuid, boolean), public.remove_chat_member(uuid, uuid, boolean),
  private.restore_chat_member_access(uuid, uuid), public.restore_chat_member_access(uuid, uuid) from public, anon;
grant execute on function private.remove_chat_member(uuid, uuid, boolean), public.remove_chat_member(uuid, uuid, boolean),
  private.restore_chat_member_access(uuid, uuid), public.restore_chat_member_access(uuid, uuid) to authenticated;

-- Serialize invite creation, revocation and rotation for a chat. Existing join
-- redemption holds its own invite row lock and sees the committed revocation.
create or replace function private.lock_chat_invite_management(p_chat_id uuid)
returns uuid language plpgsql volatile security definer set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
begin
  if actor is null or p_chat_id is null then
    raise exception 'Authentication and chat required' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('coiny-invite:' || p_chat_id::text, 0));
  if not exists (
    select 1 from public.chats c where c.id = p_chat_id and c.type in ('group', 'channel')
      and (c.created_by = actor or exists (
        select 1 from public.chat_members m where m.chat_id = c.id and m.profile_id = actor and m.role = 'admin' for share
      ))
  ) then
    raise exception 'Only group and channel chats can have invites' using errcode = '42501';
  end if;
  return actor;
end;
$$;
revoke all on function private.lock_chat_invite_management(uuid) from public, anon, authenticated;

create or replace function private.create_chat_invite(p_chat_id uuid)
returns text language plpgsql volatile security definer set search_path = ''
as $$
declare
  actor uuid := private.lock_chat_invite_management(p_chat_id);
  token text := encode(extensions.gen_random_bytes(24), 'hex');
begin
  insert into public.chat_invites(chat_id, token_hash, created_by)
  values (p_chat_id, extensions.digest(token, 'sha256'), actor);
  return token;
end;
$$;

create or replace function private.revoke_chat_invites(p_chat_id uuid)
returns integer language plpgsql volatile security definer set search_path = ''
as $$
declare
  affected integer;
begin
  perform private.lock_chat_invite_management(p_chat_id);
  update public.chat_invites set revoked_at = clock_timestamp()
    where chat_id = p_chat_id and revoked_at is null and expires_at > now();
  get diagnostics affected = row_count;
  return affected;
end;
$$;

create or replace function private.rotate_chat_invite(p_chat_id uuid)
returns text language plpgsql volatile security definer set search_path = ''
as $$
begin
  perform private.revoke_chat_invites(p_chat_id);
  return private.create_chat_invite(p_chat_id);
end;
$$;

create or replace function public.revoke_chat_invites(p_chat_id uuid)
returns integer language sql volatile security invoker set search_path = ''
as $$ select private.revoke_chat_invites(p_chat_id); $$;

create or replace function public.rotate_chat_invite(p_chat_id uuid)
returns text language sql volatile security invoker set search_path = ''
as $$ select private.rotate_chat_invite(p_chat_id); $$;

revoke all on function private.revoke_chat_invites(uuid), public.revoke_chat_invites(uuid),
  private.rotate_chat_invite(uuid), public.rotate_chat_invite(uuid) from public, anon;
grant execute on function private.revoke_chat_invites(uuid), public.revoke_chat_invites(uuid),
  private.rotate_chat_invite(uuid), public.rotate_chat_invite(uuid) to authenticated;

notify pgrst, 'reload schema';
insert into coiny_qa_install.applied values ('20261221000001','chat_management_and_reply_deletion','1e026b482f47d90e440be77111bcfed283e68e7cec2add8833a330f69bccab58','4dd01726d7e5ea7ed4e514c3cbbb7960b45679317c7dd7eec5139326fbcd8736');

-- SOURCE 20261221000002_group_call_media_presence.sql sha256:598b7979a680902b1926ca8ac3659ab6221788215d1babf747bd7466b0628975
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
insert into coiny_qa_install.applied values ('20261221000002','group_call_media_presence','598b7979a680902b1926ca8ac3659ab6221788215d1babf747bd7466b0628975','e1c50a091acca40b2461214f2562ba5ee4d63ab1654f0354ece77f32a3972baf');

update coiny_qa_install.state set step=6 where id=1;
commit;
