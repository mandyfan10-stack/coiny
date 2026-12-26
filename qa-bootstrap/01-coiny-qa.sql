-- Isolated QA only; first verify the live project URL. Never run on production.
begin;
set local lock_timeout='5s';
set local statement_timeout='100s';
do $pristine$
declare resolved text := nullif(current_setting('app.settings.supabase_url',true),'');
begin
 if resolved is not null and rtrim(resolved,'/') <> 'https://__COINY_QA_PROJECT_REF__.supabase.co' then raise exception 'Wrong project URL. Aborting'; end if;
 if to_regnamespace('coiny_qa_install') is not null
 or exists(select from pg_class c join pg_namespace n on n.oid=c.relnamespace
           where n.nspname in ('public','private') and c.relkind in ('r','p','m','f','v','S')
             and not exists(select from pg_depend d where d.classid='pg_class'::regclass and d.objid=c.oid and d.deptype='e'))
 or exists(select from auth.users) or exists(select from storage.buckets) then
 raise exception 'QA bootstrap requires a pristine dedicated database'; end if;
 if not exists(select from pg_publication where pubname='supabase_realtime') then raise exception 'Supabase realtime publication missing'; end if;
end; $pristine$;
create schema coiny_qa_install;
revoke all on schema coiny_qa_install from public,anon,authenticated,service_role;
create table coiny_qa_install.state(id integer primary key check(id=1), target text not null, source text not null, step int not null);
revoke all on coiny_qa_install.state from public,anon,authenticated,service_role;
create table coiny_qa_install.applied(version text primary key, name text not null, source_hash text not null, applied_hash text not null);
revoke all on coiny_qa_install.applied from public,anon,authenticated,service_role;
insert into coiny_qa_install.state values (1,'__COINY_QA_PROJECT_REF__','57391edb993e703565d9084afc9fb68f4a98e471',0);
create extension if not exists pgcrypto with schema extensions;
do $guard$
begin
 if not exists(select from coiny_qa_install.state where id=1 and target='__COINY_QA_PROJECT_REF__' and source='57391edb993e703565d9084afc9fb68f4a98e471' and step=0 for update) then raise exception 'Out of order, previously applied, or wrong QA installation'; end if;
 if exists(select from auth.users) then raise exception 'Bootstrap must finish before QA users are created'; end if;
end; $guard$;

-- SOURCE 20260704000000_initial_schema.sql sha256:83203bc98015042eecf3026902797489bdd91492c870719a96d5e05b31157f81
-- Historical bootstrap captured before the first incremental migration.
-- Keep changes after this point in timestamped migrations; do not edit deployed history.

-- Скрипт создания структуры базы данных для Telegram Clone в Supabase
-- Скопируйте этот код и запустите его в разделе SQL Editor панели управления Supabase.

-- ==========================================
-- 1. Создание всех таблиц
-- ==========================================

-- 1.1 Таблица профилей пользователей
create table public.profiles (
  id uuid primary key, -- Для пользователей совпадает с auth.users.id, для ботов - фиксированные UUID
  username text unique not null,
  display_name text,
  avatar text default '⚡',
  avatar_color text default 'linear-gradient(135deg, #12c2e9 0%, #c471ed 50%, #f64f59 100%)',
  bio text default '',
  theme text default 'telegram-blue',
  wallpaper text default 'classic',
  last_seen timestamp with time zone default now(),
  public_key text,
  has_e2ee boolean default false
);

-- 1.2 Таблица чатов (диалоги, группы, каналы)
create table public.chats (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  type text check (type in ('personal', 'group', 'channel')) not null,
  avatar text default '👥',
  avatar_color text default 'linear-gradient(135deg, #a1c4fd 0%, #c2e9fb 100%)',
  bio text,
  username text unique,
  created_at timestamp with time zone default now(),
  created_by uuid references public.profiles(id) on delete set null,
  settings jsonb default '{"only_admins_can_post": false, "allow_media": true, "allow_add_members": true, "allow_pin_messages": true}'::jsonb
);

-- 1.3 Связующая таблица участников чата
create table public.chat_members (
  chat_id uuid references public.chats(id) on delete cascade,
  profile_id uuid references public.profiles(id) on delete cascade,
  joined_at timestamp with time zone default now(),
  notifications boolean default true,
  pinned boolean default false,
  role text default 'member' check (role in ('member', 'admin')),
  primary key (chat_id, profile_id)
);

-- 1.4 Таблица сообщений
create table public.messages (
  id uuid primary key default gen_random_uuid(),
  chat_id uuid references public.chats(id) on delete cascade not null,
  sender_id uuid references public.profiles(id) on delete cascade not null,
  text text not null,
  media text,
  reply_to uuid references public.messages(id) on delete set null,
  read boolean default false, -- Legacy read status for simple chats
  created_at timestamp with time zone default now(),
  reactions jsonb default '[]'::jsonb
);

-- 1.5 Таблица приватных ключей пользователей (E2EE резервные копии)
create table public.user_private_keys (
  id uuid primary key references public.profiles(id) on delete cascade,
  encrypted_private_key text not null,
  created_at timestamp with time zone default now()
);

