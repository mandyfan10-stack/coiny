-- Preserve replies when the referenced v1 message is deleted, and keep personal
-- sidebar visibility separate from membership/authorization.
begin;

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
commit;
