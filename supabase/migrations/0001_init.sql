-- ============================================================================
-- TURF XI — Supabase schema, Row Level Security and weekly workflow functions
-- Run this in the Supabase SQL editor (or `supabase db push`) before connecting
-- the app. It creates no data: groups, players and weeks are created by admins.
--
-- Security model
--   * Every policy is scoped to the caller's group. No policy uses a blanket
--     `true` check, and rows are never readable across groups.
--   * Week freeze is enforced three times: by RLS, by BEFORE triggers (which
--     also cover SECURITY DEFINER RPCs, since those bypass RLS) and inside the
--     workflow functions themselves.
--   * Lock order. The only lock that serialises a week is the advisory
--     transaction lock taken by the workflow RPCs as their very first lock:
--         pg_advisory_xact_lock(hashtext('turfxi:week:' || <week>::text))
--     Before validating, each RPC then takes row locks in one canonical order —
--     weeks, teams, team_members, availability, matches — so a client write to a
--     single row either commits before the check or waits for it. BEFORE row
--     triggers take no advisory lock at all: PostgreSQL locks the target row
--     before the trigger runs, so a lock taken there is acquired after a row
--     lock and inverts against the RPCs, which deadlocks. Triggers therefore
--     validate the row they already hold plus committed state only.
--   * Workflow RPCs are SECURITY DEFINER with a pinned search_path. They
--     validate auth.uid(), re-check the caller's role and the group owner
--     inside the function, and are revoked from public/anon.
--   * Only `authenticated` may touch application tables, and only with the
--     verbs the app uses. `anon` has no table or routine access at all.
-- ============================================================================

create extension if not exists pgcrypto;

-- API roles need to use public objects, but must not be able to create objects
-- in the schema searched by SECURITY DEFINER functions.
revoke create on schema public from public, anon, authenticated;
grant usage on schema public to authenticated;


-- ---------------------------------------------------------------------------
-- Profiles (mirror of auth.users, created by trigger)
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text,
  display_name text not null,
  created_at timestamptz not null default now()
);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_name text;
begin
  -- Never derive from a null email: a phone-only signup must still work.
  v_name := coalesce(
    nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''),
    nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
    'Player'
  );

  insert into public.profiles (id, email, display_name)
  values (new.id, new.email, v_name)
  on conflict (id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- Groups and players
-- ---------------------------------------------------------------------------
create table if not exists public.groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 2 and 60),
  created_by uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.players (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups (id) on delete cascade,
  user_id uuid references auth.users (id) on delete set null,
  name text not null check (length(trim(name)) between 1 and 60),
  role text not null default 'player' check (role in ('admin', 'captain', 'player', 'scorer')),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create index if not exists players_group_idx on public.players (group_id);
create index if not exists players_user_idx on public.players (user_id);

-- One membership per group …
create unique index if not exists players_group_user_idx
  on public.players (group_id, user_id)
  where user_id is not null;
-- … and one group per user, so a user can never straddle two groups (which
-- would make current_group_id() ambiguous and leak cross-group reads).
create unique index if not exists players_one_group_per_user_idx
  on public.players (user_id)
  where user_id is not null;

-- ---------------------------------------------------------------------------
-- Invitations
-- ---------------------------------------------------------------------------
create table if not exists public.invitations (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups (id) on delete cascade,
  code text not null unique check (length(code) between 4 and 16),
  role text not null default 'player' check (role in ('captain', 'player', 'scorer')),
  created_by uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '7 days'),
  used_by uuid references auth.users (id) on delete set null,
  used_at timestamptz
);

create index if not exists invitations_group_idx on public.invitations (group_id);

-- ---------------------------------------------------------------------------
-- Weeks
-- ---------------------------------------------------------------------------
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

create index if not exists weeks_group_idx on public.weeks (group_id);

-- ---------------------------------------------------------------------------
-- Availability
-- ---------------------------------------------------------------------------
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

create index if not exists availability_week_idx on public.availability (week_id);
create index if not exists availability_player_idx on public.availability (player_id);

-- ---------------------------------------------------------------------------
-- Teams
-- ---------------------------------------------------------------------------
create table if not exists public.teams (
  id uuid primary key default gen_random_uuid(),
  week_id uuid not null references public.weeks (id) on delete cascade,
  captain_player_id uuid not null references public.players (id) on delete cascade,
  name text not null,
  created_at timestamptz not null default now(),
  unique (week_id, captain_player_id)
);

create index if not exists teams_week_idx on public.teams (week_id);

create table if not exists public.team_members (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams (id) on delete cascade,
  player_id uuid not null references public.players (id) on delete cascade,
  is_substitute boolean not null default false,
  added_at timestamptz not null default now(),
  unique (team_id, player_id)
);

create index if not exists team_members_player_idx on public.team_members (player_id);
create index if not exists team_members_team_idx on public.team_members (team_id);

-- ---------------------------------------------------------------------------
-- Matches
-- ---------------------------------------------------------------------------
create table if not exists public.matches (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups (id) on delete cascade,
  week_id uuid not null references public.weeks (id) on delete cascade,
  team_a_id uuid not null references public.teams (id),
  team_b_id uuid not null references public.teams (id),
  status text not null default 'scheduled' check (status in ('scheduled', 'completed')),
  result jsonb,
  scorer_player_id uuid references public.players (id) on delete set null,
  played_on date,
  created_at timestamptz not null default now(),
  -- One match per week: repeated confirmation can never duplicate a match.
  unique (week_id),
  check (team_a_id <> team_b_id)
);

create index if not exists matches_group_idx on public.matches (group_id);
create index if not exists matches_week_idx on public.matches (week_id);

-- ---------------------------------------------------------------------------
-- Caller helpers (SECURITY DEFINER so they can read the caller's own rows
-- without recursion through the RLS policies that use them)
-- ---------------------------------------------------------------------------
create or replace function public.current_player_id()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p.id
    from public.players p
   where p.user_id = auth.uid()
     and p.active
   order by p.created_at
   limit 1;
$$;

create or replace function public.current_group_id()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p.group_id
    from public.players p
   where p.user_id = auth.uid()
     and p.active
   order by p.created_at
   limit 1;
$$;

create or replace function public.is_group_member(p_group_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.players p
     where p.group_id = p_group_id
       and p.user_id = auth.uid()
       and p.active
  );
$$;

create or replace function public.is_group_admin(p_group_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.players p
     where p.group_id = p_group_id
       and p.user_id = auth.uid()
       and p.role = 'admin'
       and p.active
  );
$$;

create or replace function public.week_group_id(p_week_id uuid)
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select w.group_id
    from public.weeks w
   where w.id = p_week_id
     and public.is_group_member(w.group_id);
$$;

create or replace function public.player_group_id(p_player_id uuid)
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p.group_id
    from public.players p
   where p.id = p_player_id
     and public.is_group_member(p.group_id);
$$;

create or replace function public.team_week_id(p_team_id uuid)
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select t.week_id
    from public.teams t
    join public.weeks w on w.id = t.week_id
   where t.id = p_team_id
     and public.is_group_member(w.group_id);
$$;

create or replace function public.team_group_id(p_team_id uuid)
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select w.group_id
    from public.teams t
    join public.weeks w on w.id = t.week_id
   where t.id = p_team_id
     and public.is_group_member(w.group_id);
$$;

create or replace function public.is_week_captain(p_week_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.teams t
     where t.week_id = p_week_id and t.captain_player_id = public.current_player_id()
  );
$$;

create or replace function public.is_team_captain(p_team_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.teams t
     where t.id = p_team_id and t.captain_player_id = public.current_player_id()
  );
$$;

create or replace function public.is_week_scorer(p_week_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.matches m
      join public.players p on p.id = m.scorer_player_id
     where m.week_id = p_week_id
       and p.user_id = auth.uid()
       and p.active
  );
$$;

create or replace function public.week_is_editable(p_week_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select w.status in ('poll_open', 'captains_set')
       from public.weeks w
      where w.id = p_week_id
        and public.is_group_member(w.group_id)),
    false
  );
$$;

-- Active members of the week's group who voted IN. A missing vote row is not
-- counted (it is treated as OUT everywhere else).
create or replace function public.count_available_players(p_week_id uuid)
returns integer
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select count(*)::integer
    from public.availability a
    join public.players p on p.id = a.player_id
    join public.weeks w on w.id = a.week_id
   where a.week_id = p_week_id
     and a.status = 'in'
     and p.active
     and p.group_id = w.group_id
     and public.is_group_member(w.group_id);
$$;