-- 1.6 Таблица отслеживания прочтений сообщений
create table public.message_reads (
  message_id uuid references public.messages(id) on delete cascade,
  profile_id uuid references public.profiles(id) on delete cascade,
  read_at timestamp with time zone default now(),
  primary key (message_id, profile_id)
);

-- ==========================================
-- 2. Включение Row Level Security (RLS)
-- ==========================================
alter table public.profiles enable row level security;
alter table public.chats enable row level security;
alter table public.chat_members enable row level security;
alter table public.messages enable row level security;
alter table public.user_private_keys enable row level security;
alter table public.message_reads enable row level security;

-- ==========================================
-- 2.5 Хелпер-функции безопасности (для обхода рекурсии в политиках)
-- ==========================================

-- Проверяет, является ли пользователь участником чата
create or replace function public.is_chat_member(chat_id uuid, user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  return exists (
    select 1 from public.chat_members
    where chat_members.chat_id = $1 and chat_members.profile_id = $2
  );
end;
$$;

-- Проверяет, является ли пользователь администратором чата
create or replace function public.is_chat_admin(chat_id uuid, user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  return exists (
    select 1 from public.chat_members
    where chat_members.chat_id = $1 and chat_members.profile_id = $2 and chat_members.role = 'admin'
  );
end;
$$;

-- Валидация изменений в сообщении (позволяет изменять только реакции пользователям, отличным от автора)
create or replace function public.validate_message_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Автор сообщения может обновлять любые поля
  if auth.uid() = old.sender_id then
    return new;
  end if;

  -- Другие участники чата могут обновлять ТОЛЬКО реакции
  if new.id != old.id or
     new.chat_id != old.chat_id or
     new.sender_id != old.sender_id or
     new.text != old.text or
     coalesce(new.media, '') != coalesce(old.media, '') or
     coalesce(new.reply_to, '00000000-0000-0000-0000-000000000000'::uuid) != coalesce(old.reply_to, '00000000-0000-0000-0000-000000000000'::uuid) or
     new.created_at != old.created_at or
     new.read != old.read
  then
    raise exception 'У вас нет прав на редактирование контента этого сообщения';
  end if;

  return new;
end;
$$;

-- Навешивание триггера валидации изменений сообщений
drop trigger if exists on_message_updated on public.messages;
create trigger on_message_updated
  before update on public.messages
  for each row execute procedure public.validate_message_update();


-- ==========================================
-- 3. Политики безопасности (Policies)
-- ==========================================

-- 3.1 Политики для profiles
create policy "Профили видны всем авторизованным пользователям"
  on public.profiles for select
  to authenticated
  using (true);

create policy "Пользователи могут обновлять свой собственный профиль"
  on public.profiles for update
  to authenticated
  using (auth.uid() = id);

-- 3.2 Политики для user_private_keys (E2EE приватный ключ доступен только владельцу)
create policy "Пользователи могут видеть только свои приватные ключи"
  on public.user_private_keys for select
  to authenticated
  using (auth.uid() = id);

create policy "Пользователи могут добавлять свои приватные ключи"
  on public.user_private_keys for insert
  to authenticated
  with check (auth.uid() = id);

create policy "Пользователи могут обновлять свои приватные ключи"
  on public.user_private_keys for update
  to authenticated
  using (auth.uid() = id);

-- 3.3 Политики для chats
create policy "Чаты видны их участникам"
  on public.chats for select
  to authenticated
  using (
    (created_by = auth.uid()) or
    public.is_chat_member(id, auth.uid()) or
    type = 'channel'
  );

create policy "Пользователи могут создавать только свои чаты"
  on public.chats for insert
  to authenticated
  with check (created_by = auth.uid());

create policy "Создатели, админы или участники личных переписок могут обновлять чаты"
  on public.chats for update
  to authenticated
  using (
    created_by = auth.uid()
    or public.is_chat_admin(id, auth.uid())
    or (
      type = 'personal'
      and public.is_chat_member(id, auth.uid())
    )
  )
  with check (
    created_by = auth.uid()
    or public.is_chat_admin(id, auth.uid())
    or (
      type = 'personal'
      and public.is_chat_member(id, auth.uid())
    )
  );

create policy "Создатели или участники личных переписок могут удалять чаты"
  on public.chats for delete
  to authenticated
  using (
    created_by = auth.uid()
    or (
      type = 'personal'
      and public.is_chat_member(id, auth.uid())
    )
  );

-- 3.4 Политики для chat_members
create policy "Участники чатов видны только участникам тех же чатов"
  on public.chat_members for select
  to authenticated
  using (
    profile_id = auth.uid()
    or public.is_chat_member(chat_id, auth.uid())
    or exists (
      select 1 from public.chats
      where chats.id = chat_members.chat_id and (chats.type = 'group' or chats.type = 'channel')
    )
  );

create policy "Пользователи могут вступать в чаты или приглашать других"
  on public.chat_members for insert
  to authenticated
  with check (
    -- 1. Вступление в публичную группу или любой канал
    (profile_id = auth.uid() and exists (
      select 1 from public.chats
      where chats.id = chat_members.chat_id
      and (chats.type = 'channel' or (chats.type = 'group' and chats.username is not null))
    ))
    -- 2. Добавление кого угодно создателем чата или его администратором
    or exists (
      select 1 from public.chats
      where chats.id = chat_members.chat_id
      and (chats.created_by = auth.uid() or public.is_chat_admin(chat_members.chat_id, auth.uid()))
    )
    -- 3. Приглашение обычным участником, если настройки группы разрешают добавление
    or (
      public.is_chat_member(chat_id, auth.uid())
      and exists (
        select 1 from public.chats
        where chats.id = chat_members.chat_id
        and chats.type = 'group'
        and coalesce((chats.settings->>'allow_add_members')::boolean, true) = true
      )
    )
  );

create policy "Пользователи могут покидать чаты"
  on public.chat_members for delete
  to authenticated
  using (profile_id = auth.uid());

-- 3.5 Политики для messages
create policy "Сообщения видны участникам чата"
  on public.messages for select
  to authenticated
  using (
    public.is_chat_member(chat_id, auth.uid()) or exists (
      select 1 from public.chats
      where chats.id = messages.chat_id
      and chats.type = 'channel'
      and chats.username is not null
    )
  );

create policy "Участники чата могут отправлять сообщения"
  on public.messages for insert
  to authenticated
  with check (
    auth.uid() = sender_id and (
      public.is_chat_member(chat_id, auth.uid()) or exists (
        select 1 from public.chats
        where chats.id = messages.chat_id
        and chats.type = 'channel'
        -- Для каналов отправлять сообщения могут только админы/создатели
        and (chats.created_by = auth.uid() or public.is_chat_admin(chat_id, auth.uid()))
      )
    )
  );

create policy "Участники чата могут отмечать прочтение и реакции, авторы - редактировать"
  on public.messages for update
  to authenticated
  using (
    public.is_chat_member(chat_id, auth.uid())
  )
  with check (
    public.is_chat_member(chat_id, auth.uid())
  );

create policy "Пользователи могут удалять свои сообщения"
  on public.messages for delete
  to authenticated
  using (sender_id = auth.uid());

-- 3.6 Политики для message_reads
create policy "Пользователи могут видеть отметки о прочтении сообщений своих чатов"
  on public.message_reads for select
  to authenticated
  using (
    exists (
      select 1 from public.messages
      where messages.id = message_reads.message_id
      and public.is_chat_member(messages.chat_id, auth.uid())
    )
  );

create policy "Пользователи могут отмечать сообщения как прочитанные"
  on public.message_reads for insert
  to authenticated
  with check (
    profile_id = auth.uid()
    and exists (
      select 1 from public.messages
      where messages.id = message_reads.message_id
      and public.is_chat_member(messages.chat_id, auth.uid())
    )
  );

-- ==========================================
-- 4. Триггер для автоматического профиля
-- ==========================================
create or replace function public.handle_new_user()
returns trigger as $$
declare
  username_val text;
  display_name_val text;
begin
  username_val := coalesce(new.raw_user_meta_data->>'username', split_part(new.email, '@', 1));
  display_name_val := coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email, '@', 1));

  insert into public.profiles (id, username, display_name, avatar, avatar_color, bio)
  values (
    new.id,
    username_val,
    display_name_val,
    '🪙',
    'linear-gradient(135deg, #12c2e9 0%, #c471ed 50%, #f64f59 100%)',
    ''
  );
  return new;
