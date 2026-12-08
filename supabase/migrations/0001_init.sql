-- ============================================================================
-- TURF XI — Supabase schema, Row Level Security and weekly workflow functions
-- Run this in the Supabase SQL editor (or `supabase db push`) before connecting
-- the app. It creates no data: groups, players and weeks are created by admins.
-- ============================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- profiles ---
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null,
  created_at timestamptz not null default now()
);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, display_name)
  values (
    new.id,
    coalesce(nullif(new.raw_user_meta_data ->> 'display_name', ''), split_part(new.email, '@', 1))
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ------------------------------------------------------------------ groups ---
create table if not exists public.groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 60),
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now()
);

-- ----------------------------------------------------------------- players ---
create table if not exists public.players (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups (id) on delete cascade,
  user_id uuid references public.profiles (id) on delete set null,
  name text not null check (length(trim(name)) between 1 and 40),
  role text not null default 'player' check (role in ('admin', 'captain', 'player', 'scorer')),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create index if not exists players_group_idx on public.players (group_id);
create unique index if not exists players_group_user_idx
  on public.players (group_id, user_id) where user_id is not null;

-- ------------------------------------------------------------- invitations ---
create table if not exists public.invitations (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups (id) on delete cascade,
  code text not null unique,
  role text not null default 'player' check (role in ('captain', 'player', 'scorer')),
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  used_by uuid references public.profiles (id) on delete set null,
  used_at timestamptz
);

-- ------------------------------------------------------------------- weeks ---
create table if not exists public.weeks (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups (id) on delete cascade,
  week_start date not null,
  status text not null default 'poll_open'
    check (status in ('poll_open', 'captains_set', 'frozen', 'completed')),
  poll_opened_at timestamptz not null default now(),
  captains_set_at timestamptz,
  frozen_at timestamptz,
  completed_at timestamptz,
  unique (group_id, week_start)
);

-- ------------------------------------------------------------ availability ---
create table if not exists public.availability (
  id uuid primary key default gen_random_uuid(),
  week_id uuid not null references public.weeks (id) on delete cascade,
  player_id uuid not null references public.players (id) on delete cascade,
  status text not null check (status in ('in', 'out', 'maybe')),
  updated_at timestamptz not null default now(),
  flagged boolean not null default false,
  note text,
  unique (week_id, player_id)
);

-- ------------------------------------------------------------------- teams ---
create table if not exists public.teams (
  id uuid primary key default gen_random_uuid(),
  week_id uuid not null references public.weeks (id) on delete cascade,
  captain_player_id uuid not null references public.players (id) on delete cascade,
  name text not null,
  created_at timestamptz not null default now(),
  unique (week_id, captain_player_id)
);

create table if not exists public.team_members (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams (id) on delete cascade,
  player_id uuid not null references public.players (id) on delete cascade,
  is_substitute boolean not null default false,
  added_at timestamptz not null default now(),
  unique (team_id, player_id)
);

-- ----------------------------------------------------------------- matches ---
create table if not exists public.matches (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups (id) on delete cascade,
  week_id uuid not null references public.weeks (id) on delete cascade,
  team_a_id uuid not null references public.teams (id) on delete cascade,
  team_b_id uuid not null references public.teams (id) on delete cascade,
  status text not null default 'scheduled' check (status in ('scheduled', 'completed')),
  result jsonb,
  scorer_player_id uuid references public.players (id) on delete set null,
  played_on date,
  created_at timestamptz not null default now(),
  unique (week_id)
);

-- =========================================================== helper functions
create or replace function public.current_player_id()
returns uuid
language sql stable security definer set search_path = public
as $$
  select id from public.players where user_id = auth.uid() order by created_at limit 1;
$$;

create or replace function public.current_group_id()
returns uuid
language sql stable security definer set search_path = public
as $$
  select group_id from public.players where user_id = auth.uid() order by created_at limit 1;
$$;

create or replace function public.is_group_member(p_group uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.players where group_id = p_group and user_id = auth.uid()
  );
$$;

create or replace function public.is_group_admin(p_group uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.players
    where group_id = p_group and user_id = auth.uid() and role = 'admin'
  );
$$;

create or replace function public.week_group_id(p_week uuid)
returns uuid
language sql stable security definer set search_path = public
as $$ select group_id from public.weeks where id = p_week; $$;

create or replace function public.is_week_captain(p_week uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1
    from public.teams t
    join public.players p on p.id = t.captain_player_id
    where t.week_id = p_week and p.user_id = auth.uid()
  );
$$;

create or replace function public.is_team_captain(p_team uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1
    from public.teams t
    join public.players p on p.id = t.captain_player_id
    where t.id = p_team and p.user_id = auth.uid()
  );
$$;

create or replace function public.is_week_scorer(p_week uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1
    from public.matches m
    join public.players p on p.id = m.scorer_player_id
    where m.week_id = p_week and p.user_id = auth.uid()
  );
$$;

create or replace function public.week_is_editable(p_week uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select coalesce(
    (select status in ('poll_open', 'captains_set') from public.weeks where id = p_week),
    false
  );
$$;

-- =================================================================== triggers
-- Players may edit their own name, but only admins change roles or membership.
create or replace function public.guard_player_update()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if public.is_group_admin(old.group_id) then
    return new;
  end if;
  if new.role is distinct from old.role
     or new.active is distinct from old.active
     or new.group_id is distinct from old.group_id
     or new.user_id is distinct from old.user_id then
    raise exception 'Only an admin can change roles or membership.';
  end if;
  return new;
end;
$$;

drop trigger if exists players_guard_update on public.players;
create trigger players_guard_update
  before update on public.players
  for each row execute function public.guard_player_update();

-- A player can only be selected when IN, and never by both teams of one week.
create or replace function public.validate_team_member()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_week uuid;
  v_status text;
  v_vote text;
begin
  select t.week_id into v_week from public.teams t where t.id = new.team_id;
  if v_week is null then
    raise exception 'Team not found.';
  end if;

  select status into v_status from public.weeks where id = v_week;
  if v_status in ('frozen', 'completed') then
    raise exception 'Teams are confirmed and frozen for this week.';
  end if;

  select status into v_vote
  from public.availability
  where week_id = v_week and player_id = new.player_id;
  if v_vote is distinct from 'in' then
    raise exception 'Only players marked IN can be selected.';
  end if;

  if exists (
    select 1
    from public.team_members tm
    join public.teams t on t.id = tm.team_id
    where t.week_id = v_week
      and tm.player_id = new.player_id
      and tm.team_id <> new.team_id
  ) then
    raise exception 'That player is already in the other team.';
  end if;

  return new;
end;
$$;

drop trigger if exists team_members_validate on public.team_members;
create trigger team_members_validate
  before insert or update on public.team_members
  for each row execute function public.validate_team_member();

-- The assigned scorer may only write the result fields.
create or replace function public.guard_match_update()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if public.is_group_admin(old.group_id) then
    return new;
  end if;
  if new.team_a_id is distinct from old.team_a_id
     or new.team_b_id is distinct from old.team_b_id
     or new.week_id is distinct from old.week_id
     or new.scorer_player_id is distinct from old.scorer_player_id then
    raise exception 'Only an admin can change the match setup.';
  end if;
  return new;
end;
$$;

drop trigger if exists matches_guard_update on public.matches;
create trigger matches_guard_update
  before update on public.matches
  for each row execute function public.guard_match_update();

-- ======================================================================== RLS
alter table public.profiles enable row level security;
alter table public.groups enable row level security;
alter table public.players enable row level security;
alter table public.invitations enable row level security;
alter table public.weeks enable row level security;
alter table public.availability enable row level security;
alter table public.teams enable row level security;
alter table public.team_members enable row level security;
alter table public.matches enable row level security;

-- profiles
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated
  using (
    id = auth.uid()
    or exists (
      select 1
      from public.players me
      join public.players them on them.group_id = me.group_id
      where me.user_id = auth.uid() and them.user_id = profiles.id
    )
  );

drop policy if exists profiles_upsert_self on public.profiles;
create policy profiles_upsert_self on public.profiles for insert to authenticated
  with check (id = auth.uid());

drop policy if exists profiles_update_self on public.profiles;
create policy profiles_update_self on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- groups
drop policy if exists groups_select on public.groups;
create policy groups_select on public.groups for select to authenticated
  using (public.is_group_member(id));

drop policy if exists groups_insert on public.groups;
create policy groups_insert on public.groups for insert to authenticated
  with check (created_by = auth.uid());

drop policy if exists groups_update on public.groups;
create policy groups_update on public.groups for update to authenticated
  using (public.is_group_admin(id)) with check (public.is_group_admin(id));

drop policy if exists groups_delete on public.groups;
create policy groups_delete on public.groups for delete to authenticated
  using (public.is_group_admin(id));

-- players
drop policy if exists players_select on public.players;
create policy players_select on public.players for select to authenticated
  using (public.is_group_member(group_id));

drop policy if exists players_insert on public.players;
create policy players_insert on public.players for insert to authenticated
  with check (public.is_group_admin(group_id));

drop policy if exists players_update on public.players;
create policy players_update on public.players for update to authenticated
  using (public.is_group_admin(group_id) or user_id = auth.uid())
  with check (public.is_group_admin(group_id) or user_id = auth.uid());

drop policy if exists players_delete on public.players;
create policy players_delete on public.players for delete to authenticated
  using (public.is_group_admin(group_id));

-- invitations (codes are never exposed to non-admins)
drop policy if exists invitations_select on public.invitations;
create policy invitations_select on public.invitations for select to authenticated
  using (public.is_group_admin(group_id));

drop policy if exists invitations_insert on public.invitations;
create policy invitations_insert on public.invitations for insert to authenticated
  with check (public.is_group_admin(group_id));

drop policy if exists invitations_delete on public.invitations;
create policy invitations_delete on public.invitations for delete to authenticated
  using (public.is_group_admin(group_id));

-- weeks
drop policy if exists weeks_select on public.weeks;
create policy weeks_select on public.weeks for select to authenticated
  using (public.is_group_member(group_id));

drop policy if exists weeks_insert on public.weeks;
create policy weeks_insert on public.weeks for insert to authenticated
  with check (public.is_group_admin(group_id));

drop policy if exists weeks_update on public.weeks;
create policy weeks_update on public.weeks for update to authenticated
  using (public.is_group_admin(group_id) or public.is_week_scorer(id))
  with check (public.is_group_admin(group_id) or public.is_week_scorer(id));

drop policy if exists weeks_delete on public.weeks;
create policy weeks_delete on public.weeks for delete to authenticated
  using (public.is_group_admin(group_id));

-- availability
drop policy if exists availability_select on public.availability;
create policy availability_select on public.availability for select to authenticated
  using (public.is_group_member(public.week_group_id(week_id)));

drop policy if exists availability_write on public.availability;
create policy availability_write on public.availability for insert to authenticated
  with check (
    public.week_is_editable(week_id)
    and (
      public.is_group_admin(public.week_group_id(week_id))
      or player_id = public.current_player_id()
    )
  );

drop policy if exists availability_update on public.availability;
create policy availability_update on public.availability for update to authenticated
  using (
    public.week_is_editable(week_id)
    and (
      public.is_group_admin(public.week_group_id(week_id))
      or player_id = public.current_player_id()
    )
  )
  with check (public.is_group_admin(public.week_group_id(week_id)) or player_id = public.current_player_id());

-- teams
drop policy if exists teams_select on public.teams;
create policy teams_select on public.teams for select to authenticated
  using (public.is_group_member(public.week_group_id(week_id)));

drop policy if exists teams_insert on public.teams;
create policy teams_insert on public.teams for insert to authenticated
  with check (public.is_group_admin(public.week_group_id(week_id)));

drop policy if exists teams_update on public.teams;
create policy teams_update on public.teams for update to authenticated
  using (
    public.week_is_editable(week_id)
    and (public.is_group_admin(public.week_group_id(week_id)) or public.is_team_captain(id))
  )
  with check (public.is_group_admin(public.week_group_id(week_id)) or public.is_team_captain(id));

drop policy if exists teams_delete on public.teams;
create policy teams_delete on public.teams for delete to authenticated
  using (
    public.week_is_editable(week_id)
    and (public.is_group_admin(public.week_group_id(week_id)) or public.is_team_captain(id))
  );

-- team_members
drop policy if exists team_members_select on public.team_members;
create policy team_members_select on public.team_members for select to authenticated
  using (
    public.is_group_member(
      public.week_group_id((select t.week_id from public.teams t where t.id = team_id))
    )
  );

drop policy if exists team_members_insert on public.team_members;
create policy team_members_insert on public.team_members for insert to authenticated
  with check (
    public.is_group_admin(public.week_group_id((select t.week_id from public.teams t where t.id = team_id)))
    or public.is_team_captain(team_id)
  );

drop policy if exists team_members_update on public.team_members;
create policy team_members_update on public.team_members for update to authenticated
  using (
    public.is_group_admin(public.week_group_id((select t.week_id from public.teams t where t.id = team_id)))
    or public.is_team_captain(team_id)
  )
  with check (
    public.is_group_admin(public.week_group_id((select t.week_id from public.teams t where t.id = team_id)))
    or public.is_team_captain(team_id)
  );

drop policy if exists team_members_delete on public.team_members;
create policy team_members_delete on public.team_members for delete to authenticated
  using (
    public.is_group_admin(public.week_group_id((select t.week_id from public.teams t where t.id = team_id)))
    or public.is_team_captain(team_id)
  );

-- matches
drop policy if exists matches_select on public.matches;
create policy matches_select on public.matches for select to authenticated
  using (public.is_group_member(group_id));

drop policy if exists matches_insert on public.matches;
create policy matches_insert on public.matches for insert to authenticated
  with check (public.is_group_admin(group_id));

drop policy if exists matches_update on public.matches;
create policy matches_update on public.matches for update to authenticated
  using (public.is_group_admin(group_id) or public.is_week_scorer(week_id))
  with check (public.is_group_admin(group_id) or public.is_week_scorer(week_id));

-- ============================================================ workflow RPCs
create or replace function public.create_group(p_name text)
returns public.groups
language plpgsql security definer set search_path = public
as $$
declare
  v_group public.groups;
  v_name text;
begin
  if auth.uid() is null then
    raise exception 'Not signed in.';
  end if;
  if exists (select 1 from public.players where user_id = auth.uid()) then
    raise exception 'You already belong to a group.';
  end if;

  insert into public.groups (name, created_by)
  values (coalesce(nullif(trim(p_name), ''), 'My Turf Group'), auth.uid())
  returning * into v_group;

  select coalesce(nullif(display_name, ''), 'Admin') into v_name
  from public.profiles where id = auth.uid();

  insert into public.players (group_id, user_id, name, role, active)
  values (v_group.id, auth.uid(), coalesce(v_name, 'Admin'), 'admin', true);

  return v_group;
end;
$$;

create or replace function public.create_invitation(p_role text)
returns public.invitations
language plpgsql security definer set search_path = public
as $$
declare
  v_group uuid := public.current_group_id();
  v_inv public.invitations;
begin
  if v_group is null or not public.is_group_admin(v_group) then
    raise exception 'Only an admin can create invitations.';
  end if;
  if p_role not in ('captain', 'player', 'scorer') then
    raise exception 'Invitations cannot grant admin access.';
  end if;

  insert into public.invitations (group_id, code, role, created_by)
  values (
    v_group,
    upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)),
    p_role,
    auth.uid()
  )
  returning * into v_inv;

  return v_inv;
