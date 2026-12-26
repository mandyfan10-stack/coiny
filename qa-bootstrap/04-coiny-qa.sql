-- Isolated QA only; first verify the live project URL. Never run on production.
begin;
set local lock_timeout='5s';
set local statement_timeout='100s';
do $guard$
begin
 if not exists(select from coiny_qa_install.state where id=1 and target='__COINY_QA_PROJECT_REF__' and source='57391edb993e703565d9084afc9fb68f4a98e471' and step=3 for update) then raise exception 'Out of order, previously applied, or wrong QA installation'; end if;
 if exists(select from auth.users) then raise exception 'Bootstrap must finish before QA users are created'; end if;
end; $guard$;

-- SOURCE 20260809083640_atomic_e2ee_v2_conversation_activation.sql sha256:1933ae238461cf76188d79cefc46194c246f9e5f064162665f0e3471a0495d43
-- Activate an MLS conversation and append its initial commit in one database
-- transaction. The private implementation performs authorization itself
-- because SECURITY DEFINER bypasses table RLS.
create or replace function private.activate_e2ee_conversation(
  p_chat_id uuid,
  p_mls_group_id bytea,
  p_activation_epoch bigint,
  p_sender_device_id uuid,
  p_initial_commit bytea,
  p_payload_hash bytea
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  actor uuid := (select auth.uid());
begin
  if actor is null then
    raise exception 'Authentication is required' using errcode = '42501';
  end if;

  if not exists (
    select 1
    from public.chat_members member
    where member.chat_id = p_chat_id
      and member.profile_id = actor
  ) then
    raise exception 'Chat membership is required' using errcode = '42501';
  end if;

  if not exists (
    select 1
    from public.user_devices device
    where device.id = p_sender_device_id
      and device.user_id = actor
      and device.status = 'active'
  ) then
    raise exception 'An active owned device is required' using errcode = '42501';
  end if;

  insert into public.e2ee_conversations (
    chat_id, mls_group_id, activation_epoch, created_by
  ) values (
    p_chat_id, p_mls_group_id, p_activation_epoch, actor
  );

  insert into public.e2ee_handshake_events (
    chat_id, epoch, sender_device_id, event_type, encrypted_payload, payload_hash
  ) values (
    p_chat_id, p_activation_epoch, p_sender_device_id, 'commit', p_initial_commit, p_payload_hash
  );
end;
$function$;

create or replace function public.activate_e2ee_conversation(
  p_chat_id uuid,
  p_mls_group_id bytea,
  p_activation_epoch bigint,
  p_sender_device_id uuid,
  p_initial_commit bytea,
  p_payload_hash bytea
)
returns void
language sql
security invoker
set search_path = ''
as $function$
  select private.activate_e2ee_conversation(
    p_chat_id,
    p_mls_group_id,
    p_activation_epoch,
    p_sender_device_id,
    p_initial_commit,
    p_payload_hash
  );
$function$;

revoke execute on function private.activate_e2ee_conversation(uuid, bytea, bigint, uuid, bytea, bytea)
  from public, anon;
grant execute on function private.activate_e2ee_conversation(uuid, bytea, bigint, uuid, bytea, bytea)
  to authenticated, service_role;

revoke execute on function public.activate_e2ee_conversation(uuid, bytea, bigint, uuid, bytea, bytea)
  from public, anon;
grant execute on function public.activate_e2ee_conversation(uuid, bytea, bigint, uuid, bytea, bytea)
  to authenticated, service_role;
insert into coiny_qa_install.applied values ('20260809083640','atomic_e2ee_v2_conversation_activation','1933ae238461cf76188d79cefc46194c246f9e5f064162665f0e3471a0495d43','f72b2dbef2f69188ab5e42096a9119afce70cae7d2c176686b5973af6bd8940e');

-- SOURCE 20260814122112_profile_rewards_v2.sql sha256:b9b9897148947391b6f57530b086c58c58cb54e534979b416c2df931897a45c9
-- Server-authoritative profile collectibles and booster economy.
-- Public RPCs remain security invoker; privileged mutations live in private.

create schema if not exists private;

create table if not exists public.reward_rarities (
  id text primary key,
  label text not null,
  color text not null,
  drop_weight smallint not null,
  sort_order smallint not null unique,
  constraint reward_rarities_id_check
    check (id in ('legendary', 'mythic', 'epic', 'rare', 'standard')),
  constraint reward_rarities_color_check
    check (color ~ '^#[0-9a-fA-F]{6}$'),
  constraint reward_rarities_weight_check
    check (drop_weight > 0 and drop_weight <= 100)
);

create table if not exists public.reward_catalog (
  id text primary key,
  category text not null,
  rarity_id text not null references public.reward_rarities(id) on update cascade,
  display_name text not null,
  description text not null,
  active boolean not null default true,
  created_at timestamptz not null default clock_timestamp(),
  constraint reward_catalog_category_check
    check (category in ('avatar_decoration', 'profile_effect', 'badge'))
);

create index if not exists reward_catalog_rarity_id_idx
  on public.reward_catalog (rarity_id)
  where active;

create table if not exists public.user_reward_accounts (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  coins integer not null default 10,
  progress_seconds integer not null default 0,
  last_heartbeat_at timestamptz,
  updated_at timestamptz not null default clock_timestamp(),
  constraint user_reward_accounts_coins_check check (coins >= 0),
  constraint user_reward_accounts_progress_check
    check (progress_seconds >= 0 and progress_seconds < 3600)
);

create table if not exists public.user_collectibles (
  user_id uuid not null references public.profiles(id) on delete cascade,
  item_id text not null references public.reward_catalog(id) on update cascade on delete restrict,
  acquired_at timestamptz not null default clock_timestamp(),
  primary key (user_id, item_id)
);

create index if not exists user_collectibles_item_id_idx
  on public.user_collectibles (item_id);

create table if not exists public.profile_cosmetics (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  avatar_decoration_id text references public.reward_catalog(id) on update cascade on delete set null,
  profile_effect_id text references public.reward_catalog(id) on update cascade on delete set null,
  badge_id text references public.reward_catalog(id) on update cascade on delete set null,
  updated_at timestamptz not null default clock_timestamp()
);

create index if not exists profile_cosmetics_avatar_decoration_id_idx
  on public.profile_cosmetics (avatar_decoration_id)
  where avatar_decoration_id is not null;
create index if not exists profile_cosmetics_profile_effect_id_idx
  on public.profile_cosmetics (profile_effect_id)
  where profile_effect_id is not null;
create index if not exists profile_cosmetics_badge_id_idx
  on public.profile_cosmetics (badge_id)
  where badge_id is not null;

create or replace function private.validate_profile_cosmetics_categories()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if new.avatar_decoration_id is not null and not exists (
    select 1 from public.reward_catalog
    where id = new.avatar_decoration_id and category = 'avatar_decoration'
  ) then
    raise exception 'avatar_decoration_id has another category' using errcode = '23514';
  end if;
  if new.profile_effect_id is not null and not exists (
    select 1 from public.reward_catalog
    where id = new.profile_effect_id and category = 'profile_effect'
  ) then
    raise exception 'profile_effect_id has another category' using errcode = '23514';
  end if;
  if new.badge_id is not null and not exists (
    select 1 from public.reward_catalog
    where id = new.badge_id and category = 'badge'
  ) then
    raise exception 'badge_id has another category' using errcode = '23514';
  end if;
  return new;
end;
$function$;

revoke execute on function private.validate_profile_cosmetics_categories() from public, anon, authenticated;

drop trigger if exists validate_profile_cosmetics_categories on public.profile_cosmetics;
create trigger validate_profile_cosmetics_categories
  before insert or update of avatar_decoration_id, profile_effect_id, badge_id
  on public.profile_cosmetics
  for each row execute function private.validate_profile_cosmetics_categories();

insert into public.reward_rarities (id, label, color, drop_weight, sort_order)
values
  ('legendary', 'Легендарное', '#ffd700', 5, 1),
  ('mythic', 'Мифическое', '#eb4b4b', 12, 2),
  ('epic', 'Эпическое', '#d32ce6', 18, 3),
  ('rare', 'Редкое', '#8847ff', 28, 4),
  ('standard', 'Базовое', '#4b69ff', 37, 5)
on conflict (id) do update set
  label = excluded.label,
  color = excluded.color,
  drop_weight = excluded.drop_weight,
  sort_order = excluded.sort_order;

insert into public.reward_catalog (id, category, rarity_id, display_name, description)
values
  ('frame_royal_gold', 'avatar_decoration', 'legendary', 'Лавр', 'Тонкий лавровый ободок вокруг аватара'),
  ('badge_crown', 'badge', 'legendary', 'Император', 'Знак высокого статуса'),
  ('glow_solar', 'profile_effect', 'legendary', 'Полдень', 'Тёплый дневной свет на карточке'),
  ('frame_inferno_flame', 'avatar_decoration', 'mythic', 'Уголёк', 'Тёплый след активности'),
  ('badge_fire', 'badge', 'mythic', 'Пламя', 'Знак яркой активности'),
  ('frame_cyber_wave', 'avatar_decoration', 'epic', 'Сигнал', 'Кольцо набора сообщения'),
  ('badge_diamond', 'badge', 'epic', 'Алмаз', 'Грань коллекционного знака'),
  ('glow_amethyst', 'profile_effect', 'epic', 'Чернила', 'Глубокая чернильная заливка'),
  ('frame_amethyst_crystal', 'avatar_decoration', 'rare', 'Сургуч', 'Оттиск печати у аватара'),
  ('badge_lightning', 'badge', 'rare', 'Искра', 'Короткий импульс'),
  ('glow_sapphire', 'profile_effect', 'rare', 'Иней', 'Холодная бумажная полоса'),
  ('frame_neon_cyan', 'avatar_decoration', 'standard', 'Волна', 'Линия входящего сообщения'),
  ('frame_emerald_shield', 'avatar_decoration', 'standard', 'Тучка', 'Маленькая тучка над аватаром'),
  ('badge_rocket', 'badge', 'standard', 'Ракета', 'Знак нового чата'),
  ('badge_coin', 'badge', 'standard', 'Пионер', 'Первый знак Coiny')
on conflict (id) do update set
  category = excluded.category,
  rarity_id = excluded.rarity_id,
  display_name = excluded.display_name,
  description = excluded.description,
  active = true;

alter table public.reward_rarities enable row level security;
alter table public.reward_catalog enable row level security;
alter table public.user_reward_accounts enable row level security;
alter table public.user_collectibles enable row level security;
alter table public.profile_cosmetics enable row level security;

drop policy if exists reward_rarities_authenticated_read on public.reward_rarities;
create policy reward_rarities_authenticated_read
  on public.reward_rarities for select to authenticated using (true);

drop policy if exists reward_catalog_authenticated_read on public.reward_catalog;
create policy reward_catalog_authenticated_read
  on public.reward_catalog for select to authenticated using (true);

drop policy if exists user_reward_accounts_owner_read on public.user_reward_accounts;
create policy user_reward_accounts_owner_read
  on public.user_reward_accounts for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists user_collectibles_owner_read on public.user_collectibles;
create policy user_collectibles_owner_read
  on public.user_collectibles for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists profile_cosmetics_authenticated_read on public.profile_cosmetics;
create policy profile_cosmetics_authenticated_read
  on public.profile_cosmetics for select to authenticated using (true);

revoke all on public.reward_rarities from public, anon, authenticated;
revoke all on public.reward_catalog from public, anon, authenticated;
revoke all on public.user_reward_accounts from public, anon, authenticated;
revoke all on public.user_collectibles from public, anon, authenticated;
revoke all on public.profile_cosmetics from public, anon, authenticated;

grant select on public.reward_rarities, public.reward_catalog to authenticated;
grant select on public.user_reward_accounts, public.user_collectibles to authenticated;
grant select on public.profile_cosmetics to authenticated;
grant all on public.reward_rarities, public.reward_catalog to service_role;
grant all on public.user_reward_accounts, public.user_collectibles, public.profile_cosmetics to service_role;

create or replace function private.ensure_profile_rewards(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if p_user_id is null or not exists (
    select 1 from public.profiles where id = p_user_id
  ) then
    raise exception 'Authenticated profile is required' using errcode = '42501';
  end if;

  insert into public.user_reward_accounts (user_id)
  values (p_user_id)
  on conflict (user_id) do nothing;

  insert into public.user_collectibles (user_id, item_id)
  values (p_user_id, 'badge_coin')
  on conflict (user_id, item_id) do nothing;

  insert into public.profile_cosmetics (user_id)
  values (p_user_id)
  on conflict (user_id) do nothing;
end;
$function$;

create or replace function private.initialize_profile_rewards()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  perform private.ensure_profile_rewards(new.id);
  return new;
end;
$function$;

revoke execute on function private.ensure_profile_rewards(uuid) from public, anon, authenticated;
revoke execute on function private.initialize_profile_rewards() from public, anon, authenticated;

drop trigger if exists initialize_profile_rewards on public.profiles;
create trigger initialize_profile_rewards
  after insert on public.profiles
  for each row execute function private.initialize_profile_rewards();

select private.ensure_profile_rewards(id) from public.profiles;

create or replace function private.pick_reward_rarity(p_roll numeric)
returns text
language sql
stable
set search_path = ''
as $function$
  with weighted as (
    select
      id,
      drop_weight,
      sum(drop_weight) over (order by sort_order) as upper_bound
    from public.reward_rarities
  )
  select id
  from weighted
  where greatest(0::numeric, least(p_roll, 99.999999::numeric)) >= upper_bound - drop_weight
    and greatest(0::numeric, least(p_roll, 99.999999::numeric)) < upper_bound
  order by upper_bound
  limit 1;
$function$;

create or replace function private.open_profile_booster()
returns table (
  item_id text,
  rarity text,
  is_duplicate boolean,
  cashback integer,
  coins integer
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  actor uuid := (select auth.uid());
  wallet_coins integer;
  picked_rarity text;
  picked_item text;
  inserted_count integer;
  duplicate_result boolean;
  cashback_result integer;
  updated_coins integer;
begin
  if actor is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  perform private.ensure_profile_rewards(actor);

  select account.coins
    into wallet_coins
  from public.user_reward_accounts account
  where account.user_id = actor
  for update;

  if wallet_coins < 10 then
    raise exception 'Недостаточно монет для открытия бустера' using errcode = 'P0001';
  end if;

  picked_rarity := private.pick_reward_rarity(random() * 100);

  select catalog.id
    into picked_item
  from public.reward_catalog catalog
  where catalog.rarity_id = picked_rarity and catalog.active
  order by random()
  limit 1;

  if picked_item is null then
    raise exception 'В выбранной редкости нет активных предметов' using errcode = 'P0001';
  end if;

  insert into public.user_collectibles (user_id, item_id)
  values (actor, picked_item)
  on conflict (user_id, item_id) do nothing;
  get diagnostics inserted_count = row_count;

  duplicate_result := inserted_count = 0;
  cashback_result := case when duplicate_result then 5 else 0 end;
  updated_coins := wallet_coins - 10 + cashback_result;

  update public.user_reward_accounts
  set coins = updated_coins, updated_at = clock_timestamp()
  where user_id = actor;

  return query select picked_item, picked_rarity, duplicate_result, cashback_result, updated_coins;
end;
$function$;

create or replace function private.record_reward_activity()
returns table (coins integer, progress_seconds integer, awarded_coins integer)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  actor uuid := (select auth.uid());
  current_coins integer;
  current_progress integer;
  previous_heartbeat timestamptz;
  heartbeat_now timestamptz := clock_timestamp();
  active_delta integer := 0;
  total_progress integer;
  earned integer;
  next_progress integer;
  next_coins integer;
begin
  if actor is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  perform private.ensure_profile_rewards(actor);

  select account.coins, account.progress_seconds, account.last_heartbeat_at
    into current_coins, current_progress, previous_heartbeat
  from public.user_reward_accounts account
  where account.user_id = actor
  for update;

  if previous_heartbeat is not null then
    active_delta := least(
      30,
      greatest(0, floor(extract(epoch from heartbeat_now - previous_heartbeat))::integer)
    );
  end if;

  total_progress := current_progress + active_delta;
  earned := (total_progress / 3600) * 10;
  next_progress := total_progress % 3600;
  next_coins := current_coins + earned;

  update public.user_reward_accounts
  set
    coins = next_coins,
    progress_seconds = next_progress,
    last_heartbeat_at = heartbeat_now,
    updated_at = heartbeat_now
  where user_id = actor;

  return query select next_coins, next_progress, earned;
end;
$function$;

create or replace function private.claim_reward_refill()
returns table (coins integer, awarded_coins integer)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  actor uuid := (select auth.uid());
  current_coins integer;
  awarded integer := 0;
begin
  if actor is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  perform private.ensure_profile_rewards(actor);

  select account.coins
    into current_coins
  from public.user_reward_accounts account
  where account.user_id = actor
  for update;

  if current_coins < 10 then
    current_coins := current_coins + 10;
    awarded := 10;
    update public.user_reward_accounts
    set coins = current_coins, updated_at = clock_timestamp()
    where user_id = actor;
  end if;

  return query select current_coins, awarded;
end;
$function$;

create or replace function private.set_profile_cosmetic(p_category text, p_item_id text)
returns table (
  avatar_decoration_id text,
  profile_effect_id text,
  badge_id text
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  actor uuid := (select auth.uid());
begin
  if actor is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_category not in ('avatar_decoration', 'profile_effect', 'badge') then
    raise exception 'Unknown collectible category' using errcode = '22023';
  end if;

  perform private.ensure_profile_rewards(actor);

  if p_item_id is not null and not exists (
    select 1
    from public.user_collectibles owned
    join public.reward_catalog catalog on catalog.id = owned.item_id
    where owned.user_id = actor
      and owned.item_id = p_item_id
      and catalog.category = p_category
      and catalog.active
  ) then
    raise exception 'Collectible is not owned or has another category' using errcode = '42501';
  end if;

  update public.profile_cosmetics cosmetics
  set
    avatar_decoration_id = case when p_category = 'avatar_decoration' then p_item_id else cosmetics.avatar_decoration_id end,
    profile_effect_id = case when p_category = 'profile_effect' then p_item_id else cosmetics.profile_effect_id end,
    badge_id = case when p_category = 'badge' then p_item_id else cosmetics.badge_id end,
    updated_at = clock_timestamp()
  where cosmetics.user_id = actor;

  return query
  select cosmetics.avatar_decoration_id, cosmetics.profile_effect_id, cosmetics.badge_id
  from public.profile_cosmetics cosmetics
  where cosmetics.user_id = actor;
end;
$function$;

create or replace function public.open_profile_booster()
returns table (item_id text, rarity text, is_duplicate boolean, cashback integer, coins integer)
language sql
security invoker
set search_path = ''
as $function$
  select * from private.open_profile_booster();
$function$;

create or replace function public.record_reward_activity()
returns table (coins integer, progress_seconds integer, awarded_coins integer)
language sql
security invoker
set search_path = ''
as $function$
  select * from private.record_reward_activity();
$function$;

create or replace function public.claim_reward_refill()
returns table (coins integer, awarded_coins integer)
language sql
security invoker
set search_path = ''
as $function$
  select * from private.claim_reward_refill();
$function$;

create or replace function public.set_profile_cosmetic(p_category text, p_item_id text)
returns table (avatar_decoration_id text, profile_effect_id text, badge_id text)
language sql
security invoker
set search_path = ''
as $function$
  select * from private.set_profile_cosmetic(p_category, p_item_id);
$function$;

revoke execute on function private.pick_reward_rarity(numeric) from public, anon, authenticated;
revoke execute on function private.open_profile_booster() from public, anon;
revoke execute on function private.record_reward_activity() from public, anon;
revoke execute on function private.claim_reward_refill() from public, anon;
revoke execute on function private.set_profile_cosmetic(text, text) from public, anon;

revoke all on schema private from public, anon;
grant usage on schema private to authenticated, service_role;
grant execute on function private.open_profile_booster() to authenticated, service_role;
grant execute on function private.record_reward_activity() to authenticated, service_role;
grant execute on function private.claim_reward_refill() to authenticated, service_role;
grant execute on function private.set_profile_cosmetic(text, text) to authenticated, service_role;

revoke execute on function public.open_profile_booster() from public, anon;
revoke execute on function public.record_reward_activity() from public, anon;
revoke execute on function public.claim_reward_refill() from public, anon;
revoke execute on function public.set_profile_cosmetic(text, text) from public, anon;

grant execute on function public.open_profile_booster() to authenticated, service_role;
grant execute on function public.record_reward_activity() to authenticated, service_role;
grant execute on function public.claim_reward_refill() to authenticated, service_role;
grant execute on function public.set_profile_cosmetic(text, text) to authenticated, service_role;
insert into coiny_qa_install.applied values ('20260814122112','profile_rewards_v2','b9b9897148947391b6f57530b086c58c58cb54e534979b416c2df931897a45c9','21841cb317a1207a1d0d5ad5d4a4593cfab50e6eeda158ae30bfd1e5c31d9dc6');

-- SOURCE 20260814171752_expand_profile_reward_catalog.sql sha256:f7217beaccad8d2694f1002a98523dcad27e00b986bbd435087c418e1e372233
insert into public.reward_catalog (id, category, rarity_id, display_name, description)
values
  ('frame_royal_gold', 'avatar_decoration', 'legendary', 'Лавр', 'Тонкий лавровый ободок вокруг аватара'),
  ('badge_crown', 'badge', 'legendary', 'Император', 'Знак высокого статуса'),
  ('glow_solar', 'profile_effect', 'legendary', 'Полдень', 'Тёплый дневной свет на карточке'),
  ('frame_inferno_flame', 'avatar_decoration', 'mythic', 'Уголёк', 'Тёплый след активности'),
  ('badge_fire', 'badge', 'mythic', 'Пламя', 'Знак яркой активности'),
  ('frame_cyber_wave', 'avatar_decoration', 'epic', 'Сигнал', 'Кольцо набора сообщения'),
  ('badge_diamond', 'badge', 'epic', 'Алмаз', 'Грань коллекционного знака'),
  ('glow_amethyst', 'profile_effect', 'epic', 'Чернила', 'Глубокая чернильная заливка'),
  ('frame_amethyst_crystal', 'avatar_decoration', 'rare', 'Сургуч', 'Оттиск печати у аватара'),
  ('badge_lightning', 'badge', 'rare', 'Искра', 'Короткий импульс'),
  ('glow_sapphire', 'profile_effect', 'rare', 'Иней', 'Холодная бумажная полоса'),
  ('frame_neon_cyan', 'avatar_decoration', 'standard', 'Волна', 'Линия входящего сообщения'),
  ('frame_emerald_shield', 'avatar_decoration', 'standard', 'Тучка', 'Маленькая тучка над аватаром'),
  ('badge_rocket', 'badge', 'standard', 'Ракета', 'Знак нового чата'),
  ('badge_coin', 'badge', 'standard', 'Пионер', 'Первый знак Coiny'),
  ('frame_lunar_moths', 'avatar_decoration', 'mythic', 'Мотыльки', 'Два силуэта у рамки'),
  ('glow_quantum_grid', 'profile_effect', 'mythic', 'Сетка', 'Тихая клетчатая бумага'),
  ('frame_sakura_bloom', 'avatar_decoration', 'epic', 'Сакура', 'Три лепестка на ободке'),
  ('badge_phoenix', 'badge', 'epic', 'Феникс', 'Знак возвращения'),
  ('glow_sakura_dream', 'profile_effect', 'rare', 'Рассвет', 'Розовая бумажная заливка'),
  ('frame_clockwork_orbit', 'avatar_decoration', 'rare', 'Часы', 'Четыре насечки как циферблат'),
  ('badge_comet', 'badge', 'rare', 'Комета', 'Знак дальнего пути'),
  ('glow_ocean_depth', 'profile_effect', 'standard', 'Глубина', 'Тёмная морская бумага'),
  ('badge_moon', 'badge', 'standard', 'Полуночник', 'Ночной знак')
on conflict (id) do update
set
  category = excluded.category,
  rarity_id = excluded.rarity_id,
  display_name = excluded.display_name,
  description = excluded.description;
insert into coiny_qa_install.applied values ('20260814171752','expand_profile_reward_catalog','f7217beaccad8d2694f1002a98523dcad27e00b986bbd435087c418e1e372233','03c4fe15cf484bfc4145c47c46373bdb551fe464796a04121331d628659b4ad6');

-- SOURCE 20260814200000_profile_style_uploads.sql sha256:6dec25982d5f860b78ca8afbc0bb9a94f6f99618fd1811e219f2ea9f93eb6939
-- User-uploaded profile style: decoration, banner, badge.
-- Catalog IDs stay in place but are no longer required to equip a look.

alter table public.profile_cosmetics
  add column if not exists avatar_decoration_ref text,
  add column if not exists profile_banner_ref text,
  add column if not exists badge_ref text;

comment on column public.profile_cosmetics.avatar_decoration_ref is
  'storage://profile-cosmetics/{userId}/decoration_*.webp';
comment on column public.profile_cosmetics.profile_banner_ref is
  'storage://profile-cosmetics/{userId}/banner_*.webp';
comment on column public.profile_cosmetics.badge_ref is
  'storage://profile-cosmetics/{userId}/badge_*.webp';

create or replace function private.is_own_profile_style_ref(p_user_id uuid, p_slot text, p_ref text)
returns boolean
language sql
immutable
set search_path = ''
as $function$
  select
    p_ref is null
    or (
      p_slot in ('decoration', 'banner', 'badge')
      and p_ref ~ (
        '^storage://profile-cosmetics/'
        || p_user_id::text
        || '/'
        || p_slot
        || '_[0-9a-f-]{36}\.webp$'
      )
    );
$function$;

revoke execute on function private.is_own_profile_style_ref(uuid, text, text) from public, anon, authenticated;

create or replace function private.set_profile_style(p_slot text, p_reference text)
returns table (
  avatar_decoration_ref text,
  profile_banner_ref text,
  badge_ref text
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  actor uuid := (select auth.uid());
  next_ref text := nullif(btrim(coalesce(p_reference, '')), '');
begin
  if actor is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_slot not in ('decoration', 'banner', 'badge') then
    raise exception 'Unknown profile style slot' using errcode = '22023';
  end if;
  if not private.is_own_profile_style_ref(actor, p_slot, next_ref) then
    raise exception 'Profile style must be an owned sanitized upload' using errcode = '42501';
  end if;

  perform private.ensure_profile_rewards(actor);

  update public.profile_cosmetics
  set
    avatar_decoration_ref = case when p_slot = 'decoration' then next_ref else profile_cosmetics.avatar_decoration_ref end,
    profile_banner_ref = case when p_slot = 'banner' then next_ref else profile_cosmetics.profile_banner_ref end,
    badge_ref = case when p_slot = 'badge' then next_ref else profile_cosmetics.badge_ref end,
    updated_at = clock_timestamp()
  where user_id = actor;

  return query
  select
    cosmetics.avatar_decoration_ref,
    cosmetics.profile_banner_ref,
    cosmetics.badge_ref
  from public.profile_cosmetics cosmetics
  where cosmetics.user_id = actor;
end;
$function$;

create or replace function public.set_profile_style(p_slot text, p_reference text)
returns table (
  avatar_decoration_ref text,
  profile_banner_ref text,
  badge_ref text
)
language sql
security invoker
set search_path = ''
as $function$
  select * from private.set_profile_style(p_slot, p_reference);
$function$;

revoke execute on function private.set_profile_style(text, text) from public, anon;
revoke execute on function public.set_profile_style(text, text) from public, anon;
grant execute on function private.set_profile_style(text, text) to authenticated, service_role;
grant execute on function public.set_profile_style(text, text) to authenticated, service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'profile-cosmetics',
  'profile-cosmetics',
  false,
  5242880,
  array['image/avif', 'image/jpeg', 'image/png', 'image/webp']::text[]
)
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Authenticated users read profile cosmetics" on storage.objects;
create policy "Authenticated users read profile cosmetics"
  on storage.objects for select to authenticated
  using (bucket_id = 'profile-cosmetics');

drop policy if exists "Owners write profile cosmetics" on storage.objects;
create policy "Owners write profile cosmetics"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'profile-cosmetics'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Owners update profile cosmetics" on storage.objects;
create policy "Owners update profile cosmetics"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'profile-cosmetics'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Owners delete profile cosmetics" on storage.objects;
create policy "Owners delete profile cosmetics"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'profile-cosmetics'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
insert into coiny_qa_install.applied values ('20260814200000','profile_style_uploads','6dec25982d5f860b78ca8afbc0bb9a94f6f99618fd1811e219f2ea9f93eb6939','04cc3393674e777b6b0d1cd4d41c2f3f8492d7febfe81354b07e6558a24dab9c');

-- SOURCE 20260815120000_drop_profile_cosmetics.sql sha256:1cb8de305dfe94353a3d2f76962b7bea7e913e265ffd098c651e6030e37bb071
-- Remove custom profile styling, booster economy, and the reward catalog.

drop trigger if exists initialize_profile_rewards on public.profiles;

do $$
begin
  if to_regclass('public.profile_cosmetics') is not null then
    drop trigger if exists validate_profile_cosmetics_categories on public.profile_cosmetics;
  end if;
end $$;

drop function if exists public.set_profile_style(text, text);
drop function if exists private.set_profile_style(text, text);
drop function if exists private.is_own_profile_style_ref(uuid, text, text);
drop function if exists public.open_profile_booster();
drop function if exists private.open_profile_booster();
drop function if exists public.record_reward_activity();
drop function if exists private.record_reward_activity();
drop function if exists public.claim_reward_refill();
drop function if exists private.claim_reward_refill();
drop function if exists public.set_profile_cosmetic(text, text);
drop function if exists private.set_profile_cosmetic(text, text);
drop function if exists private.pick_reward_rarity(numeric);
drop function if exists private.validate_profile_cosmetics_categories();
drop function if exists private.initialize_profile_rewards();
drop function if exists private.ensure_profile_rewards(uuid);

drop table if exists public.user_collectibles;
drop table if exists public.profile_cosmetics;
drop table if exists public.user_reward_accounts;
drop table if exists public.reward_catalog;
drop table if exists public.reward_rarities;

drop policy if exists "Authenticated users read profile cosmetics" on storage.objects;
drop policy if exists "Owners write profile cosmetics" on storage.objects;
drop policy if exists "Owners update profile cosmetics" on storage.objects;
drop policy if exists "Owners delete profile cosmetics" on storage.objects;

do $$
begin
  if exists (select 1 from storage.buckets where id = 'profile-cosmetics') then
    perform storage.delete_prefix('profile-cosmetics', '');
    delete from storage.buckets where id = 'profile-cosmetics';
  end if;
exception
  when others then
    null;
end $$;
insert into coiny_qa_install.applied values ('20260815120000','drop_profile_cosmetics','1cb8de305dfe94353a3d2f76962b7bea7e913e265ffd098c651e6030e37bb071','602b4274423fe1053f25064038501583865dfe2d12d518384547c36bae93d2ca');

-- SOURCE 20260818200000_add_profile_banner.sql sha256:c7640086891596586c96c4c4834e7796bd496afba959f27c80276c50ecda31c4
-- Add profile banner support
alter table public.profiles
  add column if not exists banner text,
  add column if not exists banner_path text;
insert into coiny_qa_install.applied values ('20260818200000','add_profile_banner','c7640086891596586c96c4c4834e7796bd496afba959f27c80276c50ecda31c4','4b39c1ca211a2f06566b3242644beebea3912e0403c02cb03dd5cb91fb2bdccd');

-- SOURCE 20260819200000_profile_banner_grants.sql sha256:31222558764923c6ee88441b04693805a05b2d6adf5e5d4d0d0f055d593de8fa
-- Profile banners were added as columns without Data API GRANTs after the
-- column-level revoke. Also give banners their own private bucket so other
-- users can read cover photos (wallpapers stay owner-only).

grant select (banner, banner_path) on public.profiles to authenticated;
grant update (banner, banner_path) on public.profiles to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'banners',
  'banners',
  false,
  10485760,
  array['image/avif', 'image/jpeg', 'image/png', 'image/webp']::text[]
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Authenticated users read banners" on storage.objects;
create policy "Authenticated users read banners"
  on storage.objects
  for select
  to authenticated
  using (bucket_id = 'banners');
insert into coiny_qa_install.applied values ('20260819200000','profile_banner_grants','31222558764923c6ee88441b04693805a05b2d6adf5e5d4d0d0f055d593de8fa','70561056189f50a9538aa4649619382938e37b76762f68e3ebf941d6c1edd206');

-- SOURCE 20260827120000_auto_confirm_synthetic_auth_emails.sql sha256:4c345845a28d40684552bd3ef282486617627644bc9bbec1be503fe58fc7331a
-- Coiny identities are synthetic ({username}@coiny.users.local or legacy
-- @tg-clone.com) and cannot receive mail. Hosted Supabase defaults to
-- "Confirm email", which then returns 400 on /auth/v1/token?grant_type=password
-- ("Email not confirmed") and blocks login. Auto-confirm only those addresses.

create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated, service_role;

create or replace function private.auto_confirm_synthetic_auth_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.email is not null and (
    new.email ilike '%@coiny.users.local'
    or new.email ilike '%@tg-clone.com'
  ) then
    new.email_confirmed_at := coalesce(new.email_confirmed_at, now());
  end if;
  return new;
end;
$$;

revoke all on function private.auto_confirm_synthetic_auth_email() from public, anon, authenticated;

drop trigger if exists on_auth_user_auto_confirm_synthetic on auth.users;
create trigger on_auth_user_auto_confirm_synthetic
  before insert on auth.users
  for each row
  execute function private.auto_confirm_synthetic_auth_email();

update auth.users
set email_confirmed_at = now()
where email_confirmed_at is null
  and (
    email ilike '%@coiny.users.local'
    or email ilike '%@tg-clone.com'
  );

-- Resolve the real Auth email for a username so the client makes one
-- password grant instead of dual-path 400s (modern then legacy).
create or replace function public.resolve_username_auth_email(p_username text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select u.email
  from public.profiles as p
  join auth.users as u on u.id = p.id
  where p.username = pg_catalog.lower(pg_catalog.btrim(coalesce(p_username, '')))
  limit 1;
$$;

revoke all on function public.resolve_username_auth_email(text) from public;
grant execute on function public.resolve_username_auth_email(text) to anon, authenticated;
insert into coiny_qa_install.applied values ('20260827120000','auto_confirm_synthetic_auth_emails','4c345845a28d40684552bd3ef282486617627644bc9bbec1be503fe58fc7331a','429bb65005a06352bb22b4ae6d23d66cc2324032eecc67c2d12e6d68344aeb28');

-- SOURCE 20260827130000_restore_private_schema_usage.sql sha256:8279c0c85409830f77ff95230f76152763d933ec199553baec08d26f82f8c1ef
-- The previous synthetic-auth migration revoked USAGE on private from
-- authenticated, which broke SECURITY INVOKER wrappers that resolve
-- private.* implementations (is_chat_member, claim_e2ee_key_package, …).

revoke all on schema private from public, anon;
grant usage on schema private to authenticated, service_role;
insert into coiny_qa_install.applied values ('20260827130000','restore_private_schema_usage','8279c0c85409830f77ff95230f76152763d933ec199553baec08d26f82f8c1ef','37e254ca82e01e47c6dff428e7e95dbe954e3d484fcb9ec0a51d64063550a8cc');

-- SOURCE 20260912120000_join_chat_by_invite.sql sha256:1c4cbef4b068f5b73ba3738a5223e0ff886d48ec83095d69012cedf16ab29169
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

-- Функция join_chat_by_invite в схеме private с повышенными привилегиями (security definer)
create or replace function private.join_chat_by_invite(p_invite text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  caller_id uuid := (select auth.uid());
  clean_target text;
  is_uuid boolean := false;
  target_chat public.chats%rowtype;
  target_profile public.profiles%rowtype;
  res_chat_id uuid;
  is_member boolean := false;
  allow_add boolean := true;
begin
  if caller_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  clean_target := btrim(regexp_replace(coalesce(p_invite, ''), '^@+', ''));
  if clean_target = '' then
    raise exception 'Invalid invite identifier' using errcode = '22023';
  end if;

  is_uuid := clean_target ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

  -- 1. Обработка UUID
  if is_uuid then
    select * into target_chat
    from public.chats
    where id = clean_target::uuid;

    if found then
      select exists (
        select 1 from public.chat_members
        where chat_id = target_chat.id and profile_id = caller_id
      ) into is_member;

      if is_member then
        return jsonb_build_object(
          'chat_id', target_chat.id,
          'type', target_chat.type,
          'name', target_chat.name,
          'username', target_chat.username,
          'status', 'already_member'
        );
      end if;

      if target_chat.type = 'channel' then
        insert into public.chat_members (chat_id, profile_id, role)
        values (target_chat.id, caller_id, 'member')
        on conflict (chat_id, profile_id) do nothing;

        return jsonb_build_object(
          'chat_id', target_chat.id,
          'type', 'channel',
          'name', target_chat.name,
          'username', target_chat.username,
          'status', 'joined'
        );
      elsif target_chat.type = 'group' then
        allow_add := coalesce((target_chat.settings ->> 'allow_add_members')::boolean, true);
        if not allow_add then
          raise exception 'Приглашения в данную группу отключены' using errcode = '42501';
        end if;

        insert into public.chat_members (chat_id, profile_id, role)
        values (target_chat.id, caller_id, 'member')
        on conflict (chat_id, profile_id) do nothing;

        return jsonb_build_object(
          'chat_id', target_chat.id,
          'type', 'group',
          'name', target_chat.name,
          'username', target_chat.username,
          'status', 'joined'
        );
      else
        raise exception 'Нельзя присоединиться к личному диалогу по идентификатору' using errcode = '42501';
      end if;
    end if;

    -- Если чат по UUID не найден, проверяем профиль пользователя
    select * into target_profile
    from public.profiles
    where id = clean_target::uuid;

    if found then
      if target_profile.id = caller_id then
        res_chat_id := public.ensure_saved_messages_chat();
        return jsonb_build_object(
          'chat_id', res_chat_id,
          'type', 'saved',
          'name', 'Избранное',
          'username', null,
          'status', 'self'
        );
      else
        res_chat_id := private.ensure_personal_chat(target_profile.id);
        return jsonb_build_object(
          'chat_id', res_chat_id,
          'type', 'personal',
          'name', coalesce(target_profile.display_name, target_profile.username),
          'username', target_profile.username,
          'status', 'personal_created'
        );
      end if;
    end if;

    raise exception 'Чат или профиль с указанным UUID не найден' using errcode = 'P0002';
  end if;

  -- 2. Обработка имени пользователя (username / slug)
  -- Поиск в каналах и группах
  select * into target_chat
  from public.chats
  where lower(username) = lower(clean_target);

  if found then
    select exists (
      select 1 from public.chat_members
      where chat_id = target_chat.id and profile_id = caller_id
    ) into is_member;

    if is_member then
      return jsonb_build_object(
        'chat_id', target_chat.id,
        'type', target_chat.type,
        'name', target_chat.name,
        'username', target_chat.username,
        'status', 'already_member'
      );
    end if;

    if target_chat.type = 'channel' then
      insert into public.chat_members (chat_id, profile_id, role)
      values (target_chat.id, caller_id, 'member')
      on conflict (chat_id, profile_id) do nothing;

      return jsonb_build_object(
        'chat_id', target_chat.id,
        'type', 'channel',
        'name', target_chat.name,
        'username', target_chat.username,
        'status', 'joined'
      );
    elsif target_chat.type = 'group' then
      allow_add := coalesce((target_chat.settings ->> 'allow_add_members')::boolean, true);
      if not allow_add then
        raise exception 'Приглашения в данную группу отключены' using errcode = '42501';
      end if;

      insert into public.chat_members (chat_id, profile_id, role)
      values (target_chat.id, caller_id, 'member')
      on conflict (chat_id, profile_id) do nothing;

      return jsonb_build_object(
        'chat_id', target_chat.id,
        'type', 'group',
        'name', target_chat.name,
        'username', target_chat.username,
        'status', 'joined'
      );
    end if;
  end if;

  -- Поиск в профилях пользователей
  select * into target_profile
  from public.profiles
  where lower(username) = lower(clean_target);

  if found then
    if target_profile.id = caller_id then
      res_chat_id := public.ensure_saved_messages_chat();
      return jsonb_build_object(
        'chat_id', res_chat_id,
        'type', 'saved',
        'name', 'Избранное',
        'username', null,
        'status', 'self'
      );
    else
      res_chat_id := private.ensure_personal_chat(target_profile.id);
      return jsonb_build_object(
        'chat_id', res_chat_id,
        'type', 'personal',
        'name', coalesce(target_profile.display_name, target_profile.username),
        'username', target_profile.username,
        'status', 'personal_created'
      );
    end if;
  end if;

  raise exception 'Чат или профиль с никнеймом % не найден', clean_target using errcode = 'P0002';
end;
$$;

revoke execute on function private.join_chat_by_invite(text) from public, anon;
grant execute on function private.join_chat_by_invite(text) to authenticated;

-- Публичная обертка с security invoker
create or replace function public.join_chat_by_invite(p_invite text)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.join_chat_by_invite(p_invite);
$$;

revoke execute on function public.join_chat_by_invite(text) from public, anon;
grant execute on function public.join_chat_by_invite(text) to authenticated;
insert into coiny_qa_install.applied values ('20260912120000','join_chat_by_invite','1c4cbef4b068f5b73ba3738a5223e0ff886d48ec83095d69012cedf16ab29169','28b1b64a7444858e91af638be364d30901d9c5b48172d08e84dbe0ec5d925542');

update coiny_qa_install.state set step=4 where id=1;
commit;