end;
$$ language plpgsql security definer;

-- Навешивание триггера на auth.users
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- ==========================================
-- 5. Demo bots — MOCK CLIENT ONLY (do not seed in production)
-- ==========================================
-- Echo / quiz / weather bots live in src/services/chatService.js
-- (buildDefaultMockChats) and reply only when dataService is not live.
-- Never INSERT them into public.profiles on a real Supabase project.
-- Cleanup migration: 20260727120000_remove_mock_demo_bots.sql

-- ==========================================
-- 6. Настройка политик безопасности для Storage
-- ==========================================

-- Добавление бакета chat-attachments, если он еще не существует
insert into storage.buckets (id, name, public)
values ('chat-attachments', 'chat-attachments', false) -- Сделать бакет приватным!
on conflict (id) do nothing;

-- Разрешить авторизованным пользователям загрузку файлов в бакет chat-attachments
create policy "Allow authenticated insert to chat-attachments"
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'chat-attachments');

-- Разрешить авторизованным пользователям просмотр файлов из бакета
create policy "Allow authenticated select from chat-attachments"
  on storage.objects for select
  to authenticated
  using (bucket_id = 'chat-attachments');
insert into coiny_qa_install.applied values ('20260704000000','initial_schema','83203bc98015042eecf3026902797489bdd91492c870719a96d5e05b31157f81','c7268c5c8f1e35eafdabaf52dd09363e9f8695cee3cd28c879bd05355579a473');

-- SOURCE 20260705_add_member_roles.sql sha256:2e7d9e5ac23bf0f02f83b0cc481954e687eaabbf10ae1d8cdef39fdc25607b33
-- Add role column to chat_members
ALTER TABLE public.chat_members 
ADD COLUMN IF NOT EXISTS role text DEFAULT 'member' CHECK (role IN ('member', 'admin'));

-- Update policy to allow chat owners to update member roles
DROP POLICY IF EXISTS "Владельцы чатов могут изменять роли участников" ON public.chat_members;
CREATE POLICY "Владельцы чатов могут изменять роли участников"
  ON public.chat_members FOR UPDATE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.chats
      WHERE chats.id = chat_members.chat_id AND chats.created_by = auth.uid()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.chats
      WHERE chats.id = chat_members.chat_id AND chats.created_by = auth.uid()
    )
  );