end;
$$;

create or replace function public.join_group(p_code text)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_inv public.invitations;
  v_name text;
begin
  if auth.uid() is null then
    raise exception 'Not signed in.';
  end if;
  if exists (select 1 from public.players where user_id = auth.uid()) then
    raise exception 'You already belong to a group.';
  end if;

  select * into v_inv
  from public.invitations
  where code = upper(regexp_replace(p_code, '[^A-Za-z0-9]', '', 'g'))
  for update;

  if v_inv.id is null then
    raise exception 'Invitation code not found.';
  end if;
  if v_inv.used_by is not null then
    raise exception 'That invitation has already been used.';
  end if;
  if v_inv.expires_at < now() then
    raise exception 'That invitation has expired.';
  end if;

  select coalesce(nullif(display_name, ''), 'Player') into v_name
  from public.profiles where id = auth.uid();

  insert into public.players (group_id, user_id, name, role, active)
  values (v_inv.group_id, auth.uid(), coalesce(v_name, 'Player'), v_inv.role, true);

  update public.invitations
  set used_by = auth.uid(), used_at = now()
  where id = v_inv.id;
end;
$$;

create or replace function public.add_guest_player(p_name text)
returns public.players
language plpgsql security definer set search_path = public
as $$
declare
  v_group uuid := public.current_group_id();
  v_player public.players;
