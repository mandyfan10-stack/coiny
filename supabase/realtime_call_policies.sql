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