insert into coiny_qa_install.applied values ('20260705','add_member_roles','2e7d9e5ac23bf0f02f83b0cc481954e687eaabbf10ae1d8cdef39fdc25607b33','8110944e3b07b34636db4f375d095527029e0bda3d52b7d03a38c05a27b747fd');

-- SOURCE 20260722054808_secure_complete_backend.sql sha256:a9f97d7023b89048ab0398d77bd86a3c41f892f3c003e27f71e8132920dd4653
-- Complete the backend schema used by the client and tighten privileged access.

create table if not exists public.stories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  media text not null,
  caption text default '',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '24 hours')
);

create index if not exists stories_created_at_idx on public.stories (created_at desc);
create index if not exists stories_expires_at_idx on public.stories (expires_at);

create table if not exists public.sticker_packs (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  title text not null,
  is_animated boolean not null default false,
  is_video boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.stickers (
  id uuid primary key default gen_random_uuid(),
  pack_id uuid not null references public.sticker_packs(id) on delete cascade,
  emoji text default '',
  file_path text not null unique,
  width integer not null default 512 check (width > 0),
  height integer not null default 512 check (height > 0),
  created_at timestamptz not null default now()
);

create index if not exists stickers_pack_id_idx on public.stickers (pack_id, created_at);

create table if not exists public.user_sticker_packs (
  user_id uuid not null references public.profiles(id) on delete cascade,
  pack_id uuid not null references public.sticker_packs(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, pack_id)
);

alter table public.stories enable row level security;
alter table public.sticker_packs enable row level security;
alter table public.stickers enable row level security;
alter table public.user_sticker_packs enable row level security;

create policy "Authenticated users can view active stories"
  on public.stories for select
  to authenticated
  using (expires_at > now());

create policy "Users can publish their own stories"
  on public.stories for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Users can delete their own stories"
  on public.stories for delete
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "Authenticated users can view sticker packs"
  on public.sticker_packs for select
  to authenticated
  using (true);

create policy "Authenticated users can view stickers"
  on public.stickers for select
  to authenticated
  using (true);

create policy "Users can view their installed sticker packs"
  on public.user_sticker_packs for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can install sticker packs for themselves"
  on public.user_sticker_packs for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Users can remove their installed sticker packs"
  on public.user_sticker_packs for delete
  to authenticated
  using ((select auth.uid()) = user_id);

-- Enable the tables used by postgres_changes subscriptions.
do $$
declare
  target_table text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach target_table in array array['messages', 'chat_members', 'stories']
    loop
      if not exists (
        select 1
        from pg_publication_tables
        where pubname = 'supabase_realtime'
          and schemaname = 'public'
          and tablename = target_table
      ) then
        execute format('alter publication supabase_realtime add table public.%I', target_table);
      end if;
    end loop;
  end if;
end
$$;
-- Keep the existing policy helpers safe even when called directly through the Data API.
create or replace function public.is_chat_member(chat_id uuid, user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select $2 = (select auth.uid())
    and exists (
      select 1
      from public.chat_members
      where chat_members.chat_id = $1
        and chat_members.profile_id = $2
    );
$$;

create or replace function public.is_chat_admin(chat_id uuid, user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select $2 = (select auth.uid())
    and exists (
      select 1
      from public.chat_members
      where chat_members.chat_id = $1
        and chat_members.profile_id = $2
        and chat_members.role = 'admin'
    );
$$;

revoke execute on function public.is_chat_member(uuid, uuid) from public, anon;
revoke execute on function public.is_chat_admin(uuid, uuid) from public, anon;
grant execute on function public.is_chat_member(uuid, uuid) to authenticated;
grant execute on function public.is_chat_admin(uuid, uuid) to authenticated;

-- Replace permissive update policies with ownership-preserving variants.
do $$
declare
  policy_record record;
begin
  for policy_record in
    select policyname, tablename
    from pg_policies
    where schemaname = 'public'
      and cmd = 'UPDATE'
      and tablename in ('profiles', 'user_private_keys')
  loop
    execute format('drop policy %I on public.%I', policy_record.policyname, policy_record.tablename);
  end loop;
end
$$;

create policy "Users can update only their own profile"
  on public.profiles for update
  to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

create policy "Users can update only their own private key backup"
  on public.user_private_keys for update
  to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

create policy "Users can delete only their own private key backup"
  on public.user_private_keys for delete
  to authenticated
  using ((select auth.uid()) = id);

-- Explicit Data API privileges. RLS still decides which rows are accessible.
grant select on table public.profiles to authenticated;
grant update (display_name, avatar, avatar_color, bio, theme, wallpaper, last_seen, public_key, has_e2ee)
  on table public.profiles to authenticated;
grant select, insert, update, delete on table public.chats to authenticated;
grant select, insert, update, delete on table public.chat_members to authenticated;
grant select, insert, update, delete on table public.messages to authenticated;
grant select, insert, update, delete on table public.user_private_keys to authenticated;
grant select, insert on table public.message_reads to authenticated;
grant select, delete on table public.stories to authenticated;
grant insert (user_id, media, caption) on table public.stories to authenticated;
grant select on table public.sticker_packs to authenticated;
grant select on table public.stickers to authenticated;
grant select, insert, delete on table public.user_sticker_packs to authenticated;

-- Private encrypted chat attachments.
insert into storage.buckets (id, name, public)
values ('chat-attachments', 'chat-attachments', false)
on conflict (id) do update set public = false;

-- Public profile/story media is intentionally separate from private chat data.
insert into storage.buckets (id, name, public)
values ('public-media', 'public-media', true)
on conflict (id) do update set public = true;

-- Sticker files are public assets; only the service-role Edge Function writes them.
insert into storage.buckets (id, name, public)
values ('stickers', 'stickers', true)
on conflict (id) do update set public = true;

drop policy if exists "Allow authenticated insert to chat-attachments" on storage.objects;
drop policy if exists "Allow authenticated select from chat-attachments" on storage.objects;
drop policy if exists "Users upload their own chat attachments" on storage.objects;
drop policy if exists "Chat members read referenced attachments" on storage.objects;
drop policy if exists "Users update their own chat attachments" on storage.objects;
drop policy if exists "Users delete their own chat attachments" on storage.objects;
drop policy if exists "Users upload their own public media" on storage.objects;
drop policy if exists "Users update their own public media" on storage.objects;
drop policy if exists "Users delete their own public media" on storage.objects;

create policy "Users upload their own chat attachments"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'chat-attachments'
    and (storage.foldername(name))[2] = (select auth.uid())::text
    and public.is_chat_member(
      ((storage.foldername(name))[1])::uuid,
      (select auth.uid())
    )
  );

create policy "Chat members read referenced attachments"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'chat-attachments'
    and (
      -- Backward-compatible owner access for legacy userId/file paths.
      (storage.foldername(name))[1] = (select auth.uid())::text
      or public.is_chat_member(
        ((storage.foldername(name))[1])::uuid,
        (select auth.uid())
      )
    )
  );

create policy "Users update their own chat attachments"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'chat-attachments'
    and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or (storage.foldername(name))[2] = (select auth.uid())::text
    )
  )
  with check (
    bucket_id = 'chat-attachments'
    and (storage.foldername(name))[2] = (select auth.uid())::text
    and public.is_chat_member(
      ((storage.foldername(name))[1])::uuid,
      (select auth.uid())
    )
  );

