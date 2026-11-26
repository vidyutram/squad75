-- =====================================================================
--  Squad 75 — database setup
--  Paste this whole file into Supabase → SQL Editor → Run.
--  Safe to re-run (it won't wipe your data).
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------

-- One row: challenge settings + the invite code new members need.
create table if not exists public.app_config (
  id             int primary key default 1 check (id = 1),
  challenge_name text not null default '75 Hard',
  start_date     date not null default (now() at time zone 'Asia/Kolkata')::date,
  length_days    int  not null default 75 check (length_days between 1 and 365),
  timezone       text not null default 'Asia/Kolkata',
  max_members    int  not null default 3,
  invite_code    text not null default encode(extensions.gen_random_bytes(3), 'hex')
);

create table if not exists public.members (
  id           uuid primary key default gen_random_uuid(),
  username     text not null unique check (username ~ '^[a-z0-9_]{2,20}$'),
  display_name text not null check (char_length(display_name) between 1 and 40),
  avatar_path  text,
  created_at   timestamptz not null default now()
);

-- PIN hashes live in their own table that the app can never read directly.
create table if not exists public.member_secrets (
  member_id       uuid primary key references public.members(id) on delete cascade,
  pin_hash        text not null,
  failed_attempts int  not null default 0,
  locked_until    timestamptz
);

-- Each phone/browser gets an anonymous Supabase session; this maps it to a member
-- once the correct PIN has been entered.
create table if not exists public.devices (
  auth_uid   uuid primary key,
  member_id  uuid not null references public.members(id) on delete cascade,
  created_at timestamptz not null default now()
);

-- owner_id NULL = shared rule (applies to everyone); otherwise a personal rule.
create table if not exists public.rules (
  id          uuid primary key default gen_random_uuid(),
  title       text not null check (char_length(title) between 1 and 80),
  owner_id    uuid references public.members(id) on delete cascade,
  position    int  not null default 0,
  created_at  timestamptz not null default now(),
  archived_at timestamptz
);

create table if not exists public.checkins (
  member_id  uuid not null references public.members(id) on delete cascade,
  day        date not null,
  rule_id    uuid not null references public.rules(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (member_id, day, rule_id)
);

create table if not exists public.posts (
  id         uuid primary key default gen_random_uuid(),
  member_id  uuid not null references public.members(id) on delete cascade,
  day        date not null,
  caption    text check (char_length(caption) <= 500),
  image_path text,
  created_at timestamptz not null default now()
);
create index if not exists posts_created_idx on public.posts (created_at desc);

create table if not exists public.reactions (
  post_id   uuid not null references public.posts(id) on delete cascade,
  member_id uuid not null references public.members(id) on delete cascade,
  emoji     text not null check (emoji in ('🔥','💪','👏','😂','😮')),
  primary key (post_id, member_id, emoji)
);

-- ---------------------------------------------------------------------
-- Helper functions
-- ---------------------------------------------------------------------

create or replace function public.current_member() returns uuid
language sql stable security definer set search_path = public as $$
  select member_id from public.devices where auth_uid = auth.uid()
$$;

create or replace function public.app_today() returns date
language sql stable security definer set search_path = public as $$
  select (now() at time zone coalesce(
            (select timezone from public.app_config where id = 1), 'Asia/Kolkata'))::date
$$;

-- What the lock screen needs before you're signed in: who's in the squad.
create or replace function public.lobby() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'members', coalesce((
        select json_agg(json_build_object(
                 'id', id, 'username', username,
                 'display_name', display_name, 'avatar_path', avatar_path)
               order by created_at)
        from public.members), '[]'::json),
    'max_members', coalesce((select max_members from public.app_config where id = 1), 3),
    'me', public.current_member()
  )
$$;

create or replace function public.join_squad(
  p_invite text, p_username text, p_display_name text, p_pin text,
  p_personal_rule text default null
) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_cfg public.app_config;
  v_id  uuid;
  v_username text := lower(trim(p_username));
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;

  select * into v_cfg from public.app_config where id = 1 for update;
  if not found then raise exception 'App is not set up yet'; end if;
  if lower(trim(coalesce(p_invite, ''))) <> lower(v_cfg.invite_code) then
    raise exception 'Wrong invite code';
  end if;
  if (select count(*) from public.members) >= v_cfg.max_members then
    raise exception 'The squad is full';
  end if;
  if coalesce(p_pin, '') !~ '^[0-9]{4,6}$' then
    raise exception 'PIN must be 4–6 digits';
  end if;
  if v_username !~ '^[a-z0-9_]{2,20}$' then
    raise exception 'Username: 2–20 characters, letters/numbers/underscore';
  end if;
  if exists (select 1 from public.members where username = v_username) then
    raise exception 'That username is taken';
  end if;

  insert into public.members (username, display_name)
    values (v_username, trim(p_display_name)) returning id into v_id;
  insert into public.member_secrets (member_id, pin_hash)
    values (v_id, crypt(p_pin, gen_salt('bf')));
  insert into public.devices (auth_uid, member_id) values (auth.uid(), v_id)
    on conflict (auth_uid) do update set member_id = excluded.member_id, created_at = now();

  if coalesce(trim(p_personal_rule), '') <> '' then
    insert into public.rules (title, owner_id, position)
      values (trim(p_personal_rule), v_id, 100);
  end if;
  return v_id;
end $$;

-- Returns 'ok' | 'wrong_pin' | 'locked' | 'no_member' | 'not_signed_in'.
-- Never raises on a wrong PIN, so the failed-attempt counter is actually saved.
create or replace function public.link_device(p_member uuid, p_pin text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare s public.member_secrets;
begin
  if auth.uid() is null then return 'not_signed_in'; end if;
  select * into s from public.member_secrets where member_id = p_member for update;
  if not found then return 'no_member'; end if;
  if s.locked_until is not null and s.locked_until > now() then return 'locked'; end if;

  if s.pin_hash = crypt(coalesce(p_pin, ''), s.pin_hash) then
    update public.member_secrets set failed_attempts = 0, locked_until = null
      where member_id = p_member;
    insert into public.devices (auth_uid, member_id) values (auth.uid(), p_member)
      on conflict (auth_uid) do update set member_id = excluded.member_id, created_at = now();
    return 'ok';
  end if;

  -- 5 wrong tries → locked for 15 minutes
  update public.member_secrets set
    failed_attempts = case when s.failed_attempts + 1 >= 5 then 0 else s.failed_attempts + 1 end,
    locked_until    = case when s.failed_attempts + 1 >= 5 then now() + interval '15 minutes' else null end
  where member_id = p_member;
  return case when s.failed_attempts + 1 >= 5 then 'locked' else 'wrong_pin' end;
end $$;

create or replace function public.change_pin(p_old text, p_new text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare v_me uuid := public.current_member(); s public.member_secrets;
begin
  if v_me is null then return 'not_signed_in'; end if;
  if coalesce(p_new, '') !~ '^[0-9]{4,6}$' then return 'bad_format'; end if;
  select * into s from public.member_secrets where member_id = v_me;
  if s.pin_hash <> crypt(coalesce(p_old, ''), s.pin_hash) then return 'wrong_pin'; end if;
  update public.member_secrets set pin_hash = crypt(p_new, gen_salt('bf')) where member_id = v_me;
  return 'ok';
end $$;

create or replace function public.unlink_device() returns void
language sql security definer set search_path = public as $$
  delete from public.devices where auth_uid = auth.uid()
$$;

-- ---------------------------------------------------------------------
-- Permissions
-- ---------------------------------------------------------------------
revoke all on function public.current_member()  from public, anon;
revoke all on function public.app_today()        from public, anon;
revoke all on function public.lobby()            from public, anon;
revoke all on function public.join_squad(text, text, text, text, text) from public, anon;
revoke all on function public.link_device(uuid, text) from public, anon;
revoke all on function public.change_pin(text, text)  from public, anon;
revoke all on function public.unlink_device()    from public, anon;
grant execute on function public.current_member(), public.app_today(), public.lobby(),
  public.join_squad(text, text, text, text, text), public.link_device(uuid, text),
  public.change_pin(text, text), public.unlink_device() to authenticated;

alter table public.app_config     enable row level security;
alter table public.members        enable row level security;
alter table public.member_secrets enable row level security;  -- no policies = no access
alter table public.devices        enable row level security;  -- no policies = no access
alter table public.rules          enable row level security;
alter table public.checkins       enable row level security;
alter table public.posts          enable row level security;
alter table public.reactions      enable row level security;

revoke all on public.member_secrets, public.devices from anon, authenticated;
revoke all on public.app_config, public.members, public.rules,
              public.checkins, public.posts, public.reactions from anon;

-- Column-level limits on what members can edit
revoke insert, update, delete on public.members from authenticated;
grant  update (username, display_name, avatar_path) on public.members to authenticated;
revoke insert, update, delete on public.app_config from authenticated;
grant  update (challenge_name, start_date, length_days) on public.app_config to authenticated;
revoke delete on public.rules from authenticated;

do $$
declare t text; p text;
begin
  -- drop old policies so the script is re-runnable
  for t, p in select tablename, policyname from pg_policies
              where schemaname = 'public'
                and tablename in ('app_config','members','rules','checkins','posts','reactions')
  loop
    execute format('drop policy %I on public.%I', p, t);
  end loop;
end $$;

create policy cfg_read   on public.app_config for select to authenticated using (public.current_member() is not null);
create policy cfg_update on public.app_config for update to authenticated
  using (public.current_member() is not null) with check (public.current_member() is not null);

create policy mem_read   on public.members for select to authenticated using (public.current_member() is not null);
create policy mem_update on public.members for update to authenticated
  using (id = public.current_member()) with check (id = public.current_member());

create policy rules_read on public.rules for select to authenticated using (public.current_member() is not null);
create policy rules_insert on public.rules for insert to authenticated
  with check (public.current_member() is not null and (owner_id is null or owner_id = public.current_member()));
create policy rules_update on public.rules for update to authenticated
  using      (public.current_member() is not null and (owner_id is null or owner_id = public.current_member()))
  with check (public.current_member() is not null and (owner_id is null or owner_id = public.current_member()));

-- You can only tick your own boxes, and only for today or yesterday.
create policy chk_read on public.checkins for select to authenticated using (public.current_member() is not null);
create policy chk_insert on public.checkins for insert to authenticated
  with check (member_id = public.current_member()
              and day between public.app_today() - 1 and public.app_today());
create policy chk_delete on public.checkins for delete to authenticated
  using (member_id = public.current_member()
         and day between public.app_today() - 1 and public.app_today());

create policy posts_read on public.posts for select to authenticated using (public.current_member() is not null);
create policy posts_insert on public.posts for insert to authenticated
  with check (member_id = public.current_member()
              and day between public.app_today() - 1 and public.app_today());
create policy posts_delete on public.posts for delete to authenticated
  using (member_id = public.current_member());

create policy react_read on public.reactions for select to authenticated using (public.current_member() is not null);
create policy react_insert on public.reactions for insert to authenticated
  with check (member_id = public.current_member());
create policy react_delete on public.reactions for delete to authenticated
  using (member_id = public.current_member());

-- ---------------------------------------------------------------------
-- Photo storage: "photos" is private (signed URLs), "avatars" is public.
-- Everyone can only upload into a folder named after their own member id.
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('photos',  'photos',  false, 5242880, array['image/jpeg','image/png','image/webp']),
  ('avatars', 'avatars', true,  2097152, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;

drop policy if exists "squad75 read"   on storage.objects;
drop policy if exists "squad75 insert" on storage.objects;
drop policy if exists "squad75 delete" on storage.objects;

create policy "squad75 read" on storage.objects for select to authenticated
  using (bucket_id in ('photos','avatars') and public.current_member() is not null);
create policy "squad75 insert" on storage.objects for insert to authenticated
  with check (bucket_id in ('photos','avatars')
              and (storage.foldername(name))[1] = public.current_member()::text);
create policy "squad75 delete" on storage.objects for delete to authenticated
  using (bucket_id in ('photos','avatars')
         and (storage.foldername(name))[1] = public.current_member()::text);

-- ---------------------------------------------------------------------
-- Live updates
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['app_config','members','rules','checkins','posts','reactions'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null;
    end;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- Starting data (only inserted the first time). Edit rules later in the app.
-- ---------------------------------------------------------------------
insert into public.app_config (id) values (1) on conflict (id) do nothing;

insert into public.rules (title, position)
select title, pos from (values
  ('Workout #1 — 45 min', 1),
  ('Workout #2 — 45 min, outdoors', 2),
  ('Stick to the diet · no alcohol, no cheat meals', 3),
  ('Drink 3.7 L of water', 4),
  ('Read 10 pages (non-fiction)', 5)
) as v(title, pos)
where not exists (select 1 from public.rules);

-- 👇 Your invite code. Share it with your two friends.
select invite_code as "YOUR INVITE CODE", start_date, length_days from public.app_config;