-- Serialise a group's roster writes, then gate its mutable weeks.
--
-- The group lock serialises roster changes even when the group has no week in
-- flight, which is what keeps the "at least one active admin" count honest.
-- The week gates are then taken in ascending id order: two roster operations
-- request the same weeks in the same order, so they cannot deadlock.
create or replace function public.lock_roster(p_group_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_week uuid;
begin
  perform pg_advisory_xact_lock(hashtext('turfxi:group:' || p_group_id::text));

  for v_week in
    select w.id
      from public.weeks w
     where w.group_id = p_group_id
       and w.status in ('poll_open', 'captains_set')
     order by w.id
  loop
    perform pg_advisory_xact_lock(hashtext('turfxi:week:' || v_week::text));
  end loop;
end;
$$;

-- The same gate for a write that touches every week of a group, including the
-- frozen and completed ones: deleting the group cascades through all of them,
-- so it must not overlap a freeze or a result save that is mid-flight.
create or replace function public.lock_group_history(p_group_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_week uuid;
begin
  if p_group_id is null then
    return;
  end if;

  perform pg_advisory_xact_lock(hashtext('turfxi:group:' || p_group_id::text));

  for v_week in
    select w.id
      from public.weeks w
     where w.group_id = p_group_id
     order by w.id
  loop
    perform pg_advisory_xact_lock(hashtext('turfxi:week:' || v_week::text));
  end loop;
end;
$$;

-- Team names come from the captain's name.
create or replace function public.team_name_for(p_name text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select coalesce(nullif(trim(p_name), ''), 'Captain') || '''s XI';
$$;

-- ---------------------------------------------------------------------------
-- Lock hierarchy
--
-- Every write path in this file takes locks in this order and never in the
-- reverse one, so no wait-for cycle can form:
--
--   1. turfxi:user:<uid>      create_group / join_group (one group per account)
--   2. turfxi:group:<id>      roster, group, invitation and poll-opening writes
--   3. turfxi:invite:<code>   join_group redemption / revoke_invitation
--   4. turfxi:week:<id>       week gates, always ascending by week id
--   5. row locks              weeks -> teams -> team_members ->
--                             availability -> matches -> players
--
-- A single-week RPC holds exactly one week gate and never waits for a second.
-- Roster RPCs take the group lock and then every mutable week gate of that
-- group through lock_roster(), ascending by id, so two of them cannot cross.
-- Invitation redemption/revocation take group before invite; this lets group
-- deletion serialize with both without a row-lock/advisory-lock inversion.
-- Guard triggers never take an advisory lock: PostgreSQL has already locked the
-- target row before a BEFORE trigger runs, which would invert this order.
-- ---------------------------------------------------------------------------
-- ---------------------------------------------------------------------------
-- Guard triggers
-- ---------------------------------------------------------------------------
-- Profiles: a user may only write their own profile row.
create or replace function public.guard_profile_write()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Profiles are removed with the account.';
  end if;

  if old.id <> auth.uid() then
    raise exception 'You can only edit your own profile.';
  end if;

  if new.id <> old.id then
    raise exception 'A profile cannot be moved to another account.';
  end if;

  return new;
end;
$$;

drop trigger if exists profiles_guard_write on public.profiles;
create trigger profiles_guard_write
before update or delete on public.profiles
for each row execute function public.guard_profile_write();

-- Players: role, membership and active flag are admin-only; group and account
-- links are immutable; the last admin cannot be demoted or deactivated; a
-- selected player cannot be deactivated while the week is still editable.
create or replace function public.guard_player_update()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_admin boolean := public.is_group_admin(old.group_id);
begin
  if new.group_id <> old.group_id then
    raise exception 'A player cannot be moved to another group.';
  end if;

  if new.user_id is distinct from old.user_id then
    raise exception 'A player cannot be relinked to another account.';
  end if;

  if new.id <> old.id then
    raise exception 'A player id cannot change.';
  end if;

  if new.role is distinct from old.role or new.active is distinct from old.active then
    if not v_admin then
      raise exception 'Only the group admin can change roles or deactivate players.';
    end if;
  end if;

  if old.role = 'admin' and (new.role <> 'admin' or not new.active) then
    if not exists (
      select 1 from public.players p
       where p.group_id = old.group_id
         and p.id <> old.id
         and p.role = 'admin'
         and p.active
    ) then
      raise exception 'A group needs at least one active admin.';
    end if;
  end if;

  if old.active and not new.active and v_admin then
    if exists (
      select 1
        from public.team_members tm
        join public.teams t on t.id = tm.team_id
        join public.weeks w on w.id = t.week_id
       where tm.player_id = old.id
         and w.status in ('poll_open', 'captains_set')
    ) then
      raise exception 'This player is in a selected team. Remove them from the team before deactivating.';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists players_guard_update on public.players;
create trigger players_guard_update
before update on public.players
for each row execute function public.guard_player_update();

-- Deleting a player would cascade into teams, team members and match history.
-- Once a player is part of a confirmed week or a recorded match, deactivation
-- is the only supported route.
create or replace function public.guard_player_delete()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if exists (
    select 1 from public.teams t
     join public.matches m on m.team_a_id = t.id or m.team_b_id = t.id
     where t.captain_player_id = old.id
  ) then
    raise exception 'This player is a captain in a recorded match. Deactivate the player instead of deleting.';
  end if;

  if exists (
    select 1
      from public.team_members tm
      join public.teams t on t.id = tm.team_id
      join public.weeks w on w.id = t.week_id
     where tm.player_id = old.id
       and w.status in ('frozen', 'completed')
  ) then
    raise exception 'This player is selected in a confirmed week. Deactivate the player instead of deleting.';
  end if;

  if old.role = 'admin' and not exists (
    select 1 from public.players p
     where p.group_id = old.group_id
       and p.id <> old.id
       and p.role = 'admin'
       and p.active
  ) then
    raise exception 'A group needs at least one active admin.';
  end if;

  return old;
end;
$$;

drop trigger if exists players_guard_delete on public.players;
create trigger players_guard_delete
before delete on public.players
for each row execute function public.guard_player_delete();

-- Teams: the week must be editable, the caller must be the group admin or the
-- team's captain, and the captain must belong to the week's group.
create or replace function public.guard_team_row()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_group uuid;
  v_status text;
  v_captain_group uuid;
begin
  select w.group_id, w.status into v_group, v_status
    from public.weeks w
   where w.id = new.week_id;

  if v_group is null then
    raise exception 'Match week not found.';
  end if;

  if v_status not in ('poll_open', 'captains_set') then
    raise exception 'Teams are confirmed and locked for this week.';
  end if;

  select p.group_id into v_captain_group
    from public.players p
   where p.id = new.captain_player_id;

  if v_captain_group is null or v_captain_group <> v_group then
    raise exception 'The captain must be a player in this group.';
  end if;

  if not (public.is_group_admin(v_group) or public.is_team_captain(new.id)) then
    raise exception 'Only the admin or the team captain can change this team.';
  end if;

  return new;
end;
$$;

drop trigger if exists teams_guard_row on public.teams;
create trigger teams_guard_row
before insert or update on public.teams
for each row execute function public.guard_team_row();

-- Team members: only IN players of the week's group, one team per player per
-- week, and no edits after the freeze. No advisory lock here: the target row is
-- already locked when this BEFORE trigger runs, so taking the week gate would
-- invert against the RPCs. The gate and its row locks are taken by the RPCs.
create or replace function public.guard_team_member_write()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_team uuid;
  v_week uuid;
  v_group uuid;
  v_status text;
  v_player_group uuid;
  v_player_active boolean;
  v_vote text;
  v_other uuid;
begin
  if tg_op = 'DELETE' then
    v_team := old.team_id;
  else
    v_team := new.team_id;
  end if;

  select t.week_id into v_week from public.teams t where t.id = v_team;

  if v_week is null then
    if tg_op = 'DELETE' then
      -- The parent team (or its week) is being removed in this transaction.
      return old;
    end if;
    raise exception 'Team not found.';
  end if;

  select w.group_id, w.status into v_group, v_status
    from public.weeks w
   where w.id = v_week;

  if v_group is null then
    raise exception 'Match week not found.';
  end if;

  if v_status not in ('poll_open', 'captains_set') then
    raise exception 'Teams are confirmed and locked for this week.';
  end if;

  if not public.is_group_admin(v_group) and not public.is_team_captain(v_team) then
    raise exception 'Only the admin or the team captain can change this team.';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;

  if tg_op = 'UPDATE' then
    if new.team_id <> old.team_id then
      raise exception 'A player cannot be moved to another team.';
    end if;
    if new.player_id <> old.player_id then
      raise exception 'A team member cannot be swapped for another player.';
    end if;
  end if;

  select p.group_id, p.active into v_player_group, v_player_active
    from public.players p
   where p.id = new.player_id;

  if v_player_group is null or v_player_group <> v_group then
    raise exception 'The player must belong to this group.';
  end if;

  if not v_player_active then
    raise exception 'Inactive players cannot be selected.';
  end if;

  select a.status into v_vote
    from public.availability a
   where a.week_id = v_week and a.player_id = new.player_id;

  if coalesce(v_vote, 'out') <> 'in' then
    raise exception 'Only players marked IN can be selected.';
  end if;

  select tm.team_id into v_other
    from public.team_members tm
    join public.teams t on t.id = tm.team_id
   where t.week_id = v_week
     and tm.player_id = new.player_id
     and tm.team_id <> new.team_id
   limit 1;

  if v_other is not null then
    raise exception 'This player is already in the other team.';
  end if;

  return new;
end;
$$;

drop trigger if exists team_members_guard_write on public.team_members;
create trigger team_members_guard_write
before insert or update or delete on public.team_members
for each row execute function public.guard_team_member_write();

-- Availability: same-group player, editable week, unique per player/week, and
-- the row cannot be moved to another week or player. A selected player who
-- switches away from IN is flagged for admin review. No advisory lock here: the
-- target row is already locked when this BEFORE trigger runs (see lock order).
create or replace function public.guard_availability_write()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_group uuid;
  v_status text;
  v_player_group uuid;
  v_active boolean;
  v_selected boolean;
begin
  if tg_op = 'UPDATE' then
    if new.week_id <> old.week_id then
      raise exception 'Availability cannot be moved to another week.';
    end if;
    if new.player_id <> old.player_id then
      raise exception 'Availability cannot be reassigned to another player.';
    end if;
    if new.id <> old.id then
      raise exception 'Availability id cannot change.';
    end if;
  end if;

  select w.group_id, w.status into v_group, v_status
    from public.weeks w
   where w.id = new.week_id;

  if v_group is null then
    raise exception 'Match week not found.';
  end if;

  if v_status not in ('poll_open', 'captains_set') then
    -- After the freeze the vote is immutable. The only permitted write is the
    -- admin or the week's scorer clearing a review flag once the match is done.
    if tg_op = 'UPDATE'
       and old.flagged
       and not new.flagged
       and new.status = old.status
       and new.note is not distinct from old.note
       and (public.is_group_admin(v_group) or public.is_week_scorer(new.week_id)) then
      new.updated_at := old.updated_at;
      return new;
    end if;
    raise exception 'Availability is frozen for this week.';
  end if;

  select p.group_id, p.active into v_player_group, v_active
    from public.players p
   where p.id = new.player_id;

  if v_player_group is null or v_player_group <> v_group then
    raise exception 'The player must belong to this group.';
  end if;

  if not v_active then
    raise exception 'Only active players can vote.';
  end if;

  select exists (
    select 1
      from public.team_members tm
      join public.teams t on t.id = tm.team_id
     where t.week_id = new.week_id and tm.player_id = new.player_id
  ) into v_selected;

  if new.status <> 'in' and v_selected then
    new.flagged := true;
  end if;

  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists availability_guard_write on public.availability;
create trigger availability_guard_write
before insert or update on public.availability
for each row execute function public.guard_availability_write();

-- Weeks: new weeks always start as an open poll; status only moves forward;
-- the scorer may only complete the week, never touch the setup.
-- A stored result counts only when it is a JSON object with actual content.
-- Shared by the week guard and the match guard.
create or replace function public.match_has_result(p_result jsonb)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select p_result is not null
     and jsonb_typeof(p_result) = 'object'
     and p_result <> '{}'::jsonb;
$$;

revoke all on function public.match_has_result(jsonb) from public, anon;

-- The two status changes that advance a week's workflow are reachable by a
-- direct admin UPDATE as well as by the workflow RPC. These validators re-read
-- the tables and check the state the transition produces, so a direct update
-- must satisfy exactly the same rules as assign_captains() and freeze_week().

-- poll_open -> captains_set: exactly two teams for the week, two different
-- captains, both active players of the week's group and both marked IN.
create or replace function public.validate_captains_assignment(p_week_id uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_group uuid;
  v_teams integer;
  v_captains integer;
  v_in integer;
begin
  select w.group_id into v_group from public.weeks w where w.id = p_week_id;

  if v_group is null then
    return 'Match week not found.';
  end if;

  select count(*) into v_teams
    from public.teams t
   where t.week_id = p_week_id;

  if v_teams <> 2 then
    return 'Exactly two teams are required before assigning captains.';
  end if;

  select count(distinct t.captain_player_id) into v_captains
    from public.teams t
   where t.week_id = p_week_id;

  if v_captains <> 2 then
    return 'Both captains must be different players.';
  end if;

  select count(*) into v_captains
    from public.teams t
    join public.players p on p.id = t.captain_player_id
   where t.week_id = p_week_id
     and p.group_id = v_group
     and p.active;

  if v_captains <> 2 then
    return 'Both captains must be active players in this group.';
  end if;

  select count(*) into v_in
    from public.teams t
    left join public.availability a
      on a.week_id = p_week_id
     and a.player_id = t.captain_player_id
   where t.week_id = p_week_id
     and coalesce(a.status, 'out') = 'in';

  if v_in <> 2 then
    return 'Both captains must be marked IN for this week.';
  end if;

  -- The group needs a real pool before the week advances to team selection.
  -- count_available_players() is the same helper assign_captains() uses, so a
  -- direct admin status update is held to the identical threshold.
  if public.count_available_players(p_week_id) < 10 then
    return 'At least 10 active players must be marked IN before captains are assigned.';
  end if;

  return null;
end;
$$;

revoke all on function public.validate_captains_assignment(uuid) from public, anon, authenticated;

-- captains_set -> frozen: exactly two teams, each captain selected in their own
-- team, only active IN players fielded, at least five fielded per team, equal
-- fielded sizes, and no player in both teams.
create or replace function public.validate_week_freeze(p_week_id uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_group uuid;
  v_teams integer;
  v_first uuid;
  v_a integer;
  v_b integer;
begin
  select w.group_id into v_group from public.weeks w where w.id = p_week_id;

  if v_group is null then
    return 'Match week not found.';
  end if;

  select count(*) into v_teams
    from public.teams t
   where t.week_id = p_week_id;

  if v_teams <> 2 then
    return 'Exactly two teams are required before confirming.';
  end if;

  -- A captain leads the side however their member row is flagged, so their own
  -- availability is checked here, from teams and players, instead of through
  -- team_members where a substitute row would hide it.
  if exists (
    select 1
      from public.teams t
      join public.players p on p.id = t.captain_player_id
      left join public.availability a
        on a.week_id = p_week_id
       and a.player_id = t.captain_player_id
     where t.week_id = p_week_id
       and (p.group_id <> v_group
        or not p.active
        or coalesce(a.status, 'out') <> 'in')
  ) then
    return 'Both captains must be active players of this group marked IN for this week.';
  end if;

  if exists (
    select 1
      from public.teams t
     where t.week_id = p_week_id
       and not exists (
         select 1
           from public.team_members tm
          where tm.team_id = t.id
            and tm.player_id = t.captain_player_id
       )
  ) then
    return 'Each captain must be selected in their own team before confirming.';
  end if;

  if exists (
    select 1
      from public.team_members tm
      join public.teams t on t.id = tm.team_id
     where t.week_id = p_week_id
     group by tm.player_id
    having count(distinct tm.team_id) > 1
  ) then
    return 'A player cannot be in both teams.';
  end if;

  if exists (
    select 1
      from public.team_members tm
      join public.teams t on t.id = tm.team_id
      join public.players p on p.id = tm.player_id
      left join public.availability a
        on a.week_id = p_week_id
       and a.player_id = tm.player_id
     where t.week_id = p_week_id
       and not tm.is_substitute
       and (p.group_id <> v_group
        or not p.active
        or coalesce(a.status, 'out') <> 'in')
  ) then
    return 'Only active players marked IN can be fielded.';
  end if;

  select (array_agg(t.id order by t.id))[1] into v_first
    from public.teams t
   where t.week_id = p_week_id;

  select count(*) into v_a
    from public.team_members tm
   where tm.team_id = v_first
     and not tm.is_substitute;

  select count(*) into v_b
    from public.team_members tm
    join public.teams t on t.id = tm.team_id
   where t.week_id = p_week_id
     and t.id <> v_first
     and not tm.is_substitute;

  if v_a < 5 or v_b < 5 then
    return 'Each team needs at least 5 fielded players.';
  end if;

  if v_a <> v_b then
    return 'Both teams must field the same number of players.';
  end if;

  return null;
end;
$$;

revoke all on function public.validate_week_freeze(uuid) from public, anon, authenticated;

create or replace function public.guard_week_update()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_admin boolean;
  v_match public.matches;
  v_status_changed boolean;
  v_timestamps_ok boolean;
  v_reason text;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'poll_open' then
      raise exception 'A new week must start with an open poll.';
    end if;
    if new.captains_set_at is not null
       or new.frozen_at is not null
       or new.completed_at is not null then
      raise exception 'A new week cannot start with workflow timestamps.';
    end if;
    if not public.is_group_admin(new.group_id) then
      raise exception 'Only the group admin can open a poll.';
    end if;
    return new;
  end if;

  -- No advisory lock here, by design. PostgreSQL locks the target row before a
  -- BEFORE UPDATE/DELETE trigger runs, so a lock taken at this point is acquired
  -- after a row lock; an RPC holding the week gate and waiting for this row
  -- would deadlock against this statement waiting for that gate. The row lock
  -- already held means OLD is the latest committed version and no concurrent
  -- transaction can move it until this one ends, so every check below reads
  -- stable state. Workflow serialisation lives in the RPCs.

  if tg_op = 'DELETE' then
    if old.status in ('frozen', 'completed') then
      raise exception 'A confirmed week cannot be deleted.';
    end if;
    if exists (select 1 from public.matches m where m.week_id = old.id) then
      raise exception 'This week has a match and cannot be deleted.';
    end if;
    return old;
  end if;

  if new.group_id <> old.group_id then
    raise exception 'A week cannot be moved to another group.';
  end if;

  if new.week_start <> old.week_start then
    raise exception 'A week cannot be moved to another date.';
  end if;

  if new.id <> old.id then
    raise exception 'A week id cannot change.';
  end if;

  -- The poll opening time is stamped when the poll is opened. Re-opening an
  -- already open poll may move it forward, never backwards; once the week has
  -- moved past the poll it can no longer be touched.
  if new.poll_opened_at is distinct from old.poll_opened_at then
    if old.status <> 'poll_open'
       or new.status <> 'poll_open'
       or new.poll_opened_at < old.poll_opened_at then
      raise exception 'The poll opening time cannot be changed now.';
    end if;
  end if;

  if old.status = 'completed' then
    raise exception 'A completed week cannot be reopened.';
  end if;

  if old.status = 'frozen' and new.status not in ('frozen', 'completed') then
    raise exception 'A confirmed week cannot be reopened.';
  end if;

  -- Every status change must follow the weekly workflow. This applies to the
  -- admin too: only the workflow RPCs may move a week forward.
  v_status_changed := new.status <> old.status;

  if v_status_changed
     and not (
       (old.status = 'poll_open' and new.status = 'captains_set')
       or (old.status = 'captains_set' and new.status = 'poll_open')
       or (old.status = 'captains_set' and new.status = 'frozen')
       or (old.status = 'frozen' and new.status = 'completed')
     ) then
    raise exception 'Invalid week status transition: % to %.', old.status, new.status;
  end if;

  -- A workflow timestamp exists only while its own step is the current one.
  if new.status = 'poll_open' then
    v_timestamps_ok := new.captains_set_at is null
                   and new.frozen_at is null
                   and new.completed_at is null;
  elsif new.status = 'captains_set' then
    v_timestamps_ok := new.captains_set_at is not null
                   and new.frozen_at is null
                   and new.completed_at is null;
  elsif new.status = 'frozen' then
    v_timestamps_ok := new.captains_set_at is not null
                   and new.frozen_at is not null
                   and new.completed_at is null;
  else
    v_timestamps_ok := new.captains_set_at is not null
                   and new.frozen_at is not null
                   and new.completed_at is not null;
  end if;

  if not v_timestamps_ok then
    raise exception 'The workflow timestamps do not match the week status.';
  end if;

  if new.frozen_at is not null and new.frozen_at < new.captains_set_at then
    raise exception 'The workflow timestamps are out of order.';
  end if;

  if new.completed_at is not null and new.completed_at < new.frozen_at then
    raise exception 'The workflow timestamps are out of order.';
  end if;

  -- Each timestamp is stamped by its own transition and can never be backdated
  -- or set independently of the status it belongs to.
  if new.captains_set_at is distinct from old.captains_set_at
     and not (
       (new.status = 'captains_set'
        and new.captains_set_at is not null
        and (old.captains_set_at is null
          or new.captains_set_at >= old.captains_set_at))
       or (old.status = 'captains_set' and new.status = 'poll_open'
        and new.captains_set_at is null)
     ) then
    raise exception 'The captain assignment time is set by the captain workflow.';
  end if;

  if new.frozen_at is distinct from old.frozen_at
     and not (old.status = 'captains_set' and new.status = 'frozen'
        and new.frozen_at is not null) then
    raise exception 'The confirmation time is set by the confirmation workflow.';
  end if;

  if new.completed_at is distinct from old.completed_at
     and not (old.status = 'frozen' and new.status = 'completed'
        and new.completed_at is not null) then
    raise exception 'The completion time is set by the result workflow.';
  end if;

  v_admin := public.is_group_admin(old.group_id);

  -- A status change is a workflow step, so the state it produces must satisfy
  -- that step's rules. This runs before the role gate, so a direct admin update
  -- gets exactly the validation assign_captains() and freeze_week() perform.
  if v_status_changed then
    if new.status = 'captains_set' then
      v_reason := public.validate_captains_assignment(old.id);

      if v_reason is not null then
        raise exception '%', v_reason;
      end if;
    elsif new.status = 'frozen' then
      v_reason := public.validate_week_freeze(old.id);

      if v_reason is not null then
        raise exception '%', v_reason;
      end if;
    end if;
  end if;

  if not v_admin and not public.is_week_scorer(old.id) then
    raise exception 'Only the group admin can change this week.';
  end if;

  if not v_admin and new.status not in (old.status, 'completed') then
    raise exception 'The scorer can only complete the week.';
  end if;

  -- Completing the week requires the result save_match_result already stored.
  if old.status = 'frozen' and new.status = 'completed' then
    select * into v_match from public.matches m where m.week_id = old.id;

    if v_match.id is null
       or v_match.status <> 'completed'
       or not public.match_has_result(v_match.result) then
      raise exception 'Save the match result to complete this week.';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists weeks_guard_update on public.weeks;
create trigger weeks_guard_update
before insert or update or delete on public.weeks
for each row execute function public.guard_week_update();

-- Matches: two different teams from the same week and group; the scorer is a
-- member of that group; only the admin may change the setup; a completed match
-- is immutable for the scorer.
create or replace function public.guard_match_write()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_group uuid;
  v_status text;
  v_team_a uuid;
  v_team_b uuid;
  v_scorer_group uuid;
begin
  select w.group_id, w.status into v_group, v_status
    from public.weeks w
   where w.id = new.week_id;

  if v_group is null then
    raise exception 'Match week not found.';
  end if;

  if new.group_id <> v_group then
    raise exception 'The match must belong to the group of its week.';
  end if;

  if new.team_a_id = new.team_b_id then
    raise exception 'A match needs two different teams.';
  end if;

  select t.week_id into v_team_a from public.teams t where t.id = new.team_a_id;
  select t.week_id into v_team_b from public.teams t where t.id = new.team_b_id;

  if v_team_a is null or v_team_a <> new.week_id then
    raise exception 'Both teams must belong to this match week.';
  end if;

  if v_team_b is null or v_team_b <> new.week_id then
    raise exception 'Both teams must belong to this match week.';
  end if;

  if new.scorer_player_id is not null then
    select p.group_id into v_scorer_group
      from public.players p
     where p.id = new.scorer_player_id;

    if v_scorer_group is null or v_scorer_group <> v_group then
      raise exception 'The scorer must be a player in this group.';
    end if;
  end if;

  if tg_op = 'INSERT' then
    if not public.is_group_admin(v_group) then
      raise exception 'Only the group admin can create the match.';
    end if;

    -- A match row is always created empty by the captain/confirmation workflow.
    if new.status <> 'scheduled'
       or new.result is not null
       or new.played_on is not null then
      raise exception 'A match is created without a result.';
    end if;

    if v_status = 'completed' then
      raise exception 'A completed week cannot take a new match.';
    end if;

    return new;
  end if;

  -- A completed match is immutable for everyone, admin included.
  if old.status = 'completed' then
    raise exception 'A completed match can no longer be changed.';
  end if;

  if not public.is_group_admin(v_group) then
    if not public.is_week_scorer(old.week_id) then
      raise exception 'Only the assigned scorer or the admin can change this match.';
    end if;
  end if;

  -- Confirmed teams and the match identity can never be reassigned, not even
  -- by the admin, and not after the week is frozen.
  if new.id <> old.id
     or new.group_id <> old.group_id
     or new.week_id <> old.week_id
     or new.team_a_id <> old.team_a_id
     or new.team_b_id <> old.team_b_id then
    raise exception 'The confirmed teams cannot be changed.';
  end if;

  if new.status not in (old.status, 'completed') then
    raise exception 'The match can only be completed.';
  end if;

  -- Completing a match needs a real result and confirmed teams; the week guard
  -- in turn only accepts a completed week whose match already holds one.
  if new.status = 'completed' then
    if v_status <> 'frozen' then
      raise exception 'The result can be saved once the teams are confirmed.';
    end if;

    if not public.match_has_result(new.result) then
      raise exception 'A match result is required to complete the match.';
    end if;
  elsif new.result is distinct from old.result then
    raise exception 'The result is saved when the match is completed.';
  end if;

  if new.played_on is distinct from old.played_on
     and not (old.played_on is null and new.status = 'completed'
        and new.played_on is not null) then
    raise exception 'The play date is set when the result is saved.';
  end if;

  return new;
end;
$$;

drop trigger if exists matches_guard_write on public.matches;
create trigger matches_guard_write
before insert or update on public.matches
for each row execute function public.guard_match_write();

-- Groups and invitations keep their history intact.
create or replace function public.guard_group_delete()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if exists (select 1 from public.matches m where m.group_id = old.id) then
    raise exception 'This group has match history and cannot be deleted.';
  end if;
  return old;
end;
$$;

drop trigger if exists groups_guard_delete on public.groups;
create trigger groups_guard_delete
before delete on public.groups
for each row execute function public.guard_group_delete();

create or replace function public.guard_invitation_write()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    if new.role not in ('captain', 'player', 'scorer') then
      raise exception 'Invitations cannot grant admin access.';
    end if;
    if not public.is_group_admin(new.group_id) then
      raise exception 'Only the group admin can create invitations.';
    end if;
    if new.created_by <> auth.uid() then
      raise exception 'An invitation must be created by the caller.';
    end if;
    return new;
  end if;

  -- The only permitted update is a one-time redemption by the joining user:
  -- every setup column must stay byte-identical.
  if new.id <> old.id
     or new.group_id <> old.group_id
     or new.code <> old.code
     or new.role <> old.role
     or new.created_by <> old.created_by
     or new.expires_at <> old.expires_at then
    raise exception 'Invitations cannot be edited. Revoke and create a new one.';
  end if;

  if old.used_by is not null then
    raise exception 'That invitation has already been used.';
  end if;

  if new.used_by is distinct from auth.uid() or new.used_at is null then
    raise exception 'An invitation can only be redeemed by the joining user.';
  end if;

  return new;
end;
$$;

drop trigger if exists invitations_guard_write on public.invitations;
create trigger invitations_guard_write
before insert or update on public.invitations
for each row execute function public.guard_invitation_write();

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.groups enable row level security;
alter table public.players enable row level security;
alter table public.invitations enable row level security;
alter table public.weeks enable row level security;
alter table public.availability enable row level security;
alter table public.teams enable row level security;
alter table public.team_members enable row level security;
alter table public.matches enable row level security;

drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles
  for select to authenticated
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
create policy profiles_upsert_self on public.profiles
  for insert to authenticated
  with check (id = auth.uid());

drop policy if exists profiles_update_self on public.profiles;
create policy profiles_update_self on public.profiles
  for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

drop policy if exists groups_select on public.groups;
create policy groups_select on public.groups
  for select to authenticated
  using (public.is_group_member(id));

-- Groups are created only by create_group(), which writes the group and its
-- admin membership in one transaction, and changed only by rename_group() and
-- delete_group(). A direct INSERT could leave a group with no admin, a direct
-- UPDATE could rewrite created_by, and a direct DELETE could cascade past the
-- week-history protections without holding a single lock.
drop policy if exists groups_insert on public.groups;
drop policy if exists groups_update on public.groups;
drop policy if exists groups_delete on public.groups;

drop policy if exists players_select on public.players;
create policy players_select on public.players
  for select to authenticated
  using (public.is_group_member(group_id));

-- Roster writes go through update_player / remove_player, add_guest_player,
-- join_group and create_group, all of which hold the group lock and the
-- mutable-week gates. A direct write could deactivate a captain, delete a
-- selected player or demote the last admin without ever taking that gate.
drop policy if exists players_insert on public.players;
drop policy if exists players_update on public.players;
drop policy if exists players_delete on public.players;

drop policy if exists invitations_select on public.invitations;
create policy invitations_select on public.invitations
  for select to authenticated
  using (public.is_group_admin(group_id));

-- Invitations are created only by create_invitation(), redeemed only by
-- join_group() under a per-code lock, and removed only by revoke_invitation().
-- The guard trigger stays as defence in depth: it still rejects an admin role
-- and any edit of a code that has already been redeemed.
drop policy if exists invitations_insert on public.invitations;
drop policy if exists invitations_delete on public.invitations;

drop policy if exists weeks_select on public.weeks;
create policy weeks_select on public.weeks
  for select to authenticated
  using (public.is_group_member(group_id));

-- Weeks are written only by the workflow RPCs (open_week, assign_captains,
-- clear_captains, freeze_week, save_match_result). There is deliberately no
-- client write policy and no INSERT/UPDATE/DELETE grant: a direct status change
-- could not take the week gate, so it could interleave with a freeze.
drop policy if exists weeks_insert on public.weeks;
drop policy if exists weeks_update on public.weeks;
drop policy if exists weeks_delete on public.weeks;

drop policy if exists availability_select on public.availability;
create policy availability_select on public.availability
  for select to authenticated
  using (public.is_group_member(public.week_group_id(week_id)));

-- Votes are written only by set_availability / resolve_availability_review, both
-- of which hold the week gate. A direct upsert could not, and would be the
-- phantom-insert hole a freeze cannot close with row locks.
drop policy if exists availability_write on public.availability;
drop policy if exists availability_update on public.availability;

drop policy if exists teams_select on public.teams;
create policy teams_select on public.teams
  for select to authenticated
  using (public.is_group_member(public.team_group_id(id)));

-- Teams are created and removed only by assign_captains / clear_captains, which
-- hold the week gate before touching any row.
drop policy if exists teams_insert on public.teams;
drop policy if exists teams_update on public.teams;
drop policy if exists teams_delete on public.teams;

drop policy if exists team_members_select on public.team_members;
create policy team_members_select on public.team_members
  for select to authenticated
  using (public.is_group_member(public.team_group_id(team_id)));

-- Squad edits go through add_team_member / remove_team_member /
-- set_team_substitute, each of which holds the week gate before writing.
drop policy if exists team_members_insert on public.team_members;
drop policy if exists team_members_update on public.team_members;
drop policy if exists team_members_delete on public.team_members;

drop policy if exists matches_select on public.matches;
create policy matches_select on public.matches
  for select to authenticated
  using (public.is_group_member(group_id));

-- Matches are created by freeze_week, completed by save_match_result and have
-- their scorer set by assign_scorer. All three hold the week gate.
drop policy if exists matches_insert on public.matches;
drop policy if exists matches_update on public.matches;

-- ---------------------------------------------------------------------------
-- Workflow RPCs
-- ---------------------------------------------------------------------------
create or replace function public.create_group(p_name text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_group uuid;
  v_name text := trim(coalesce(p_name, ''));
  v_display text;
begin
  if v_uid is null then
    raise exception 'You must be signed in.';
  end if;

  if length(v_name) < 2 then
    raise exception 'Give your group a name.';
  end if;

  if length(v_name) > 60 then
    raise exception 'Group names are limited to 60 characters.';
  end if;

  -- One account can own only one group. Serialising per account turns a double
  -- submit into a clear error instead of a unique violation, and the group row
  -- and its admin player row are written in this one transaction: a failure can
  -- never leave a group behind with no admin in it.
  perform pg_advisory_xact_lock(hashtext('turfxi:user:' || v_uid::text));

  if exists (select 1 from public.players p where p.user_id = v_uid) then
    raise exception 'You already belong to a group.';
  end if;

  insert into public.groups (name, created_by)
  values (v_name, v_uid)
  returning id into v_group;

  select coalesce(nullif(p.display_name, ''), 'Admin')
    into v_display
    from public.profiles p
   where p.id = v_uid;

  insert into public.players (group_id, user_id, name, role)
  values (v_group, v_uid, coalesce(v_display, 'Admin'), 'admin');

  return v_group;
end;
$$;

create or replace function public.create_invitation(p_role text)
returns public.invitations
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_group uuid;
  v_code text;
  v_row public.invitations;
begin
  if v_uid is null then
    raise exception 'You must be signed in.';
  end if;

  if p_role is null or p_role not in ('captain', 'player', 'scorer') then
    raise exception 'Invitations cannot grant admin access.';
  end if;

  select p.group_id into v_group
    from public.players p
   where p.user_id = v_uid
     and p.active
   order by p.created_at
   limit 1;

  if v_group is null then
    raise exception 'Join a group first.';
  end if;

  perform pg_advisory_xact_lock(hashtext('turfxi:group:' || v_group::text));

  if not public.is_group_admin(v_group) then
    raise exception 'Only the group admin can create invitations.';
  end if;

  loop
    v_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
    exit when not exists (select 1 from public.invitations i where i.code = v_code);
  end loop;

  insert into public.invitations (group_id, code, role, created_by)
  values (v_group, v_code, p_role, v_uid)
  returning * into v_row;

  return v_row;
end;
$$;

create or replace function public.join_group(p_code text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_code text := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  v_group uuid;
  v_inv public.invitations;
  v_player uuid;
  v_display text;
begin
  if v_uid is null then
    raise exception 'You must be signed in.';
  end if;

  if length(v_code) < 4 then
    raise exception 'Enter the invitation code.';
  end if;

  -- Lock order is user -> invitation -> group. The first lookup is read-only;
  -- after the locks, the invitation is re-read and row-locked. The per-code lock
  -- is what serialises two concurrent redemptions of the same invitation, so it
  -- is taken before the group gate; no other path takes the invite lock, so this
  -- cannot invert against lock_roster()'s group -> week order.
  select i.group_id into v_group
    from public.invitations i
   where i.code = v_code;

  if v_group is null then
    raise exception 'That invitation code is not valid.';
  end if;

  perform pg_advisory_xact_lock(hashtext('turfxi:user:' || v_uid::text));
  perform pg_advisory_xact_lock(hashtext('turfxi:invite:' || v_code));
  perform pg_advisory_xact_lock(hashtext('turfxi:group:' || v_group::text));

  select * into v_inv
    from public.invitations i
   where i.code = v_code
   for update;

  if v_inv.id is null or v_inv.group_id <> v_group then
    raise exception 'That invitation code is not valid.';
  end if;

  if v_inv.used_by is not null then
    raise exception 'That invitation has already been used.';
  end if;

  if v_inv.expires_at < now() then
    raise exception 'That invitation has expired. Ask the admin for a new one.';
  end if;

  if exists (select 1 from public.players p where p.user_id = v_uid) then
    raise exception 'You already belong to a group.';
  end if;

  if v_inv.role not in ('captain', 'player', 'scorer') then
    raise exception 'That invitation cannot be used.';
  end if;

  select coalesce(nullif(p.display_name, ''), 'Player')
    into v_display
    from public.profiles p
   where p.id = v_uid;

  insert into public.players (group_id, user_id, name, role)
  values (v_inv.group_id, v_uid, coalesce(v_display, 'Player'), v_inv.role)
  returning id into v_player;

  update public.invitations
     set used_by = v_uid, used_at = now()
   where id = v_inv.id
     and used_by is null;

  if not found then
    raise exception 'That invitation has already been used.';
  end if;

  return v_player;
end;
$$;

create or replace function public.add_guest_player(p_name text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_group uuid;
  v_name text := trim(coalesce(p_name, ''));
  v_player uuid;
begin
  if v_uid is null then
    raise exception 'You must be signed in.';
  end if;

  if length(v_name) < 2 then
    raise exception 'Enter the player name.';
  end if;

  if length(v_name) > 60 then
    raise exception 'Player names are limited to 60 characters.';
  end if;

  select p.group_id into v_group
    from public.players p
   where p.user_id = v_uid
   order by p.created_at
   limit 1;

  if v_group is null then
    raise exception 'Join a group first.';
  end if;

  if not public.is_group_admin(v_group) then
    raise exception 'Only the group admin can add players.';
  end if;

  -- The new player has no vote, so they cannot change a week's IN count, but
  -- the membership change is still serialised with every other roster write.
  perform public.lock_roster(v_group);

  if not public.is_group_admin(v_group) then
    raise exception 'Only the group admin can add players.';
  end if;

  insert into public.players (group_id, user_id, name, role)
  values (v_group, null, v_name, 'player')
  returning id into v_player;

  return v_player;
end;
$$;

-- ---------------------------------------------------------------------------
-- Roster, group and invitation RPCs
--
-- players, groups and invitations are read-only for clients too. Each of these
-- writes can change what a captain assignment or a freeze sees (the IN count,
-- captain eligibility, squad membership, the group itself), so each one is an
-- RPC that takes the group lock and the mutable-week gates through
-- lock_roster() BEFORE it reads any of that state or touches a row.
-- ---------------------------------------------------------------------------
create or replace function public.update_player(
  p_player_id uuid,
  p_name text default null,
  p_role text default null,
  p_active boolean default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_group uuid;
  v_user uuid;
  v_role text;
  v_active boolean;
  v_name text := trim(coalesce(p_name, ''));
  v_is_admin boolean;
begin
  if v_uid is null then
    raise exception 'You must be signed in.';
  end if;

  select p.group_id into v_group from public.players p where p.id = p_player_id;

  if v_group is null then
    raise exception 'Player not found.';
  end if;

  -- Cheap authorisation before locking, so an outsider cannot make the group
  -- wait on a lock it has no business taking. Recomputed under the lock below.
  if not public.is_group_admin(v_group) and not exists (
    select 1 from public.players p where p.id = p_player_id and p.user_id = v_uid
  ) then
    raise exception 'You can only edit your own player row.';
  end if;

  perform public.lock_roster(v_group);

  -- Re-read under the locks: another roster write may have committed while this
  -- call was queuing for them.
  select p.group_id, p.user_id, p.role, p.active
    into v_group, v_user, v_role, v_active
    from public.players p
   where p.id = p_player_id
   for update;

  if v_group is null then
    raise exception 'Player not found.';
  end if;

  v_is_admin := public.is_group_admin(v_group);

  if not v_is_admin then
    if p_role is not null and p_role <> v_role then
      raise exception 'Only the group admin can change roles.';
    end if;
    if p_active is not null and p_active <> v_active then
      raise exception 'Only the group admin can activate or deactivate players.';
    end if;
  end if;

  if p_name is not null and (length(v_name) < 1 or length(v_name) > 60) then
    raise exception 'Player names must be 1 to 60 characters.';
  end if;

  if p_role is not null and p_role not in ('admin', 'captain', 'player', 'scorer') then
    raise exception 'Unknown player role.';
  end if;

  -- Guests (players with no account) exist only to fill a squad.
  if v_user is null and p_role is not null and p_role <> 'player' then
    raise exception 'A guest player cannot be given a role.';
  end if;

  if v_is_admin then
    -- A week that is still being built depends on this row: the freeze needs
    -- both captains active and IN, and count_available_players() only counts
    -- active players. Refuse the change instead of breaking that week.
    if exists (
      select 1
        from public.teams t
        join public.weeks w on w.id = t.week_id
       where t.captain_player_id = p_player_id
         and w.status in ('poll_open', 'captains_set')
    ) then
      raise exception 'This player is a captain of a week that is still open. Reset the captains first.';
    end if;

    if coalesce(p_active, v_active) = false and exists (
      select 1
        from public.team_members tm
        join public.teams t on t.id = tm.team_id
        join public.weeks w on w.id = t.week_id
       where tm.player_id = p_player_id
         and w.status in ('poll_open', 'captains_set')
    ) then
      raise exception 'This player is in a selected team. Remove them from the team before deactivating.';
    end if;

    -- Last-active-admin protection, evaluated under the group lock so two
    -- admins demoting each other cannot both succeed.
    if v_role = 'admin' and v_active
       and (coalesce(p_role, v_role) <> 'admin' or coalesce(p_active, v_active) = false) then
      if not exists (
        select 1 from public.players p
         where p.group_id = v_group
           and p.id <> p_player_id
           and p.role = 'admin'
           and p.active
      ) then
        raise exception 'A group needs at least one active admin.';
      end if;
    end if;
  end if;

  -- group_id and user_id are deliberately not parameters: a player can never be
  -- moved to another group or relinked to another account.
  update public.players
     set name = case when p_name is null then name else v_name end,
         role = coalesce(p_role, role),
         active = coalesce(p_active, active)
   where id = p_player_id;
end;
$$;

-- Deleting a player is only allowed while nothing depends on them: no squad
-- membership, vote, captaincy or scorer role in a week that is already set up.
-- Everything else must be deactivated, which keeps the historical record.
create or replace function public.remove_player(p_player_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_group uuid;
  v_user uuid;
  v_role text;
  v_active boolean;
begin
  if v_uid is null then
    raise exception 'You must be signed in.';
  end if;

  select p.group_id into v_group from public.players p where p.id = p_player_id;

  if v_group is null then
    raise exception 'Player not found.';
  end if;

  if not public.is_group_admin(v_group) then
    raise exception 'Only the group admin can remove players.';
  end if;

  perform public.lock_roster(v_group);

  select p.group_id, p.user_id, p.role, p.active
    into v_group, v_user, v_role, v_active
    from public.players p
   where p.id = p_player_id
   for update;

  if v_group is null then
    raise exception 'Player not found.';
  end if;

  if not public.is_group_admin(v_group) then
    raise exception 'Only the group admin can remove players.';
  end if;

  if v_user = v_uid then
    raise exception 'You cannot remove your own player row.';
  end if;

  if exists (
    select 1
      from public.team_members tm
      join public.teams t on t.id = tm.team_id
      join public.weeks w on w.id = t.week_id
     where tm.player_id = p_player_id
       and w.status in ('poll_open', 'captains_set')
  ) then
    raise exception 'This player is in a selected team. Remove them from the team first.';
  end if;

  if exists (
    select 1 from public.weeks w
     where w.group_id = v_group
       and w.status in ('captains_set', 'frozen', 'completed')
       and (
         exists (
           select 1 from public.availability a
            where a.week_id = w.id and a.player_id = p_player_id
         )
         or exists (
           select 1 from public.team_members tm
             join public.teams t on t.id = tm.team_id
            where t.week_id = w.id and tm.player_id = p_player_id
         )
         or exists (
           select 1 from public.teams t
            where t.week_id = w.id and t.captain_player_id = p_player_id
         )
       )
  ) then
    raise exception 'This player is part of a week that is already set up. Deactivate the player instead of deleting.';
  end if;

  if exists (
    select 1 from public.matches m
     where m.group_id = v_group and m.scorer_player_id = p_player_id
  ) then
    raise exception 'This player is the scorer of a recorded match. Deactivate the player instead of deleting.';
  end if;

  if v_role = 'admin' and v_active and not exists (
    select 1 from public.players p
     where p.group_id = v_group
       and p.id <> p_player_id
       and p.role = 'admin'
       and p.active
  ) then
    raise exception 'A group needs at least one active admin.';
  end if;

  -- A vote in a plain open poll cascades away with the player: that week has
  -- not been built yet, and the week gate taken above means no captain
  -- assignment or freeze can be reading it right now.
  delete from public.players where id = p_player_id;
end;
$$;

-- Only the name is writable. created_by and created_at are not parameters, so
-- ownership can never be reassigned through this path.
create or replace function public.rename_group(p_name text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_group uuid;
  v_name text := trim(coalesce(p_name, ''));
begin
  if v_uid is null then
    raise exception 'You must be signed in.';
  end if;

  v_group := public.current_group_id();

  if v_group is null then
    raise exception 'You have not joined a group yet.';
  end if;

  if not public.is_group_admin(v_group) then
    raise exception 'Only the group admin can rename the group.';
  end if;

  if length(v_name) < 2 or length(v_name) > 60 then
    raise exception 'Group names must be 2 to 60 characters.';
  end if;

  perform public.lock_roster(v_group);

  if not public.is_group_admin(v_group) then
    raise exception 'Only the group admin can rename the group.';
  end if;

  update public.groups set name = v_name where id = v_group;
end;
$$;

-- A group is deleted as a whole or not at all. History protects itself: any
-- match, any week that is already set up, or any team means the group must be
-- kept. The group lock plus every week gate means a concurrent freeze cannot
-- commit a week that this cascade is about to remove.
create or replace function public.delete_group()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_group uuid;
begin
  if v_uid is null then
    raise exception 'You must be signed in.';
  end if;

  v_group := public.current_group_id();

  if v_group is null then
    raise exception 'You have not joined a group yet.';
  end if;

  if not public.is_group_admin(v_group) then
    raise exception 'Only the group admin can delete the group.';
  end if;

  -- Every week of the group, not only the mutable ones: the cascade removes
  -- them all, so it must not overlap a freeze or a result save that is
  -- mid-flight.
  perform public.lock_group_history(v_group);

  if not public.is_group_admin(v_group) then
    raise exception 'Only the group admin can delete the group.';
  end if;

  if exists (select 1 from public.matches m where m.group_id = v_group) then
    raise exception 'This group has match history and cannot be deleted.';
  end if;

  if exists (
    select 1 from public.weeks w
     where w.group_id = v_group
       and w.status in ('captains_set', 'frozen', 'completed')
  ) then
    raise exception 'This group has a week in progress or confirmed. Reset or finish it first.';
  end if;

  if exists (
    select 1
      from public.teams t
      join public.weeks w on w.id = t.week_id
     where w.group_id = v_group
  ) then
    raise exception 'This group has teams. Reset the captains first.';
  end if;

  delete from public.groups where id = v_group;
end;
$$;

create or replace function public.revoke_invitation(p_invitation_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_group uuid;
  v_code text;
begin
  if v_uid is null then
    raise exception 'You must be signed in.';
  end if;

  select i.group_id, i.code into v_group, v_code
    from public.invitations i
   where i.id = p_invitation_id;

  if v_group is null then
    raise exception 'Invitation not found.';
  end if;

  -- Same order as join_group and delete_group: group gate before invite gate.
  perform pg_advisory_xact_lock(hashtext('turfxi:group:' || v_group::text));
  perform pg_advisory_xact_lock(hashtext('turfxi:invite:' || v_code));

  select i.group_id, i.code into v_group, v_code
    from public.invitations i
   where i.id = p_invitation_id
   for update;

  if v_group is null then
    raise exception 'Invitation not found.';
  end if;

  if not public.is_group_admin(v_group) then
    raise exception 'Only the group admin can revoke invitations.';
  end if;

  delete from public.invitations where id = p_invitation_id;
end;
$$;

create or replace function public.assign_captains(p_week_id uuid, p_captain_ids uuid[])
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_group uuid;
  v_status text;
  v_ids uuid[];
  v_count integer;
  v_votes text[];
  v_names text[];
  v_team uuid;
  v_a uuid;
  v_b uuid;
  v_i integer;
begin
  if v_uid is null then
    raise exception 'You must be signed in.';
  end if;

  if p_week_id is null or p_captain_ids is null then
    raise exception 'Pick exactly two different captains.';
  end if;

  -- Identical expression in every week workflow function: captains, reset,
  -- freeze and result all serialise on the same per-week lock.
  perform pg_advisory_xact_lock(hashtext('turfxi:week:' || p_week_id::text));

  select w.group_id, w.status into v_group, v_status
    from public.weeks w
   where w.id = p_week_id;

  if v_group is null then
    raise exception 'Match week not found.';
  end if;

  if not public.is_group_admin(v_group) then
    raise exception 'Only the group admin can assign captains.';
  end if;

  if v_status not in ('poll_open', 'captains_set') then
    raise exception 'Teams are already confirmed for this week.';
  end if;

  select array_agg(distinct captain_id order by captain_id) into v_ids
    from unnest(p_captain_ids) as captain_id
   where captain_id is not null;

  if coalesce(array_length(v_ids, 1), 0) <> 2 then
    raise exception 'Pick exactly two different captains.';
  end if;

  -- Canonical row lock order after the week gate: teams, then availability.
  -- Client votes and team edits are single-row writes, so they either commit
  -- before this point or wait here until the assignment finishes.
  perform t.id
     from public.teams t
    where t.week_id = p_week_id
    order by t.id
      for update;

  perform a.id
     from public.availability a
    where a.week_id = p_week_id
    order by a.player_id
      for update;

  -- Eligibility, all re-checked under the lock before anything is written.
  select count(*) into v_count
    from public.players p
   where p.id = any (v_ids)
     and p.group_id = v_group
     and p.active;

  if v_count <> 2 then
    raise exception 'Both captains must be active players in this group.';
  end if;

  select array_agg(coalesce(a.status, 'out')) into v_votes
    from unnest(v_ids) as captain_id
    left join public.availability a
      on a.player_id = captain_id and a.week_id = p_week_id;

  if v_votes is null or 'in' <> all (v_votes) then
    raise exception 'Both captains must be marked IN for this week.';
  end if;

  if public.count_available_players(p_week_id) < 10 then
    raise exception 'Captain assignment opens once at least 10 players are IN for this week.';
  end if;

  -- Destructive work starts only after every check above has passed.
  delete from public.matches where week_id = p_week_id;
  delete from public.teams where week_id = p_week_id;

  -- Exactly one captain pair per group: the new pair takes the role and any
  -- earlier captain (a reassignment) is demoted in the same statement. An admin
  -- keeps the admin role even when they captain a side.
  update public.players p
     set role = case
       when p.role = 'admin' then 'admin'
       when p.id = any (v_ids) then 'captain' else 'player' end
   where p.group_id = v_group
     and (p.id = any (v_ids) or p.role = 'captain');

  select array_agg(public.team_name_for(p.name) order by p.id) into v_names
    from public.players p
   where p.id = any (v_ids);

  if v_names is null or array_length(v_names, 1) <> 2 then
    raise exception 'Both captains must be active players in this group.';
  end if;

  if v_names[1] = v_names[2] then
    select array_agg(p.name || '''s XI' order by p.id) into v_names
      from public.players p
     where p.id = any (v_ids);
  end if;

  for v_i in 1..2 loop
    insert into public.teams (week_id, captain_player_id, name)
    values (p_week_id, v_ids[v_i], v_names[v_i])
    returning id into v_team;

    if v_i = 1 then
      v_a := v_team;
    else
      v_b := v_team;
    end if;
  end loop;

  insert into public.matches (group_id, week_id, team_a_id, team_b_id)
  values (v_group, p_week_id, v_a, v_b)
  on conflict (week_id) do nothing;

  -- The status change comes last: the guard validates the finished state.
  update public.weeks w
     set status = 'captains_set', captains_set_at = now()
   where w.id = p_week_id
     and w.status in ('poll_open', 'captains_set');

  if not found then
    raise exception 'Teams are already confirmed for this week.';
  end if;
end;
$$;

create or replace function public.clear_captains(p_week_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_group uuid;
  v_status text;
begin
  if v_uid is null then
    raise exception 'You must be signed in.';
  end if;

  if p_week_id is null then
    raise exception 'Match week not found.';
  end if;

  perform pg_advisory_xact_lock(hashtext('turfxi:week:' || p_week_id::text));

  select w.group_id, w.status into v_group, v_status
    from public.weeks w
   where w.id = p_week_id;

  if v_group is null then
    raise exception 'Match week not found.';
  end if;

  if not public.is_group_admin(v_group) then
    raise exception 'Only the group admin can reset captains.';
  end if;

  if v_status not in ('poll_open', 'captains_set') then
    raise exception 'Teams are already confirmed for this week.';
  end if;

  -- Canonical row lock order after the week gate: teams, then matches.
  perform t.id
     from public.teams t
    where t.week_id = p_week_id
    order by t.id
      for update;

  perform m.id
     from public.matches m
    where m.week_id = p_week_id
    order by m.id
      for update;

  delete from public.matches where week_id = p_week_id;

  -- Only the pair being reset loses the captain role; an unrelated captain
  -- keeps theirs.
  update public.players p
     set role = 'player'
   where p.group_id = v_group
     and p.role = 'captain'
     and p.id in (
       select t.captain_player_id
         from public.teams t
        where t.week_id = p_week_id
     );

  delete from public.teams where week_id = p_week_id;

  update public.weeks w
     set status = 'poll_open', captains_set_at = null
   where w.id = p_week_id;
end;
$$;

create or replace function public.freeze_week(p_week_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_group uuid;
  v_status text;
  v_teams integer;
  v_a integer;
  v_b integer;
  v_team record;
  v_team_ids uuid[];
  v_reason text;
begin
  if v_uid is null then
    raise exception 'You must be signed in.';
  end if;

  if p_week_id is null then
    raise exception 'Match week not found.';
  end if;

  perform pg_advisory_xact_lock(hashtext('turfxi:week:' || p_week_id::text));

  select w.group_id, w.status into v_group, v_status
    from public.weeks w
   where w.id = p_week_id;

  if v_group is null then
    raise exception 'Match week not found.';
  end if;

  if not public.is_group_admin(v_group) then
    raise exception 'Only the group admin can confirm teams.';
  end if;

  if v_status = 'frozen' then
    return;
  end if;

  if v_status <> 'captains_set' then
    raise exception 'Assign two captains before confirming teams.';
  end if;

  -- Canonical row lock order after the week gate: teams, team_members, then
  -- availability. A captain adding a player or a player voting OUT either
  -- commits before this point (and is validated below) or waits until the
  -- freeze commits, after which its own guard sees the frozen week and rejects.
  perform t.id
     from public.teams t
    where t.week_id = p_week_id
    order by t.id
      for update;

  perform tm.id
     from public.team_members tm
     join public.teams t on t.id = tm.team_id
    where t.week_id = p_week_id
    order by tm.team_id, tm.player_id
      for update of tm;

  perform a.id
     from public.availability a
    where a.week_id = p_week_id
    order by a.player_id
      for update;

  select count(*) into v_teams from public.teams t where t.week_id = p_week_id;

  if v_teams <> 2 then
    raise exception 'Exactly two teams are required before confirming.';
  end if;

  for v_team in
    select t.id, t.name, t.captain_player_id
      from public.teams t
     where t.week_id = p_week_id
  loop
    if not exists (
      select 1 from public.team_members tm
       where tm.team_id = v_team.id
         and tm.player_id = v_team.captain_player_id
    ) then
      raise exception 'Captain % must be selected in their own team before confirming.', v_team.name;
    end if;
  end loop;

  select count(*) into v_a
    from public.team_members tm
    join public.teams t on t.id = tm.team_id
   where t.week_id = p_week_id
     and not tm.is_substitute
     and t.id = (select t2.id from public.teams t2 where t2.week_id = p_week_id order by t2.created_at, t2.id limit 1);

  select count(*) into v_b
    from public.team_members tm
    join public.teams t on t.id = tm.team_id
   where t.week_id = p_week_id
     and not tm.is_substitute
     and t.id = (select t2.id from public.teams t2 where t2.week_id = p_week_id order by t2.created_at, t2.id offset 1 limit 1);

  if v_a < 5 or v_b < 5 then
    raise exception 'Each team needs at least 5 fielded players.';
  end if;

  if v_a <> v_b then
    raise exception 'Both teams must field the same number of players.';
  end if;

  -- The table guard runs the same rules on the status change itself, so a
  -- direct update cannot freeze a week that does not meet them.
  v_reason := public.validate_week_freeze(p_week_id);

  if v_reason is not null then
    raise exception '%', v_reason;
  end if;

  -- Confirming must never create a second match for the week.
  select array_agg(t.id order by t.id) into v_team_ids
    from public.teams t
   where t.week_id = p_week_id
  having count(*) = 2;

  insert into public.matches (group_id, week_id, team_a_id, team_b_id)
  values (v_group, p_week_id, v_team_ids[1], v_team_ids[2])
  on conflict (week_id) do nothing;

  -- The freeze comes last: the guard validates the confirmed state.
  update public.weeks w
     set status = 'frozen', frozen_at = now()
   where w.id = p_week_id
     and w.status = 'captains_set';

  if not found then
    raise exception 'Teams are already confirmed for this week.';
  end if;
end;
$$;

-- Saves the result and completes the week in one transaction, so a scorer can
-- never complete a week without a result (or vice versa).
create or replace function public.save_match_result(p_match_id uuid, p_result jsonb)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_match public.matches;
  v_week_status text;
begin
  if v_uid is null then
    raise exception 'You must be signed in.';
  end if;

  if p_match_id is null then
    raise exception 'Match not found.';
  end if;

  select * into v_match from public.matches m where m.id = p_match_id;

  if v_match.id is null then
    raise exception 'Match not found.';
  end if;

  perform pg_advisory_xact_lock(hashtext('turfxi:week:' || v_match.week_id::text));

  -- Re-read after the lock: the teams, scorer or week status may have changed.
  select * into v_match from public.matches m where m.id = p_match_id;

  if v_match.id is null then
    raise exception 'Match not found.';
  end if;

  select w.status into v_week_status
    from public.weeks w
   where w.id = v_match.week_id;

  if v_week_status is null then
    raise exception 'Match week not found.';
  end if;

  if not (
    public.is_group_admin(v_match.group_id)
    or exists (
      select 1 from public.players p
       where p.id = v_match.scorer_player_id and p.user_id = v_uid
    )
  ) then
    raise exception 'Only the assigned scorer or the admin can save this result.';
  end if;

  if v_match.status = 'completed' or v_week_status = 'completed' then
    raise exception 'A completed match can no longer be changed.';
  end if;

  if v_week_status <> 'frozen' then
    raise exception 'Confirm the teams before saving the result.';
  end if;

  -- Canonical row lock order after the week gate: matches, then availability,
  -- so the flag clear at the end of this function cannot queue behind a vote
  -- that is itself waiting for the gate.
  perform m.id
     from public.matches m
    where m.week_id = v_match.week_id
    order by m.id
      for update;

  perform a.id
     from public.availability a
    where a.week_id = v_match.week_id
    order by a.player_id
      for update;

  if p_result is null or jsonb_typeof(p_result) <> 'object' then
    raise exception 'A match result is required.';
  end if;

  if p_result ? 'teamAId'
     and (p_result ->> 'teamAId')::uuid is distinct from v_match.team_a_id then
    raise exception 'The result does not match the confirmed teams.';
  end if;

  if p_result ? 'teamBId'
     and (p_result ->> 'teamBId')::uuid is distinct from v_match.team_b_id then
    raise exception 'The result does not match the confirmed teams.';
  end if;

  update public.matches m
     set result = p_result,
         status = 'completed',
         played_on = coalesce(m.played_on, current_date)
   where m.id = p_match_id;

  update public.weeks w
     set status = 'completed', completed_at = now()
   where w.id = v_match.week_id
     and w.status = 'frozen';

  -- Clear the "changed to OUT after selection" review flags for the week.
  update public.availability a
     set flagged = false
   where a.week_id = v_match.week_id
     and a.flagged;
end;
$$;

-- ---------------------------------------------------------------------------
-- Function privileges
-- ---------------------------------------------------------------------------
-- ---------------------------------------------------------------------------
-- Locked write path for the week workflow
-- ---------------------------------------------------------------------------
-- Every client mutation that can affect a week's workflow goes through one of
-- these RPCs, and every one of them takes the per-week advisory lock BEFORE it
-- reads or writes anything belonging to that week. The underlying tables are
-- read-only for the authenticated role, so there is no second write path.
--
-- Why the gate rather than row locks: a row lock cannot cover a row that does
-- not exist yet. A freeze that only locked the existing availability, teams and
-- team_members rows would still let a concurrent INSERT pass its trigger while
-- the freeze was uncommitted and commit afterwards, leaving a squad member in a
-- frozen week (a phantom). Taking the gate first means a competing mutation
-- either commits before the freeze began or waits for it, then re-reads the
-- week status and is rejected as frozen.
--
-- Lock order for every caller: week gate -> weeks -> teams -> team_members ->
-- availability -> matches. The gate is always the first lock, so no transaction
-- waits for the gate while holding a row lock and the order admits no cycle.

-- Open (or re-open) the poll week for the caller's group. The week row does not
-- exist yet, so there is no week id to key the gate on; a group+date key
-- serialises concurrent opens instead. Nothing else ever takes that key, so it
-- cannot invert against the week gate.
create or replace function public.open_week(p_week_start date)
returns public.weeks
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_group uuid;
  v_row public.weeks;
begin
  if auth.uid() is null then
    raise exception 'You must be signed in.';
  end if;

  if p_week_start is null then
    raise exception 'Choose a week start date.';
  end if;

  v_group := public.current_group_id();
  if v_group is null then
    raise exception 'You have not joined a group yet.';
  end if;

  perform pg_advisory_xact_lock(hashtext('turfxi:group:' || v_group::text));

  if not public.is_group_admin(v_group) then
    raise exception 'Only the group admin can open the poll.';
  end if;

  perform pg_advisory_xact_lock(
    hashtext('turfxi:open:' || v_group::text || ':' || p_week_start::text)
  );

  select * into v_row
    from public.weeks w
   where w.group_id = v_group and w.week_start = p_week_start;

  if v_row.id is not null then
    if v_row.status <> 'poll_open' then
      raise exception 'This week has already moved past the poll.';
    end if;
    return v_row;
  end if;

  insert into public.weeks (group_id, week_start, status, poll_opened_at)
  values (v_group, p_week_start, 'poll_open', now())
  returning * into v_row;

  return v_row;
end;
$$;

-- Cast or change a vote. The gate is taken before the status is read, so a vote
-- can never be applied to a week that is being frozen concurrently.
create or replace function public.set_availability(
  p_week_id uuid,
  p_player_id uuid,
  p_status text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_group uuid;
  v_status text;
  v_player_group uuid;
  v_player_active boolean;
begin
  if auth.uid() is null then
    raise exception 'You must be signed in.';
  end if;

  if p_status is null or p_status not in ('in', 'out', 'maybe') then
    raise exception 'Unknown availability status.';
  end if;

  perform pg_advisory_xact_lock(hashtext('turfxi:week:' || p_week_id::text));

  select w.group_id, w.status into v_group, v_status
    from public.weeks w
   where w.id = p_week_id;

  if v_group is null then
    raise exception 'Match week not found.';
  end if;

  if not public.is_group_member(v_group) then
    raise exception 'You are not a member of this group.';
  end if;

  if v_status in ('frozen', 'completed') then
    raise exception 'Availability is closed for this week.';
  end if;

  -- Only the player themselves, or an admin of this group, may vote.
  if p_player_id <> public.current_player_id() and not public.is_group_admin(v_group) then
    raise exception 'You can only change your own availability.';
  end if;

  select p.group_id, p.active into v_player_group, v_player_active
    from public.players p
   where p.id = p_player_id;

  if v_player_group is null or v_player_group <> v_group then
    raise exception 'That player is not in this group.';
  end if;

  if not v_player_active then
    raise exception 'That player is no longer active.';
  end if;

  insert into public.availability (week_id, player_id, status)
  values (p_week_id, p_player_id, p_status)
  on conflict (week_id, player_id) do update
    set status = excluded.status;
end;
$$;

-- Resolve an OUT-after-selection review flag: keep the player or drop them from
-- the squad. Both branches need the gate because removing a member is a squad
-- edit.
create or replace function public.resolve_availability_review(
  p_availability_id uuid,
  p_action text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_week uuid;
  v_player uuid;
  v_group uuid;
  v_status text;
  v_flagged boolean;
begin
  if auth.uid() is null then
    raise exception 'You must be signed in.';
  end if;

  if p_action is null or p_action not in ('keep', 'remove') then
    raise exception 'Unknown review action.';
  end if;

  select a.week_id into v_week
    from public.availability a
   where a.id = p_availability_id;

  if v_week is null then
    raise exception 'Review item not found.';
  end if;

  perform pg_advisory_xact_lock(hashtext('turfxi:week:' || v_week::text));

  -- Re-read after the gate. A second review may have cleared the flag while
  -- this call was waiting.
  select a.week_id, a.player_id, a.flagged
    into v_week, v_player, v_flagged
    from public.availability a
   where a.id = p_availability_id;

  if v_week is null then
    raise exception 'Review item not found.';
  end if;

  select w.group_id, w.status into v_group, v_status
    from public.weeks w
   where w.id = v_week;

  if v_group is null then
    raise exception 'Match week not found.';
  end if;

  if not public.is_group_admin(v_group) and not public.is_week_scorer(v_week) then
    raise exception 'Only the admin or assigned scorer can review availability.';
  end if;

  if not v_flagged then
    return;
  end if;

  if p_action = 'remove' then
    if v_status in ('frozen', 'completed') then
      raise exception 'The squad is confirmed and can no longer be changed.';
    end if;

    delete from public.team_members tm
     using public.teams t
     where tm.team_id = t.id
       and t.week_id = v_week
       and tm.player_id = v_player;
  end if;

  update public.availability
     set flagged = false
   where id = p_availability_id;
end;
$$;

-- Add a player to a team.
create or replace function public.add_team_member(
  p_team_id uuid,
  p_player_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_week uuid;
  v_group uuid;
  v_status text;
  v_player_group uuid;
  v_player_active boolean;
  v_player_vote text;
  v_other_team uuid;
begin
  if auth.uid() is null then
    raise exception 'You must be signed in.';
  end if;

  select t.week_id into v_week from public.teams t where t.id = p_team_id;
  if v_week is null then
    raise exception 'Team not found.';
  end if;

  perform pg_advisory_xact_lock(hashtext('turfxi:week:' || v_week::text));

  select w.group_id, w.status into v_group, v_status
    from public.weeks w
   where w.id = v_week;

  if v_group is null then
    raise exception 'Match week not found.';
  end if;

  if not public.is_group_member(v_group) then
    raise exception 'You are not a member of this group.';
  end if;

  if not public.is_group_admin(v_group) and not public.is_team_captain(p_team_id) then
    raise exception 'Only the team captain or the admin can change this team.';
  end if;

  if v_status not in ('poll_open', 'captains_set') then
    raise exception 'Teams are confirmed and locked for this week.';
  end if;

  select p.group_id, p.active into v_player_group, v_player_active
    from public.players p
   where p.id = p_player_id;

  if v_player_group is null or v_player_group <> v_group then
    raise exception 'That player is not in this group.';
  end if;

  if not v_player_active then
    raise exception 'That player is no longer active.';
  end if;

  select a.status into v_player_vote
    from public.availability a
   where a.week_id = v_week and a.player_id = p_player_id;

  if v_player_vote is distinct from 'in' then
    raise exception 'Only players marked IN can be selected.';
  end if;

  select t.id into v_other_team
    from public.team_members tm
    join public.teams t on t.id = tm.team_id
   where t.week_id = v_week
     and tm.player_id = p_player_id
     and tm.team_id <> p_team_id;

  if v_other_team is not null then
    raise exception 'That player is already in the other team.';
  end if;

  insert into public.team_members (team_id, player_id, is_substitute)
  values (p_team_id, p_player_id, false)
  on conflict (team_id, player_id) do nothing;
end;
$$;

-- Remove a player from a team.
create or replace function public.remove_team_member(p_member_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_team uuid;
  v_week uuid;
  v_group uuid;
  v_status text;
begin
  if auth.uid() is null then
    raise exception 'You must be signed in.';
  end if;

  select tm.team_id into v_team from public.team_members tm where tm.id = p_member_id;
  if v_team is null then
    raise exception 'Team member not found.';
  end if;

  select t.week_id into v_week from public.teams t where t.id = v_team;

  perform pg_advisory_xact_lock(hashtext('turfxi:week:' || v_week::text));

  select w.group_id, w.status into v_group, v_status
    from public.weeks w
   where w.id = v_week;

  if v_group is null then
    raise exception 'Match week not found.';
  end if;

  if not public.is_group_member(v_group) then
    raise exception 'You are not a member of this group.';
  end if;

  if not public.is_group_admin(v_group) and not public.is_team_captain(v_team) then
    raise exception 'Only the team captain or the admin can change this team.';
  end if;

  if v_status not in ('poll_open', 'captains_set') then
    raise exception 'Teams are confirmed and locked for this week.';
  end if;

  delete from public.team_members where id = p_member_id;
end;
$$;

-- Mark a squad member as a substitute, or field them again.
create or replace function public.set_team_substitute(
  p_member_id uuid,
  p_is_substitute boolean
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_team uuid;
  v_week uuid;
  v_group uuid;
  v_status text;
begin
  if auth.uid() is null then
    raise exception 'You must be signed in.';
  end if;

  select tm.team_id into v_team from public.team_members tm where tm.id = p_member_id;
  if v_team is null then
    raise exception 'Team member not found.';
  end if;

  select t.week_id into v_week from public.teams t where t.id = v_team;

  perform pg_advisory_xact_lock(hashtext('turfxi:week:' || v_week::text));

  select w.group_id, w.status into v_group, v_status
    from public.weeks w
   where w.id = v_week;

  if v_group is null then
    raise exception 'Match week not found.';
  end if;

  if not public.is_group_member(v_group) then
    raise exception 'You are not a member of this group.';
  end if;

  if not public.is_group_admin(v_group) and not public.is_team_captain(v_team) then
    raise exception 'Only the team captain or the admin can change this team.';
  end if;

  if v_status not in ('poll_open', 'captains_set') then
    raise exception 'Teams are confirmed and locked for this week.';
  end if;

  update public.team_members
     set is_substitute = p_is_substitute
   where id = p_member_id;
end;
$$;

-- Assign or clear the scorer for a match. Admin only: a scorer able to set the
-- scorer column could hand scoring rights to anyone.
create or replace function public.assign_scorer(
  p_match_id uuid,
  p_player_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_week uuid;
  v_group uuid;
  v_status text;
  v_scorer_group uuid;
  v_scorer_active boolean;
begin
  if auth.uid() is null then
    raise exception 'You must be signed in.';
  end if;

  select m.week_id into v_week from public.matches m where m.id = p_match_id;
  if v_week is null then
    raise exception 'Match not found.';
  end if;

  perform pg_advisory_xact_lock(hashtext('turfxi:week:' || v_week::text));

  -- The match may have been replaced while this call waited for the gate.
  select m.week_id into v_week
    from public.matches m
   where m.id = p_match_id;

  if v_week is null then
    raise exception 'Match not found.';
  end if;

  select w.group_id, w.status into v_group, v_status
    from public.weeks w
   where w.id = v_week;

  if v_group is null then
    raise exception 'Match week not found.';
  end if;

  if not public.is_group_admin(v_group) then
    raise exception 'Only the group admin can assign the scorer.';
  end if;

  if v_status = 'completed' then
    raise exception 'This week is already completed.';
  end if;

  if p_player_id is not null then
    select p.group_id, p.active
      into v_scorer_group, v_scorer_active
      from public.players p
     where p.id = p_player_id;

    if v_scorer_group is null or v_scorer_group <> v_group then
      raise exception 'The scorer must be a player in this group.';
    end if;

    if not v_scorer_active then
      raise exception 'The scorer must be an active player.';
    end if;
  end if;

  update public.matches
     set scorer_player_id = p_player_id
   where id = p_match_id;

  if not found then
    raise exception 'Match not found.';
  end if;
end;
$$;

revoke all on function public.update_player(uuid, text, text, boolean) from public, anon;
grant execute on function public.update_player(uuid, text, text, boolean) to authenticated;
revoke all on function public.remove_player(uuid) from public, anon;
grant execute on function public.remove_player(uuid) to authenticated;
revoke all on function public.rename_group(text) from public, anon;
grant execute on function public.rename_group(text) to authenticated;
revoke all on function public.delete_group() from public, anon;
grant execute on function public.delete_group() to authenticated;
revoke all on function public.revoke_invitation(uuid) from public, anon;
grant execute on function public.revoke_invitation(uuid) to authenticated;

-- Internal helper: it takes the gates of a whole group's weeks, so it must not
-- be callable as an RPC or a client could block that group's workflow.
revoke all on function public.lock_roster(uuid) from public, anon, authenticated;
revoke all on function public.lock_group_history(uuid) from public, anon, authenticated;

revoke all on function public.open_week(date) from public, anon;
grant execute on function public.open_week(date) to authenticated;
revoke all on function public.set_availability(uuid, uuid, text) from public, anon;
grant execute on function public.set_availability(uuid, uuid, text) to authenticated;
revoke all on function public.resolve_availability_review(uuid, text) from public, anon;
grant execute on function public.resolve_availability_review(uuid, text) to authenticated;
revoke all on function public.add_team_member(uuid, uuid) from public, anon;
grant execute on function public.add_team_member(uuid, uuid) to authenticated;
revoke all on function public.remove_team_member(uuid) from public, anon;
grant execute on function public.remove_team_member(uuid) to authenticated;
revoke all on function public.set_team_substitute(uuid, boolean) from public, anon;
grant execute on function public.set_team_substitute(uuid, boolean) to authenticated;
revoke all on function public.assign_scorer(uuid, uuid) from public, anon;
grant execute on function public.assign_scorer(uuid, uuid) to authenticated;

revoke all on function public.create_group(text) from public, anon;
revoke all on function public.create_invitation(text) from public, anon;
revoke all on function public.join_group(text) from public, anon;
revoke all on function public.add_guest_player(text) from public, anon;
revoke all on function public.assign_captains(uuid, uuid[]) from public, anon;
revoke all on function public.clear_captains(uuid) from public, anon;
revoke all on function public.freeze_week(uuid) from public, anon;
revoke all on function public.save_match_result(uuid, jsonb) from public, anon;

grant execute on function public.create_group(text) to authenticated;
grant execute on function public.create_invitation(text) to authenticated;
grant execute on function public.join_group(text) to authenticated;
grant execute on function public.add_guest_player(text) to authenticated;
grant execute on function public.assign_captains(uuid, uuid[]) to authenticated;
grant execute on function public.clear_captains(uuid) to authenticated;
grant execute on function public.freeze_week(uuid) to authenticated;
grant execute on function public.save_match_result(uuid, jsonb) to authenticated;

revoke all on function public.current_player_id() from public, anon;
revoke all on function public.current_group_id() from public, anon;
revoke all on function public.is_group_member(uuid) from public, anon;
revoke all on function public.is_group_admin(uuid) from public, anon;
revoke all on function public.week_group_id(uuid) from public, anon;
revoke all on function public.player_group_id(uuid) from public, anon;
revoke all on function public.team_week_id(uuid) from public, anon;
revoke all on function public.team_group_id(uuid) from public, anon;
revoke all on function public.is_week_captain(uuid) from public, anon;
revoke all on function public.is_team_captain(uuid) from public, anon;
revoke all on function public.is_week_scorer(uuid) from public, anon;
revoke all on function public.week_is_editable(uuid) from public, anon;
revoke all on function public.count_available_players(uuid) from public, anon;
revoke all on function public.team_name_for(text) from public, anon;

grant execute on function public.current_player_id() to authenticated;
grant execute on function public.current_group_id() to authenticated;
grant execute on function public.is_group_member(uuid) to authenticated;
grant execute on function public.is_group_admin(uuid) to authenticated;
grant execute on function public.week_group_id(uuid) to authenticated;
grant execute on function public.player_group_id(uuid) to authenticated;
grant execute on function public.team_week_id(uuid) to authenticated;
grant execute on function public.team_group_id(uuid) to authenticated;
grant execute on function public.is_week_captain(uuid) to authenticated;
grant execute on function public.is_team_captain(uuid) to authenticated;
grant execute on function public.is_week_scorer(uuid) to authenticated;
grant execute on function public.week_is_editable(uuid) to authenticated;
grant execute on function public.count_available_players(uuid) to authenticated;
grant execute on function public.team_name_for(text) to authenticated;

-- Trigger functions are never callable by API users, not even signed-in ones.
revoke all on function public.handle_new_user() from public, anon, authenticated;
revoke all on function public.guard_profile_write() from public, anon, authenticated;
revoke all on function public.guard_player_update() from public, anon, authenticated;
revoke all on function public.guard_player_delete() from public, anon, authenticated;
revoke all on function public.guard_team_row() from public, anon, authenticated;
revoke all on function public.guard_team_member_write() from public, anon, authenticated;
revoke all on function public.guard_availability_write() from public, anon, authenticated;
revoke all on function public.guard_week_update() from public, anon, authenticated;
revoke all on function public.guard_match_write() from public, anon, authenticated;
revoke all on function public.guard_group_delete() from public, anon, authenticated;
revoke all on function public.guard_invitation_write() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Table privileges: nothing for anon, only the verbs the app uses for
-- authenticated. RLS still filters every row on top of this.
-- ---------------------------------------------------------------------------
revoke all on all tables in schema public from public, anon;
revoke all on all sequences in schema public from public, anon;
revoke all on all functions in schema public from public, anon;
-- Supabase's bootstrap grants can re-appear on a project that already shipped
-- defaults, so the anon revoke is stated explicitly as well.
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;

revoke all on all tables in schema public from authenticated;
-- profiles hold a display name and nothing a week depends on, so a user may
-- still write their own row; guard_profile_write keeps it self-scoped.
grant select, insert, update on public.profiles to authenticated;
-- Every other table is read-only for clients. Roster, group and invitation
-- writes are RPC-only for the same reason as the week-workflow tables: each of
-- them can change what a captain assignment or a freeze sees, so none of them
-- may happen outside the lock order.
grant select on public.groups to authenticated;
grant select on public.players to authenticated;
grant select on public.invitations to authenticated;
grant select on public.weeks to authenticated;
grant select on public.availability to authenticated;
grant select on public.teams to authenticated;
grant select on public.team_members to authenticated;
grant select on public.matches to authenticated;

-- ---------------------------------------------------------------------------
-- Realtime: idempotent — only tables missing from the publication are added,
-- and a project without the supabase_realtime publication is left alone.
-- ---------------------------------------------------------------------------
do $$
declare
  v_table text;
  v_tables text[] := array[
    'players',
    'weeks',
    'availability',
    'teams',
    'team_members',
    'matches',
    'invitations'
  ];
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    raise notice 'Publication supabase_realtime not found; skipping realtime setup.';
    return;
  end if;

  foreach v_table in array v_tables loop
    if not exists (
      select 1
        from pg_publication_tables
       where pubname = 'supabase_realtime'
         and schemaname = 'public'
         and tablename = v_table
    ) then
      execute format('alter publication supabase_realtime add table public.%I', v_table);
    end if;
  end loop;
end;
$$;