create policy "Users delete their own chat attachments"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'chat-attachments'
    and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or (storage.foldername(name))[2] = (select auth.uid())::text
    )
  );
create policy "Users upload their own public media"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'public-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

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

create policy "Users delete their own public media"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'public-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
insert into coiny_qa_install.applied values ('20260722054808','secure_complete_backend','a9f97d7023b89048ab0398d77bd86a3c41f892f3c003e27f71e8132920dd4653','a9f97d7023b89048ab0398d77bd86a3c41f892f3c003e27f71e8132920dd4653');

-- SOURCE 20260722101300_fix_rls_infinite_recursion.sql sha256:1a5ac293979fc0d6cb7ff1b6bab2cf83a75d3f9df7cb02fa7aae180ec8ada2fd
-- Fix 42P17 infinite recursion in chat_members and chats RLS policies

DROP FUNCTION IF EXISTS public.is_chat_member(uuid, uuid) CASCADE;

CREATE OR REPLACE FUNCTION public.is_chat_member(target_chat_id uuid, target_profile_id uuid)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
STRICT
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.chat_members
    WHERE chat_id = target_chat_id
      AND profile_id = target_profile_id
  );
$$
;

DROP POLICY IF EXISTS "chat_members_select_policy" ON public.chat_members;

CREATE POLICY "chat_members_select_policy" ON public.chat_members
FOR SELECT TO authenticated USING (
  profile_id = auth.uid()
  OR public.is_chat_member(chat_id, auth.uid())
);

DROP POLICY IF EXISTS "chats_select_policy" ON public.chats;

CREATE POLICY "chats_select_policy" ON public.chats
FOR SELECT TO authenticated USING (
  created_by = auth.uid()
  OR type = 'channel'
  OR public.is_chat_member(id, auth.uid())
);
insert into coiny_qa_install.applied values ('20260722101300','fix_rls_infinite_recursion','1a5ac293979fc0d6cb7ff1b6bab2cf83a75d3f9df7cb02fa7aae180ec8ada2fd','4ffaa0050e9d3b68483c7d469199dabaa72e546d761ef9760399b2f23601c41c');

-- SOURCE 20260722101400_repair_rls_dependencies.sql sha256:68f6a3b0428c58508c433517012ed8395c0faa5d0810b35dd6073b0f02b56acf
-- Repair the policies removed by 20260722101300_fix_rls_infinite_recursion.sql.
--
-- The previous migration dropped public.is_chat_member(uuid, uuid) with
-- CASCADE, removing every RLS and Storage policy that referenced it. Keep both
-- membership helpers non-recursive, bind them to the authenticated user, and
-- recreate all dependent policies without another cascading drop.