begin
  if v_group is null or not public.is_group_admin(v_group) then
    raise exception 'Only an admin can add players.';
  end if;
  if length(trim(coalesce(p_name, ''))) = 0 then
    raise exception 'Player name is required.';
  end if;

  insert into public.players (group_id, user_id, name, role, active)
  values (v_group, null, trim(p_name), 'player', true)
  returning * into v_player;

  return v_player;
end;
$$;

create or replace function public.assign_captains(p_week_id uuid, p_captain_ids uuid[])
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_group uuid;
  v_ids uuid[];
  v_team_a uuid;
  v_team_b uuid;
  v_name_a text;
  v_name_b text;
begin
  select group_id into v_group from public.weeks where id = p_week_id;
  if v_group is null then
    raise exception 'Week not found.';
  end if;
  if not public.is_group_admin(v_group) then
    raise exception 'Only an admin can assign captains.';
  end if;

  select array_agg(distinct id) into v_ids from unnest(p_captain_ids) as id;
  if v_ids is null or array_length(v_ids, 1) <> 2 then
    raise exception 'Pick exactly two different captains.';
  end if;

  if exists (
    select 1 from unnest(v_ids) as id
    where not exists (select 1 from public.players where players.id = id and group_id = v_group)
  ) then
    raise exception 'Both captains must be in this group.';
  end if;

  delete from public.matches where week_id = p_week_id;
  delete from public.teams where week_id = p_week_id;

  update public.players set role = 'player'
  where group_id = v_group and role = 'captain' and id <> all (v_ids);

  update public.players set role = 'captain' where id = any (v_ids);

  select name into v_name_a from public.players where id = v_ids[1];
  select name into v_name_b from public.players where id = v_ids[2];

  insert into public.teams (week_id, captain_player_id, name)
  values (p_week_id, v_ids[1], split_part(v_name_a, ' ', 1) || '''s XI')
  returning id into v_team_a;

  insert into public.teams (week_id, captain_player_id, name)
  values (p_week_id, v_ids[2], split_part(v_name_b, ' ', 1) || '''s XI')
  returning id into v_team_b;

  update public.weeks
  set status = 'captains_set', captains_set_at = now()
  where id = p_week_id;

  insert into public.matches (group_id, week_id, team_a_id, team_b_id, status)
  values (v_group, p_week_id, v_team_a, v_team_b, 'scheduled');
end;
$$;

create or replace function public.clear_captains(p_week_id uuid)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_group uuid;
begin
  select group_id into v_group from public.weeks where id = p_week_id;
  if v_group is null then
    raise exception 'Week not found.';
  end if;
  if not public.is_group_admin(v_group) then
    raise exception 'Only an admin can reset the captains.';
  end if;

  delete from public.matches where week_id = p_week_id;
  delete from public.teams where week_id = p_week_id;

  update public.players set role = 'player' where group_id = v_group and role = 'captain';

  update public.weeks
  set status = 'poll_open', captains_set_at = null, frozen_at = null
  where id = p_week_id;
end;
$$;

create or replace function public.freeze_week(p_week_id uuid)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_group uuid;
  v_teams int;
  v_a int;
  v_b int;
  v_team_a uuid;
  v_team_b uuid;
begin
  select group_id into v_group from public.weeks where id = p_week_id;
  if v_group is null then
    raise exception 'Week not found.';
  end if;
  if not public.is_group_admin(v_group) then
    raise exception 'Only an admin can confirm teams.';
  end if;

  select count(*) into v_teams from public.teams where week_id = p_week_id;
  if v_teams <> 2 then
    raise exception 'Two teams are required before confirming.';
  end if;

  select id into v_team_a from public.teams where week_id = p_week_id order by created_at limit 1;
  select id into v_team_b from public.teams where week_id = p_week_id order by created_at desc limit 1;

  select count(*) into v_a from public.team_members where team_id = v_team_a and not is_substitute;
  select count(*) into v_b from public.team_members where team_id = v_team_b and not is_substitute;

  if v_a < 5 or v_b < 5 then
    raise exception 'Each team needs at least 5 fielded players.';
  end if;
  if v_a <> v_b then
    raise exception 'Fielded team sizes must be equal before confirming.';
  end if;

  update public.weeks
  set status = 'frozen', frozen_at = now()
  where id = p_week_id;

  insert into public.matches (group_id, week_id, team_a_id, team_b_id, status)
  values (v_group, p_week_id, v_team_a, v_team_b, 'scheduled')
  on conflict (week_id) do nothing;
end;
$$;

-- ------------------------------------------------------------- permissions ---
revoke all on function public.create_group(text) from public;
revoke all on function public.create_invitation(text) from public;
revoke all on function public.join_group(text) from public;
revoke all on function public.add_guest_player(text) from public;
revoke all on function public.assign_captains(uuid, uuid[]) from public;
revoke all on function public.clear_captains(uuid) from public;
revoke all on function public.freeze_week(uuid) from public;

grant execute on function public.create_group(text) to authenticated;
grant execute on function public.create_invitation(text) to authenticated;
grant execute on function public.join_group(text) to authenticated;
grant execute on function public.add_guest_player(text) to authenticated;
grant execute on function public.assign_captains(uuid, uuid[]) to authenticated;
grant execute on function public.clear_captains(uuid) to authenticated;
grant execute on function public.freeze_week(uuid) to authenticated;

-- ---------------------------------------------------------------- realtime ---
do $$
begin
  begin
    alter publication supabase_realtime add table public.players;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.weeks;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.availability;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.teams;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.team_members;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.matches;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.invitations;
  exception when duplicate_object then null;
  end;
end;
$$;