create or replace function public.is_chat_member(
  target_chat_id uuid,
  target_profile_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select target_profile_id = (select auth.uid())
    and exists (
      select 1
      from public.chat_members
      where chat_members.chat_id = target_chat_id
        and chat_members.profile_id = target_profile_id
    );
$$;

revoke execute on function public.is_chat_member(uuid, uuid) from public, anon;
grant execute on function public.is_chat_member(uuid, uuid) to authenticated;

create or replace function public.is_chat_admin(
  chat_id uuid,
  user_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select $2 = (select auth.uid())
    and exists (
      select 1
      from public.chat_members
      where chat_members.chat_id = $1
        and chat_members.profile_id = $2
        and chat_members.role = 'admin'
    );
$$;

revoke execute on function public.is_chat_admin(uuid, uuid) from public, anon;
grant execute on function public.is_chat_admin(uuid, uuid) to authenticated;

-- Chats ---------------------------------------------------------------------

drop policy if exists "chats_select_policy" on public.chats;
create policy "chats_select_policy"
  on public.chats for select
  to authenticated
  using (
    created_by = (select auth.uid())
    or type = 'channel'
    or public.is_chat_member(id, (select auth.uid()))
  );

drop policy if exists "chats_update_policy" on public.chats;
create policy "chats_update_policy"
  on public.chats for update
  to authenticated
  using (
    created_by = (select auth.uid())
    or public.is_chat_admin(id, (select auth.uid()))
    or (
      type = 'personal'
      and public.is_chat_member(id, (select auth.uid()))
    )
  )
  with check (
    created_by = (select auth.uid())
    or public.is_chat_admin(id, (select auth.uid()))
    or (
      type = 'personal'
      and public.is_chat_member(id, (select auth.uid()))
    )
  );

drop policy if exists "chats_delete_policy" on public.chats;
create policy "chats_delete_policy"
  on public.chats for delete
  to authenticated
  using (
    created_by = (select auth.uid())
    or (
      type = 'personal'
      and public.is_chat_member(id, (select auth.uid()))
    )
  );

-- Chat members ---------------------------------------------------------------

drop policy if exists "chat_members_select_policy" on public.chat_members;
create policy "chat_members_select_policy"
  on public.chat_members for select
  to authenticated
  using (
    profile_id = (select auth.uid())
    or public.is_chat_member(chat_id, (select auth.uid()))
  );

drop policy if exists "chat_members_insert_policy" on public.chat_members;
create policy "chat_members_insert_policy"
  on public.chat_members for insert
  to authenticated
  with check (
    (
      profile_id = (select auth.uid())
      and exists (
        select 1
        from public.chats
        where chats.id = chat_members.chat_id
          and (
            chats.type = 'channel'
            or (chats.type = 'group' and chats.username is not null)
          )
      )
    )
    or exists (
      select 1
      from public.chats
      where chats.id = chat_members.chat_id
        and (
          chats.created_by = (select auth.uid())
          or public.is_chat_admin(chat_members.chat_id, (select auth.uid()))
        )
    )
    or (
      public.is_chat_member(chat_id, (select auth.uid()))
      and exists (
        select 1
        from public.chats
        where chats.id = chat_members.chat_id
          and chats.type = 'group'
          and coalesce((chats.settings ->> 'allow_add_members')::boolean, true)
      )
    )
  );

-- Messages ------------------------------------------------------------------

drop policy if exists "messages_select_policy" on public.messages;
create policy "messages_select_policy"
  on public.messages for select
  to authenticated
  using (
    public.is_chat_member(chat_id, (select auth.uid()))
    or exists (
      select 1
      from public.chats
      where chats.id = messages.chat_id
        and chats.type = 'channel'
        and chats.username is not null
    )
  );

drop policy if exists "messages_insert_policy" on public.messages;
create policy "messages_insert_policy"
  on public.messages for insert
  to authenticated
  with check (
    sender_id = (select auth.uid())
    and (
      public.is_chat_member(chat_id, (select auth.uid()))
      or exists (
        select 1
        from public.chats
        where chats.id = messages.chat_id
          and chats.type = 'channel'
          and (
            chats.created_by = (select auth.uid())
            or public.is_chat_admin(chat_id, (select auth.uid()))
          )
      )
    )
  );

drop policy if exists "messages_update_policy" on public.messages;
create policy "messages_update_policy"
  on public.messages for update
  to authenticated
  using (public.is_chat_member(chat_id, (select auth.uid())))
  with check (public.is_chat_member(chat_id, (select auth.uid())));

-- Message reads --------------------------------------------------------------

drop policy if exists "message_reads_select_policy" on public.message_reads;
create policy "message_reads_select_policy"
  on public.message_reads for select
  to authenticated
  using (
    exists (
      select 1
      from public.messages
      where messages.id = message_reads.message_id
        and public.is_chat_member(messages.chat_id, (select auth.uid()))
    )
  );

drop policy if exists "message_reads_insert_policy" on public.message_reads;
create policy "message_reads_insert_policy"
  on public.message_reads for insert
  to authenticated
  with check (
    profile_id = (select auth.uid())
    and exists (
      select 1
      from public.messages
      where messages.id = message_reads.message_id
        and public.is_chat_member(messages.chat_id, (select auth.uid()))
    )
  );

-- Private encrypted chat attachments ----------------------------------------

insert into storage.buckets (id, name, public)
values ('chat-attachments', 'chat-attachments', false)
on conflict (id) do update set public = false;

drop policy if exists "Allow authenticated insert to chat-attachments" on storage.objects;
drop policy if exists "Allow authenticated select from chat-attachments" on storage.objects;
drop policy if exists "Users upload their own chat attachments" on storage.objects;
drop policy if exists "Chat members read referenced attachments" on storage.objects;
drop policy if exists "Users update their own chat attachments" on storage.objects;
drop policy if exists "Users delete their own chat attachments" on storage.objects;

create policy "Users upload their own chat attachments"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'chat-attachments'
    and (storage.foldername(name))[2] = (select auth.uid())::text
    and public.is_chat_member(
      ((storage.foldername(name))[1])::uuid,
      (select auth.uid())
    )
  );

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
    )
  );

create policy "Users update their own chat attachments"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'chat-attachments'
    and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or (storage.foldername(name))[2] = (select auth.uid())::text
    )
  )
  with check (
    bucket_id = 'chat-attachments'
    and (storage.foldername(name))[2] = (select auth.uid())::text
    and public.is_chat_member(
      ((storage.foldername(name))[1])::uuid,
      (select auth.uid())
    )
  );

create policy "Users delete their own chat attachments"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'chat-attachments'
    and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or (storage.foldername(name))[2] = (select auth.uid())::text
    )
  );
insert into coiny_qa_install.applied values ('20260722101400','repair_rls_dependencies','68f6a3b0428c58508c433517012ed8395c0faa5d0810b35dd6073b0f02b56acf','fbf7b7486b0e32b564ef90b326fd3f46a81ad28380b4e46609db9e78e4d151df');

-- SOURCE 20260722101500_harden_remaining_security_definers.sql sha256:95c76a87cdd85bf4c17ed95aeb66686cfa8e9f1490eed8ba06b88f230fa99521
-- Harden remaining SECURITY DEFINER functions and remove broad sticker policies.

-- Existing deployments can contain legacy helpers/RPCs that are absent from a
-- fresh schema at this point in migration order. Harden only functions that
-- already exist; later migrations create pin/unpin with the same protections.
do $block$
begin
  if to_regprocedure('public.handle_new_user()') is not null then
    execute $sql$alter function public.handle_new_user() set search_path = ''$sql$;
    execute 'revoke execute on function public.handle_new_user() from public, anon, authenticated';
  end if;

  if to_regprocedure('public.validate_message_update()') is not null then
    execute $sql$alter function public.validate_message_update() set search_path = ''$sql$;
    execute 'revoke execute on function public.validate_message_update() from public, anon, authenticated';
  end if;

  if to_regprocedure('public.is_message_unmodified(uuid,uuid,uuid,text,text,uuid)') is not null then
    execute $sql$alter function public.is_message_unmodified(uuid, uuid, uuid, text, text, uuid) set search_path = ''$sql$;
    execute 'revoke execute on function public.is_message_unmodified(uuid, uuid, uuid, text, text, uuid) from public, anon, authenticated';
  end if;

  if to_regprocedure('public.pin_chat_message(uuid,uuid)') is not null then
    execute $sql$alter function public.pin_chat_message(uuid, uuid) set search_path = ''$sql$;
    execute 'revoke execute on function public.pin_chat_message(uuid, uuid) from public, anon';
    execute 'grant execute on function public.pin_chat_message(uuid, uuid) to authenticated';
  end if;

  if to_regprocedure('public.unpin_chat_message(uuid)') is not null then
    execute $sql$alter function public.unpin_chat_message(uuid) set search_path = ''$sql$;
    execute 'revoke execute on function public.unpin_chat_message(uuid) from public, anon';
    execute 'grant execute on function public.unpin_chat_message(uuid) to authenticated';
  end if;
end;
$block$;

-- The stickers bucket is public, so object delivery does not need a SELECT
-- policy. Imports use the service-role Edge Function, which bypasses RLS.
drop policy if exists "Sticker media is publicly accessible" on storage.objects;
drop policy if exists "Authenticated users can upload sticker media" on storage.objects;
insert into coiny_qa_install.applied values ('20260722101500','harden_remaining_security_definers','95c76a87cdd85bf4c17ed95aeb66686cfa8e9f1490eed8ba06b88f230fa99521','441403024aa486cb8bc868b4e6faae896e6eb1a7ea87a2ad4d49c4e145f56725');

-- SOURCE 20260722101600_optimize_rls_and_foreign_keys.sql sha256:31bcae2db115a2e9cc56d728033afc144cef36fd205c1b9baab3dd4cdb6b1a1d
-- Add covering indexes for foreign keys and optimize owner-based RLS checks.

create index if not exists chat_members_profile_id_idx
  on public.chat_members (profile_id);

create index if not exists chats_created_by_idx
  on public.chats (created_by);

-- The live project already had this field when the original optimization was
-- captured, but the historical bootstrap did not. Restore the schema contract
-- before creating its index or the later pin/unpin RPCs.
alter table public.chats
  add column if not exists pinned_message_id uuid;

do $block$
begin
  if not exists (
    select 1
    from pg_constraint constraint_record
    join pg_attribute column_record
      on column_record.attrelid = constraint_record.conrelid
      and column_record.attnum = any(constraint_record.conkey)
    where constraint_record.conrelid = 'public.chats'::regclass
      and constraint_record.contype = 'f'
      and constraint_record.confrelid = 'public.messages'::regclass
      and column_record.attname = 'pinned_message_id'
  ) then
    alter table public.chats
      add constraint chats_pinned_message_id_fkey
      foreign key (pinned_message_id)
      references public.messages(id)
      on delete set null;
  end if;
end;
$block$;

create index if not exists chats_pinned_message_id_idx
  on public.chats (pinned_message_id);

create index if not exists message_reads_profile_id_idx
  on public.message_reads (profile_id);

create index if not exists messages_chat_id_created_at_idx
  on public.messages (chat_id, created_at desc);

create index if not exists messages_reply_to_idx
  on public.messages (reply_to);

create index if not exists messages_sender_id_idx
  on public.messages (sender_id);

create index if not exists stickers_pack_id_created_at_idx
  on public.stickers (pack_id, created_at);

create index if not exists stories_user_id_idx
  on public.stories (user_id);

create index if not exists user_sticker_packs_pack_id_idx
  on public.user_sticker_packs (pack_id);

-- Cache auth.uid() once per statement instead of evaluating it for every row.
-- Policy names differ between the historical bootstrap and older live
-- deployments, so target the unique table/command contracts instead of names.
do $block$
declare
  policy_record record;
begin
  for policy_record in
    select tablename, policyname, cmd
    from pg_policies
    where schemaname = 'public'
      and (tablename, cmd) in (
        ('stories', 'INSERT'),
        ('stories', 'DELETE'),
        ('user_sticker_packs', 'SELECT'),
        ('user_sticker_packs', 'INSERT'),
        ('user_sticker_packs', 'DELETE'),
        ('chat_members', 'DELETE'),
        ('messages', 'DELETE'),
        ('profiles', 'UPDATE'),
        ('chats', 'INSERT')
      )
  loop
    if policy_record.tablename = 'stories' and policy_record.cmd = 'INSERT' then
      execute format('alter policy %I on public.stories with check ((select auth.uid()) = user_id)', policy_record.policyname);
    elsif policy_record.tablename = 'stories' and policy_record.cmd = 'DELETE' then
      execute format('alter policy %I on public.stories using ((select auth.uid()) = user_id)', policy_record.policyname);
    elsif policy_record.tablename = 'user_sticker_packs' and policy_record.cmd = 'SELECT' then
      execute format('alter policy %I on public.user_sticker_packs using ((select auth.uid()) = user_id)', policy_record.policyname);
    elsif policy_record.tablename = 'user_sticker_packs' and policy_record.cmd = 'INSERT' then
      execute format('alter policy %I on public.user_sticker_packs with check ((select auth.uid()) = user_id)', policy_record.policyname);
    elsif policy_record.tablename = 'user_sticker_packs' and policy_record.cmd = 'DELETE' then
      execute format('alter policy %I on public.user_sticker_packs using ((select auth.uid()) = user_id)', policy_record.policyname);
    elsif policy_record.tablename = 'chat_members' and policy_record.cmd = 'DELETE' then
      execute format('alter policy %I on public.chat_members using ((select auth.uid()) = profile_id)', policy_record.policyname);
    elsif policy_record.tablename = 'messages' and policy_record.cmd = 'DELETE' then
      execute format('alter policy %I on public.messages using ((select auth.uid()) = sender_id)', policy_record.policyname);
    elsif policy_record.tablename = 'profiles' and policy_record.cmd = 'UPDATE' then
      execute format('alter policy %I on public.profiles using ((select auth.uid()) = id) with check ((select auth.uid()) = id)', policy_record.policyname);
    elsif policy_record.tablename = 'chats' and policy_record.cmd = 'INSERT' then
      execute format('alter policy %I on public.chats with check ((select auth.uid()) = created_by)', policy_record.policyname);
    end if;
  end loop;
end;
$block$;

-- Normalize private-key policies because the live project contains truncated
-- legacy names and lacks ownership-preserving UPDATE/DELETE checks.

do $$
declare
  existing_policy record;
begin
  for existing_policy in
    select policyname
    from pg_policies
    where schemaname = 'public'
      and tablename = 'user_private_keys'
  loop
    execute format(
      'drop policy %I on public.user_private_keys',
      existing_policy.policyname
    );
  end loop;
end
$$;

create policy "user_private_keys_select_policy"
  on public.user_private_keys for select
  to authenticated
  using ((select auth.uid()) = id);

create policy "user_private_keys_insert_policy"
  on public.user_private_keys for insert
  to authenticated
  with check ((select auth.uid()) = id);

create policy "user_private_keys_update_policy"
  on public.user_private_keys for update
  to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

create policy "user_private_keys_delete_policy"
  on public.user_private_keys for delete
  to authenticated
  using ((select auth.uid()) = id);
insert into coiny_qa_install.applied values ('20260722101600','optimize_rls_and_foreign_keys','31bcae2db115a2e9cc56d728033afc144cef36fd205c1b9baab3dd4cdb6b1a1d','52714b9332d8fe1651cf4bd415e0acfce46b01ac4f47863b30fa30d8fd5ffb76');

update coiny_qa_install.state set step=1 where id=1;
commit;
